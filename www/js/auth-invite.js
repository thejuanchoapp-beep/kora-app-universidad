(function () {
  const API_URL = "https://kora-auth.thejuanchoapp.workers.dev";

  async function sha256(str) {
    const buf = new TextEncoder().encode(str);
    const hash = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(hash))
      .map(b => b.toString(16).padStart(2, "0"))
      .join("");
  }

  function loadUsers() {
    try { return JSON.parse(localStorage.getItem("kora_users") || "[]"); }
    catch { return []; }
  }

  async function register({ name, password, inviteCode }) {
    const cleanName = String(name || "").trim();
    const cleanPass = String(password || "");
    const cleanCode = String(inviteCode || "").trim().toUpperCase();

    if (!cleanName || cleanPass.length < 4) {
      throw new Error("Usuario requerido y contraseña mín. 4 caracteres.");
    }

    // 1. Validar y quemar el código en Cloudflare
    const res = await fetch(`${API_URL}/redeem`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: cleanCode, username: cleanName })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || "No se pudo validar el código.");
    }

    // 2. Guardar la cuenta localmente para abrir offline después
    const users = loadUsers();
    if (users.some(u => u.name.toLowerCase() === cleanName.toLowerCase())) {
      throw new Error("Ese usuario ya existe en este dispositivo.");
    }

    const salt = crypto.getRandomValues(new Uint8Array(8)).join("");
    const passHash = await sha256(salt + ":" + cleanPass);

    const student = {
      name: cleanName,
      salt,
      passHash,
      inviteCode: cleanCode,
      createdAt: new Date().toISOString()
    };
    users.push(student);
    localStorage.setItem("kora_users", JSON.stringify(users));
    return student;
  }

  window.KoraInvite = { register, loadUsers };
})();
