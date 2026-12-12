{{/*
The migration hook (ADR 0005 on Kubernetes, ADR 0029): before an install or an upgrade replaces any pod, a Job runs
the workload's image with migration.args. If it fails, the release fails and the old pods keep serving.

A pre-install hook runs before the release's own objects exist, so the Job's ServiceAccount and ConfigMap are hooks
too, with a lower weight: Helm creates a phase's hooks in ascending weight. Their names differ from the workload's
(<workload>-migrate, <workload>-migrate-config), so they never collide with the objects the release keeps.
before-hook-creation deletes the previous hook only when the next one is made, so the last Job and its log stay
readable.

The Job runs the workload's image and resources unless migration.image or migration.resources says otherwise: Media's
seed encodes a video with FFmpeg, so its Job runs the worker's image with a limit above what a pod needs at rest.
*/}}
{{- define "newstore-service.migration" -}}
{{- $m := .Values.migration -}}
{{- $w := index .Values.workloads $m.workload -}}
{{- $ctx := dict "root" . "name" $m.workload "w" $w "component" "migrate" -}}
apiVersion: v1
kind: ServiceAccount
metadata:
  name: {{ $m.workload }}-migrate
  labels:
    {{- include "newstore-service.labels" $ctx | nindent 4 }}
  annotations:
    {{- include "newstore-service.hook" "-5" | nindent 4 }}
automountServiceAccountToken: false
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: {{ $m.workload }}-migrate-config
  labels:
    {{- include "newstore-service.labels" $ctx | nindent 4 }}
  annotations:
    {{- include "newstore-service.hook" "-5" | nindent 4 }}
data:
  {{- include "newstore-service.configData" $ctx | indent 2 }}
---
apiVersion: batch/v1
kind: Job
metadata:
  name: {{ $m.workload }}-migrate
  labels:
    {{- include "newstore-service.labels" $ctx | nindent 4 }}
  annotations:
    {{- include "newstore-service.hook" "0" | nindent 4 }}
spec:
  # Three tries in all, and never past the deadline: a wrong password fails in seconds, a hung one in five minutes.
  backoffLimit: 2
  activeDeadlineSeconds: 300
  template:
    metadata:
      labels:
        {{- include "newstore-service.labels" $ctx | nindent 8 }}
        {{- if $w.clients.postgres }}
        newstore/postgres-client: "true"
        {{- end }}
    spec:
      {{- include "newstore-service.podSpec" (merge (dict "serviceAccount" (printf "%s-migrate" $m.workload) "configMap" (printf "%s-migrate-config" $m.workload) "containerName" "migrate" "args" $m.args "serving" false "image" $m.image "resources" $m.resources) $ctx) | nindent 6 }}
{{- end }}

{{- define "newstore-service.hook" -}}
helm.sh/hook: pre-install,pre-upgrade
helm.sh/hook-weight: {{ . | quote }}
helm.sh/hook-delete-policy: before-hook-creation
{{- end }}
