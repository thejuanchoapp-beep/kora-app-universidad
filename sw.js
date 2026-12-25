/* Cursia - Service Worker
 * HTML, manifest, JS y CSS: network-first para reflejar rápido los cambios en GitHub Pages.
 * Íconos y demás assets del shell: cache-first con fallback a red.
 */
// Punto de versión del shell: cambia CACHE_VERSION al actualizar el shell.
const CACHE_VERSION = 12;
const CACHE_NAME = `cursia-shell-v${CACHE_VERSION}`;
const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.json",
  "./icon-192.png",
  "./icon-512.png",
  "./assets/iutaaco-isotipo.png",
  "./js/app.js",
  "./js/auth.js",
  "./js/utils.js",
  "./js/storage.js",
  "./js/db.js",\r\n  "./js/cloud-backup.js"
];

const OFFLINE_INDEX = "./index.html";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.allSettled(PRECACHE_URLS.map((url) => cache.add(url))))
      .then((results) => {
        const failed = results.filter((result) => result.status === "rejected").length;
        if (failed) console.warn("No se precachearon " + failed + " archivo(s) del shell; se usarán bajo demanda.");
      })
      .catch((err) => console.warn("No se pudo precachear el shell:", err))
  );
});

// La actualización se aplica cuando el usuario pulsa "Actualizar" en la app.
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

function isNetworkFirst(url, request) {
  // Cualquier navegación va a red primero (con fallback al index cacheado).
  if (request && request.mode === "navigate") return true;
  const path = url.pathname.toLowerCase();
  return (
    path.endsWith("/") ||
    path.endsWith("/index.html") ||
    path.endsWith("/manifest.json") ||
    path.endsWith(".js") ||
    path.endsWith(".css")
  );
}

// Cachear nunca debe romper una respuesta de red ya obtenida (cuota, permisos, etc.).
function cacheResponse(request, response) {
  if (!response || !response.ok) return;
  try {
    const copy = response.clone();
    caches.open(CACHE_NAME)
      .then((cache) => cache.put(request, copy))
      .catch((err) => console.warn("No se pudo guardar en caché:", err));
  } catch (err) {
    console.warn("No se pudo preparar la respuesta para caché:", err);
  }
}

// Respuesta limpia cuando no hay red ni copia en caché (no rompe la app).
function offlineFallback(request) {
  if (request.mode === "navigate") {
    return new Response(
      "<!doctype html><meta charset=\"utf-8\"><title>Kora sin conexión</title>" +
      "<body style=\"font-family:system-ui;background:#0b0d11;color:#f2f4f8;padding:32px\">" +
      "<h1>Sin conexión</h1><p>Abre Kora una vez con internet para guardar la copia offline.</p></body>",
      { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
  }
  return new Response("", { status: 504, statusText: "Sin conexión" });
}

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    cacheResponse(request, response);
    return response;
  } catch (err) {
    const cached = await caches.match(request);
    if (cached) return cached;
    if (request.mode === "navigate") {
      const index = await caches.match(OFFLINE_INDEX);
      if (index) return index;
    }
    return offlineFallback(request);
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    cacheResponse(request, response);
    return response;
  } catch (err) {
    return offlineFallback(request);
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  // Nunca interceptar el servicio de acceso (POST ni ningún tráfico a workers.dev).
  if (url.hostname === "workers.dev" || url.hostname.endsWith(".workers.dev")) return;
  if (url.origin !== self.location.origin) return;

  event.respondWith(isNetworkFirst(url, request) ? networkFirst(request) : cacheFirst(request));
});
