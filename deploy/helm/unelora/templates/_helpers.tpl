{{- define "unelora.name" -}}{{ .Release.Name }}-unelora{{- end -}}
{{- define "unelora.labels" -}}
app.kubernetes.io/name: unelora
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}
{{- define "unelora.publicUrl" -}}
{{- if .Values.publicUrl -}}{{ .Values.publicUrl }}{{- else if and .Values.ingress.enabled .Values.ingress.host -}}https://{{ .Values.ingress.host }}{{- else -}}http://localhost:8080{{- end -}}
{{- end -}}
