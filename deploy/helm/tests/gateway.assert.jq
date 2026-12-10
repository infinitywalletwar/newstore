# Assertions on the gateway's rendered chart (check-charts.sh runs each line with jq -e against its render).
# The YARP BFF behind the Gateway (ADR 0015, ADR 0032): its routes, its limits at the edge, and the fence that makes
# trusting the pod network safe (ADR 0024's Phase 5 note; Review Focus 1).

# The Deployment.
first(.[] | select(.kind == "Deployment" and .metadata.name == "gateway")) | .spec.replicas == 2 # a Deployment gateway with 2 replicas
first(.[] | select(.kind == "Deployment" and .metadata.name == "gateway")) | .spec.template.spec.containers[0].resources | .requests.memory == "256Mi" and .limits.memory == "256Mi" and (.requests | has("cpu")) and (.limits | has("cpu") | not) # 256 / 256 MiB, a CPU request and no CPU limit
first(.[] | select(.kind == "Deployment" and .metadata.name == "gateway")) | .spec.template.spec.containers[0].image == "localhost:5001/newstore/gateway:check" # the image is gateway from the local registry
first(.[] | select(.kind == "Deployment" and .metadata.name == "gateway")) | .spec.template.metadata.labels | .["newstore/redis-client"] == "true" and (has("newstore/postgres-client") | not) and (has("newstore/kafka-client") | not) # the pod is a Redis client, and no client of Postgres or Kafka
first(.[] | select(.kind == "Deployment" and .metadata.name == "gateway")) | .spec.template.spec.containers[0].env | (map(select(.valueFrom.secretKeyRef)) | map({(.name): .valueFrom.secretKeyRef}) | add) == {Oidc__ClientSecret: {name: "gateway-client", key: "client-secret"}, ConnectionStrings__Redis: {name: "redis-connection", key: "connection-string"}} # the client secret and the Redis connection come from gateway-client and redis-connection
first(.[] | select(.kind == "Deployment" and .metadata.name == "gateway")) | .spec.template.spec.containers[0].env | all(.[]; .name != "ASPNETCORE_FORWARDEDHEADERS_ENABLED") # ASPNETCORE_FORWARDEDHEADERS_ENABLED is never set

# Whom it believes: the pod network, and only because the policy below fences it.
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "gateway-config")) | .data | [to_entries[] | select(.key | startswith("Gateway__TrustedNetworks__"))] == [{key: "Gateway__TrustedNetworks__0", value: "10.244.0.0/16"}] # TrustedNetworks is the pod network, and only it
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "gateway-config")) | .data | [keys[] | select(startswith("Gateway__TrustedProxies") or startswith("ASPNETCORE_FORWARDEDHEADERS"))] == [] # no single trusted proxy address, and no forwarded-headers switch
first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "gateway")) | .spec.podSelector.matchLabels["app.kubernetes.io/name"] == "gateway" and .spec.policyTypes == ["Ingress"] # a NetworkPolicy for the gateway's pods
first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "gateway")) | .spec.ingress == [{ports: [{port: 8080, protocol: "TCP"}], from: [{namespaceSelector: {matchLabels: {"kubernetes.io/metadata.name": "envoy-gateway-system"}}, podSelector: {matchLabels: {"app.kubernetes.io/name": "envoy", "app.kubernetes.io/component": "proxy", "gateway.envoyproxy.io/owning-gateway-name": "newstore", "gateway.envoyproxy.io/owning-gateway-namespace": "edge"}}}]}] # the NetworkPolicy admits the proxy pods and nothing else

# Compose's settings, with the cluster's addresses.
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "gateway-config")) | .data | .Oidc__Authority == "http://localhost:8180/realms/newstore" and .Oidc__MetadataAddress == "http://keycloak.identity:8080/realms/newstore/.well-known/openid-configuration" and .Oidc__ClientId == "gateway" and .Auth__Issuer == "http://localhost:8180/realms/newstore" # sign-in: the public issuer for the browser, Keycloak's cluster address for discovery
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "gateway-config")) | .data | .Services__Catalog == "http://catalog:8080" and .Services__Inventory == "http://inventory:8080" and .Services__Orders == "http://orders:8080" and .Services__Media == "http://media:8080" # the services' cluster addresses
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "gateway-config")) | .data | [to_entries[] | select(.key | startswith("Services__Delivery"))] == [{key: "Services__Delivery__0", value: "http://delivery:8080"}] # one address for Delivery: its Service balances the pods
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "gateway-config")) | .data.Gateway__DestinationHealthChecks__Enabled == "false" # the health checks of Delivery's addresses are off: readiness takes a pod out of the Service
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "gateway-config")) | .data.Gateway__PublicOrigins__0 == "https://localhost:8443" # the front door is a public origin

# The routes: the BFF's paths, and the hub on a route of its own.
first(.[] | select(.kind == "HTTPRoute" and .metadata.name == "gateway-api")) | .spec.parentRefs == [{group: "gateway.networking.k8s.io", kind: "Gateway", name: "newstore", namespace: "edge", sectionName: "https"}] and .spec.rules == [{matches: [{path: {type: "PathPrefix", value: "/api"}}, {path: {type: "PathPrefix", value: "/auth"}}, {path: {type: "PathPrefix", value: "/signin-oidc"}}, {path: {type: "PathPrefix", value: "/signout-callback-oidc"}}], backendRefs: [{name: "gateway", port: 8080}]}] # the route gateway-api sends /api, /auth and the two sign-in callbacks to the gateway
first(.[] | select(.kind == "HTTPRoute" and .metadata.name == "gateway-hubs")) | .spec.rules == [{matches: [{path: {type: "PathPrefix", value: "/api/hubs"}}], backendRefs: [{name: "gateway", port: 8080}]}] # the route gateway-hubs sends /api/hubs to the gateway

# The limits at the edge: Nginx's 1 MiB and its 413 and 503 problems, now Envoy's.
first(.[] | select(.kind == "BackendTrafficPolicy" and .metadata.name == "gateway-api")) | .spec.targetRefs == [{group: "gateway.networking.k8s.io", kind: "HTTPRoute", name: "gateway-api"}] and .spec.requestBuffer == {limit: "1Mi"} # gateway-api buffers at most 1 MiB of a request body
first(.[] | select(.kind == "BackendTrafficPolicy" and .metadata.name == "gateway-api")) | .spec.responseOverride[] | select(.match.statusCodes == [{type: "Value", value: 413}]) | .source == "Local" and .response.contentType == "application/problem+json" and (.response.body.inline | fromjson) == {type: "urn:newstore:problem:too-large", title: "The request is too large.", status: 413} # Envoy's own 413 is the too-large problem
first(.[] | select(.kind == "BackendTrafficPolicy" and .metadata.name == "gateway-api")) | .spec.responseOverride[] | select(.match.statusCodes == [{type: "Value", value: 503}]) | .source == "Local" and .response.contentType == "application/problem+json" and (.response.body.inline | fromjson) == {type: "urn:newstore:problem:unavailable", title: "The service is not available. Try again in a moment.", status: 503} and .response.header.set == [{name: "Retry-After", value: "5"}] # Envoy's own 503 is the unavailable problem with Retry-After
first(.[] | select(.kind == "BackendTrafficPolicy" and .metadata.name == "gateway-hubs")) | .spec.targetRefs == [{group: "gateway.networking.k8s.io", kind: "HTTPRoute", name: "gateway-hubs"}] and (.spec | has("requestBuffer") | not) and ([.spec.responseOverride[].match.statusCodes[].value] == [503]) # gateway-hubs has no request buffer (a buffered route refuses upgrades) and the 503 override only
(first(.[] | select(.kind == "BackendTrafficPolicy" and .metadata.name == "gateway-api")) | .spec.responseOverride[] | select(.match.statusCodes[0].value == 503)) as $api | first(.[] | select(.kind == "BackendTrafficPolicy" and .metadata.name == "gateway-hubs")) | .spec.responseOverride == [$api] # the hub's 503 is the same as the API's

# No database, so no migration; two copies, so a budget.
[.[] | select(.kind == "Job")] == [] # no migration Job
first(.[] | select(.kind == "PodDisruptionBudget" and .metadata.name == "gateway")) | .spec.maxUnavailable == 1 # a PodDisruptionBudget with maxUnavailable 1

# Every object.
all(.[]; .metadata.labels | .["app.kubernetes.io/name"] != null and .["app.kubernetes.io/instance"] == "gateway" and .["app.kubernetes.io/part-of"] == "newstore" and .["app.kubernetes.io/component"] != null) # every object has the four labels
