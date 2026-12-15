{{/*
The pod a workload runs, and its migration Job runs too, so both get the same image, settings, Secrets, resources and
security. Besides root, name and w, the dict has:
  serviceAccount, configMap, containerName, args
  serving   true for the workload (port, probes, preStop, grace period, spread); false for the Job (restartPolicy Never)
  image, resources   optional: the Job's own (migration.image, migration.resources); the workload's when absent
The workload's emptyDirs (a writable place besides /tmp, with a size limit) are mounted in both.
*/}}
{{- define "newstore-service.podSpec" -}}
{{- $root := .root -}}
{{- $w := .w -}}
{{- $shutdown := $w.shutdown | default dict -}}
{{- $probes := $w.probes | default dict -}}
serviceAccountName: {{ .serviceAccount }}
automountServiceAccountToken: false
# dotnet must not be PID 1: on arm64 a .NET 10 process that is PID 1 spins instead of exiting after a crash
# (AGENTS.md, "Local stack"). With one process namespace for the pod, the pod's pause process is PID 1, as tini is in
# Compose (init: true).
shareProcessNamespace: true
{{- if .serving }}
# preStop (5 s) plus the host's ShutdownTimeout (30 s) stays under the grace period.
terminationGracePeriodSeconds: {{ $shutdown.graceSeconds | default 45 }}
# Two copies or more: a required spread, so a drain of one worker always leaves a copy on the other (ADR 0034).
# Honor leaves out the nodes the pod does not tolerate (the control plane's taint, a cordoned node's), which would
# otherwise count as empty domains and refuse every pod. pod-template-hash counts only the pod's own ReplicaSet, so a
# rollout's new pods spread whatever the old ones do. One copy: a soft spread, which never keeps it Pending.
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: kubernetes.io/hostname
    {{- if ge (int (include "newstore-service.leastCopies" .)) 2 }}
    whenUnsatisfiable: DoNotSchedule
    nodeTaintsPolicy: Honor
    matchLabelKeys: [pod-template-hash]
    {{- else }}
    whenUnsatisfiable: ScheduleAnyway
    {{- end }}
    labelSelector:
      matchLabels:
        {{- include "newstore-service.selectorLabels" . | nindent 8 }}
{{- else }}
restartPolicy: Never
{{- end }}
containers:
  - name: {{ .containerName }}
    image: {{ printf "%s/%s:%s" $root.Values.image.registry (.image | default $w.image) (required "image.tag is empty: up.sh sets it to the images' tag with --set image.tag=<tag>." $root.Values.image.tag) }}
    imagePullPolicy: {{ $root.Values.image.pullPolicy }}
    {{- with .args }}
    args:
      {{- toYaml . | nindent 6 }}
    {{- end }}
    {{- if .serving }}
    ports:
      - name: http
        containerPort: 8080
        protocol: TCP
    startupProbe:
      {{- include "newstore-service.probe" (dict "defaults" (dict "path" "/health/live" "periodSeconds" 2 "failureThreshold" 30) "override" $probes.startup) | nindent 6 }}
    livenessProbe:
      {{- include "newstore-service.probe" (dict "defaults" (dict "path" "/health/live" "periodSeconds" 10 "failureThreshold" 3) "override" $probes.liveness) | nindent 6 }}
    readinessProbe:
      {{- include "newstore-service.probe" (dict "defaults" (dict "path" "/health/ready" "periodSeconds" 5 "timeoutSeconds" 4 "failureThreshold" 2) "override" $probes.readiness) | nindent 6 }}
    {{- $preStop := ternary $shutdown.preStopSeconds 5 (hasKey $shutdown "preStopSeconds") }}
    {{- if gt (int $preStop) 0 }}
    lifecycle:
      # Endpoints take a moment to drop a terminating pod; it keeps serving until they have.
      preStop:
        sleep:
          seconds: {{ $preStop }}
    {{- end }}
    {{- end }}
    env:
      - name: DOTNET_PROCESSOR_COUNT
        value: "2"
      - name: OTEL_SERVICE_NAME
        value: {{ .name }}
      - name: OTEL_EXPORTER_OTLP_ENDPOINT
        value: {{ $root.Values.env.otlpEndpoint }}
      {{- range $w.secrets }}
      - name: {{ .env }}
        valueFrom:
          secretKeyRef:
            name: {{ .secret }}
            key: {{ .key }}
      {{- end }}
    envFrom:
      - configMapRef:
          name: {{ .configMap }}
    resources:
      {{- toYaml (.resources | default $w.resources) | nindent 6 }}
    securityContext:
      runAsNonRoot: true
      allowPrivilegeEscalation: false
      readOnlyRootFilesystem: true
      capabilities:
        drop: [ALL]
      seccompProfile:
        type: RuntimeDefault
    volumeMounts:
      - name: tmp
        mountPath: /tmp
      {{- range $w.emptyDirs }}
      - name: {{ .name }}
        mountPath: {{ .mountPath }}
      {{- end }}
volumes:
  # The root filesystem is read-only; temporary files go here.
  - name: tmp
    emptyDir: {}
  {{- range $w.emptyDirs }}
  - name: {{ .name }}
    emptyDir:
      sizeLimit: {{ .sizeLimit }}
  {{- end }}
{{- end }}

{{/* One probe: the defaults of Global Constraints, with any number or path the workload overrides. */}}
{{- define "newstore-service.probe" -}}
{{- $p := mergeOverwrite (deepCopy .defaults) (.override | default dict) -}}
httpGet:
  path: {{ $p.path }}
  port: http
periodSeconds: {{ $p.periodSeconds }}
failureThreshold: {{ $p.failureThreshold }}
{{- with $p.timeoutSeconds }}
timeoutSeconds: {{ . }}
{{- end }}
{{- end }}

{{/* Labels newstore/<client>-client: "true" for each client the workload uses; data's network policies admit them. */}}
{{- define "newstore-service.clientLabels" -}}
{{- range $client, $on := .w.clients }}
{{- if $on }}
newstore/{{ $client }}-client: "true"
{{- end }}
{{- end }}
{{- end }}
