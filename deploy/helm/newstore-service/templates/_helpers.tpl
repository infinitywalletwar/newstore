{{/*
Shared pieces. The per-workload templates take a dict:
  root      the chart's top-level context ($), for .Values and .Release
  name      the workload's name (a key of .Values.workloads)
  w         the workload's values
  component its app.kubernetes.io/component: the workload's, or "migrate" for the migration hook
*/}}

{{/* The four labels every object carries. */}}
{{- define "newstore-service.labels" -}}
app.kubernetes.io/name: {{ .name }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/part-of: newstore
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{/*
What a Service, a disruption budget and a spread select. The component is part of it, so the migration Job's pods,
which carry the workload's name, never receive traffic or count as a copy.
*/}}
{{- define "newstore-service.selectorLabels" -}}
app.kubernetes.io/name: {{ .name }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{/* The fewest copies a workload runs: its replicas, or its autoscaler's minimum (an HPA's or a ScaledObject's). */}}
{{- define "newstore-service.leastCopies" -}}
{{- if eq .w.autoscaling.mode "none" }}{{ .w.replicas }}{{ else }}{{ .w.autoscaling.min }}{{ end -}}
{{- end }}

{{/* The ConfigMap's data: config values, each rendered with tpl so it may use {{ .Values.env.* }}. */}}
{{- define "newstore-service.configData" -}}
{{- range $key, $value := .w.config }}
{{ $key }}: {{ tpl (toString $value) $.root | quote }}
{{- end }}
{{- end }}

{{/* Refuses a values file the templates would turn into a wrong object, with a sentence that names the fix. */}}
{{- define "newstore-service.validate" -}}
{{- $root := . -}}
{{- range $name, $w := .Values.workloads }}
{{- if not $w.component }}
{{- fail (printf "workloads.%s has no component: it is the label app.kubernetes.io/component (api, worker, courier or web)." $name) }}
{{- end }}
{{- $scaling := $w.autoscaling | default dict }}
{{- if not (has $scaling.mode (list "none" "hpa" "keda")) }}
{{- fail (printf "workloads.%s.autoscaling.mode is %q: it must be none (a fixed number of copies), hpa (CPU) or keda (a ScaledObject on consumer lag)." $name (toString $scaling.mode)) }}
{{- end }}
{{- if gt (int $scaling.min) (int $scaling.max) }}
{{- fail (printf "workloads.%s.autoscaling.min (%d) is above its max (%d): lower min or raise max." $name (int $scaling.min) (int $scaling.max)) }}
{{- end }}
{{- $kafka := $scaling.kafka | default dict }}
{{- if and (eq $scaling.mode "keda") (not (and $kafka.consumerGroup $kafka.topic $kafka.lagThreshold $kafka.smallestTopic $kafka.smallestTopicPartitions)) }}
{{- fail (printf "workloads.%s.autoscaling.mode is keda, so autoscaling.kafka needs consumerGroup, topic, lagThreshold, smallestTopic and smallestTopicPartitions: the trigger reads the first three, and max is checked against the last two." $name) }}
{{- end }}
{{- /* A consumer group gives each partition to one member, so a copy past the smallest topic's partition count gets
none of that topic (.claude/rules/cluster.md; ADR 0035). */}}
{{- if and $kafka.smallestTopicPartitions (gt (int $scaling.max) (int $kafka.smallestTopicPartitions)) }}
{{- fail (printf "workloads.%s.autoscaling.max (%d) is above the %d partitions of %s, the smallest topic it consumes: with more than %d copies, one gets no partition of it. Lower max to %d, or add partitions to the topic first." $name (int $scaling.max) (int $kafka.smallestTopicPartitions) (toString $kafka.smallestTopic) (int $kafka.smallestTopicPartitions) (int $kafka.smallestTopicPartitions)) }}
{{- end }}
{{- range $index, $secret := $w.secrets }}
{{- if not $secret.env }}
{{- fail (printf "workloads.%s.secrets[%d] (Secret %s) has no env: name the environment variable that receives it." $name $index (toString $secret.secret)) }}
{{- end }}
{{- if not $secret.key }}
{{- fail (printf "workloads.%s.secrets[%d] (env %s) has no key: name the key of Secret %s to read." $name $index (toString $secret.env) (toString $secret.secret)) }}
{{- end }}
{{- end }}
{{- if and (not $w.service) (or $w.routes $w.nodePort) }}
{{- fail (printf "workloads.%s has service: false, so it can have neither routes nor a nodePort: both need its Service." $name) }}
{{- end }}
{{- range $index, $route := $w.routes }}
{{- if or (not $route.name) (not $route.paths) }}
{{- fail (printf "workloads.%s.routes[%d] needs a name and at least one path: { name: <HTTPRoute>, paths: [/prefix] }." $name $index) }}
{{- end }}
{{- end }}
{{- range $index, $dir := $w.emptyDirs }}
{{- if not (and $dir.name $dir.mountPath) }}
{{- fail (printf "workloads.%s.emptyDirs[%d] needs a name and a mountPath: { name: work, mountPath: /work, sizeLimit: 2Gi }." $name $index) }}
{{- end }}
{{- if eq (toString $dir.name) "tmp" }}
{{- fail (printf "workloads.%s.emptyDirs[%d] is named tmp: that is the volume at /tmp that the library always adds; pick another name." $name $index) }}
{{- end }}
{{- if not $dir.sizeLimit }}
{{- fail (printf "workloads.%s.emptyDirs[%d] (%s) has no sizeLimit: an emptyDir with no limit can fill the node's disk." $name $index (toString $dir.name)) }}
{{- end }}
{{- end }}
{{- $callers := $w.callers | default dict }}
{{- if and $w.routes (not $callers.envoy) }}
{{- fail (printf "workloads.%s has routes but callers.envoy is false: the network policy would refuse the Envoy proxies the routes send to." $name) }}
{{- end }}
{{- end }}
{{- with .Values.migration }}
{{- if and .enabled (not (hasKey $root.Values.workloads (toString .workload))) }}
{{- fail (printf "migration.workload %q is not one of workloads: the migration Job runs a workload's image with its settings." (toString .workload)) }}
{{- end }}
{{- end }}
{{- end }}
