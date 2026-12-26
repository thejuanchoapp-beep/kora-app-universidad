const json = (data, status = 200, extraHeaders = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders }
  });

const normalizeSlug = (v = "") =>
  String(v).trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 32);

const toHex = (buf) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function hashPassword(password, saltHex) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(saltHex), iterations: 100000, hash: "SHA-256" },
    key,
    256
  );
  return toHex(bits);
}

async function signToken(payload, secret) {
  const enc = new TextEncoder();
  const body = btoa(JSON.stringify(payload));
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = toHex(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
  return `${body}.${sig}`;
}

async function verifyToken(token, secret) {
  if (!token || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const sigBytes = new Uint8Array(sig.match(/.{1,2}/g).map((h) => parseInt(h, 16)));
  const ok = await crypto.subtle.verify("HMAC", key, sigBytes, enc.encode(body));
  if (!ok) return null;
  const payload = JSON.parse(atob(body));
  if (!payload?.exp || Date.now() > payload.exp) return null;
  return payload;
}

export default {
  async fetch(request, env) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type,Authorization"
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const url = new URL(request.url);
    const secret = env.AUTH_SECRET;
    if (!secret || !env.KORA_KV) return json({ ok: false, error: "Worker sin KORA_KV o AUTH_SECRET" }, 500, cors);

    if (url.pathname === "/api/auth/register" && request.method === "POST") {
      const { username, password } = await request.json().catch(() => ({}));
      const slug = normalizeSlug(username);
      if (!slug || String(password || "").length < 6) {
        return json({ ok: false, error: "Usuario inválido o contraseña menor a 6 caracteres." }, 400, cors);
      }
      const existing = await env.KORA_KV.get(`user:${slug}`, "json");
      if (existing) return json({ ok: false, error: "Ese usuario ya existe." }, 409, cors);

      const salt = toHex(crypto.getRandomValues(new Uint8Array(16)));
      const passwordHash = await hashPassword(password, salt);
      await env.KORA_KV.put(`user:${slug}`, JSON.stringify({ username: slug, salt, passwordHash, createdAt: Date.now() }));

      const token = await signToken({ slug, exp: Date.now() + 1000 * 60 * 60 * 24 * 14 }, secret);
      return json({ ok: true, token, user: { username: slug, slug } }, 200, cors);
    }

    if (url.pathname === "/api/auth/login" && request.method === "POST") {
      const { username, password } = await request.json().catch(() => ({}));
      const slug = normalizeSlug(username);
      const record = await env.KORA_KV.get(`user:${slug}`, "json");
      if (!record) return json({ ok: false, error: "Credenciales inválidas." }, 401, cors);

      const hash = await hashPassword(String(password || ""), record.salt);
      if (hash !== record.passwordHash) return json({ ok: false, error: "Credenciales inválidas." }, 401, cors);

      const token = await signToken({ slug, exp: Date.now() + 1000 * 60 * 60 * 24 * 14 }, secret);
      return json({ ok: true, token, user: { username: slug, slug } }, 200, cors);
    }

    const authHeader = request.headers.get("Authorization") || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const session = await verifyToken(token, secret);
    if (!session) return json({ ok: false, error: "Sesión inválida o expirada." }, 401, cors);

    if (url.pathname === "/api/auth/me" && request.method === "GET") {
      return json({ ok: true, user: { username: session.slug, slug: session.slug } }, 200, cors);
    }

    if (url.pathname === "/api/kv/backup") {
      const key = `backup:${session.slug}`;
      if (request.method === "GET") {
        const snap = await env.KORA_KV.get(key, "json");
        if (!snap) return json({ ok: false, error: "Sin respaldo." }, 404, cors);
        return json({ ok: true, ...snap }, 200, cors);
      }
      if (request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const snap = {
          updatedAt: body?.updatedAt || new Date().toISOString(),
          deviceId: body?.deviceId || "default",
          data: body?.data ?? null
        };
        await env.KORA_KV.put(key, JSON.stringify(snap));
        return json({ ok: true, updatedAt: snap.updatedAt }, 200, cors);
      }
    }

    return json({ ok: false, error: "Not found" }, 404, cors);
  }
};
