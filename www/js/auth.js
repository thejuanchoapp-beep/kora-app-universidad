(function(){const U="kora_users",S="kora_session";async function h(s){const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));return Array.from(new Uint8Array(b)).map(x=>x.toString(16).padStart(2,"0")).join("")}function lu(){try{return JSON.parse(localStorage.getItem(U)||"[]")}catch{return[]}}async function ll(u,p){const cu=String(u||"").trim().toLowerCase(),users=lu(),user=users.find(x=>String(x.name||"").trim().toLowerCase()===cu);if(!user||!user.salt||!user.passHash)return null;if(await h(user.salt+":"+String(p||""))!==user.passHash)return null;const ses={name:user.name,loginAt:Date.now()};localStorage.setItem(S,JSON.stringify(ses));return ses}const f=window.fetch.bind(window);window.fetch=async(i,n)=>{const url=typeof i==="string"?i:(i&&i.url)||"";if(url.includes("/api/kv/login")){let b={};try{b=JSON.parse((n&&n.body)||"{}")}catch{}const ses=await ll(b.username||b.user||b.name||"",b.password||b.pass||"");return new Response(JSON.stringify(ses?{ok:true,user:ses.name,offline:true}:{error:"Credenciales invalidas"}),{status:ses?200:401,headers:{"Content-Type":"application/json"}})}return f(i,n)}})();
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

