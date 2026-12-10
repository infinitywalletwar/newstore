{{/*
One HTTPRoute per entry of a workload's routes: { name, paths }. Each path is a PathPrefix match, which the Gateway API
compares element by element (/api matches /api/videos, not /apis), and the longest prefix wins across every route of
the listener, so /api/hubs takes the hub away from /api. The route attaches to the https listener of the Gateway that
env.gateway names, and sends the request to the workload's Service. Only routes in a namespace the Gateway admits
(the label newstore/routes=allowed) are accepted.
*/}}
{{- define "newstore-service.route" -}}
{{- $root := .root -}}
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: {{ .route.name }}
  labels:
    {{- include "newstore-service.labels" . | nindent 4 }}
spec:
  parentRefs:
    - group: gateway.networking.k8s.io
      kind: Gateway
      name: {{ $root.Values.env.gateway.name }}
      namespace: {{ $root.Values.env.gateway.namespace }}
      sectionName: https
  rules:
    - matches:
        {{- range .route.paths }}
        - path:
            type: PathPrefix
            value: {{ . }}
        {{- end }}
      backendRefs:
        - name: {{ .name }}
          port: 8080
{{- end }}
