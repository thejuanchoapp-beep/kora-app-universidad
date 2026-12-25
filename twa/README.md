# Empaquetar Cursia como APK (TWA)

Cursia se empaqueta como **Trusted Web Activity (TWA)**: el APK reutiliza la web
desplegada en HTTPS, así que no hay que duplicar la app en Android.

> **Recordatorio para la firma final:** antes de publicar, sube
> `https://TU-DOMINIO/.well-known/assetlinks.json` con el package ID y la huella
> SHA-256 del keystore definitivo (plantilla en `twa/assetlinks.json`). Sin ese
> archivo, el APK muestra la barra superior del navegador.

> Reemplaza `https://TU-DOMINIO/` por la URL HTTPS real donde se despliega Cursia
> (por ejemplo GitHub Pages, Netlify o Vercel). La app debe servirse por HTTPS:
> una TWA no funciona desde `file://` ni desde `http://`.

## 1. Verificación PWA previa

- `manifest.json` en la raíz con `name`, `short_name`, `start_url`, `display: "standalone"`,
  `theme_color` e iconos 192x192 y 512x512 accesibles.
- `sw.js` registrado (solo en http/https) y precacheando `index.html`, `styles.css`,
  `js/app.js`, `assets/iutaaco-isotipo.png`, `manifest.json` e iconos.
- El botón **Portal IUTAACO** usa `target="_blank" rel="noopener noreferrer"`; en la TWA
  se abre en el navegador externo, no dentro de la app.

## 2. Bubblewrap (recomendado)

Requisitos: Node 18+, JDK 17 y Android SDK (Bubblewrap puede descargarlos).

```bash
npm install -g @bubblewrap/cli
bubblewrap doctor                 # comprueba JDK / Android SDK
bubblewrap init --manifest https://TU-DOMINIO/manifest.json
```

`init` pregunta por:

- **Domain / host**: el dominio HTTPS donde está Cursia.
- **URL path**: la ruta del despliegue (por ejemplo `/` o `/cursia/`).
- **Application ID**: por ejemplo `com.cursia.app` (debe coincidir con `assetlinks.json`).
- **Display name / launcher name**: `Cursia`.
- **Signing key**: crea o reutiliza un keystore. **Guárdalo y no lo pierdas**: sin él no
  se pueden publicar actualizaciones en Play Store.

Después:

```bash
bubblewrap build
```

Genera `app-release-signed.apk` y `app-release-bundle.aab` (más `assetlinks.json`
y `twa-manifest.json` dentro del proyecto Android generado).

## 3. Alternativa: PWABuilder

1. Entra a <https://www.pwabuilder.com> y pega `https://TU-DOMINIO/`.
2. Revisa el puntaje PWA y elige **Android**.
3. Configura package ID (`com.cursia.app`), nombre y firma.
4. Descarga el paquete y sigue las instrucciones de firma y publicación.

## 4. Quitar la barra superior del navegador (Digital Asset Links)

La TWA muestra la barra de Chrome si no se verifica la relación app↔web. Se verifica
publicando un archivo **en la raíz del dominio**:

`https://TU-DOMINIO/.well-known/assetlinks.json`

Usa `assetlinks.json` de esta carpeta como plantilla y reemplaza:

- `package_name`: el mismo Application ID del APK (ej. `com.cursia.app`).
- `sha256_cert_fingerprints`: la huella SHA-256 del keystore con el que se firmó el APK.

Obtén la huella con:

```bash
keytool -list -v -keystore android.keystore -alias cursia
```

Copia la línea `SHA256:` como string en el array. Verifica en:

- <https://developers.google.com/digital-asset-links/tools/generator>
- `https://TU-DOMINIO/.well-known/assetlinks.json` (debe responder el JSON)

> Importante: el archivo va en la **raíz del dominio**, aunque Cursia esté desplegada
> en un subdirectorio como `https://TU-DOMINIO/cursia/`.

## 5. Checklist final

- [ ] Cursia desplegada por HTTPS y `manifest.json` accesible.
- [ ] `https://TU-DOMINIO/.well-known/assetlinks.json` responde con package ID y huella correctos.
- [ ] APK firmado con el mismo keystore que la huella publicada.
- [ ] Instalar el APK y comprobar que abre sin barra de navegador.
- [ ] Probar offline una vez (el service worker cachea el shell).
- [ ] Portal IUTAACO abre en pestaña externa.
