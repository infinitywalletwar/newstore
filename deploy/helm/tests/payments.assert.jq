# Assertions on Payments' rendered chart (check-charts.sh runs each line with jq -e against render.sh's output).
# A line is one jq expression that must be true, " # ", and the message. The library's shape is catalog.assert.jq's;
# these lines check what Payments decides.

# One copy, and its memory (Global Constraints).
first(.[] | select(.kind == "Deployment" and .metadata.name == "payments")) | .metadata.namespace == "newstore" and .spec.replicas == 1 # a Deployment payments in newstore with 1 replica
[.[] | select(.kind == "PodDisruptionBudget" or .kind == "HorizontalPodAutoscaler")] | length == 0 # no disruption budget and no autoscaler for a single copy
first(.[] | select(.kind == "Deployment" and .metadata.name == "payments")) | .spec.template.spec.containers[0].resources | .requests.memory == "192Mi" and .limits.memory == "192Mi" and (.requests | has("cpu")) and (.limits | has("cpu") | not) # 192Mi requested and limited, a CPU request, no CPU limit
first(.[] | select(.kind == "Deployment" and .metadata.name == "payments")) | .spec.template.spec.containers[0].image == "localhost:5001/newstore/payments:check" # the image comes from the local registry with the given tag

# Settings: compose.yaml's, with the cluster's addresses; the secrets come from payments-db and payments-fakepay.
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "payments-config")) | .data | .Messaging__BootstrapServers == "kafka-kafka-bootstrap.data:9092" and .Auth__MetadataAddress == "http://keycloak.identity:8080/realms/newstore/.well-known/openid-configuration" and .Auth__Audience == "payments" # Kafka and Keycloak at their cluster addresses, and its audience
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "payments-config")) | .data.Payments__Provider__BaseUrl == "http://fakepay.stubs:8080" # the provider's address is env.fakepayUrl
first(.[] | select(.kind == "Deployment" and .metadata.name == "payments")) | .spec.template.spec.containers[0].env | (map(select(.valueFrom.secretKeyRef)) | map({(.name): .valueFrom.secretKeyRef}) | add) == {ConnectionStrings__Payments: {name: "payments-db", key: "connection-string"}, Payments__Provider__ApiKey: {name: "payments-fakepay", key: "api-key"}, Payments__Provider__WebhookSecret: {name: "payments-fakepay", key: "webhook-secret"}} # the connection string comes from payments-db, the provider's key and webhook secret from payments-fakepay
first(.[] | select(.kind == "Deployment" and .metadata.name == "payments")) | .spec.template.metadata.labels | .["newstore/postgres-client"] == "true" and .["newstore/kafka-client"] == "true" and (has("newstore/redis-client") | not) # the pod carries the postgres and kafka client labels, not redis

# Who may connect: Orders, and FakePay's webhook from stubs.
first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "payments")) | .spec.ingress[0].ports == [{port: 8080, protocol: "TCP"}] and .spec.ingress[0].from == [{podSelector: {matchLabels: {"app.kubernetes.io/name": "orders"}}}, {namespaceSelector: {matchLabels: {"kubernetes.io/metadata.name": "stubs"}}, podSelector: {matchLabels: {"app.kubernetes.io/name": "fakepay"}}}] # the policy admits exactly orders, and fakepay from stubs, on 8080

# The migration hook runs migrate only (compose.yaml's payments-migrate).
first(.[] | select(.kind == "Job" and .metadata.name == "payments-migrate")) | .spec.template.spec.containers[0].args == ["migrate"] and .spec.template.metadata.labels["newstore/postgres-client"] == "true" # the Job payments-migrate runs migrate with the postgres-client label

# Every object.
all(.[]; .metadata.labels | .["app.kubernetes.io/name"] != null and .["app.kubernetes.io/instance"] == "payments" and .["app.kubernetes.io/part-of"] == "newstore" and .["app.kubernetes.io/component"] != null) # every object has the four labels
