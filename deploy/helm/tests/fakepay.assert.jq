# Assertions on FakePay's rendered chart (check-charts.sh runs each line with jq -e against render.sh's output).
# A line is one jq expression that must be true, " # ", and the message. $load is the chart with values-load.yaml on top.

# Where it runs and how many copies: one, because its sessions are in memory.
first(.[] | select(.kind == "Deployment" and .metadata.name == "fakepay")) | .metadata.namespace == "stubs" and .spec.replicas == 1 # a Deployment fakepay in stubs with 1 replica
[.[] | select(.kind == "PodDisruptionBudget" or .kind == "HorizontalPodAutoscaler")] | length == 0 # no disruption budget and no autoscaler for a single copy
first(.[] | select(.kind == "Deployment" and .metadata.name == "fakepay")) | .spec.template.spec.containers[0].resources | .requests.memory == "96Mi" and .limits.memory == "96Mi" and (.requests | has("cpu")) and (.limits | has("cpu") | not) # 96Mi requested and limited, a CPU request, no CPU limit
first(.[] | select(.kind == "Deployment" and .metadata.name == "fakepay")) | .spec.template.spec.containers[0].image == "localhost:5001/newstore/fakepay:check" # the image comes from the local registry with the given tag
[.[] | select(.kind == "Job")] | length == 0 # no migration Job: FakePay has no database

# The Service on a fixed node port, so a browser reaches it at localhost:8105 (Contracts, ports).
first(.[] | select(.kind == "Service" and .metadata.name == "fakepay")) | .metadata.namespace == "stubs" and .spec.type == "NodePort" and .spec.ports == [{name: "http", port: 8080, targetPort: "http", nodePort: 30105}] # a NodePort Service fakepay on 8080 with node port 30105

# Its settings are Compose's, with the cluster's addresses; the key and the webhook secret come from fakepay-keys.
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "fakepay-config")) | .data == {FakePay__WebhookUrl: "http://payments.newstore:8080/webhooks/fakepay", FakePay__PublicBaseUrl: "http://localhost:8105"} # the webhook goes to payments.newstore and the checkout address is localhost:8105, and nothing else is set
first(.[] | select(.kind == "Deployment" and .metadata.name == "fakepay")) | .spec.template.spec.containers[0].env | (map(select(.valueFrom.secretKeyRef)) | map({(.name): .valueFrom.secretKeyRef}) | add) == {FakePay__ApiKey: {name: "fakepay-keys", key: "api-key"}, FakePay__WebhookSecret: {name: "fakepay-keys", key: "webhook-secret"}} # the API key and the webhook secret come from fakepay-keys

# Who may connect: payments from newstore, and a browser through the node port (anyone), on 8080 only.
first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "fakepay")) | .metadata.namespace == "stubs" and .spec.policyTypes == ["Ingress"] and .spec.ingress == [{ports: [{port: 8080, protocol: "TCP"}]}] # the policy admits any sender on 8080 and nothing else (a node port's visitors have no stable address)

# The test endpoints (they pay without the page) are off, except under the load test's values.
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "fakepay-config")) | .data | has("FakePay__EnableTestEndpoints") | not # the test endpoints are not enabled by default
first($load[0][] | select(.kind == "ConfigMap" and .metadata.name == "fakepay-config")) | .data.FakePay__EnableTestEndpoints == "true" # values-load.yaml enables the test endpoints

# Every object.
length > 0 and all(.[]; .metadata.namespace == "stubs") # every object is in stubs
all(.[]; .metadata.labels | .["app.kubernetes.io/name"] != null and .["app.kubernetes.io/instance"] == "fakepay" and .["app.kubernetes.io/part-of"] == "newstore" and .["app.kubernetes.io/component"] != null) # every object has the four labels
