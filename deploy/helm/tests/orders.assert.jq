# Assertions on Orders' rendered chart (check-charts.sh runs each line with jq -e against render.sh's output).
# A line is one jq expression that must be true, " # ", and the message. $load is the chart with values-load.yaml on
# top. The library's shape is catalog.assert.jq's; these lines check what Orders decides.

# Copies and memory (Global Constraints).
first(.[] | select(.kind == "Deployment" and .metadata.name == "orders")) | .metadata.namespace == "newstore" # a Deployment orders in newstore
first(.[] | select(.kind == "Deployment" and .metadata.name == "orders")) | .spec | has("replicas") | not # the Deployment orders names no replicas: its HorizontalPodAutoscaler owns the number of copies
first(.[] | select(.kind == "HorizontalPodAutoscaler" and .metadata.name == "orders")) | .spec == {scaleTargetRef: {apiVersion: "apps/v1", kind: "Deployment", name: "orders"}, minReplicas: 2, maxReplicas: 3, metrics: [{type: "Resource", resource: {name: "cpu", target: {type: "Utilization", averageUtilization: 70}}}]} # an HPA keeps orders at 2 to 3 copies, by CPU at 70 % of the request
[.[] | select(.kind == "ScaledObject")] == [] # no ScaledObject: a workload has an HPA or a ScaledObject, never both
first(.[] | select(.kind == "Deployment" and .metadata.name == "orders")) | .spec.template.spec.containers[0].resources | .requests.memory == "320Mi" and .limits.memory == "320Mi" and (.requests | has("cpu")) and (.limits | has("cpu") | not) # 320Mi requested and limited, a CPU request, no CPU limit
first(.[] | select(.kind == "PodDisruptionBudget" and .metadata.name == "orders")) | .spec.maxUnavailable == 1 # a PodDisruptionBudget with maxUnavailable 1, for two copies
first(.[] | select(.kind == "Deployment" and .metadata.name == "orders")) | .spec.template.spec.containers[0].image == "localhost:5001/newstore/orders:check" # the image comes from the local registry with the given tag

# Settings: compose.yaml's, with the cluster's addresses; the secrets come from orders-db and orders-client.
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "orders-config")) | .data | .Messaging__BootstrapServers == "kafka-kafka-bootstrap.data:9092" and .Auth__Issuer == "http://localhost:8180/realms/newstore" and .Auth__MetadataAddress == "http://keycloak.identity:8080/realms/newstore/.well-known/openid-configuration" and .Auth__TokenEndpoint == "http://keycloak.identity:8080/realms/newstore/protocol/openid-connect/token" and .Auth__ClientId == "orders" and .Services__Inventory == "http://inventory:8080" and .Services__Payments == "http://payments:8080" # Kafka, Keycloak, Inventory and Payments at their cluster addresses, the public issuer, and its own client
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "orders-config")) | .data.Orders__WebBaseUrl == "https://localhost:8443" # the provider's page sends the buyer back to the public origin (env.publicOrigin)
first(.[] | select(.kind == "Deployment" and .metadata.name == "orders")) | .spec.template.spec.containers[0].env | (map(select(.valueFrom.secretKeyRef)) | map({(.name): .valueFrom.secretKeyRef}) | add) == {ConnectionStrings__Orders: {name: "orders-db", key: "connection-string"}, Auth__ClientSecret: {name: "orders-client", key: "client-secret"}} # the connection string comes from orders-db and the client secret from orders-client
first(.[] | select(.kind == "Deployment" and .metadata.name == "orders")) | .spec.template.metadata.labels | .["newstore/postgres-client"] == "true" and .["newstore/kafka-client"] == "true" and (has("newstore/redis-client") | not) # the pod carries the postgres and kafka client labels, not redis

# Who may connect: the gateway only.
first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "orders")) | .spec.ingress[0].ports == [{port: 8080, protocol: "TCP"}] and [.spec.ingress[0].from[] | .podSelector.matchLabels] == [{"app.kubernetes.io/name": "gateway"}] # the policy admits exactly gateway, on 8080

# The migration hook runs migrate only (compose.yaml's orders-migrate).
first(.[] | select(.kind == "Job" and .metadata.name == "orders-migrate")) | .spec.template.spec.containers[0].args == ["migrate"] and .spec.template.metadata.labels["newstore/postgres-client"] == "true" # the Job orders-migrate runs migrate with the postgres-client label

# The load test's values: compose.load.yaml's k6 client; nothing else changes.
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "orders-config")) | .data | has("Auth__UserClients__1") | not # without the load values, no k6 client
first($load[0][] | select(.kind == "ConfigMap" and .metadata.name == "orders-config")) | .data.Auth__UserClients__1 == "k6" # values-load.yaml takes the k6 client's user tokens
(first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "orders"))) == (first($load[0][] | select(.kind == "NetworkPolicy" and .metadata.name == "orders"))) # values-load.yaml leaves the policy alone: k6 calls only the gateway

# Every object.
all(.[]; .metadata.labels | .["app.kubernetes.io/name"] != null and .["app.kubernetes.io/instance"] == "orders" and .["app.kubernetes.io/part-of"] == "newstore" and .["app.kubernetes.io/component"] != null) # every object has the four labels
