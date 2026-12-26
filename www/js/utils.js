export function uid() {
  return "id_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

export function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function formatGrade(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
  return round2(Number(n)).toFixed(2);
}

export function formatGradeShort(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
  const r = round2(Number(n));
  if (Math.abs(r - Math.round(r)) < 0.001) return String(Math.round(r));
  return r.toFixed(2).replace(/\.?0+$/, "");
}

export function formatPct(n) {
  const r = round2(Number(n));
  if (!Number.isFinite(r)) return "0";
  if (Math.abs(r - Math.round(r)) < 0.001) return String(Math.round(r));
  return r.toFixed(2).replace(/\.?0+$/, "");
}

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function todayISO() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function addDaysISO(isoDateStr, days) {
  const d = parseLocalDate(isoDateStr);
  if (!d) return "";
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function parseLocalDate(isoDateStr) {
  if (!isoDateStr || typeof isoDateStr !== "string") return null;
  const parts = isoDateStr.split("-");
  if (parts.length !== 3) return null;
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  if (!y || !m || !d) return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return dt;
}

export function daysBetween(fromISO, toISO) {
  const a = parseLocalDate(fromISO);
  const b = parseLocalDate(toISO);
  if (!a || !b) return null;
  const msPerDay = 24 * 60 * 60 * 1000;
  return Math.round((b - a) / msPerDay);
}

export function formatDateShort(isoDateStr) {
  const d = parseLocalDate(isoDateStr);
  if (!d) return "";
  return d.toLocaleDateString("es", { day: "numeric", month: "short" });
}

export function formatDateLong(isoDateStr) {
  const d = parseLocalDate(isoDateStr);
  if (!d) return "";
  return d.toLocaleDateString("es", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

export function relativeDayLabel(isoDateStr) {
  const diff = daysBetween(todayISO(), isoDateStr);
  if (diff === null) return "";
  if (diff === 0) return "Hoy";
  if (diff === 1) return "Mañana";
  if (diff === -1) return "Ayer";
  if (diff > 1 && diff <= 7) return `En ${diff} días`;
  if (diff < -1) return `Hace ${Math.abs(diff)} días`;
  return formatDateShort(isoDateStr);
}

export function weekdayShort(isoDateStr) {
  const d = parseLocalDate(isoDateStr);
  if (!d) return "";
  return d.toLocaleDateString("es", { weekday: "short" }).replace(".", "");
}

export function monthShort(isoDateStr) {
  const d = parseLocalDate(isoDateStr);
  if (!d) return "";
  return d.toLocaleDateString("es", { month: "short" }).replace(".", "");
}

export function dayNum(isoDateStr) {
  const d = parseLocalDate(isoDateStr);
  if (!d) return "";
  return String(d.getDate());
}

export function isValidUrl(str) {
  try {
    const u = new URL(str);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch (e) {
    return false;
  }
}

export function normalizeUrl(str) {
  const trimmed = String(str || "").trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(trimmed)) return "https://" + trimmed;
  return trimmed;
}

export const TYPE_LABELS = {
  exam: "Examen",
  delivery: "Entrega",
  quiz: "Quiz",
  project: "Proyecto",
  other: "Otro",
};

export function getTypeLabel(type) {
  return TYPE_LABELS[type] || "Otro";
}

export const DAY_NAMES = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
export const DAY_NAMES_SHORT = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

// Monday-Friday only (schedule view)
export const WEEK_ORDER = [1, 2, 3, 4, 5];

export function getDayName(dayIndex) {
  return DAY_NAMES[dayIndex] || "";
}
export function getDayNameShort(dayIndex) {
  return DAY_NAMES_SHORT[dayIndex] || "";
}

export function toTimeMinutes(hhmm) {
  if (!hhmm || typeof hhmm !== "string") return null;
  const m = hhmm.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function formatTime(hhmm) {
  const mins = toTimeMinutes(hhmm);
  if (mins === null) return "";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const suffix = h >= 12 ? "p. m." : "a. m.";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

export function formatTimeRange(start, end) {
  const a = formatTime(start);
  const b = formatTime(end);
  if (a && b) return `${a} - ${b}`;
  return a || b || "";
}

export function fileSizeLabel(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function debounce(fn, delay) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), delay);
  };
}
