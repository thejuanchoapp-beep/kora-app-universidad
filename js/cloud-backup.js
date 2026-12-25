const KORA_WORKER_URL = "https://kora-auth-admi.thejuanchoapp.workers.dev";
const TOKEN_KEYS = ["kora_kv_token", "kora_token", "auth_token", "token"];

export function getKoraToken() {
  for (const key of TOKEN_KEYS) {
    const val = localStorage.getItem(key);
    if (val && val.trim()) return val.trim();
  }
  return "";
}

export function getKoraDeviceId() {
  const key = "kora_device_id";
  let id = localStorage.getItem(key);
  if (!id) {
    id = (crypto?.randomUUID ? crypto.randomUUID() : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    localStorage.setItem(key, id);
  }
  return id;
}

export async function guardarRespaldoNube(data) {
  const token = getKoraToken();
  if (!token) throw new Error("Sesión no iniciada (falta token)");

  const res = await fetch(`${KORA_WORKER_URL}/api/kv/backup`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${token}`
    },
    body: JSON.stringify({
      action: "save",
      deviceId: getKoraDeviceId(),
      data
    })
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.ok) {
    throw new Error(json.error || `Error ${res.status} al guardar respaldo`);
  }
  return json;
}

export async function restaurarRespaldoNube() {
  const token = getKoraToken();
  if (!token) throw new Error("Sesión no iniciada (falta token)");

  const res = await fetch(`${KORA_WORKER_URL}/api/kv/backup`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${token}`
    },
    body: JSON.stringify({
      action: "load",
      deviceId: getKoraDeviceId()
    })
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.ok) {
    throw new Error(json.error || `Error ${res.status} al restaurar respaldo`);
  }
  return json;
}

window.KoraCloudBackup = {
  getKoraToken,
  getKoraDeviceId,
  guardarRespaldoNube,
  restaurarRespaldoNube
};