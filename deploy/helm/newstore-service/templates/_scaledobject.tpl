{{/*
A KEDA ScaledObject for a workload with autoscaling.mode keda: a consumer, scaled by its consumer group's lag and by
CPU (ADR 0035). KEDA makes the HorizontalPodAutoscaler from it (keda-hpa-<name>), so the chart writes no HPA of its
own for this workload: two autoscalers on one Deployment would fight over its copies.

The kafka trigger asks for one copy per lagThreshold messages of lag, summed over the topic's partitions
(https://keda.sh/docs/2.21/scalers/apache-kafka/); the cpu trigger asks for copies as the HPA does for the other
services (https://keda.sh/docs/2.21/scalers/cpu/). The HPA takes the larger of the two answers. Trigger metadata is a
map of strings, so every value is quoted.
*/}}
{{- define "newstore-service.scaledObject" -}}
{{- $kafka := .w.autoscaling.kafka }}
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: {{ .name }}
  labels:
    {{- include "newstore-service.labels" . | nindent 4 }}
spec:
  scaleTargetRef:
    name: {{ .name }}
  minReplicaCount: {{ .w.autoscaling.min }}
  maxReplicaCount: {{ .w.autoscaling.max }}
  triggers:
    - type: kafka
      metadata:
        bootstrapServers: {{ .root.Values.env.kafkaBootstrapServers | quote }}
        consumerGroup: {{ $kafka.consumerGroup | quote }}
        topic: {{ $kafka.topic | quote }}
        lagThreshold: {{ $kafka.lagThreshold | toString | quote }}
    - type: cpu
      metricType: Utilization
      metadata:
        value: {{ .w.autoscaling.cpuPercent | toString | quote }}
{{- end }}
