#!/usr/bin/env bash
# A stand-in for Task 4's data layer, so Catalog can run on the cluster before CloudNativePG and Strimzi exist.
# Task 4 deletes this script and up.sh's step scratch.
#
# Usage: deploy/helm/tests/throwaway-postgres.sh   (needs kubectl and openssl; the kind cluster up to platform-base)
#
# In the namespace scratch it starts one postgres pod and one single-node Kafka, both on an emptyDir, so a restart
# loses their data. Then it writes the Secrets Catalog reads, as Task 4's ExternalSecrets will:
#   - newstore/catalog-db: the connection string of the role catalog, with a password made here;
#   - newstore/redis-connection: Redis's address, which does not answer yet (Catalog treats Redis as optional).
# Catalog's settings name Kafka at kafka-kafka-bootstrap.data:9092, Strimzi's address, so a Service of type
# ExternalName with that name points it at the scratch Kafka. Without any Kafka, Catalog's start waits about five
# minutes for its topics and the startup probe restarts it (ADR 0029).
# Safe to run again: it keeps the password it made the first time.
set -euo pipefail

# The pins, and k: kubectl on the kind cluster whatever the current context is.
# shellcheck source-path=SCRIPTDIR source=../../kind/lib.sh
. "$(dirname "$0")/../../kind/lib.sh"

k create namespace scratch --dry-run=client -o yaml | k apply -f - > /dev/null
k label namespace scratch newstore/throwaway=true --overwrite > /dev/null

# One password per cluster, kept in scratch so a second run writes the same connection string.
if ! k -n scratch get secret postgres-passwords > /dev/null 2>&1; then
  k -n scratch create secret generic postgres-passwords \
    --from-literal=postgres="$(openssl rand -hex 16)" --from-literal=catalog="$(openssl rand -hex 16)" > /dev/null
fi
catalog_password="$(k -n scratch get secret postgres-passwords -o jsonpath='{.data.catalog}' | base64 --decode)"

k apply -f - > /dev/null <<EOF
apiVersion: v1
kind: ConfigMap
metadata:
  name: postgres-init
  namespace: scratch
data:
  # The image runs this once, on an empty data directory: the role and database Catalog uses, as CloudNativePG will.
  catalog.sh: |
    psql -v ON_ERROR_STOP=1 --username postgres --set password="\$CATALOG_PASSWORD" <<'SQL'
    CREATE ROLE catalog LOGIN PASSWORD :'password';
    CREATE DATABASE catalog OWNER catalog;
    SQL
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: postgres
  namespace: scratch
spec:
  replicas: 1
  selector: { matchLabels: { app: postgres } }
  template:
    metadata: { labels: { app: postgres } }
    spec:
      # Kubernetes would add POSTGRES_PORT and the like for the Service postgres; the image reads POSTGRES_*.
      enableServiceLinks: false
      containers:
        - name: postgres
          image: $THROWAWAY_POSTGRES_IMAGE
          env:
            - { name: POSTGRES_PASSWORD, valueFrom: { secretKeyRef: { name: postgres-passwords, key: postgres } } }
            - { name: CATALOG_PASSWORD, valueFrom: { secretKeyRef: { name: postgres-passwords, key: catalog } } }
          ports: [{ containerPort: 5432 }]
          readinessProbe: { exec: { command: [pg_isready, -h, 127.0.0.1, -U, postgres] }, periodSeconds: 2 }
          resources: { requests: { cpu: 50m, memory: 256Mi }, limits: { memory: 512Mi } }
          volumeMounts:
            - { name: data, mountPath: /var/lib/postgresql }
            - { name: init, mountPath: /docker-entrypoint-initdb.d }
      volumes:
        - { name: data, emptyDir: {} }
        - { name: init, configMap: { name: postgres-init } }
---
apiVersion: v1
kind: Service
metadata:
  name: postgres
  namespace: scratch
spec:
  selector: { app: postgres }
  ports: [{ port: 5432 }]
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: kafka
  namespace: scratch
spec:
  replicas: 1
  selector: { matchLabels: { app: kafka } }
  template:
    metadata: { labels: { app: kafka } }
    spec:
      # The image turns every KAFKA_* variable into a setting, and the Service kafka would add KAFKA_PORT.
      enableServiceLinks: false
      containers:
        - name: kafka
          image: $THROWAWAY_KAFKA_IMAGE
          # compose.yaml's broker, with the address a pod resolves and without the Mac's listener.
          env:
            - { name: KAFKA_NODE_ID, value: "1" }
            - { name: KAFKA_PROCESS_ROLES, value: "broker,controller" }
            - { name: KAFKA_LISTENERS, value: "INTERNAL://:9092,CONTROLLER://:9093" }
            - { name: KAFKA_ADVERTISED_LISTENERS, value: "INTERNAL://kafka.scratch.svc.cluster.local:9092" }
            - { name: KAFKA_LISTENER_SECURITY_PROTOCOL_MAP, value: "INTERNAL:PLAINTEXT,CONTROLLER:PLAINTEXT" }
            - { name: KAFKA_INTER_BROKER_LISTENER_NAME, value: INTERNAL }
            - { name: KAFKA_CONTROLLER_LISTENER_NAMES, value: CONTROLLER }
            - { name: KAFKA_CONTROLLER_QUORUM_VOTERS, value: "1@localhost:9093" }
            - { name: KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR, value: "1" }
            - { name: KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR, value: "1" }
            - { name: KAFKA_TRANSACTION_STATE_LOG_MIN_ISR, value: "1" }
            - { name: KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS, value: "0" }
            - { name: KAFKA_AUTO_CREATE_TOPICS_ENABLE, value: "false" }
            - { name: KAFKA_HEAP_OPTS, value: "-Xms512m -Xmx512m" }
          ports: [{ containerPort: 9092 }]
          readinessProbe: { tcpSocket: { port: 9092 }, periodSeconds: 5 }
          resources: { requests: { cpu: 100m, memory: 768Mi }, limits: { memory: 1Gi } }
---
apiVersion: v1
kind: Service
metadata:
  name: kafka
  namespace: scratch
spec:
  selector: { app: kafka }
  ports: [{ port: 9092 }]
---
# Strimzi's bootstrap address, for now a DNS alias of the scratch Kafka.
apiVersion: v1
kind: Service
metadata:
  name: kafka-kafka-bootstrap
  namespace: data
  labels: { newstore/throwaway: "true" }
spec:
  type: ExternalName
  externalName: kafka.scratch.svc.cluster.local
EOF

k -n newstore create secret generic catalog-db --dry-run=client -o yaml \
  --from-literal=connection-string="Host=postgres.scratch;Database=catalog;Username=catalog;Password=$catalog_password;Maximum Pool Size=5" \
  | k apply -f - > /dev/null
k -n newstore create secret generic redis-connection --dry-run=client -o yaml \
  --from-literal=connection-string="redis.data:6379,abortConnect=false" \
  | k apply -f - > /dev/null

k -n scratch rollout status deployment/postgres --timeout=180s
k -n scratch rollout status deployment/kafka --timeout=180s
