export const KORA_AUTH_URL = "https://kora-auth-admi.thejuanchoapp.workers.dev";
export const KORA_TOKEN_KEY = "kora_kv_token";
const DEVICE_KEY = "kora_device_id";

export async function loginConUsuario(username, password) {
  const res = await fetch(`${KORA_AUTH_URL}/api/kv/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.error || "Error al iniciar sesión");
  }
  localStorage.setItem(KORA_TOKEN_KEY, data.token);
  return data;
}

export async function obtenerSesionKV() {
  const token = localStorage.getItem(KORA_TOKEN_KEY);
  if (!token) return null;

  const res = await fetch(`${KORA_AUTH_URL}/api/kv/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    localStorage.removeItem(KORA_TOKEN_KEY);
    return null;
  }
  return res.json();
}

export function cerrarSesionKV() {
  localStorage.removeItem(KORA_TOKEN_KEY);
}

// --- Compatibilidad con js/app.js ---

export async function login(username, password) {
  return loginConUsuario(username, password);
}

export async function getActiveSession() {
  return obtenerSesionKV();
}

export function clearSession() {
  cerrarSesionKV();
}

export function getDeviceId() {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = (crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

export function isDevBypass() {
  return false;
}

export function sanitizeServerText(text) {
  return String(text || "").trim();
}
