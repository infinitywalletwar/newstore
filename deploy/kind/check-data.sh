#!/usr/bin/env bash
# Checks the secret store and the data layer by what each lets through and what it refuses, from pods inside the
# cluster (a port-forward would pass any policy, ADR 0028). CI's kind-smoke runs it after up.sh.
#
#   the store:  the ClusterSecretStore is valid and every ExternalSecret has synced its Secret; one in a namespace
#               outside the store's conditions gets nothing;
#   Floci:      a pod labelled as the seed reaches it, another pod in stubs cannot, the Mac reaches its node port, and
#               a pod cannot reach it through the node port at any node's address;
#   Postgres:   seven databases, each owned by its role, and max_connections 250; with orders-db's connection
#               string a client connects to orders and is refused by catalog (ADR 0002); a pod without the client
#               label cannot open the port;
#   Kafka:      Ready; a pod with the client label lists topics on the bootstrap address, and one without it cannot
#               open the port;
#   Redis:      with the Secret's password it answers PONG, without it NOAUTH; it holds at most 96 MiB and evicts
#               keys with a TTL first (ADR 0043); a pod without the label cannot open the port.
#
# Usage: deploy/kind/check-data.sh   (removes the pods it starts, also when it fails)
set -euo pipefail

# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

work="$(mktemp -d)"
started=()
cleanup() {
    local pod
    for pod in ${started[@]+"${started[@]}"}; do
        k -n "${pod%%/*}" delete pod "${pod#*/}" --ignore-not-found --wait=false > /dev/null
    done
    k -n edge delete externalsecret check-store-condition --ignore-not-found > /dev/null
    k -n edge delete secret check-store-condition --ignore-not-found > /dev/null
    rm -rf "$work"
}
trap cleanup EXIT

fail() { echo "FAIL $*" >&2; exit 1; }

# Runs a one-shot pod to its end and prints its log; succeeds when the pod's command did. The pod passes the restricted
# Pod Security Standard, so it runs in any namespace. With node_name set, the pod runs on that node. memory_request and
# memory_limit size it: the clients of Postgres, Kafka and Redis need the defaults, a busybox nc needs far less, and
# stubs' quota has room for a small pod only once Floci and FakePay run there.
node_name=""
memory_request=128Mi
memory_limit=256Mi
#   $1 namespace  $2 name  $3 image  $4 labels (JSON)  $5 env (JSON)  $6 … the command
once() {
    local ns="$1" name="$2" image="$3" labels="$4" env="$5" command phase
    shift 5
    command="$(jq -cn '$ARGS.positional' --args -- "$@")"
    k -n "$ns" delete pod "$name" --ignore-not-found --wait=true > /dev/null
    started+=("$ns/$name")
    # A pod refused by a policy fails here, not after three minutes of waiting for a pod that does not exist. One that
    # the quota refuses is tried again for up to 6 minutes: an HPA can hold the quota's headroom with a copy it added
    # for a service's start alone, until its 300 s window ends (apply_within_quota in lib.sh, ADR 0035).
    apply_within_quota > /dev/null <<EOF || { echo "could not create the pod $ns/$name" >&2; return 1; }
{ "apiVersion": "v1", "kind": "Pod",
  "metadata": { "name": "$name", "namespace": "$ns", "labels": $labels },
  "spec": { $( [ -n "$node_name" ] && printf '"nodeName": "%s",' "$node_name" )
    "restartPolicy": "Never", "automountServiceAccountToken": false, "enableServiceLinks": false,
    "securityContext": { "runAsNonRoot": true, "runAsUser": 65534, "seccompProfile": { "type": "RuntimeDefault" } },
    "containers": [ { "name": "main", "image": "$image", "command": $command, "env": $env,
      "resources": { "requests": { "cpu": "50m", "memory": "$memory_request" }, "limits": { "memory": "$memory_limit" } },
      "securityContext": { "allowPrivilegeEscalation": false, "capabilities": { "drop": ["ALL"] } } } ] } }
EOF
    for _ in $(seq 1 90); do
        phase="$(k -n "$ns" get pod "$name" -o jsonpath='{.status.phase}')"
        case "$phase" in Succeeded | Failed) break ;; esac
        sleep 2
    done
    k -n "$ns" logs "$name" 2>&1 || true
    [ "$phase" = Succeeded ]
}

# Can a pod with these labels open a TCP connection? $1 namespace, $2 name, $3 labels, $4 host, $5 port.
# Three tries: during Task 4, check-cluster.sh sometimes saw a pod it had just started treated as if no policy covered it
# yet, so a first refusal of a pod that should pass is not yet an answer. A pod that should be refused fails all three.
connects() {
    local memory_request=16Mi memory_limit=32Mi
    # shellcheck disable=SC2016 # $0 and $1 are the pod's
    once "$1" "$2" "$BUSYBOX_IMAGE" "$3" '[]' sh -c \
        'for try in 1 2 3; do nc -w 3 "$0" "$1" < /dev/null && exit 0; sleep 1; done; exit 1' "$4" "$5" > /dev/null
}

echo "== the secret store"
k wait --for=condition=Ready clustersecretstore/newstore --timeout=1m > /dev/null || fail "the store newstore is not valid"
k get externalsecret -A -o json > "$work/es.json"
jq -r '.items[] | select(any(.status.conditions[]?; .type == "Ready" and .status == "True") | not)
    | "\(.metadata.namespace)/\(.metadata.name): \(.status.conditions[0].message // "no status")"' "$work/es.json" \
    > "$work/unsynced.txt"
[ ! -s "$work/unsynced.txt" ] || fail "ExternalSecrets not synced: $(cat "$work/unsynced.txt")"
echo "the store is valid; $(jq '.items | length' "$work/es.json") ExternalSecrets have synced their Secrets"
# The store serves only the namespaces of its conditions: an ExternalSecret in edge asks for Keycloak's admin. It must
# exist, be refused (Ready False, SecretSyncedError), be refused for its namespace in the controller's log, and leave
# no Secret, so a slow controller cannot make the check pass.
k apply -f - > /dev/null <<EOF
{ "apiVersion": "external-secrets.io/v1", "kind": "ExternalSecret",
  "metadata": { "name": "check-store-condition", "namespace": "edge" },
  "spec": { "refreshInterval": "1h", "secretStoreRef": { "kind": "ClusterSecretStore", "name": "newstore" },
    "target": { "name": "check-store-condition" },
    "data": [ { "secretKey": "password", "remoteRef": { "key": "newstore/keycloak/admin", "property": "password" } } ] } }
EOF
k -n edge wait --for=jsonpath='{.status.conditions[?(@.type=="Ready")].reason}'=SecretSyncedError \
    externalsecret/check-store-condition --timeout=1m > /dev/null \
    || fail "the ExternalSecret in edge did not report SecretSyncedError: $(k -n edge get externalsecret check-store-condition -o jsonpath='{.status.conditions}')"
# The status says only "could not get secret data from provider"; the controller's log says why.
k -n external-secrets logs deploy/external-secrets --since=5m | grep '"name":"check-store-condition"' \
    | grep -q 'is not allowed from namespace \\"edge\\": denied by spec.condition' \
    || fail "the ExternalSecret in edge failed, but not because of the store's conditions"
if k -n edge get secret check-store-condition > /dev/null 2>&1; then
    fail "an ExternalSecret in edge read newstore/keycloak/admin from the store"
fi
echo "denied: an ExternalSecret in edge gets no Secret: SecretSyncedError, \"denied by spec.condition\""

echo "== Floci admits the seed and the node port's visitors, and no other pod"
connects stubs check-floci-seed '{ "app.kubernetes.io/name": "secret-seed" }' floci.stubs 4566 \
    || fail "a pod labelled as the seed cannot reach floci:4566"
echo "allowed: a pod labelled as the seed reaches floci.stubs:4566"
if connects stubs check-floci-other '{ "app": "check-floci-other" }' floci.stubs 4566; then
    fail "an unlabelled pod in stubs reached floci:4566"
fi
echo "denied: an unlabelled pod in stubs cannot open floci.stubs:4566"
curl -fsS --max-time 5 -o /dev/null http://127.0.0.1:4566/_floci/health || fail "the Mac cannot reach Floci's node port"
echo "allowed: the Mac reaches Floci on 127.0.0.1:4566 (the node port)"
# A pod can reach a node's address too, and through a node port its packets may be translated to an address outside
# the pod network on the way to Floci. From a pod on each worker, every node's address must be refused (measured: with
# a broader rule, a pod on newstore-worker2 got in through its own node's address).
node_ips="$(k get nodes -o jsonpath='{.items[*].status.addresses[?(@.type=="InternalIP")].address}')"
for node_name in $(k get nodes -l '!node-role.kubernetes.io/control-plane' -o jsonpath='{.items[*].metadata.name}'); do
    for node_ip in $node_ips; do
        if connects newstore check-floci-nodeport '{ "app": "check-floci-nodeport" }' "$node_ip" 30566; then
            fail "a pod on $node_name reached Floci through the node port at $node_ip:30566"
        fi
        echo "denied: a pod on $node_name cannot reach Floci through the node port at $node_ip:30566"
    done
done
node_name=""

echo "== Postgres: a database and a role per service"
k wait --for=condition=Ready cluster/postgres -n data --timeout=5m > /dev/null || fail "cluster/postgres is not Ready"
primary="$(k -n data get cluster postgres -o jsonpath='{.status.currentPrimary}')"
k -n data exec "$primary" -c postgres -- psql -At -c 'SHOW max_connections' \
    -c "SELECT datname || ' ' || pg_get_userbyid(datdba) FROM pg_database
        WHERE datname NOT IN ('postgres', 'app') AND NOT datistemplate ORDER BY 1" > "$work/databases.txt"
cat "$work/databases.txt"
[ "$(head -n 1 "$work/databases.txt")" = 250 ] || fail "max_connections is not 250"
[ "$(tail -n +2 "$work/databases.txt" | awk '$1 == $2' | wc -l | tr -d ' ')" = 7 ] \
    || fail "not seven databases each owned by the role of its name"
echo "seven databases, each owned by its role; max_connections 250"

echo "== Postgres: orders-db's connection string opens orders and is refused by catalog"
# The pod turns the connection string into psql's variables itself, so the password never leaves the cluster.
client='{ "newstore/postgres-client": "true" }'
orders_env='[ { "name": "CONNECTION", "valueFrom": { "secretKeyRef": { "name": "orders-db", "key": "connection-string" } } } ]'
# shellcheck disable=SC2016 # the variables are the pod's
try_databases='
  field() { printf "%s" "$CONNECTION" | tr ";" "\n" | sed -n "s/^$1=//p"; }
  export PGHOST="$(field Host)" PGUSER="$(field Username)" PGPASSWORD="$(field Password)" PGCONNECT_TIMEOUT=5
  ask() { psql -At -d "$1" -c "SELECT current_user || chr(64) || current_database()" 2>&1 | tail -n 1; }
  for try in 1 2 3; do answer="$(ask orders)"; [ "$answer" = orders@orders ] && break; sleep 2; done
  echo "orders: $answer"
  echo "catalog: $(ask catalog)"'
once newstore check-postgres-orders "$POSTGRES_IMAGE" "$client" "$orders_env" sh -c "$try_databases" \
    > "$work/orders.txt" || true
cat "$work/orders.txt"
grep -qx 'orders: orders@orders' "$work/orders.txt" || fail "orders-db's connection string does not open orders"
grep -q '^catalog: .*no pg_hba.conf entry\|^catalog: .*rejects connection' "$work/orders.txt" \
    || fail "orders' role was not refused by the database catalog"
echo "allowed: orders@orders; refused: orders' role on catalog, by pg_hba"

echo "== Postgres admits only pods with the client label"
connects newstore check-postgres-client "$client" postgres-rw.data 5432 \
    || fail "a pod labelled newstore/postgres-client cannot open postgres-rw.data:5432"
echo "allowed: a pod labelled newstore/postgres-client opens postgres-rw.data:5432"
if connects newstore check-postgres-other '{ "app": "check-postgres-other" }' postgres-rw.data 5432; then
    fail "a pod without the client label opened postgres-rw.data:5432"
fi
echo "denied: a pod without the label cannot open postgres-rw.data:5432"
echo "== Kafka admits only pods with the client label"
k wait --for=condition=Ready kafka/kafka -n data --timeout=5m > /dev/null || fail "kafka/kafka is not Ready"
# The broker's own image has Kafka's tools; the pod borrows it, so no other image is pinned for this.
kafka_image="$(k -n data get pods -l strimzi.io/cluster=kafka,strimzi.io/kind=Kafka -o jsonpath='{.items[0].spec.containers[0].image}')"
kafka_client='{ "newstore/kafka-client": "true" }'
tools_env='[ { "name": "KAFKA_HEAP_OPTS", "value": "-Xmx128m" }, { "name": "LOG_DIR", "value": "/tmp" } ]'
once newstore check-kafka-client "$kafka_image" "$kafka_client" "$tools_env" \
    /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka-kafka-bootstrap.data:9092 --list > "$work/topics.txt" \
    || fail "a pod labelled newstore/kafka-client cannot list topics: $(tail -n 3 "$work/topics.txt")"
echo "allowed: a pod labelled newstore/kafka-client lists the topics on kafka-kafka-bootstrap.data:9092:" \
    "$(grep -v '^$' "$work/topics.txt" | tr '\n' ' ')"
if connects newstore check-kafka-other '{ "app": "check-kafka-other" }' kafka-kafka-bootstrap.data 9092; then
    fail "a pod without the client label opened kafka-kafka-bootstrap.data:9092"
fi
echo "denied: a pod without the label cannot open kafka-kafka-bootstrap.data:9092"

echo "== Redis asks for its password and admits only pods with the client label"
redis_client='{ "newstore/redis-client": "true" }'
redis_env='[ { "name": "CONNECTION", "valueFrom": { "secretKeyRef": { "name": "redis-connection", "key": "connection-string" } } } ]'
# shellcheck disable=SC2016 # the variables are the pod's
try_redis='
  password="$(printf "%s" "$CONNECTION" | tr "," "\n" | sed -n "s/^password=//p")"
  for try in 1 2 3; do answer="$(redis-cli -h redis.data --no-auth-warning -a "$password" ping 2>&1)"; [ "$answer" = PONG ] && break; sleep 2; done
  echo "with: $answer"
  echo "without: $(redis-cli -h redis.data ping 2>&1)"
  for setting in maxmemory maxmemory-policy; do
    echo "$setting: $(redis-cli -h redis.data --no-auth-warning -a "$password" config get "$setting" 2>&1 | tail -n 1)"
  done'
once newstore check-redis-client "$REDIS_IMAGE" "$redis_client" "$redis_env" sh -c "$try_redis" > "$work/redis.txt" || true
cat "$work/redis.txt"
grep -qx 'with: PONG' "$work/redis.txt" || fail "Redis does not answer PONG to its password"
grep -q '^without: NOAUTH' "$work/redis.txt" || fail "Redis answers without its password"
# The values the platform chart sets: 96mb is 100663296 bytes (deploy/helm/platform/values.yaml, redis.maxmemory).
grep -qx 'maxmemory: 100663296' "$work/redis.txt" || fail "Redis is not bounded at 96 MiB"
grep -qx 'maxmemory-policy: volatile-ttl' "$work/redis.txt" || fail "Redis does not evict keys with a TTL first"
if connects newstore check-redis-other '{ "app": "check-redis-other" }' redis.data 6379; then
    fail "a pod without the client label opened redis.data:6379"
fi
echo "denied: a pod without the label cannot open redis.data:6379"
echo "every check passed"
