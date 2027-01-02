# Assertions on Inventory's rendered chart (check-charts.sh runs each line with jq -e against render.sh's output).
# A line is one jq expression that must be true, " # ", and the message. $load is the chart with values-load.yaml on
# top. The library's shape (probes, shutdown, security, the hook's weights) is catalog.assert.jq's; these lines check
# what Inventory decides.

# Copies and memory (Global Constraints).
first(.[] | select(.kind == "Deployment" and .metadata.name == "inventory")) | .metadata.namespace == "newstore" # a Deployment inventory in newstore
first(.[] | select(.kind == "Deployment" and .metadata.name == "inventory")) | .spec | has("replicas") | not # the Deployment inventory names no replicas: its HorizontalPodAutoscaler owns the number of copies
first(.[] | select(.kind == "HorizontalPodAutoscaler" and .metadata.name == "inventory")) | .spec == {scaleTargetRef: {apiVersion: "apps/v1", kind: "Deployment", name: "inventory"}, minReplicas: 2, maxReplicas: 2, metrics: [{type: "Resource", resource: {name: "cpu", target: {type: "Utilization", averageUtilization: 70}}}]} # an HPA keeps inventory at 2 copies, its maximum since Community came to the cluster (the owner, 2027-01-02): connections 248 of 250
[.[] | select(.kind == "ScaledObject")] == [] # no ScaledObject: a workload has an HPA or a ScaledObject, never both
first(.[] | select(.kind == "Deployment" and .metadata.name == "inventory")) | .spec.template.spec.containers[0].resources | .requests.memory == "320Mi" and .limits.memory == "320Mi" and (.requests | has("cpu")) and (.limits | has("cpu") | not) # 320Mi requested and limited, a CPU request, no CPU limit
first(.[] | select(.kind == "PodDisruptionBudget" and .metadata.name == "inventory")) | .spec.maxUnavailable == 1 # a PodDisruptionBudget with maxUnavailable 1, for two copies
first(.[] | select(.kind == "Deployment" and .metadata.name == "inventory")) | .spec.template.spec.containers[0].image == "localhost:5001/newstore/inventory:check" # the image comes from the local registry with the given tag

# Settings: compose.yaml's, with the cluster's addresses; the secrets come from inventory-db and inventory-client.
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "inventory-config")) | .data | .Messaging__BootstrapServers == "kafka-kafka-bootstrap.data:9092" and .Auth__Issuer == "http://localhost:8180/realms/newstore" and .Auth__MetadataAddress == "http://keycloak.identity:8080/realms/newstore/.well-known/openid-configuration" and .Auth__TokenEndpoint == "http://keycloak.identity:8080/realms/newstore/protocol/openid-connect/token" and .Auth__ClientId == "inventory" and .Services__Catalog == "http://catalog:8080" # Kafka, Keycloak and Catalog at their cluster addresses, the public issuer, and its own client
first(.[] | select(.kind == "Deployment" and .metadata.name == "inventory")) | .spec.template.spec.containers[0].env | (map(select(.valueFrom.secretKeyRef)) | map({(.name): .valueFrom.secretKeyRef}) | add) == {ConnectionStrings__Inventory: {name: "inventory-db", key: "connection-string"}, Auth__ClientSecret: {name: "inventory-client", key: "client-secret"}} # the connection string comes from inventory-db and the client secret from inventory-client
first(.[] | select(.kind == "Deployment" and .metadata.name == "inventory")) | .spec.template.metadata.labels | .["newstore/postgres-client"] == "true" and .["newstore/kafka-client"] == "true" and (has("newstore/redis-client") | not) # the pod carries the postgres and kafka client labels, not redis

# Who may connect: the gateway and Orders, nobody else.
first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "inventory")) | .spec.ingress[0].ports == [{port: 8080, protocol: "TCP"}] and [.spec.ingress[0].from[] | .podSelector.matchLabels] == [{"app.kubernetes.io/name": "gateway"}, {"app.kubernetes.io/name": "orders"}] # the policy admits exactly gateway and orders, on 8080

# The migration hook runs migrate and seed (compose.yaml's inventory-migrate).
first(.[] | select(.kind == "Job" and .metadata.name == "inventory-migrate")) | .spec.template.spec.containers[0].args == ["migrate", "seed"] and .spec.template.metadata.labels["newstore/postgres-client"] == "true" # the Job inventory-migrate runs migrate seed with the postgres-client label

# The load test's values: compose.load.yaml's three settings and its k6 client; nothing else changes.
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "inventory-config")) | .data | (has("Inventory__ReservationTtl") or has("Auth__UserClients__1")) | not # without the load values, the default TTL and no k6 client
first($load[0][] | select(.kind == "ConfigMap" and .metadata.name == "inventory-config")) | .data | .Inventory__ReservationTtl == "00:00:30" and .Inventory__ExpirySweepInterval == "00:00:01" and .Inventory__ReserveStrategy == "ConditionalUpdate" and .Auth__UserClients__1 == "k6" # values-load.yaml: a 30 s TTL, a 1 s sweep, ConditionalUpdate and the k6 client
(first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "inventory"))) == (first($load[0][] | select(.kind == "NetworkPolicy" and .metadata.name == "inventory"))) # values-load.yaml leaves the policy alone: k6 calls only the gateway

# Every object.
all(.[]; .metadata.labels | .["app.kubernetes.io/name"] != null and .["app.kubernetes.io/instance"] == "inventory" and .["app.kubernetes.io/part-of"] == "newstore" and .["app.kubernetes.io/component"] != null) # every object has the four labels
