import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

export const SUPABASE_URL = 'https://eghlrevvvfekabhnphyr.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_C8tFiT5PFEiOpQeOEx4pqA_HdQ78ToC';
export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
// Cursia - Capa de acceso (usuario + contraseña/código).
// No contiene usuarios, contraseñas ni claves: el endpoint lo configura el despliegue.
// Este módulo usa localStorage propio y no toca js/storage.js ni js/db.js.

const DEVICE_KEY = "cursia.auth.device.v1";
const SESSION_KEY = "cursia.auth.session.v1";
const DEVICE_ID_RE = /^[A-Za-z0-9._:-]{8,120}$/;
const SESSION_DAYS_DEV = 1;
const SESSION_DAYS_DEFAULT = 30;

function safeGet(key) {
  try { return localStorage.getItem(key); } catch (e) { return null; }
}
function safeSet(key, value) {
  try { localStorage.setItem(key, value); return true; } catch (e) { return false; }
}
function safeRemove(key) {
  try { localStorage.removeItem(key); return true; } catch (e) { return false; }
}

function randomFallback() {
  try {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  } catch (e) {
    return "dev_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
  }
}

// ID único por dispositivo, persistido localmente.
export function getDeviceId() {
  const existing = safeGet(DEVICE_KEY);
  if (existing && DEVICE_ID_RE.test(existing)) return existing;
  let id = "";
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") id = crypto.randomUUID();
  } catch (e) { /* fallback abajo */ }
  if (!id) id = randomFallback();
  id = id.slice(0, 120);
  safeSet(DEVICE_KEY, id);
  return id;
}

// Texto seguro para insertar en el DOM (siempre vía textContent).
export function sanitizeServerText(value, maxLength = 200) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

export function normalizeUsername(value) {
  return String(value || "").trim().toLowerCase().slice(0, 60);
}

export function normalizePassword(value) {
  return String(value || "").trim();
}

export function getAuthEndpoint() {
  const raw = typeof window !== "undefined" ? window.CURSIA_AUTH_ENDPOINT : "";
  if (typeof raw !== "string") return "";
  const value = raw.trim();
  return /^https?:\/\/[^\s]+$/i.test(value) ? value : "";
}

export function isDevBypass() {
  return typeof window !== "undefined" && window.CURSIA_AUTH_DEV_BYPASS === true;
}

function normalizeExpiry(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value; // segundos o milisegundos
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? "" : d.toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? "" : d.toISOString();
  }
  return "";
}

// Sesión guardada (siempre saneada: nunca se confía en localStorage).
export function readSession() {
  const raw = safeGet(SESSION_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const username = normalizeUsername(parsed.username);
    const deviceId = typeof parsed.deviceId === "string" ? parsed.deviceId : "";
    const token = typeof parsed.token === "string" ? parsed.token.slice(0, 512) : "";
    const expiresAt = normalizeExpiry(parsed.expiresAt);
    if (!username || !deviceId || !token || !expiresAt) return null;
    return { username, deviceId, token, expiresAt };
  } catch (e) {
    return null;
  }
}

export function isSessionValid(session) {
  if (!session) return false;
  if (session.deviceId !== getDeviceId()) return false;
  const ts = Date.parse(session.expiresAt);
  return Number.isFinite(ts) && ts > Date.now();
}

// Sesión válida en este dispositivo (desbloqueo offline, sin red).
export function getActiveSession() {
  const session = readSession();
  return isSessionValid(session) ? session : null;
}

export function saveSession(session) {
  return safeSet(SESSION_KEY, JSON.stringify(session));
}

// Solo limpia la sesión de acceso; nunca toca materias, notas ni ajustes.
export function clearSession() {
  return safeRemove(SESSION_KEY);
}

export async function login(username, password) {
  const user = normalizeUsername(username);
  const pass = normalizePassword(password);
  if (!user) throw new Error("Escribe tu usuario.");

  if (isDevBypass()) {
    // Modo de prueba aislado: sin red, solo si el despliegue lo activa explícitamente.
    const session = {
      username: user,
      deviceId: getDeviceId(),
      token: "dev-" + randomFallback(),
      expiresAt: new Date(Date.now() + SESSION_DAYS_DEV * 86400000).toISOString(),
    };
    if (!saveSession(session)) throw new Error("No se pudo guardar la sesión en este dispositivo.");
    return session;
  }

  if (!pass) throw new Error("Escribe tu contraseña o código.");
  const endpoint = getAuthEndpoint();
  if (!endpoint) throw new Error("Acceso no configurado en este dispositivo.");

  let response;
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 12000) : null;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: user, password: pass, deviceId: getDeviceId() }),
      signal: controller ? controller.signal : undefined,
    });
  } catch (e) {
    throw new Error(e && e.name === "AbortError"
      ? "La conexión tardó demasiado. Intenta de nuevo."
      : "Sin conexión para activar");
  } finally {
    if (timer) clearTimeout(timer);
  }

  let data = null;
  try { data = await response.json(); } catch (e) { data = null; }
  if (!response.ok || !data || data.valid !== true) {
    const serverError = data ? sanitizeServerText(data.error, 200) : "";
    throw new Error(serverError || "Usuario o contraseña incorrectos.");
  }
  // El Worker puede responder solo { valid: true, username }: se crea una sesión
  // local con token propio y vigencia por defecto para el desbloqueo offline.
  const token = (typeof data.token === "string" && data.token.trim())
    ? data.token.trim().slice(0, 512)
    : "local-" + randomFallback();
  const expiresAt = normalizeExpiry(data.expiresAt)
    || new Date(Date.now() + SESSION_DAYS_DEFAULT * 86400000).toISOString();

  const session = { username: normalizeUsername(data.username) || user, deviceId: getDeviceId(), token, expiresAt };
  if (!saveSession(session)) throw new Error("No se pudo guardar la sesión en este dispositivo.");
  return session;
}



export async function registrarEstudiante({ email, password, nombre = '', matricula = '' }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const { data, error } = await supabase.auth.signUp({
    email: cleanEmail,
    password,
    options: {
      data: { nombre: String(nombre || '').trim(), matricula: String(matricula || '').trim() }
    }
  });

  if (error) return { ok: false, error: error.message };

  const sessionObj = data.session
    ? {
        username: cleanEmail,
        deviceId: typeof getDeviceId === 'function' ? getDeviceId() : '',
        token: data.session.access_token,
        expiresAt: data.session.expires_at ? data.session.expires_at * 1000 : Date.now() + 3600 * 1000
      }
    : null;

  if (sessionObj && typeof saveSession === 'function') {
    saveSession(sessionObj);
  }

  return { ok: true, user: data.user, session: sessionObj };
}

export async function cerrarSesionSupabase() {
  const { error } = await supabase.auth.signOut();
  if (typeof clearSession === 'function') clearSession();
  return { ok: !error, error: error?.message || null };
}
