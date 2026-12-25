export const STORAGE_KEY = "cmu_data";
export const DATA_VERSION = 2;
export const LEGACY_KEY = "cmu_data"; // misma clave, versión dentro del payload

const DB_NAME = "cmu_db";
const DB_VERSION = 2; // v1 tenía solo "files"; v2 agrega "state"
const STORE_FILES = "files";
const STORE_STATE = "state";
const STATE_RECORD_ID = "cmu_state";

let _persistQueue = Promise.resolve();
let _lastSaveOk = true;
let _lastSaveError = null;

export function uid() {
  return "id_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}
function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

const TYPE_LABELS = { exam: "Examen", delivery: "Entrega", quiz: "Quiz", project: "Proyecto", other: "Otro" };
const ACCENTS = ["green", "blue", "violet", "amber", "rose"];
const THEME_MODES = ["dark", "light"];

export function defaultState() {
  return {
    version: DATA_VERSION,
    profile: { name: "", photoDataUrl: "" },
    settings: { themeMode: "light", accent: "violet", onboardingDone: false },
    schedule: [],
    subjects: [],
    meta: { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  };
}

function normalizeLink(raw) {
  if (!raw || typeof raw !== "object") return null;
  const label = typeof raw.label === "string" ? raw.label.trim() : "";
  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  if (!label || !url) return null;
  return {
    id: typeof raw.id === "string" ? raw.id : uid(),
    label: label.slice(0, 60),
    url,
  };
}

function normalizeEval(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "Evaluación";
  let weight = Number(raw.weight);
  if (!Number.isFinite(weight)) weight = 0;
  weight = clamp(round2(weight), 0, 100);

  let grade = null;
  if (raw.grade !== null && raw.grade !== undefined && raw.grade !== "") {
    const g = Number(raw.grade);
    if (Number.isFinite(g)) grade = clamp(round2(g), 0, 20);
  }

  let date = "";
  if (typeof raw.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.date)) date = raw.date;

  const type = typeof raw.type === "string" && TYPE_LABELS[raw.type] ? raw.type : "other";
  return {
    id: typeof raw.id === "string" ? raw.id : uid(),
    name: name.slice(0, 60),
    weight,
    grade,
    date,
    type,
  };
}

function normalizeChecklistItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const text = typeof raw.text === "string" ? raw.text.trim() : "";
  if (!text) return null;
  return {
    id: typeof raw.id === "string" ? raw.id : uid(),
    text: text.slice(0, 120),
    done: !!raw.done,
  };
}

function normalizeResource(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name) return null;
  return {
    id: typeof raw.id === "string" ? raw.id : uid(),
    name: name.slice(0, 120),
    fileName: typeof raw.fileName === "string" ? raw.fileName.slice(0, 160) : name.slice(0, 160),
    mimeType: typeof raw.mimeType === "string" ? raw.mimeType : "application/octet-stream",
    size: Number.isFinite(Number(raw.size)) ? Number(raw.size) : 0,
    addedAt: typeof raw.addedAt === "string" ? raw.addedAt : new Date().toISOString(),
    storageKey: typeof raw.storageKey === "string" ? raw.storageKey : (typeof raw.id === "string" ? raw.id : uid()),
    note: typeof raw.note === "string" ? raw.note.slice(0, 200) : "",
  };
}

function normalizeScheduleItem(raw, validSubjectIds) {
  if (!raw || typeof raw !== "object") return null;
  const subjectId = typeof raw.subjectId === "string" ? raw.subjectId : "";
  if (!subjectId || (validSubjectIds && !validSubjectIds.has(subjectId))) return null;

  const day = Number(raw.day);
  if (!Number.isInteger(day) || day < 0 || day > 6) return null;

  const start = typeof raw.start === "string" && /^\d{2}:\d{2}$/.test(raw.start) ? raw.start : "";
  const end = typeof raw.end === "string" && /^\d{2}:\d{2}$/.test(raw.end) ? raw.end : "";
  if (!start) return null;

  return {
    id: typeof raw.id === "string" ? raw.id : uid(),
    subjectId,
    day,
    start,
    end,
    room: typeof raw.room === "string" ? raw.room.trim().slice(0, 40) : "",
    note: typeof raw.note === "string" ? raw.note.trim().slice(0, 60) : "",
  };
}

function normalizeSubject(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  return {
    id: typeof s.id === "string" ? s.id : uid(),
    name: typeof s.name === "string" && s.name.trim() ? s.name.trim().slice(0, 60) : "Materia sin nombre",
    notes: typeof s.notes === "string" ? s.notes : "",
    links: Array.isArray(s.links) ? s.links.map(normalizeLink).filter(Boolean) : [],
    evaluations: Array.isArray(s.evaluations) ? s.evaluations.map(normalizeEval).filter(Boolean) : [],
    survivalChecklist: Array.isArray(s.survivalChecklist) ? s.survivalChecklist.map(normalizeChecklistItem).filter(Boolean) : [],
    resources: Array.isArray(s.resources) ? s.resources.map(normalizeResource).filter(Boolean) : [],
    createdAt: typeof s.createdAt === "string" ? s.createdAt : new Date().toISOString(),
  };
}

function normalizeSettings(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  return {
    themeMode: THEME_MODES.includes(s.themeMode) ? s.themeMode : "light",
    accent: ACCENTS.includes(s.accent) ? s.accent : "violet",
    onboardingDone: !!s.onboardingDone,
  };
}

function normalizeProfile(raw) {
  const p = raw && typeof raw === "object" ? raw : {};
  const photoDataUrl =
    typeof p.photoDataUrl === "string" && p.photoDataUrl.startsWith("data:image/")
      ? p.photoDataUrl
      : "";
  return {
    name: typeof p.name === "string" ? p.name.trim().slice(0, 60) : "",
    photoDataUrl,
  };
}

export function migrateToV2(parsed) {
  const base = defaultState();
  if (!parsed || typeof parsed !== "object") return base;

  // Estado v2 (formato actual)
  if (parsed.version === 2) {
    const subjects = Array.isArray(parsed.subjects) ? parsed.subjects.map(normalizeSubject) : [];
    const validSubjectIds = new Set(subjects.map((s) => s.id));
    const schedule = Array.isArray(parsed.schedule)
      ? parsed.schedule.map((item) => normalizeScheduleItem(item, validSubjectIds)).filter(Boolean)
      : [];
    return {
      version: DATA_VERSION,
      profile: normalizeProfile(parsed.profile),
      settings: normalizeSettings(parsed.settings),
      schedule,
      subjects,
      meta: {
        createdAt: parsed.meta && typeof parsed.meta.createdAt === "string" ? parsed.meta.createdAt : base.meta.createdAt,
        // Conserva la marca original: cargar no debe hacer que una copia vieja parezca nueva.
        updatedAt: (parsed.meta && typeof parsed.meta.updatedAt === "string" && Number.isFinite(Date.parse(parsed.meta.updatedAt)))
          ? parsed.meta.updatedAt
          : new Date().toISOString(),
        ...(parsed.meta && typeof parsed.meta === "object"
          ? {
              migratedFrom: parsed.meta.migratedFrom,
              migratedAt: parsed.meta.migratedAt,
              storagePrimary: parsed.meta.storagePrimary,
            }
          : {}),
      },
    };
  }

  // Estado v1 (MVP anterior): { version: 1, subjects: [...] }
  if (parsed.version === 1 || Array.isArray(parsed.subjects)) {
    const subjects = Array.isArray(parsed.subjects) ? parsed.subjects.map(normalizeSubject) : [];
    const validSubjectIds = new Set(subjects.map((s) => s.id));
    const schedule = Array.isArray(parsed.schedule)
      ? parsed.schedule.map((item) => normalizeScheduleItem(item, validSubjectIds)).filter(Boolean)
      : [];
    return {
      ...base,
      version: DATA_VERSION,
      profile: normalizeProfile(parsed.profile),
      settings: normalizeSettings(parsed.settings),
      schedule,
      subjects,
      meta: {
        ...base.meta,
        migratedFrom: parsed.version || "unknown",
        migratedAt: new Date().toISOString(),
      },
    };
  }

  // Formato desconocido: se rescatan materias/horario si existen.
  const subjects = Array.isArray(parsed.subjects) ? parsed.subjects.map(normalizeSubject) : [];
  const validSubjectIds = new Set(subjects.map((s) => s.id));
  const schedule = Array.isArray(parsed.schedule)
    ? parsed.schedule.map((item) => normalizeScheduleItem(item, validSubjectIds)).filter(Boolean)
    : [];
  return {
    ...base,
    profile: normalizeProfile(parsed.profile),
    settings: normalizeSettings(parsed.settings),
    schedule,
    subjects,
    meta: { ...base.meta, migratedFrom: "unknown", migratedAt: new Date().toISOString() },
  };
}

function isValidStateShape(obj) {
  return !!obj && typeof obj === "object" && !Array.isArray(obj) && Array.isArray(obj.subjects);
}

function stateUpdatedAt(state) {
  const value = state && state.meta && state.meta.updatedAt;
  const ts = typeof value === "string" ? Date.parse(value) : 0;
  return Number.isFinite(ts) ? ts : 0;
}

/** Abre (y migra) la misma BD de IndexedDB usada por archivos y por el estado. */
export function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB no disponible"));
      return;
    }

    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (e) {
      reject(e);
      return;
    }

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        db.createObjectStore(STORE_FILES, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_STATE)) {
        db.createObjectStore(STORE_STATE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("No se pudo abrir IndexedDB"));
    req.onblocked = () => reject(new Error("IndexedDB bloqueada por otra pestaña"));
  });
}

async function idbGetStateRecord() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_STATE, "readonly");
      const req = tx.objectStore(STORE_STATE).get(STATE_RECORD_ID);
      req.onsuccess = () => {
        const value = req.result || null;
        db.close();
        resolve(value);
      };
      req.onerror = () => {
        const err = req.error;
        db.close();
        reject(err);
      };
    } catch (e) {
      db.close();
      reject(e);
    }
  });
}

export async function idbPutState(state) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_STATE, "readwrite");
      tx.objectStore(STORE_STATE).put({
        id: STATE_RECORD_ID,
        state,
        updatedAt: new Date().toISOString(),
      });
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        const err = tx.error;
        db.close();
        reject(err);
      };
      tx.onabort = () => {
        const err = tx.error || new Error("Transacción de IndexedDB abortada");
        db.close();
        reject(err);
      };
    } catch (e) {
      db.close();
      reject(e);
    }
  });
}

function readLocalStorageStateRaw() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  return JSON.parse(raw);
}

function writeLocalStorageState(state) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

/**
 * Carga el estado usando IndexedDB como principal y localStorage como espejo/fallback.
 * Si ambos existen, gana el más reciente según meta.updatedAt. Migra v1 -> v2 y
 * refleja el resultado en ambos almacenes para no perder datos previos.
 */
export async function loadState() {
  const candidates = [];

  try {
    const rec = await idbGetStateRecord();
    if (rec && isValidStateShape(rec.state)) {
      candidates.push({ state: rec.state, source: "indexeddb", ts: stateUpdatedAt(rec.state) });
    }
  } catch (e) {
    console.warn("No se pudo leer el estado desde IndexedDB; se usará localStorage.", e);
  }

  try {
    const localParsed = readLocalStorageStateRaw();
    if (isValidStateShape(localParsed) || (localParsed && typeof localParsed === "object")) {
      candidates.push({ state: localParsed, source: "localStorage", ts: stateUpdatedAt(localParsed) });
    }
  } catch (e) {
    console.warn("No se pudo leer cmu_data desde localStorage; se usará un estado nuevo.", e);
  }

  candidates.sort((a, b) => b.ts - a.ts || (a.source === "indexeddb" ? -1 : 1));
  const chosen = candidates[0] || null;
  const migrated = migrateToV2(chosen ? chosen.state : null);

  migrated.meta = migrated.meta || {};
  migrated.meta.storagePrimary = "indexeddb";
  if (chosen && chosen.source === "localStorage") {
    migrated.meta.migratedFromLocalStorageAt =
      migrated.meta.migratedFromLocalStorageAt || new Date().toISOString();
  }

  // Espejo: localStorage siempre se intenta (aunque esté bloqueado se continúa).
  try {
    writeLocalStorageState(migrated);
  } catch (e) {
    console.warn("No se pudo reflejar el estado en localStorage.", e);
  }

  // Primario: IndexedDB. Si falla, el espejo en localStorage ya quedó escrito.
  try {
    await idbPutState(migrated);
  } catch (e) {
    console.warn("No se pudo reflejar el estado en IndexedDB.", e);
  }

  return migrated;
}

// Marca temporal monótona: nunca retrocede aunque el reloj del sistema lo haga.
function nextUpdatedAt(previous) {
  const prev = typeof previous === "string" ? Date.parse(previous) : 0;
  const floor = Number.isFinite(prev) ? prev : 0;
  return new Date(Math.max(Date.now(), floor + 1)).toISOString();
}

/** Guardado síncrono de emergencia (útil en beforeunload o WebView con IDB bloqueada). */
export function saveStateLocalOnly(state) {
  try {
    state.meta = state.meta || {};
    state.meta.updatedAt = nextUpdatedAt(state.meta.updatedAt);
    writeLocalStorageState(state);
    _lastSaveOk = true;
    _lastSaveError = null;
    return { ok: true, primary: "localStorage", mirrored: { indexeddb: false, localStorage: true }, blocked: false };
  } catch (e) {
    console.error("No se pudo guardar en localStorage:", e);
    _lastSaveOk = false;
    _lastSaveError = e;
    return { ok: false, error: e, blocked: isStorageBlockedError(e) };
  }
}

/**
 * Guardado robusto: IndexedDB (principal) + localStorage (espejo).
 * Las escrituras se encolan para respetar el orden y se reporta estado claro.
 */
export function saveState(state) {
  state.meta = state.meta || {};
  state.meta.updatedAt = nextUpdatedAt(state.meta.updatedAt);

  const run = async () => {
    let idbOk = false;
    let lsOk = false;
    let idbErr = null;
    let lsErr = null;

    try {
      await idbPutState(state);
      idbOk = true;
    } catch (e) {
      idbErr = e;
      console.warn("Fallo al guardar en IndexedDB; se intenta localStorage.", e);
    }

    try {
      writeLocalStorageState(state);
      lsOk = true;
    } catch (e) {
      lsErr = e;
      console.warn("Fallo al guardar en localStorage.", e);
    }

    const ok = idbOk || lsOk;
    const error = ok ? null : (idbErr || lsErr);
    _lastSaveOk = ok;
    _lastSaveError = error;

    return {
      ok,
      primary: idbOk ? "indexeddb" : (lsOk ? "localStorage" : null),
      mirrored: { indexeddb: idbOk, localStorage: lsOk },
      error,
      blocked: isStorageBlockedError(idbErr) || isStorageBlockedError(lsErr),
      message: ok
        ? idbOk && lsOk
          ? "Guardado en IndexedDB y reflejado en localStorage."
          : idbOk
            ? "Guardado en IndexedDB (sin espejo localStorage)."
            : "Guardado en localStorage (fallback)."
        : "No se pudo guardar en IndexedDB ni en localStorage.",
    };
  };

  const queued = _persistQueue.then(run, run);
  _persistQueue = queued.catch(() => {});
  return queued;
}

export function getLastSaveStatus() {
  return { ok: _lastSaveOk, error: _lastSaveError };
}

function isStorageBlockedError(err) {
  if (!err) return false;
  const name = String(err.name || "");
  const msg = String(err.message || "");
  return (
    name === "QuotaExceededError" ||
    name === "SecurityError" ||
    name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    /blocked|denied|quota|storage/i.test(msg)
  );
}

export function exportStateAsJson(state) {
  const copy = JSON.parse(JSON.stringify(state));
  copy.version = DATA_VERSION;
  copy.exportedAt = new Date().toISOString();
  return JSON.stringify(copy, null, 2);
}

function validateImportedShape(parsed) {
  const errors = [];
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    errors.push("El JSON debe ser un objeto.");
    return { ok: false, errors };
  }
  if (!Array.isArray(parsed.subjects)) errors.push("Falta 'subjects' (debe ser un arreglo).");
  if (parsed.schedule !== undefined && !Array.isArray(parsed.schedule)) errors.push("'schedule' debe ser un arreglo.");
  if (parsed.profile !== undefined && (typeof parsed.profile !== "object" || Array.isArray(parsed.profile))) {
    errors.push("'profile' debe ser un objeto.");
  }
  if (parsed.settings !== undefined && (typeof parsed.settings !== "object" || Array.isArray(parsed.settings))) {
    errors.push("'settings' debe ser un objeto.");
  }
  if (parsed.version !== undefined && ![1, 2].includes(parsed.version)) errors.push("'version' no es compatible.");

  if (Array.isArray(parsed.subjects)) {
    if (parsed.subjects.length > 500) errors.push("'subjects' tiene demasiados elementos (máximo 500).");
    parsed.subjects.forEach((s, i) => {
      if (!s || typeof s !== "object") {
        errors.push(`subjects[${i}] no es un objeto.`);
        return;
      }
      if (s.name !== undefined && typeof s.name !== "string") errors.push(`subjects[${i}].name debe ser texto.`);
      if (s.notes !== undefined && typeof s.notes !== "string") errors.push(`subjects[${i}].notes debe ser texto.`);
      if (s.evaluations !== undefined && !Array.isArray(s.evaluations)) errors.push(`subjects[${i}].evaluations debe ser un arreglo.`);
      if (s.links !== undefined && !Array.isArray(s.links)) errors.push(`subjects[${i}].links debe ser un arreglo.`);
      if (s.resources !== undefined && !Array.isArray(s.resources)) errors.push(`subjects[${i}].resources debe ser un arreglo.`);
      if (s.survivalChecklist !== undefined && !Array.isArray(s.survivalChecklist)) {
        errors.push(`subjects[${i}].survivalChecklist debe ser un arreglo.`);
      }
    });
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Valida y normaliza un respaldo JSON antes de permitir que reemplace el estado actual.
 * @returns {{state: object, validation: {ok: boolean, errors: string[]}}}
 */
export function parseImportedJson(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error("El archivo no es un JSON válido.");
  }

  const validation = validateImportedShape(parsed);
  if (!validation.ok) {
    throw new Error("Estructura inválida: " + validation.errors.slice(0, 3).join(" "));
  }

  const migrated = migrateToV2(parsed);
  migrated.meta = migrated.meta || {};
  migrated.meta.importedAt = new Date().toISOString();
  migrated.meta.importedFromVersion = parsed.version || "unknown";

  if (!Array.isArray(migrated.subjects)) {
    throw new Error("El archivo no tiene un formato compatible.");
  }

  return { state: migrated, validation };
}

export function downloadTextFile(filename, content, mimeType = "application/json") {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}
