{{/* The objects of one workload. Each takes the dict described in _helpers.tpl. */}}

{{- define "newstore-service.serviceAccount" -}}
apiVersion: v1
kind: ServiceAccount
metadata:
  name: {{ .name }}
  labels:
    {{- include "newstore-service.labels" . | nindent 4 }}
# No service of ours calls the Kubernetes API.
automountServiceAccountToken: false
{{- end }}

{{- define "newstore-service.configMap" -}}
apiVersion: v1
kind: ConfigMap
metadata:
  name: {{ .name }}-config
  labels:
    {{- include "newstore-service.labels" . | nindent 4 }}
data:
  {{- include "newstore-service.configData" . | indent 2 }}
{{- end }}

{{- define "newstore-service.deployment" -}}
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ .name }}
  labels:
    {{- include "newstore-service.labels" . | nindent 4 }}
spec:
  {{- if ne .w.autoscaling.mode "hpa" }}
  replicas: {{ .w.replicas }}
  {{- end }}
  selector:
    matchLabels:
      {{- include "newstore-service.selectorLabels" . | nindent 6 }}
  # A new pod is ready before an old one goes, one at a time.
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 0
      maxSurge: 1
  template:
    metadata:
      labels:
        {{- include "newstore-service.labels" . | nindent 8 }}
        {{- include "newstore-service.clientLabels" . | trim | nindent 8 }}
      annotations:
        # Environment variables are read once, at start; a changed checksum makes a new ReplicaSet, so a config
        # change rolls the pods.
        checksum/config: {{ include "newstore-service.configData" . | sha256sum }}
    spec:
      {{- include "newstore-service.podSpec" (merge (dict "serviceAccount" .name "configMap" (printf "%s-config" .name) "containerName" .name "args" .w.args "serving" true) .) | nindent 6 }}
{{- end }}

{{- define "newstore-service.service" -}}
apiVersion: v1
kind: Service
metadata:
  name: {{ .name }}
  labels:
    {{- include "newstore-service.labels" . | nindent 4 }}
spec:
  {{- if .w.nodePort }}
  type: NodePort
  {{- end }}
  selector:
    {{- include "newstore-service.selectorLabels" . | nindent 4 }}
  ports:
    - name: http
      port: 8080
      targetPort: http
      {{- with .w.nodePort }}
      nodePort: {{ . }}
      {{- end }}
{{- end }}

{{/* Only for two copies or more: with one, maxUnavailable 1 would let a drain take the only pod. */}}
{{- define "newstore-service.podDisruptionBudget" -}}
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: {{ .name }}
  labels:
    {{- include "newstore-service.labels" . | nindent 4 }}
spec:
  maxUnavailable: 1
  selector:
    matchLabels:
      {{- include "newstore-service.selectorLabels" . | nindent 6 }}
{{- end }}

{{- define "newstore-service.horizontalPodAutoscaler" -}}
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: {{ .name }}
  labels:
    {{- include "newstore-service.labels" . | nindent 4 }}
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: {{ .name }}
  minReplicas: {{ .w.autoscaling.min }}
  maxReplicas: {{ .w.autoscaling.max }}
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: {{ .w.autoscaling.cpuPercent }}
{{- end }}

{{/*
Who may open a connection to the workload's port. The namespace's default-deny policy refuses everyone else. A caller
is a workload of the same namespace (gateway) or <namespace>/<workload> elsewhere; anyone admits every sender (a node
port's visitors).
*/}}
{{- define "newstore-service.networkPolicy" -}}
{{- $callers := .w.callers | default dict -}}
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: {{ .name }}
  labels:
    {{- include "newstore-service.labels" . | nindent 4 }}
spec:
  podSelector:
    matchLabels:
      {{- include "newstore-service.selectorLabels" . | nindent 6 }}
  policyTypes: [Ingress]
  {{- if or $callers.anyone $callers.workloads }}
  ingress:
    - ports:
        - port: 8080
          protocol: TCP
      {{- if not $callers.anyone }}
      from:
        {{- range $callers.workloads }}
        {{- if contains "/" . }}
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: {{ index (splitList "/" .) 0 }}
          podSelector:
            matchLabels:
              app.kubernetes.io/name: {{ index (splitList "/" .) 1 }}
        {{- else }}
        - podSelector:
            matchLabels:
              app.kubernetes.io/name: {{ . }}
        {{- end }}
        {{- end }}
      {{- end }}
  {{- else }}
  ingress: []
  {{- end }}
{{- end }}
