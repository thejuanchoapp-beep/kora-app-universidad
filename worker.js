const CORS_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: CORS_HEADERS });
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqualHex(a, b) {
  const s1 = String(a || "").toLowerCase();
  const s2 = String(b || "").toLowerCase();
  if (s1.length !== s2.length || s1.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < s1.length; i++) diff |= s1.charCodeAt(i) ^ s2.charCodeAt(i);
  return diff === 0;
}

async function signSessionToken(payload, secret) {
  const encoder = new TextEncoder();
  const data = btoa(JSON.stringify(payload));
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret || "kora-fallback-secret"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuffer = await crypto.subtle.sign("HMAC", key, encoder.encode(data));
  const sig = btoa(String.fromCharCode(...new Uint8Array(sigBuffer)));
  return `${data}.${sig}`;
}

async function verifySessionToken(token, secret) {
  if (!token || !token.includes(".")) return null;
  const [data, sig] = token.split(".");
  let payload;
  try {
    payload = JSON.parse(atob(data));
  } catch {
    return null;
  }
  const expected = (await signSessionToken(payload, secret)).split(".")[1];
  if (sig !== expected) return null;
  if (!payload?.exp || Date.now() > payload.exp || !payload?.username) return null;
  return payload;
}

function extractBearerToken(request) {
  const h = request.headers.get("Authorization") || "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
}

async function handleCloudBackup(request, env, url) {
  if (request.method !== "POST") {
    return jsonResponse({ ok: false, error: "Método no permitido" }, 405);
  }

  const kv = env.BACKUP_KV;
  if (!kv) {
    return jsonResponse({ ok: false, error: "Falta binding BACKUP_KV" }, 500);
  }

  const secret = env.SESSION_SECRET || env.ADMIN_TOKEN || "kora-fallback-secret";
  const token = extractBearerToken(request);
  const session = await verifySessionToken(token, secret);
  if (!session) {
    return jsonResponse({ ok: false, error: "Sesión inválida o expirada" }, 401);
  }

  const body = await request.json().catch(() => null);
  const username = String(session.username).trim().toLowerCase();
  const deviceId = String(body?.deviceId || "default").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "default";
  const key = `backup:${username}:${deviceId}`;

  const action = String(body?.action || "").toLowerCase();
  const hasPayload = body && typeof body.data === "object" && body.data !== null && !Array.isArray(body.data);
  const isSave = url.pathname.endsWith("/backup/save") || action === "save" || hasPayload;

  if (isSave) {
    if (!hasPayload) {
      return jsonResponse({ ok: false, error: "Falta data para respaldar" }, 400);
    }
    const raw = JSON.stringify(body.data);
    if (raw.length > 2 * 1024 * 1024) {
      return jsonResponse({ ok: false, error: "El respaldo supera el límite permitido" }, 413);
    }
    const record = { updatedAt: new Date().toISOString(), data: body.data };
    await kv.put(key, JSON.stringify(record));
    return jsonResponse({ ok: true, service: "kora-kv-auth", username, updatedAt: record.updatedAt });
  }

  const saved = await kv.get(key, "json");
  if (!saved || !saved.data) {
    return jsonResponse({ ok: false, error: "No hay respaldo guardado en la nube" }, 404);
  }
  return jsonResponse({ ok: true, service: "kora-kv-auth", username, updatedAt: saved.updatedAt, data: saved.data });
}

async function handleAuthLogin(request, env) {
  if (request.method !== "POST") {
    return jsonResponse({ ok: false, error: "Método no permitido" }, 405);
  }
  const usersKv = env.KORA_USERS;
  if (!usersKv) {
    return jsonResponse({ ok: false, error: "Falta binding KORA_USERS" }, 500);
  }
  const body = await request.json().catch(() => null);
  const username = String(body?.username || "").trim().toLowerCase();
  const password = String(body?.password || "");
  if (!username || !password) {
    return jsonResponse({ ok: false, error: "Usuario y contraseña requeridos" }, 400);
  }
  const rawUser = (await usersKv.get(`user:${username}`)) || (await usersKv.get(username));
  if (!rawUser) {
    return jsonResponse({ ok: false, error: "Credenciales inválidas" }, 401);
  }
  let userRecord = null;
  try { userRecord = JSON.parse(rawUser); } catch { userRecord = { password: rawUser }; }
  if (userRecord && userRecord.active === false) {
    return jsonResponse({ ok: false, error: "Usuario inactivo" }, 403);
  }
  let valid = false;
  if (userRecord?.hash && userRecord?.salt) {
    valid = timingSafeEqualHex(await sha256Hex(`${userRecord.salt}:${password}`), userRecord.hash);
  } else if (userRecord?.hash) {
    valid = timingSafeEqualHex(await sha256Hex(password), userRecord.hash);
  } else {
    valid = password === (userRecord?.password ?? userRecord?.pass ?? "");
  }
  if (!valid) {
    return jsonResponse({ ok: false, error: "Credenciales inválidas" }, 401);
  }
  const secret = env.SESSION_SECRET || env.ADMIN_TOKEN || "kora-fallback-secret";
  const exp = Date.now() + 7 * 24 * 60 * 60 * 1000;
  const token = await signSessionToken({ username, exp }, secret);
  return jsonResponse({ ok: true, service: "kora-kv-auth", token, user: { username, role: userRecord?.role || "student" } });
}

async function handleAuthMe(request, env) {
  if (request.method !== "GET") {
    return jsonResponse({ ok: false, error: "Método no permitido" }, 405);
  }
  const secret = env.SESSION_SECRET || env.ADMIN_TOKEN || "kora-fallback-secret";
  const payload = await verifySessionToken(extractBearerToken(request), secret);
  if (!payload) {
    return jsonResponse({ ok: false, error: "Sesión inválida o expirada" }, 401);
  }
  return jsonResponse({ ok: true, service: "kora-kv-auth", user: { username: payload.username }, expiresAt: payload.exp });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (url.pathname.includes("/backup/") || url.pathname.endsWith("/api/kv/backup")) {
      return handleCloudBackup(request, env, url);
    }
    if (url.pathname.endsWith("/api/kv/login")) return handleAuthLogin(request, env);
    if (url.pathname.endsWith("/api/kv/me")) return handleAuthMe(request, env);
    return jsonResponse({ ok: false, error: "Ruta no encontrada" }, 404);
  }
};