# Assertions on Delivery's rendered chart (check-charts.sh runs each line with jq -e against render.sh's output).
# Two workloads from one chart: delivery serves the API and the tracking hub, delivery-courier walks the shipments.
# $changed[0] is the chart rendered again with one more config value for the workload delivery; $e2e[0] is the chart
# with its values-e2e.yaml on top.

# The API.
first(.[] | select(.kind == "Deployment" and .metadata.name == "delivery")) | .spec | has("replicas") | not # the Deployment delivery names no replicas: KEDA's autoscaler owns the number of copies
first(.[] | select(.kind == "Deployment" and .metadata.name == "delivery")) | .spec.template.spec.containers[0].resources | .requests.memory == "256Mi" and .limits.memory == "256Mi" and (.requests | has("cpu")) and (.limits | has("cpu") | not) # delivery: 256 / 256 MiB, a CPU request and no CPU limit
first(.[] | select(.kind == "Deployment" and .metadata.name == "delivery")) | .spec.template.spec.containers[0].image == "localhost:5001/newstore/delivery:check" # delivery runs the delivery image
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "delivery-config")) | .data | .Delivery__Role == "Api" and .Messaging__BootstrapServers == "kafka-kafka-bootstrap.data:9092" and .Auth__Issuer == "http://localhost:8180/realms/newstore" and .Auth__MetadataAddress == "http://keycloak.identity:8080/realms/newstore/.well-known/openid-configuration" # delivery-config: the Api role, Kafka and the public issuer with Keycloak's cluster address for the keys
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "delivery-config")) | .data | has("Auth__ClientId") | not # Delivery calls no service, so it has no client of its own
first(.[] | select(.kind == "Deployment" and .metadata.name == "delivery")) | .spec.template.spec.containers[0].env | (map(select(.valueFrom.secretKeyRef)) | map({(.name): .valueFrom.secretKeyRef}) | add) == {ConnectionStrings__Delivery: {name: "delivery-db", key: "connection-string"}, ConnectionStrings__Redis: {name: "redis-connection", key: "connection-string"}} # the connection strings come from delivery-db and redis-connection (the SignalR backplane)
first(.[] | select(.kind == "Deployment" and .metadata.name == "delivery")) | .spec.template.metadata.labels | .["newstore/postgres-client"] == "true" and .["newstore/kafka-client"] == "true" and .["newstore/redis-client"] == "true" # the pod is a client of Postgres, Kafka and Redis
first(.[] | select(.kind == "Service" and .metadata.name == "delivery")) | .spec.ports == [{name: "http", port: 8080, targetPort: "http"}] # a Service delivery on port 8080: the one address the gateway uses
first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "delivery")) | [.spec.ingress[0].from[].podSelector.matchLabels["app.kubernetes.io/name"]] == ["gateway"] # the policy admits the gateway and nobody else
first(.[] | select(.kind == "PodDisruptionBudget" and .metadata.name == "delivery")) | .spec.maxUnavailable == 1 # a PodDisruptionBudget with maxUnavailable 1
[.[] | select(.kind == "HorizontalPodAutoscaler")] == [] # no HPA of ours: KEDA makes the HPA from the ScaledObject, and a workload has one autoscaler, never two
[.[] | select(.kind == "ScaledObject")] | length == 1 # one ScaledObject: the courier keeps its one copy
first(.[] | select(.kind == "ScaledObject" and .metadata.name == "delivery")) | .spec | .scaleTargetRef == {name: "delivery"} and .minReplicaCount == 2 and .maxReplicaCount == 3 # a ScaledObject keeps delivery at 2 to 3 copies
first(.[] | select(.kind == "ScaledObject" and .metadata.name == "delivery")) | .spec.triggers | map(select(.type == "kafka")) == [{type: "kafka", metadata: {bootstrapServers: "kafka-kafka-bootstrap.data:9092", consumerGroup: "NewStore.Delivery.delivery.positions", topic: "delivery.positions", lagThreshold: "1000"}}] # a kafka trigger: the lag of the positions group on delivery.positions, at env.kafkaBootstrapServers, 1,000 messages a pod
first(.[] | select(.kind == "ScaledObject" and .metadata.name == "delivery")) | .spec.triggers | map(select(.type == "cpu")) == [{type: "cpu", metricType: "Utilization", metadata: {value: "70"}}] # and a cpu trigger at 70 % of the request, beside the kafka one
first(.[] | select(.kind == "ScaledObject" and .metadata.name == "delivery")) | .metadata.labels["app.kubernetes.io/name"] == "delivery" # the ScaledObject carries the workload's labels
(first(.[] | select(.kind == "Deployment" and .metadata.name == "delivery")) | .spec.template.metadata.annotations["checksum/config"]) as $before | (first($changed[0][] | select(.kind == "Deployment" and .metadata.name == "delivery")) | .spec.template.metadata.annotations["checksum/config"]) as $after | $before != $after # the config checksum changes when a config value changes

# The courier: no Service, one copy.
first(.[] | select(.kind == "Deployment" and .metadata.name == "delivery-courier")) | .spec.replicas == 1 # a Deployment delivery-courier with 1 replica
[.[] | select(.kind == "Service" and .metadata.name == "delivery-courier")] == [] # the courier has no Service
first(.[] | select(.kind == "Deployment" and .metadata.name == "delivery-courier")) | .spec.template.spec.containers[0].resources | .requests.memory == "160Mi" and .limits.memory == "160Mi" and (.requests | has("cpu")) and (.limits | has("cpu") | not) # delivery-courier: 160 / 160 MiB, a CPU request and no CPU limit
first(.[] | select(.kind == "Deployment" and .metadata.name == "delivery-courier")) | .spec.template.spec.containers[0].image == "localhost:5001/newstore/delivery:check" # the courier runs the same image as the API
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "delivery-courier-config")) | .data | .Delivery__Role == "Courier" and .Messaging__BootstrapServers == "kafka-kafka-bootstrap.data:9092" and (keys | all(startswith("Auth__") | not)) # the Courier role, Kafka, and no Auth setting: it validates no token
first(.[] | select(.kind == "Deployment" and .metadata.name == "delivery-courier")) | .spec.template.spec.containers[0].env | (map(select(.valueFrom.secretKeyRef)) | map({(.name): .valueFrom.secretKeyRef}) | add) == {ConnectionStrings__Delivery: {name: "delivery-courier-db", key: "connection-string"}} # the courier's one secret is delivery-courier-db
first(.[] | select(.kind == "Deployment" and .metadata.name == "delivery-courier")) | .spec.template.metadata.labels | .["newstore/postgres-client"] == "true" and .["newstore/kafka-client"] == "true" and (has("newstore/redis-client") | not) # the courier is a client of Postgres and Kafka, not of Redis
first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "delivery-courier")) | .spec.ingress == [] # nobody may connect to the courier
[.[] | select(.kind == "PodDisruptionBudget" and .metadata.name == "delivery-courier")] == [] # one copy, so no disruption budget
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "delivery-courier-config")) | .data | has("Delivery__Courier__PrepareTime") | not # by default the courier keeps the code's 30 s of preparing and 5 minutes of trip

first(.[] | select(.kind == "Deployment" and .metadata.name == "delivery-courier")) | .spec.template.spec.containers[0] | has("lifecycle") | not # the courier has no preStop sleep: no Service sends it traffic
first(.[] | select(.kind == "Deployment" and .metadata.name == "delivery")) | .spec.template.spec.containers[0].lifecycle.preStop == {sleep: {seconds: 5}} # the API keeps its preStop sleep of 5 s

# The migration: Delivery's own image, and no seed.
first(.[] | select(.kind == "Job" and .metadata.name == "delivery-migrate")) | .spec.template.spec.containers[0] | .image == "localhost:5001/newstore/delivery:check" and .args == ["migrate"] and .resources == {requests: {cpu: "100m", memory: "256Mi"}, limits: {memory: "256Mi"}} # the Job delivery-migrate runs migrate with the API's resources
[.[] | select(.kind == "Job")] | length == 1 # one migration for the chart, not one per workload

# values-e2e.yaml: the trip compose.e2e.yaml gives the courier, 5 s of preparing and 25 s on the road.
first($e2e[0][] | select(.kind == "ConfigMap" and .metadata.name == "delivery-courier-config")) | .data | .Delivery__Courier__PrepareTime == "00:00:05" and .Delivery__Courier__TravelTime == "00:00:25" # with the e2e values the courier prepares for 5 s and travels for 25 s
(first($e2e[0][] | select(.kind == "ScaledObject" and .metadata.name == "delivery")) | .spec.minReplicaCount) == 2 # the e2e values keep at least two API pods: the backplane is part of what the browser test proves
($e2e[0] | map(select(.kind != "ConfigMap" and .kind != "Deployment"))) == (. | map(select(.kind != "ConfigMap" and .kind != "Deployment"))) # the e2e values change settings only: every other object is the same

# Every object.
all(.[]; .metadata.labels | .["app.kubernetes.io/name"] != null and .["app.kubernetes.io/instance"] == "delivery" and .["app.kubernetes.io/part-of"] == "newstore" and .["app.kubernetes.io/component"] != null) # every object has the four labels
