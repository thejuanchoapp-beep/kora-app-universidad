(function () {
  "use strict";
  const BASE = "https://kora-auth.thejuanchoapp.workers.dev";
  const getToken = () => localStorage.getItem("kora_kv_token") || localStorage.getItem("kora_token") || "";
  const getSession = () => { try { return JSON.parse(localStorage.getItem("kora_auth_session") || "null"); } catch { return null; } };
  function setSession(d) {
    const t = d?.token || d?.access_token || d?.jwt || d?.session?.token || "";
    if (t) { localStorage.setItem("kora_kv_token", t); localStorage.setItem("kora_token", t); }
    localStorage.setItem("kora_auth_session", JSON.stringify(d || {}));
    return d;
  }
  function clearSession() { ["kora_kv_token", "kora_token", "kora_auth_session"].forEach((k) => localStorage.removeItem(k)); }
  async function request(p, { method = "GET", body } = {}) {
    const h = { "Content-Type": "application/json" };
    const t = getToken();
    if (t) h.Authorization = "Bearer " + t;
    const r = await fetch(String(window.KORA_AUTH_URL || BASE).replace(/\/+$/, "") + p, {
      method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || d.message || "HTTP " + r.status);
    return d;
  }
  const login = async ({ username, password }) => {
    const d = await request("/api/auth/login", { method: "POST", body: { username: String(username).trim(), password: String(password) } });
    setSession(d);
    window.dispatchEvent(new CustomEvent("kora:auth-ok", { detail: { mode: "login", session: d } }));
    return d;
  };
  const register = async ({ username, password }) => {
    const d = await request("/api/auth/register", { method: "POST", body: { username: String(username).trim(), password: String(password) } });
    setSession(d);
    window.dispatchEvent(new CustomEvent("kora:auth-ok", { detail: { mode: "register", session: d } }));
    return d;
  };
  const api = { getToken, getSession, setSession, clearSession, request, login, register, loginUser: login, registerUser: register };
  window.KoraAuthClient = api;
  Object.assign(globalThis, api);
})();
