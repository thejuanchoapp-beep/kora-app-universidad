(function () {
  "use strict";
  const ID = "koraAuthModalV2";
  function ensure() {
    let el = document.getElementById(ID);
    if (el) return el;
    el = document.createElement("div");
    el.id = ID;
    el.style.cssText = "position:fixed;inset:0;z-index:99999;display:none;align-items:center;justify-content:center;padding:20px;background:rgba(5,10,22,.88);backdrop-filter:blur(8px);font-family:system-ui,sans-serif";
    el.innerHTML = '<div style="width:100%;max-width:380px;background:#0b1326;border:1px solid rgba(148,163,184,.25);border-radius:22px;padding:26px 22px;color:#f8fafc"><div style="text-align:center;font-size:11px;letter-spacing:.14em;color:#60a5fa;font-weight:700">KORA · ACCESO</div><h2 style="margin:6px 0;text-align:center;font-size:23px">Entra a tu semestre</h2><div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;background:#060b17;padding:4px;border-radius:12px;margin:14px 0"><button type="button" data-m="login" class="v2t" style="border:0;background:#1d4ed8;color:#fff;padding:8px;border-radius:9px;font-weight:600;cursor:pointer">Ingresar</button><button type="button" data-m="register" class="v2t" style="border:0;background:transparent;color:#94a3b8;padding:8px;border-radius:9px;font-weight:600;cursor:pointer">Crear cuenta</button></div><form id="v2f" novalidate><label style="display:block;font-size:13px;margin:10px 0 6px">Usuario</label><input id="v2u" type="text" autocomplete="username" style="width:100%;box-sizing:border-box;padding:12px;border-radius:12px;border:1px solid rgba(148,163,184,.3);background:#111c33;color:#fff;font-size:15px"/><label style="display:block;font-size:13px;margin:12px 0 6px">Contraseña / Código</label><div style="display:grid;grid-template-columns:1fr auto;gap:8px"><input id="v2p" type="password" autocomplete="current-password" style="width:100%;box-sizing:border-box;padding:12px;border-radius:12px;border:1px solid rgba(148,163,184,.3);background:#111c33;color:#fff;font-size:15px"/><button type="button" id="v2v" style="padding:0 14px;border-radius:12px;border:1px solid rgba(59,130,246,.5);background:#0f2147;color:#dbeafe;font-weight:600;cursor:pointer">Ver</button></div><div id="v2e" style="min-height:20px;margin:10px 0 6px;font-size:13px;color:#f87171;font-weight:600"></div><button type="submit" id="v2s" style="width:100%;padding:13px;border:0;border-radius:13px;background:#2563eb;color:#fff;font-size:15px;font-weight:700;cursor:pointer">Ingresar</button></form></div>';
    document.body.appendChild(el);
    let mode = "login";
    const tabs = [...el.querySelectorAll(".v2t")], f = el.querySelector("#v2f"), u = el.querySelector("#v2u"), p = el.querySelector("#v2p"), v = el.querySelector("#v2v"), e = el.querySelector("#v2e"), s = el.querySelector("#v2s");
    tabs.forEach((t) => t.addEventListener("click", () => { mode = t.dataset.m; tabs.forEach((x) => { x.style.background = x === t ? "#1d4ed8" : "transparent"; x.style.color = x === t ? "#fff" : "#94a3b8"; }); s.textContent = mode === "register" ? "Crear cuenta" : "Ingresar"; e.textContent = ""; }));
    v.addEventListener("click", () => { const sh = p.type === "password"; p.type = sh ? "text" : "password"; v.textContent = sh ? "Ocultar" : "Ver"; });
    f.addEventListener("submit", async (ev) => {
      ev.preventDefault(); e.textContent = "";
      const user = (u.value || "").trim(), pass = p.value || "";
      if (!user || !pass) { e.textContent = "Ingresa usuario y contraseña."; return; }
      s.disabled = true;
      try {
        const c = window.KoraAuthClient;
        if (!c) throw new Error("KoraAuthClient no cargado.");
        if (mode === "register") await c.register({ username: user, password: pass });
        else await c.login({ username: user, password: pass });
        closeAuthModal();
      } catch (err) { e.textContent = err.message || "Error"; }
      finally { s.disabled = false; }
    });
    return el;
  }
  const openAuthModal = () => { const el = ensure(); el.style.display = "flex"; return el; };
  const closeAuthModal = () => { const el = document.getElementById(ID); if (el) el.style.display = "none"; };
  const requireAuthSession = () => { const s = window.KoraAuthClient?.getSession(); if (!s) { openAuthModal(); return null; } return s; };
  const api = { openAuthModal, closeAuthModal, requireAuthSession };
  window.KoraAuthModal = api;
  Object.assign(globalThis, api);
})();
