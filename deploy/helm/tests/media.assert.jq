# Assertions on Media's rendered chart (check-charts.sh runs each line with jq -e against render.sh's output).
# Two workloads from one chart (ADR 0020): media serves the API, media-worker claims processing jobs and runs FFmpeg.
# $changed[0] is the chart rendered again with one more config value for the workload media.

# The API.
first(.[] | select(.kind == "Deployment" and .metadata.name == "media")) | .spec.replicas == 1 # a Deployment media with 1 replica
first(.[] | select(.kind == "Deployment" and .metadata.name == "media")) | .spec.template.spec.containers[0].resources | .requests.memory == "256Mi" and .limits.memory == "256Mi" and (.requests | has("cpu")) and (.limits | has("cpu") | not) # media: 256 / 256 MiB, a CPU request and no CPU limit
first(.[] | select(.kind == "Deployment" and .metadata.name == "media")) | .spec.template.spec.containers[0].image == "localhost:5001/newstore/media:check" # media runs the api image
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "media-config")) | .data | .Media__Role == "Api" and .Media__Storage__ServiceUrl == "http://floci.stubs:4566" and .Media__Storage__PublicServiceUrl == "http://localhost:4566" and .Messaging__BootstrapServers == "kafka-kafka-bootstrap.data:9092" and .Services__Catalog == "http://catalog:8080" and .Auth__ClientId == "media" and .Auth__Audience == "media" # media-config: the Api role, the storage's two addresses, Kafka, Catalog and its own client
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "media-config")) | .data | .Auth__TokenEndpoint == "http://keycloak.identity:8080/realms/newstore/protocol/openid-connect/token" and .Auth__Issuer == "http://localhost:8180/realms/newstore" # tokens are asked for at Keycloak's cluster address and carry the public issuer
first(.[] | select(.kind == "Deployment" and .metadata.name == "media")) | .spec.template.spec.containers[0].env | (map(select(.valueFrom.secretKeyRef)) | map({(.name): .valueFrom.secretKeyRef}) | add) == {ConnectionStrings__Media: {name: "media-db", key: "connection-string"}, Auth__ClientSecret: {name: "media-client", key: "client-secret"}, Media__Storage__AccessKey: {name: "media-s3", key: "access-key"}, Media__Storage__SecretKey: {name: "media-s3", key: "secret-key"}} # the secrets come from media-db, media-client and media-s3
first(.[] | select(.kind == "Deployment" and .metadata.name == "media")) | .spec.template.metadata.labels | .["newstore/postgres-client"] == "true" and .["newstore/kafka-client"] == "true" and (has("newstore/redis-client") | not) # the pod is a client of Postgres and Kafka, not of Redis
first(.[] | select(.kind == "Service" and .metadata.name == "media")) | .spec.ports == [{name: "http", port: 8080, targetPort: "http"}] # a Service media on port 8080
first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "media")) | [.spec.ingress[0].from[].podSelector.matchLabels["app.kubernetes.io/name"]] == ["gateway"] # the policy admits the gateway and nobody else
[.[] | select(.kind == "PodDisruptionBudget")] == [] # one copy of each workload, so no disruption budget
(first(.[] | select(.kind == "Deployment" and .metadata.name == "media")) | .spec.template.metadata.annotations["checksum/config"]) as $before | (first($changed[0][] | select(.kind == "Deployment" and .metadata.name == "media")) | .spec.template.metadata.annotations["checksum/config"]) as $after | $before != $after # the config checksum changes when a config value changes

# The worker: no Service, a CPU limit, and a place to write.
first(.[] | select(.kind == "Deployment" and .metadata.name == "media-worker")) | .spec.replicas == 1 # a Deployment media-worker with 1 replica
[.[] | select(.kind == "Service" and .metadata.name == "media-worker")] == [] # the worker has no Service
first(.[] | select(.kind == "Deployment" and .metadata.name == "media-worker")) | .spec.template.spec.containers[0].image == "localhost:5001/newstore/media-worker:check" # media-worker runs the worker image, the one with FFmpeg
first(.[] | select(.kind == "Deployment" and .metadata.name == "media-worker")) | .spec.template.spec.containers[0].resources == {requests: {cpu: "200m", memory: "512Mi"}, limits: {cpu: "4", memory: "1536Mi"}} # media-worker: 512 MiB requested, 1,536 MiB and 4 CPUs at most (Compose's 2 g and 4 cpus, less what the node can give)
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "media-worker-config")) | .data | .Media__Role == "Worker" and .Media__Processing__WorkDirectory == "/work" and .Media__Storage__ServiceUrl == "http://floci.stubs:4566" # media-worker-config: the Worker role and the work directory
first(.[] | select(.kind == "Deployment" and .metadata.name == "media-worker")) | .spec.template.spec.containers[0].env | (map(select(.valueFrom.secretKeyRef)) | map({(.name): .valueFrom.secretKeyRef}) | add) == {ConnectionStrings__Media: {name: "media-worker-db", key: "connection-string"}, Media__Storage__AccessKey: {name: "media-s3", key: "access-key"}, Media__Storage__SecretKey: {name: "media-s3", key: "secret-key"}} # the worker's secrets: media-worker-db and media-s3, and no client secret
first(.[] | select(.kind == "Deployment" and .metadata.name == "media-worker")) | .spec.template.spec | (.containers[0].volumeMounts[] | select(.mountPath == "/work") | .name) as $v | any(.volumes[]; .name == $v and .emptyDir.sizeLimit == "2Gi") # the work directory is an emptyDir with a size limit of 2 GiB
first(.[] | select(.kind == "Deployment" and .metadata.name == "media-worker")) | .spec.template.spec.containers[0].securityContext.readOnlyRootFilesystem == true # the root filesystem stays read-only
first(.[] | select(.kind == "Deployment" and .metadata.name == "media-worker")) | .spec.template.spec.volumes | map(select(.name == "tmp")) | length == 1 # the /tmp volume is still there
first(.[] | select(.kind == "NetworkPolicy" and .metadata.name == "media-worker")) | .spec.ingress == [] # nobody may connect to the worker: it takes no calls
first(.[] | select(.kind == "Deployment" and .metadata.name == "media-worker")) | .spec.template.metadata.labels | .["newstore/postgres-client"] == "true" and .["newstore/kafka-client"] == "true" # the worker is a client of Postgres and Kafka

# The migration hook runs the worker's image, because the seed encodes the sample with FFmpeg (ADR 0005, ADR 0020).
first(.[] | select(.kind == "Job" and .metadata.name == "media-worker-migrate")) | .spec.template.spec.containers[0] | .image == "localhost:5001/newstore/media-worker:check" and .args == ["migrate", "seed"] # the Job media-worker-migrate runs the worker's image with migrate seed
first(.[] | select(.kind == "Job" and .metadata.name == "media-worker-migrate")) | .spec.template.spec.containers[0].resources == {requests: {cpu: "100m", memory: "256Mi"}, limits: {memory: "1024Mi"}} # the Job has 256 MiB requested and 1,024 MiB at most, for the encode, and not the worker's 1,536
first(.[] | select(.kind == "Job" and .metadata.name == "media-worker-migrate")) | .spec.template.spec | (.containers[0].volumeMounts[] | select(.mountPath == "/work") | .name) as $v | any(.volumes[]; .name == $v and .emptyDir.sizeLimit == "2Gi") # the Job can write the work directory too
first(.[] | select(.kind == "ConfigMap" and .metadata.name == "media-worker-migrate-config")) | .data | .Media__Storage__CorsOrigins__0 == "https://localhost:8443" and .Media__Storage__CorsOrigins__1 == "https://localhost:4200" # the seed sets the bucket's CORS for the front door and the dev server
first(.[] | select(.kind == "Job" and .metadata.name == "media-worker-migrate")) | .spec.template.metadata.labels | .["app.kubernetes.io/name"] == "media-worker" and .["newstore/postgres-client"] == "true" # the Job's pod is named media-worker, so Floci's policy admits it, and is a Postgres client
[.[] | select(.kind == "Job")] | length == 1 # one migration for the chart, not one per workload

first(.[] | select(.kind == "Deployment" and .metadata.name == "media-worker")) | .spec.template.spec.containers[0] | has("lifecycle") | not # the worker has no preStop sleep: no Service sends it traffic
first(.[] | select(.kind == "Deployment" and .metadata.name == "media")) | .spec.template.spec.containers[0].lifecycle.preStop == {sleep: {seconds: 5}} # the API keeps its preStop sleep of 5 s

# Every object.
all(.[]; .metadata.labels | .["app.kubernetes.io/name"] != null and .["app.kubernetes.io/instance"] == "media" and .["app.kubernetes.io/part-of"] == "newstore" and .["app.kubernetes.io/component"] != null) # every object has the four labels
