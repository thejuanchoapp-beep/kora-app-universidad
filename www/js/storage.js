const BASE_KEY = "kora_state_v1";
const DB_NAME = "kora_db_v1";
const STORE_NAME = "states";

export const STORAGE_KEY = BASE_KEY;

let memoryFallback = new Map();

function normalizeSlug(value) {
  const clean = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "_");
  return clean || "guest";
}

export function getActiveUserSlug() {
  try {
    const raw =
      localStorage.getItem("kora_session") ||
      localStorage.getItem("kora_active_user") ||
      "";
    if (!raw) return "guest";
    const parsed = JSON.parse(raw);
    const name =
      typeof parsed === "string"
        ? parsed
        : parsed?.name || parsed?.user || parsed?.username || parsed?.email || "";
    return normalizeSlug(name);
  } catch {
    return "guest";
  }
}

export function getUserStorageKey(baseKey = BASE_KEY, slug = getActiveUserSlug()) {
  return `${baseKey}__u_${normalizeSlug(slug)}`;
}

export function defaultState() {
  return {
    subjects: [],
    tasks: [],
    exams: [],
    grades: [],
    semesters: [],
    profile: { name: "", avatar: "" },
    settings: { portalUrl: "", survivalMode: false }
  };
}

function stripHeavyMedia(state) {
  try {
    const copy = JSON.parse(JSON.stringify(state || {}));
    if (copy?.profile?.avatar && String(copy.profile.avatar).startsWith("data:")) {
      copy.profile.avatar = "";
    }
    return copy;
  } catch {
    return defaultState();
  }
}

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("no-idb"));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function idbPutState(state, slug = getActiveUserSlug()) {
  const key = getUserStorageKey(BASE_KEY, slug);
  memoryFallback.set(key, state);
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(state, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch {
    return false;
  }
}

export async function idbGetState(slug = getActiveUserSlug()) {
  const key = getUserStorageKey(BASE_KEY, slug);
  try {
    const db = await openDb();
    const val = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
    if (val) return val;
  } catch {}
  return memoryFallback.get(key) ?? null;
}

function safeLocalSet(key, valueStr) {
  try {
    localStorage.setItem(key, valueStr);
    return true;
  } catch {
    // Limpia claves __idb antiguas duplicadas para liberar espacio
    try {
      const toRemove = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.includes("__idb")) toRemove.push(k);
      }
      toRemove.forEach((k) => localStorage.removeItem(k));
      localStorage.setItem(key, valueStr);
      return true;
    } catch {
      return false;
    }
  }
}

export function loadState() {
  const slug = getActiveUserSlug();
  const userKey = getUserStorageKey(BASE_KEY, slug);
  let raw = null;

  try {
    raw = localStorage.getItem(userKey);
    if (!raw && slug === "juancho") {
      const legacy = localStorage.getItem(BASE_KEY);
      if (legacy) {
        safeLocalSet(userKey, legacy);
        raw = legacy;
      }
    }
  } catch {}

  if (!raw) {
    const mem = memoryFallback.get(userKey);
    return mem ? { ...defaultState(), ...mem } : defaultState();
  }

  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object"
      ? { ...defaultState(), ...parsed }
      : defaultState();
  } catch {
    return defaultState();
  }
}

export function saveStateLocalOnly(state) {
  const slug = getActiveUserSlug();
  const userKey = getUserStorageKey(BASE_KEY, slug);
  const safeState = state && typeof state === "object" ? state : defaultState();

  memoryFallback.set(userKey, safeState);
  void idbPutState(safeState, slug);

  const fullJson = JSON.stringify(safeState);
  if (!safeLocalSet(userKey, fullJson)) {
    const lightJson = JSON.stringify(stripHeavyMedia(safeState));
    safeLocalSet(userKey, lightJson);
  }
  return safeState;
}

export function saveState(state) {
  return saveStateLocalOnly(state);
}

export function parseImportedJson(jsonText) {
  const parsed = typeof jsonText === "string" ? JSON.parse(jsonText) : jsonText;
  const candidate =
    parsed?.state && typeof parsed.state === "object" ? parsed.state : parsed;
  if (!candidate || typeof candidate !== "object") {
    throw new Error("Archivo JSON inválido.");
  }
  return { ...defaultState(), ...candidate };
}

export function exportStateAsJson(state) {
  const slug = getActiveUserSlug();
  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    user: slug,
    state: state ?? loadState()
  };
  return JSON.stringify(payload, null, 2);
}

export function exportUserBackup() {
  return exportStateAsJson(loadState());
}

export function importUserBackup(jsonText) {
  const nextState = parseImportedJson(jsonText);
  return saveStateLocalOnly(nextState);
}

export function importStateFromJson(jsonText) {
  return importUserBackup(jsonText);
}

export function downloadTextFile(filename, text, mimeType = "application/json") {
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
