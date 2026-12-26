import { KORA_AUTH_URL, getSession, getToken } from "./auth.js";

const LAST_BACKUP_KEY = "kora_last_cloud_backup_at";
const BACKUP_CACHE_KEY = "kora_cloud_backup_cache";

function getWorkerBaseUrl() {
  const raw =
    (typeof globalThis.KORA_BACKUP_URL === "string" && globalThis.KORA_BACKUP_URL) ||
    KORA_AUTH_URL ||
    "https://kora-auth.thejuanchoapp.workers.dev";
  return String(raw).replace(/\/+$/, "");
}

function buildAuthHeaders(extra = {}) {
  const session = typeof getSession === "function" ? getSession() : null;
  const token = (typeof getToken === "function" && getToken()) || session?.token || "";
  const headers = {
    "Content-Type": "application/json",
    ...extra
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    headers["X-Kora-Token"] = token;
  }
  if (session?.userSlug) {
    headers["X-Kora-User"] = session.userSlug;
  }
  return headers;
}

export function setCloudBackupBusy(busy) {
  const isBusy = Boolean(busy);
  try {
    const selectors = [
      "[data-cloud-backup-action]",
      "#cloudBackupSaveBtn",
      "#cloudBackupRestoreBtn",
      "#saveCloudBackupBtn",
      "#restoreCloudBackupBtn"
    ];
    document.querySelectorAll(selectors.join(",")).forEach((el) => {
      el.disabled = isBusy;
      el.setAttribute("aria-busy", isBusy ? "true" : "false");
    });

    document.querySelectorAll("button").forEach((btn) => {
      const label = (btn.textContent || "").trim().toLowerCase();
      if (label === "guardar respaldo" || label === "restaurar respaldo") {
        btn.disabled = isBusy;
        btn.setAttribute("aria-busy", isBusy ? "true" : "false");
      }
    });
  } catch {}
}

export function setCloudBackupStatus(message = "", isError = false) {
  try {
    const targets = document.querySelectorAll(
      "[data-cloud-backup-status], #cloudBackupStatus, .cloud-backup-status"
    );
    targets.forEach((el) => {
      el.textContent = message || "";
      el.classList.toggle("is-error", Boolean(isError));
      el.style.color = isError ? "#f87171" : "";
    });
  } catch {}
}

export function unwrapCloudBackupEnvelope(envelope) {
  let cur = envelope;
  if (typeof cur === "string") {
    try {
      cur = JSON.parse(cur);
    } catch {
      return cur;
    }
  }

  for (let i = 0; i < 6 && cur && typeof cur === "object"; i++) {
    if (cur.state && typeof cur.state === "object") return cur.state;
    if (cur.snapshot && typeof cur.snapshot === "object") return cur.snapshot;
    if (cur.payload && typeof cur.payload === "object") {
      cur = cur.payload;
      continue;
    }
    if (cur.backup && typeof cur.backup === "object") {
      cur = cur.backup;
      continue;
    }
    if (cur.data && typeof cur.data === "object") {
      cur = cur.data;
      continue;
    }
    if (cur.value !== undefined) {
      if (typeof cur.value === "string") {
        try {
          cur = JSON.parse(cur.value);
          continue;
        } catch {
          return cur.value;
        }
      }
      cur = cur.value;
      continue;
    }
    break;
  }
  return cur;
}

function writeStorageEntries(entries) {
  if (!entries || typeof entries !== "object") return 0;
  let count = 0;
  for (const [key, value] of Object.entries(entries)) {
    if (!key || key === "kora_auth_session" || key === "kora_kv_token") continue;
    try {
      const serialized = typeof value === "string" ? value : JSON.stringify(value);
      localStorage.setItem(key, serialized);
      count += 1;
    } catch {}
  }
  return count;
}

export async function applyCloudBackup(envelope) {
  const unwrapped = unwrapCloudBackupEnvelope(envelope);
  if (!unwrapped || typeof unwrapped !== "object") {
    throw new Error("El respaldo recibido no tiene un formato válido.");
  }

  let appliedKeys = 0;
  if (unwrapped.localStorage && typeof unwrapped.localStorage === "object") {
    appliedKeys += writeStorageEntries(unwrapped.localStorage);
  }
  if (unwrapped.storage && typeof unwrapped.storage === "object") {
    appliedKeys += writeStorageEntries(unwrapped.storage);
  }
  if (unwrapped.keys && typeof unwrapped.keys === "object") {
    appliedKeys += writeStorageEntries(unwrapped.keys);
  }

  if (appliedKeys === 0) {
    const candidateKeys = Object.keys(unwrapped).filter(
      (k) => !["updatedAt", "savedAt", "version", "meta", "userSlug", "deviceId"].includes(k)
    );
    if (candidateKeys.length > 0 && typeof globalThis.KoraStorage?.importState === "function") {
      await globalThis.KoraStorage.importState(unwrapped);
      appliedKeys = candidateKeys.length;
    }
  }

  try {
    localStorage.setItem(BACKUP_CACHE_KEY, JSON.stringify(unwrapped));
    if (unwrapped.updatedAt || unwrapped.savedAt) {
      localStorage.setItem(LAST_BACKUP_KEY, String(unwrapped.updatedAt || unwrapped.savedAt));
    }
    window.dispatchEvent(
      new CustomEvent("kora:cloud-backup-restored", {
        detail: { data: unwrapped, appliedKeys }
      })
    );
  } catch {}

  setCloudBackupStatus("", false);
  return { ok: true, appliedKeys, data: unwrapped };
}

export async function postCloudBackup(payload = {}) {
  const base = getWorkerBaseUrl();
  const body =
    payload && typeof payload === "object"
      ? payload
      : { data: payload };

  try {
    localStorage.setItem(BACKUP_CACHE_KEY, JSON.stringify(body));
  } catch {}

  const res = await fetch(`${base}/api/kv/backup`, {
    method: "POST",
    headers: buildAuthHeaders(),
    body: JSON.stringify(body)
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || data?.message || `Error al guardar respaldo (${res.status})`);
  }

  const stamp = data?.updatedAt || new Date().toISOString();
  try {
    localStorage.setItem(LAST_BACKUP_KEY, stamp);
    window.dispatchEvent(
      new CustomEvent("kora:cloud-backup-saved", {
        detail: { response: data, updatedAt: stamp }
      })
    );
  } catch {}

  setCloudBackupStatus("", false);
  return data;
}

export async function fetchCloudBackup() {
  const base = getWorkerBaseUrl();
  const res = await fetch(`${base}/api/kv/backup`, {
    method: "GET",
    headers: buildAuthHeaders()
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || data?.message || `Error al consultar respaldo (${res.status})`);
  }
  return data;
}

const api = {
  setCloudBackupBusy,
  setCloudBackupStatus,
  unwrapCloudBackupEnvelope,
  applyCloudBackup,
  postCloudBackup,
  fetchCloudBackup
};

if (typeof globalThis !== "undefined") {
  Object.assign(globalThis, api);
  globalThis.KoraCloudBackup = {
    ...(globalThis.KoraCloudBackup || {}),
    ...api
  };
}

