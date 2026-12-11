{{/*
An image or a version that up.sh passes from deploy/kind/versions.env: refuses to render without it.
Usage: include "platform.pin" (list .Values.floci.image "floci.image")
*/}}
{{- define "platform.pin" -}}
{{- required (printf "%s is empty: up.sh sets it from deploy/kind/versions.env (deploy/kind/lib.sh, platform_pins)." (index . 1)) (index . 0) -}}
{{- end }}

{{/*
One ExternalSecret: the Secret <name> in <namespace>, built by External Secrets from keys of the store newstore.
  root       the chart's root context
  name, namespace
  type       the Secret's type (default Opaque)
  labels     labels for the Secret (optional)
  from       a list of { as, key, property }: the store's key and the JSON field, read into the template's .<as>
  data       the Secret's keys and their templates. A template is External Secrets' Go template, so a value is
             assembled here from fields of the store and never written into a values file.
*/}}
{{- define "platform.externalSecret" -}}
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: {{ .name }}
  namespace: {{ .namespace }}
spec:
  refreshInterval: {{ .root.Values.secretStore.refreshInterval }}
  secretStoreRef:
    kind: ClusterSecretStore
    name: newstore
  target:
    name: {{ .name }}
    template:
      engineVersion: v2
      type: {{ .type | default "Opaque" }}
      {{- with .labels }}
      metadata:
        labels:
          {{- toYaml . | nindent 10 }}
      {{- end }}
      data:
        {{- range $secretKey, $template := .data }}
        {{ $secretKey }}: {{ $template | quote }}
        {{- end }}
  data:
    {{- range .from }}
    - secretKey: {{ .as }}
      remoteRef:
        key: {{ .key }}
        property: {{ .property }}
    {{- end }}
{{- end }}
