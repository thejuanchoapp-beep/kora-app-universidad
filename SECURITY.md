# Seguridad - Kora (App Universidad)

## Archivos que NUNCA deben subirse al repositorio
- \.env\ y \.env.*\
- \*.keystore\, \*.jks\, \*.pem\, \*.key\
- \google-services.json\, \local.properties\, \secrets.json\

## Reglas del proyecto
- No almacenar claves privadas ni tokens de servidor dentro de \js/\.
- Usar \	extContent\ o \escapeHtml()\ para renderizar datos ingresados por el usuario.
- Mantener el Service Worker (\sw.js\) limitado al mismo origen (\self.location.origin\).