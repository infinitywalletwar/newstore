# The telemetry add-ons (deploy/kind/up.sh, step observability), rendered together at their pins with their values
# files (deploy/helm/tests/check-charts.sh). One jq expression per line, then " # " and its message.
# A ConfigMap's YAML files are parsed under .parsed.<key>; $compose_* are deploy/compose/'s files.

# Prometheus and Grafana (kube-prometheus-stack)
[.[] | select(.kind == "Alertmanager" or (.metadata.name // "" | test("alertmanager")))] | length == 0 # no Alertmanager
[.[] | select(.metadata.name // "" | test("node-exporter"))] | length == 0 # no node-exporter
[.[] | select(.kind == "Job")] | length == 0 # no hook Job: nothing transient has to fit in the quota
[.[] | select(.kind == "Prometheus")] | length == 1 and (.[] | select(.kind == "Prometheus") | .spec.enableOTLPReceiver == true and .spec.retention == "7d") # Prometheus receives OTLP and keeps seven days
(.[] | select(.kind == "Prometheus") | .spec.tsdb.outOfOrderTimeWindow) == $compose_prometheus.storage.tsdb.out_of_order_time_window # Prometheus has Compose's out-of-order window
(.[] | select(.kind == "Prometheus") | .spec.resources | [.requests.memory, .limits.memory]) == ["320Mi", "512Mi"] # Prometheus asks 320 / 512 MiB
[.[] | select(.kind == "Deployment" and .metadata.name == "kube-prometheus-stack-operator") | .spec.template.spec.containers[].args[] | select(startswith("--config-reloader-memory-"))] | sort == ["--config-reloader-memory-limit=32Mi", "--config-reloader-memory-request=16Mi"] # the config reloader in Prometheus's pod asks 16 / 32 MiB
[.[] | select(.kind == "Deployment" and .metadata.name == "kube-prometheus-stack-operator") | .spec.template.spec.containers[0].resources | [.requests.memory, .limits.memory]] == [["64Mi", "128Mi"]] # the Prometheus operator asks 64 / 128 MiB
[.[] | select(.kind == "Deployment" and .metadata.name == "kube-prometheus-stack-kube-state-metrics") | .spec.template.spec.containers[0].resources | [.requests.memory, .limits.memory]] == [["32Mi", "64Mi"]] # kube-state-metrics asks 32 / 64 MiB
[.[] | select(.kind == "Deployment" and .metadata.name == "kube-prometheus-stack-grafana") | .spec.template.spec.containers | map(.name)] == [["grafana"]] # Grafana runs alone in its pod: no sidecar
[.[] | select(.kind == "Deployment" and .metadata.name == "kube-prometheus-stack-grafana") | .spec.template.spec.containers[0].resources | [.requests.memory, .limits.memory]] == [["256Mi", "384Mi"]] # Grafana asks 256 / 384 MiB
[.[] | select(.kind == "Deployment" and .metadata.name == "kube-prometheus-stack-grafana") | .spec.template.spec.containers[0].image | endswith(":" + $grafana_tag)] == [true] # Grafana's image has GRAFANA_IMAGE_TAG
[.[] | select(.kind == "ConfigMap" and .metadata.name == "kube-prometheus-stack-grafana") | .data["grafana.ini"] | test("\\[auth.anonymous\\]\nenabled = true\norg_role = Admin") and test("preinstall_disabled = true")] == [true] # Grafana needs no sign-in and installs no plugins
[.[] | select(.kind == "ConfigMap" and .metadata.name == "kube-prometheus-stack-grafana") | .parsed["datasources.yaml"].datasources[].uid] | sort == ["loki", "prometheus", "tempo"] # Grafana's data sources keep the ids prometheus, loki and tempo
[.[] | select(.kind == "ConfigMap" and .metadata.name == "kube-prometheus-stack-grafana") | .parsed["datasources.yaml"].datasources[] | {uid, type, jsonData}] | sort_by(.uid) == ($compose_datasources.datasources | map({uid, type, jsonData}) | sort_by(.uid)) # the data sources link to each other as Compose's do
[.[] | select(.kind == "Service" and .metadata.name == "kube-prometheus-stack-grafana") | .spec.ports[0].nodePort] == [30300] # Grafana has the node port of the Mac's 3000
[.[] | select(.kind == "Service" and .metadata.name == "kube-prometheus-stack-prometheus") | .spec.ports[] | select(.port == 9090) | .nodePort] == [30090] # Prometheus has the node port of the Mac's 9090

# Loki and Tempo
[.[] | select(.kind == "StatefulSet" and .metadata.name == "loki") | .spec.template.spec.containers[] | select(.name == "loki") | .resources | [.requests.memory, .limits.memory]] == [["192Mi", "384Mi"]] # Loki asks 192 / 384 MiB
[.[] | select(.kind == "StatefulSet" and .metadata.name == "loki") | .spec.template.spec.containers | map(.name)] == [["loki"]] # Loki runs alone in its pod: no rules sidecar
[.[] | select(.kind == "StatefulSet" and .metadata.name == "loki") | .spec.template.spec.containers[0].image | endswith(":" + $loki_tag)] == [true] # Loki's image has LOKI_IMAGE_TAG
[.[] | select(.kind == "StatefulSet" and .metadata.name == "tempo") | .spec.template.spec.containers[] | select(.name == "tempo") | .resources | [.requests.memory, .limits.memory]] == [["192Mi", "512Mi"]] # Tempo asks 192 / 512 MiB (384 until 2026-12-21, ADR 0035)
[.[] | select(.kind == "StatefulSet" and (.metadata.name == "loki" or .metadata.name == "tempo")) | select(.spec.template.spec.nodeSelector["newstore/stateful"] == "true" and (.spec.volumeClaimTemplates | length) == 1) | .metadata.name] | sort == ["loki", "tempo"] # Loki and Tempo each keep a volume on the stateful worker
[.[] | select(.kind == "ConfigMap" and .metadata.name == "loki") | .parsed["config.yaml"] | .limits_config.retention_period == "168h" and .compactor.retention_enabled == true and .auth_enabled == false] == [true] # Loki keeps seven days, as Compose's
[.[] | select(.kind == "ConfigMap" and .metadata.name == "tempo") | .parsed["tempo.yaml"] | .backend_worker.compaction.block_retention == "168h" and .usage_report.reporting_enabled == false] == [true] # Tempo keeps seven days, as Compose's
[.[] | select(.kind == "ConfigMap" and .metadata.name == "tempo") | .parsed["tempo.yaml"].overrides.defaults.ingestion] == [{rate_limit_bytes: 1000000, burst_size_bytes: 2000000, max_traces_per_user: 2000}] # Tempo refuses spans past 1 MB a second (2 MB burst) and 2,000 live traces, to bound what it holds in memory (ADR 0035)

# Every pod
all(.[] | select(.kind == "Deployment" or .kind == "StatefulSet" or .kind == "DaemonSet") | .spec.template.spec.containers[]; .resources.requests.memory != null and .resources.limits.memory != null) # every container names its memory request and limit

# The collector (a Deployment) and its agents (a DaemonSet)
[.[] | select(.kind == "Deployment" and .metadata.name == "collector") | .spec.template.metadata.labels["app.kubernetes.io/instance"]] == ["collector"] # the collector's release is collector, the label Kafka's listener admits
[.[] | select(.kind == "Service" and .metadata.name == "collector") | .spec.ports[] | select(.port == 4317) | .appProtocol] == ["grpc"] # collector.observability:4317, where every service and Envoy send OTLP, is the collector
(.[] | select(.kind == "ConfigMap" and .metadata.name == "collector") | .parsed.relay.service.pipelines) == $compose_collector.service.pipelines # the collector's pipelines are Compose's (deploy/compose/otel-collector/config.yaml)
(.[] | select(.kind == "ConfigMap" and .metadata.name == "collector") | .parsed.relay.receivers.kafka_metrics.brokers) == ["kafka-kafka-bootstrap.data:9092"] # the collector reads consumer lag from the cluster's Kafka
[.[] | select(.kind == "Deployment" and .metadata.name == "collector") | .spec.template.spec.containers[0] | (.image | endswith(":" + $collector_tag)) and .resources.requests.memory == "128Mi" and .resources.limits.memory == "256Mi"] == [true] # the collector runs OTEL_COLLECTOR_IMAGE_TAG and asks 128 / 256 MiB
[.[] | select(.kind == "DaemonSet" and .metadata.name == "collector-agent") | .spec.template.spec.containers[0] | (.image | endswith(":" + $collector_tag)) and .resources.requests.memory == "48Mi" and .resources.limits.memory == "96Mi"] == [true] # each agent runs OTEL_COLLECTOR_IMAGE_TAG and asks 48 / 96 MiB
[.[] | select(.kind == "DaemonSet" and .metadata.name == "collector-agent") | .spec.template.spec.tolerations[]? | select(.key == "node-role.kubernetes.io/control-plane" and .effect == "NoSchedule")] | length == 1 # an agent runs on the control plane node too
(.[] | select(.kind == "ConfigMap" and .metadata.name == "collector-agent") | .parsed.relay) | (.receivers.file_log.include == ["/var/log/pods/*/*/*.log"]) and (.receivers.file_log.exclude == ["/var/log/pods/newstore_*/*/*.log", "/var/log/pods/stubs_fakepay-*/*/*.log", "/var/log/pods/observability_collector-*/*/*.log"]) and .service.pipelines == {logs: {receivers: ["file_log"], processors: ["memory_limiter", "batch"], exporters: ["otlp_grpc/collector"]}} and .exporters["otlp_grpc/collector"].endpoint == "collector:4317" # the agents read every pod's log file but those of the pods that send logs over OTLP (newstore's, FakePay's) and the collectors' own, and send them to the collector
(.[] | select(.kind == "ConfigMap" and .metadata.name == "collector") | .parsed.relay.processors["transform/drop_query"]) == $compose_collector.processors["transform/drop_query"] and ($compose_collector.processors["transform/drop_query"].trace_statements[0].statements | length) == 2 # both collectors cut the query string off the front door's URL attributes before Tempo stores a span
