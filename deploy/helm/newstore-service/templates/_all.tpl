{{/*
Everything a service's chart renders: templates/all.yaml in the service's chart is this one include.
For each workload: ServiceAccount, ConfigMap <name>-config, Deployment, Service (unless service: false),
PodDisruptionBudget (two copies or more), HorizontalPodAutoscaler (autoscaling.mode hpa) or KEDA ScaledObject
(autoscaling.mode keda), NetworkPolicy and an HTTPRoute per entry of routes.
Then the migration hook, when migration.enabled.
*/}}
{{- define "newstore-service.all" -}}
{{- include "newstore-service.validate" . }}
{{- range $name, $w := .Values.workloads }}
{{- $ctx := dict "root" $ "name" $name "w" $w "component" $w.component }}
---
{{ include "newstore-service.serviceAccount" $ctx }}
---
{{ include "newstore-service.configMap" $ctx }}
---
{{ include "newstore-service.deployment" $ctx }}
{{- if $w.service }}
---
{{ include "newstore-service.service" $ctx }}
{{- end }}
{{- if ge (int (include "newstore-service.leastCopies" $ctx)) 2 }}
---
{{ include "newstore-service.podDisruptionBudget" $ctx }}
{{- end }}
{{- if eq $w.autoscaling.mode "hpa" }}
---
{{ include "newstore-service.horizontalPodAutoscaler" $ctx }}
{{- else if eq $w.autoscaling.mode "keda" }}
---
{{ include "newstore-service.scaledObject" $ctx }}
{{- end }}
---
{{ include "newstore-service.networkPolicy" $ctx }}
{{- range $w.routes }}
---
{{ include "newstore-service.route" (merge (dict "route" .) $ctx) }}
{{- end }}
{{- end }}
{{- if (.Values.migration | default dict).enabled }}
---
{{ include "newstore-service.migration" . }}
{{- end }}
{{- end }}
