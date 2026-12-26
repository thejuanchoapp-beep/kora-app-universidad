export const KORA_AUTH_URL = "https://kora-auth.thejuanchoapp.workers.dev";
export const TOKEN_KEY = "kora_kv_token";
export const SESSION_KEY = "kora_auth_session";
export const DEVICE_KEY = "kora_device_id";

const LEGACY_TOKEN_KEYS = ["kora_token", "auth_token"];
const LEGACY_SESSION_KEYS = ["kora_session"];

export function normalizeSlug(value = "") {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function sanitizeServerText(value = "", maxLen = 240) {
  return String(value ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function safeParse(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export function getToken() {
  try {
    const direct = localStorage.getItem(TOKEN_KEY);
    if (direct) return direct;
    for (const k of LEGACY_TOKEN_KEYS) {
      const v = localStorage.getItem(k);
      if (v) return v;
    }
    const sess = safeParse(localStorage.getItem(SESSION_KEY));
    return sess?.token || "";
  } catch { return ""; }
}

export function setToken(token) {
  try {
    if (!token) return clearToken();
    localStorage.setItem(TOKEN_KEY, token);
    for (const k of LEGACY_TOKEN_KEYS) localStorage.setItem(k, token);
  } catch {}
}

export function clearToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    for (const k of LEGACY_TOKEN_KEYS) localStorage.removeItem(k);
  } catch {}
}

export function getDeviceId() {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = (crypto?.randomUUID ? crypto.randomUUID() : "dev_" + Math.random().toString(36).slice(2, 12));
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch { return "web"; }
}

export function isDevBypass() {
  try {
    const flag = localStorage.getItem("kora_dev_bypass") || localStorage.getItem("kora_bypass_auth") || "";
    if (flag === "1" || flag === "true") return true;
    const params = new URLSearchParams(window.location?.search || "");
    return params.get("devBypass") === "1" || params.get("bypass") === "1";
  } catch { return false; }
}

export function getSession() {
  try {
    const token = getToken();
    const parsed = safeParse(localStorage.getItem(SESSION_KEY))
      || LEGACY_SESSION_KEYS.map((k) => safeParse(localStorage.getItem(k))).find(Boolean)
      || null;
    if (!token && !parsed) return null;

    const userObj = parsed?.user && typeof parsed.user === "object" ? parsed.user : parsed;
    const username = sanitizeServerText(userObj?.username || parsed?.username || "", 80);
    const userSlug = sanitizeServerText(
      userObj?.userSlug || parsed?.userSlug || (username ? "u_" + normalizeSlug(username) : ""),
      100
    );

    return {
      token: token || parsed?.token || "",
      username,
      userSlug,
      deviceId: sanitizeServerText(parsed?.deviceId || getDeviceId(), 80),
      user: { ...(userObj || {}), username, userSlug }
    };
  } catch { return null; }
}

export function getActiveSession() {
  const s = getSession();
  if (!s) return null;
  const user = s.user || {};
  return {
    ...user,
    token: s.token || "",
    username: s.username || user.username || "",
    userSlug: s.userSlug || user.userSlug || "",
    deviceId: s.deviceId || "web"
  };
}

export function setSession(sessionData = {}) {
  try {
    const token = sessionData.token || sessionData.accessToken || getToken() || "";
    const rawUser = sessionData.user && typeof sessionData.user === "object" ? sessionData.user : sessionData;
    const username = sanitizeServerText(rawUser?.username || sessionData.username || "", 80);
    const userSlug = sanitizeServerText(
      rawUser?.userSlug || sessionData.userSlug || (username ? "u_" + normalizeSlug(username) : ""),
      100
    );
    const deviceId = sanitizeServerText(sessionData.deviceId || getDeviceId(), 80);
    if (token) setToken(token);

    const normalized = { token, username, userSlug, deviceId, user: { ...(rawUser || {}), username, userSlug } };
    localStorage.setItem(SESSION_KEY, JSON.stringify(normalized));
    for (const k of LEGACY_SESSION_KEYS) localStorage.setItem(k, JSON.stringify(normalized));
    window.dispatchEvent(new CustomEvent("kora:auth-changed", { detail: normalized }));
    return normalized;
  } catch { return null; }
}

export function clearSession() {
  clearToken();
  try {
    localStorage.removeItem(SESSION_KEY);
    for (const k of LEGACY_SESSION_KEYS) localStorage.removeItem(k);
    window.dispatchEvent(new CustomEvent("kora:auth-changed", { detail: null }));
  } catch {}
}

async function authRequest(endpoint, payload) {
  const base = KORA_AUTH_URL.replace(/\/+$/, "");
  const cleanEndpoint = endpoint.startsWith("/") ? endpoint : "/" + endpoint;
  const res = await fetch(base + cleanEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = sanitizeServerText(data?.error || data?.message || "", 180);
    throw new Error(msg || ("Error de autenticación (" + res.status + ")"));
  }
  const token = data?.token || data?.accessToken || data?.data?.token || "";
  const user = data?.user || data?.data?.user || { username: payload.username };
  const session = setSession({ token, user, username: user?.username || payload.username, deviceId: getDeviceId() });
  return { ...data, token: session?.token || token, user: session?.user || user };
}

export async function loginUser(creds = {}) {
  const username = sanitizeServerText(creds.username ?? creds.user ?? "", 80);
  const password = String(creds.password ?? "");
  if (!username || !password) throw new Error("Ingresa usuario y contraseña.");
  return authRequest("/auth/login", { username, password });
}

export async function registerUser(creds = {}) {
  const username = sanitizeServerText(creds.username ?? creds.user ?? "", 80);
  const password = String(creds.password ?? "");
  if (!username || !password) throw new Error("Ingresa usuario y contraseña.");
  return authRequest("/auth/register", { username, password });
}

export async function logoutUser() {
  clearSession();
  return { ok: true };
}

export const login = loginUser;
export const register = registerUser;
export const logout = logoutUser;

if (typeof window !== "undefined") {
  window.KoraAuth = {
    KORA_AUTH_URL, TOKEN_KEY, SESSION_KEY, DEVICE_KEY,
    normalizeSlug, sanitizeServerText, getToken, setToken, clearToken,
    getSession, getActiveSession, setSession, clearSession, getDeviceId, isDevBypass,
    loginUser, registerUser, logoutUser, login, register, logout
  };
}

