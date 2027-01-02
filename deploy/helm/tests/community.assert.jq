# Assertions on Community's rendered chart (check-charts.sh runs each line with jq -e against render.sh's output).
# A line is one jq expression that must be true, " # ", and the message. Community is Catalog's template (ADR 0039)
# with one fixed copy on kind and the gateway as its only caller.

# The Deployment: copies, probes, shutdown and rollout (the library's, as every service's).
first(.[] | select(.kind == "Deployment" and .metadata.name == "community")) | .spec.replicas == 1 # a Deployment community with 1 replica, a fixed number: one copy on kind (the owner, 2027-01-02), two with the cloud (Phase 6)
[.[] | select(.kind == "HorizontalPodAutoscaler" or .kind == "ScaledObject")] == [] # no HorizontalPodAutoscaler and no ScaledObject: an autoscaler's extra copies would need connections nobody has measured
first(.[] | select(.kind == "Deployment" and .metadata.name == "community")) | .spec.template.spec.containers[0].startupProbe | .httpGet.path == "/health/live" and .httpGet.port == "http" and .periodSeconds == 2 and .failureThreshold == 30 # startup probe: /health/live every 2 s, 30 failures
first(.[] | select(.kind == "Deployment" and .metadata.name == "community")) | .spec.template.spec.containers[0].livenessProbe | .httpGet.path == "/health/live" and .periodSeconds == 10 and .failureThreshold == 3 # liveness probe: /health/live every 10 s, 3 failures
first(.[] | select(.kind == "Deployment" and .metadata.name == "community")) | .spec.template.spec.containers[0].readinessProbe | .httpGet.path == "/health/ready" and .periodSeconds == 5 and .timeoutSeconds == 4 and .failureThreshold == 2 # readiness probe: /health/ready every 5 s, timeout 4 s, 2 failures
first(.[] | select(.kind == "Deployment" and .metadata.name == "community")) | .spec.template.spec.containers[0].lifecycle.preStop == {sleep: {seconds: 5}} # a preStop sleep of 5 s
first(.[] | select(.kind == "Deployment" and .metadata.name == "community")) | .spec.template.spec.terminationGracePeriodSeconds == 45 # a grace period of 45 s
first(.[] | select(.kind == "Deployment" and .metadata.name == "community")) | .spec.strategy == {type: "RollingUpdate", rollingUpdate: {maxUnavailable: 0, maxSurge: 1}} # a rolling update with maxUnavailable 0 and maxSurge 1
[.[] | select(.kind == "PodDisruptionBudget")] == [] # no disruption budget for a single copy

# The container: A1's image, resources, settings and Secrets.
first(.[] | select(.kind == "Deployment" and .metadata.name == "community")) | .spec.template.spec.containers[0] | .image == "localhost:5001/newstore/community:check" and .imagePullPolicy == "IfNotPresent" # the image is community from the local registry with the given tag
first(.[] | select(.kind == "Deployment" and .metadata.name == "community")) | .spec.template.spec.containers[0].resources | .requests.memory == "256Mi" and .limits.memory == .requests.memory # a memory request of 256Mi, equal to the limit
first(.[] | select(.kind == "Deployment" and .metadata.name == "community")) | .spec.template.spec.containers[0].resources | (.requests | has("cpu")) and (.limits | has("cpu") | not) # a CPU request and no CPU limit
first(.[] | select(.kind == "Deployment" and .metadata.name == "community")) | .spec.template.spec.containers[0].env | (map(select(.valueFrom.secretKeyRef)) | map({(.name): .valueFrom.secretKeyRef}) | add) == {ConnectionStrings__Community: {name: "community-db", key: "connection-string"}, ConnectionStrings__Redis: {name: "redis-connection", key: "connection-string"}} # the connection strings come from community-db and redis-connection
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "community-config")) | .data == {Messaging__BootstrapServers: "kafka-kafka-bootstrap.data:9092", Auth__Issuer: "http://localhost:8180/realms/newstore", Auth__MetadataAddress: "http://keycloak.identity:8080/realms/newstore/.well-known/openid-configuration", Auth__RequireHttpsMetadata: "false"} # a ConfigMap community-config with Kafka, the public issuer and Keycloak's cluster address, and nothing else
first(.[] | select(.kind == "Deployment" and .metadata.name == "community")) | .spec.template.metadata.labels | .["newstore/postgres-client"] == "true" and .["newstore/kafka-client"] == "true" and .["newstore/redis-client"] == "true" # the pod carries its three client labels

# Who may connect: the gateway, and nobody else.
first(.[] | select(.kind == "Service" and .metadata.name == "community")) | .spec.ports == [{name: "http", port: 8080, targetPort: "http"}] # a Service community on port 8080
first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "community")) | .spec.podSelector.matchLabels["app.kubernetes.io/name"] == "community" and .spec.policyTypes == ["Ingress"] # a NetworkPolicy for community's pods
first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "community")) | .spec.ingress == [{ports: [{port: 8080, protocol: "TCP"}], from: [{podSelector: {matchLabels: {"app.kubernetes.io/name": "gateway"}}}]}] # the NetworkPolicy admits the gateway's pods on 8080 and nobody else

# The load tests' values: compose.load.yaml's k6 client; nothing else changes.
first($load[0][] | select(.kind == "ConfigMap" and .metadata.name == "community-config")) | .data.Auth__UserClients__1 == "k6" # values-load.yaml takes the k6 client's user tokens
(first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "community"))) == (first($load[0][] | select(.kind == "NetworkPolicy" and .metadata.name == "community"))) # values-load.yaml leaves the policy alone: k6 calls only the gateway

# The migration hook.
first(.[] | select(.kind == "Job" and .metadata.name == "community-migrate")) | .metadata.annotations | .["helm.sh/hook"] == "pre-install,pre-upgrade" and .["helm.sh/hook-weight"] == "0" and .["helm.sh/hook-delete-policy"] == "before-hook-creation" # the Job community-migrate is a pre-install and pre-upgrade hook, kept until the next one
first(.[] | select(.kind == "Job" and .metadata.name == "community-migrate")) | .spec.template.spec.containers[0].args == ["migrate"] # the Job runs migrate, and no seed: Community has none
first(.[] | select(.kind == "Job" and .metadata.name == "community-migrate")) | .spec.template.metadata.labels | .["app.kubernetes.io/component"] == "migrate" and .["newstore/postgres-client"] == "true" # the Job's pods carry component migrate and the postgres-client label, so Postgres's policy admits them

# Every object.
all(.[]; .metadata.labels | .["app.kubernetes.io/name"] != null and .["app.kubernetes.io/instance"] == "community" and .["app.kubernetes.io/part-of"] == "newstore" and .["app.kubernetes.io/component"] != null) # every object has the four labels
