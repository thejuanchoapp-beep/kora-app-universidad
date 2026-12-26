(function () {
  "use strict";
  const M = "kora_last_cloud_backup";
  const unwrap = (d) => !d || typeof d !== "object" ? null : (d.data ?? d.backup ?? d.payload ?? d);
  async function saveCloudBackup(snapshot, opts = {}) {
    const c = window.KoraAuthClient;
    if (!c?.getToken()) throw new Error("Inicia sesión para guardar en la nube.");
    const updatedAt = new Date().toISOString();
    const r = await c.request("/api/kv/backup", {
      method: "POST",
      body: { data: snapshot, deviceId: opts.deviceId || "web", updatedAt }
    });
    localStorage.setItem(M, updatedAt);
    return { ok: true, updatedAt, raw: r };
  }
  async function loadCloudBackup() {
    const c = window.KoraAuthClient;
    if (!c?.getToken()) throw new Error("Inicia sesión para restaurar desde la nube.");
    return unwrap(await c.request("/api/kv/backup", { method: "GET" }));
  }
  const api = { saveCloudBackup, loadCloudBackup, postCloudBackup: saveCloudBackup, unwrapCloudBackupEnvelope: unwrap, getLastBackupAt: () => localStorage.getItem(M) || "" };
  window.KoraCloudSync = api;
  Object.assign(globalThis, api);
})();
