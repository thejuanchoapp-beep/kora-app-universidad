(function () {
  if (window.__koraInviteModalBound) return;
  window.__koraInviteModalBound = true;

  function toast(msg, isError) {
    const old = document.getElementById("kora-invite-toast");
    if (old) old.remove();
    const el = document.createElement("div");
    el.id = "kora-invite-toast";
    el.textContent = msg;
    el.style.cssText = [
      "position:fixed", "top:16px", "left:50%", "transform:translateX(-50%)",
      "z-index:2147483647", "padding:10px 16px", "border-radius:10px",
      "font-family:system-ui,sans-serif", "font-size:13px", "color:#fff",
      "background:" + (isError ? "#b91c1c" : "#1d4ed8"),
      "box-shadow:0 8px 24px rgba(0,0,0,.35)"
    ].join(";");
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  function openRegisterSheet() {
    if (document.getElementById("kora-reg-sheet")) return;
    const wrap = document.createElement("div");
    wrap.id = "kora-reg-sheet";
    wrap.style.cssText = "position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;padding:16px;";
    wrap.innerHTML = `
      <form id="kora-reg-form" style="width:100%;max-width:340px;background:#fff;color:#111;padding:20px;border-radius:16px;display:flex;flex-direction:column;gap:10px;font-family:system-ui,sans-serif;box-shadow:0 20px 40px rgba(0,0,0,.35);">
        <h3 style="margin:0;font-size:17px;">Crear cuenta con código</h3>
        <input id="reg-name" type="text" placeholder="Nombre o usuario" required style="padding:10px;border:1px solid #cbd5e1;border-radius:8px;font-size:14px;" />
        <input id="reg-pass" type="password" placeholder="Contraseña (mín. 4)" required style="padding:10px;border:1px solid #cbd5e1;border-radius:8px;font-size:14px;" />
        <input id="reg-invite-code" type="text" placeholder="Código de acceso (KORA-2026)" required style="padding:10px;border:1px solid #cbd5e1;border-radius:8px;font-size:14px;" />
        <button type="submit" style="padding:11px;border:0;border-radius:8px;background:#1d4ed8;color:#fff;font-weight:600;cursor:pointer;">Registrarme</button>
        <button type="button" id="kora-reg-close" style="padding:8px;border:0;background:transparent;color:#475569;cursor:pointer;">Cancelar</button>
      </form>
    `;
    document.body.appendChild(wrap);
    wrap.querySelector("#kora-reg-close").onclick = () => wrap.remove();
    wrap.querySelector("#kora-reg-form").onsubmit = async (e) => {
      e.preventDefault();
      try {
        const student = await window.KoraInvite.register({
          name: document.getElementById("reg-name").value,
          password: document.getElementById("reg-pass").value,
          inviteCode: document.getElementById("reg-invite-code").value
        });
        toast("Cuenta creada: " + student.name, false);
        wrap.remove();
      } catch (err) {
        toast(err.message || "Error al registrar", true);
      }
    };
  }

  function injectFloatingButton() {
    if (document.getElementById("kora-open-reg-btn")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "kora-open-reg-btn";
    btn.textContent = "Crear cuenta con código";
    btn.style.cssText = [
      "position:fixed", "bottom:18px", "left:50%", "transform:translateX(-50%)",
      "z-index:2147483645", "padding:10px 18px", "border-radius:999px",
      "border:1px solid #1d4ed8", "background:#1d4ed8", "color:#fff",
      "font-family:system-ui,sans-serif", "font-size:13px", "font-weight:600",
      "box-shadow:0 8px 20px rgba(29,78,216,.35)", "cursor:pointer"
    ].join(";");
    btn.onclick = openRegisterSheet;
    document.body.appendChild(btn);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", injectFloatingButton);
  } else {
    injectFloatingButton();
  }
})();
