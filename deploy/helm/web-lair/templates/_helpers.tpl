{{- define "web-lair.name" -}}
web-lair
{{- end -}}

{{- define "web-lair.image" -}}
{{- if .Values.image.digest -}}
{{ .Values.image.repository }}@{{ .Values.image.digest }}
{{- else if .Values.image.tag -}}
{{ .Values.image.repository }}:{{ .Values.image.tag }}
{{- else -}}
{{ fail "image.digest or image.tag is required" }}
{{- end -}}
{{- end -}}
