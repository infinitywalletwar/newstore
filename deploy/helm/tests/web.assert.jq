# Assertions on web's rendered chart (check-charts.sh runs each line with jq -e against render.sh's output).
# web is Nginx serving the app's files on plain HTTP behind the Gateway (ADR 0032); everything else at the edge is Envoy's.

# The Deployment: two fixed copies of the files-only image, 32 MiB each.
first(.[] | select(.kind == "Deployment" and .metadata.name == "web")) | .spec.replicas == 2 # a Deployment web with 2 replicas
first(.[] | select(.kind == "Deployment" and .metadata.name == "web")) | .spec.template.spec.containers[0] | .image == "localhost:5001/newstore/web-files:check" and .imagePullPolicy == "IfNotPresent" # the image is web-files from the local registry
first(.[] | select(.kind == "Deployment" and .metadata.name == "web")) | .spec.template.spec.containers[0].resources | .requests.memory == "32Mi" and .limits.memory == "32Mi" and (.requests | has("cpu")) and (.limits | has("cpu") | not) # 32 / 32 MiB, a CPU request and no CPU limit
first(.[] | select(.kind == "Deployment" and .metadata.name == "web")) | .metadata.labels["app.kubernetes.io/component"] == "web" # the component is web
first(.[] | select(.kind == "Deployment" and .metadata.name == "web")) | .spec.template.spec.containers[0] | [.startupProbe, .livenessProbe, .readinessProbe] | all(.[]; .httpGet.path == "/healthz" and .httpGet.port == "http") # the three probes ask /healthz
first(.[] | select(.kind == "Deployment" and .metadata.name == "web")) | .spec.template.spec.containers[0].ports == [{name: "http", containerPort: 8080, protocol: "TCP"}] # the container listens on 8080

# The pod passes the restricted pod security level of newstore.
first(.[] | select(.kind == "Deployment" and .metadata.name == "web")) | .spec.template.spec.containers[0].securityContext | .runAsNonRoot == true and .allowPrivilegeEscalation == false and .readOnlyRootFilesystem == true and .capabilities == {drop: ["ALL"]} and .seccompProfile == {type: "RuntimeDefault"} # the container is non-root, read-only, with no capabilities and the RuntimeDefault seccomp profile
first(.[] | select(.kind == "Deployment" and .metadata.name == "web")) | .spec.template.spec | (.containers[0].volumeMounts[] | select(.mountPath == "/tmp") | .name) as $tmp | any(.volumes[]; .name == $tmp and .emptyDir != null) # an emptyDir at /tmp for the pid and temp files
first(.[] | select(.kind == "Deployment" and .metadata.name == "web")) | .spec.template.metadata.labels | to_entries | map(select(.key | startswith("newstore/"))) == [] # the pod is no client of Postgres, Kafka or Redis

# The route: / goes to web through the Gateway's https listener.
first(.[] | select(.kind == "HTTPRoute" and .metadata.name == "web")) | .spec.parentRefs == [{group: "gateway.networking.k8s.io", kind: "Gateway", name: "newstore", namespace: "edge", sectionName: "https"}] # the HTTPRoute web attaches to the Gateway newstore's https listener
first(.[] | select(.kind == "HTTPRoute" and .metadata.name == "web")) | .spec.rules == [{matches: [{path: {type: "PathPrefix", value: "/"}}], backendRefs: [{name: "web", port: 8080}]}] # the route sends / to the Service web on 8080
[.[] | select(.kind == "HTTPRoute")] | length == 1 # web has one route

# Only the Envoy proxies may connect.
first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "web")) | .spec.ingress == [{ports: [{port: 8080, protocol: "TCP"}], from: [{namespaceSelector: {matchLabels: {"kubernetes.io/metadata.name": "envoy-gateway-system"}}, podSelector: {matchLabels: {"app.kubernetes.io/name": "envoy", "app.kubernetes.io/component": "proxy", "gateway.envoyproxy.io/owning-gateway-name": "newstore", "gateway.envoyproxy.io/owning-gateway-namespace": "edge"}}}]}] # the NetworkPolicy admits the Gateway's Envoy proxies and nothing else

# No database, so no migration.
[.[] | select(.kind == "Job")] == [] # no migration Job
first(.[] | select(.kind == "PodDisruptionBudget" and .metadata.name == "web")) | .spec.maxUnavailable == 1 # a PodDisruptionBudget with maxUnavailable 1

# Every object.
all(.[]; .metadata.labels | .["app.kubernetes.io/name"] != null and .["app.kubernetes.io/instance"] == "web" and .["app.kubernetes.io/part-of"] == "newstore" and .["app.kubernetes.io/component"] != null) # every object has the four labels
