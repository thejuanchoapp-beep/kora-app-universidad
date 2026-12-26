self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const u = e.request.url || "";
  if (e.request.method !== "GET" || u.includes("127.0.0.1") || u.includes("localhost") || u.includes("workers.dev")) return;
});
