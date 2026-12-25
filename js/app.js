import {
  uid, clamp, round2, formatGrade, formatGradeShort, formatPct, escapeHtml,
  todayISO, addDaysISO, parseLocalDate, daysBetween, formatDateShort, formatDateLong,
  relativeDayLabel, weekdayShort, monthShort, dayNum, isValidUrl, normalizeUrl,
  getTypeLabel, TYPE_LABELS, WEEK_ORDER, getDayName, getDayNameShort,
  formatTimeRange, toTimeMinutes, fileSizeLabel
} from "./utils.js";
import { STORAGE_KEY, loadState, saveState, saveStateLocalOnly, idbPutState, exportStateAsJson, parseImportedJson, downloadTextFile, defaultState } from "./storage.js";
import { getActiveSession, getDeviceId, login, clearSession, isDevBypass, sanitizeServerText } from "./auth.js";

(() => {
  "use strict";

  const PASSING_GRADE = 10;
  const MAX_GRADE = 20;

  // -------------------- localStorage: lectura validada con fallback seguro --------------------
  function isPlainObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function parseLocalJson(raw, fallback, sanitize) {
    if (raw === null || raw === undefined || raw === "") return fallback;
    try {
      const parsed = JSON.parse(raw);
      return typeof sanitize === "function" ? sanitize(parsed, fallback) : parsed;
    } catch (e) {
      return fallback;
    }
  }

  function readLocalJson(key, fallback, sanitize) {
    try {
      return parseLocalJson(localStorage.getItem(key), fallback, sanitize);
    } catch (e) {
      return fallback;
    }
  }

  function writeLocalJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      console.warn("No se pudo guardar en localStorage:", e);
      return false;
    }
  }

  function removeLocalJson(key) {
    try {
      localStorage.removeItem(key);
      return true;
    } catch (e) {
      return false;
    }
  }

  // -------------------- Preferencias de visualización (localStorage, no toca storage/db) --------------------
  const DISPLAY_PREFS_KEY = "cursia.display.prefs.v1";
  function defaultDisplayPrefs() { return { decimals: 2, attendance: "a" }; }
  function sanitizeDisplayPrefs(parsed) {
    const src = isPlainObject(parsed) ? parsed : {};
    const decimals = [0, 1, 2].includes(Number(src.decimals)) ? Number(src.decimals) : 2;
    const attendance = ["a", "label", "hide"].includes(src.attendance) ? src.attendance : "a";
    return { decimals, attendance };
  }
  function readDisplayPrefs() { return readLocalJson(DISPLAY_PREFS_KEY, defaultDisplayPrefs(), sanitizeDisplayPrefs); }
  function writeDisplayPrefs(prefs) { return writeLocalJson(DISPLAY_PREFS_KEY, sanitizeDisplayPrefs(prefs)); }
  function fmtGrade(n) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
    return Number(n).toFixed(readDisplayPrefs().decimals);
  }

  // -------------------- Grade config (localStorage, no toca storage/db) --------------------
  const GRADE_CONFIG_KEY = "cursia.grade.config.v1";
  const GRADE_SCALES = [10, 20, 100];
  function sanitizeGradeConfig(parsed) {
    const g = isPlainObject(parsed) ? parsed : {};
    const norm = (x, fallbackScale, fallbackPass) => {
      const source = isPlainObject(x) ? x : {};
      const scale = GRADE_SCALES.includes(Number(source.scale)) ? Number(source.scale) : fallbackScale;
      const passingRaw = source.passing;
      let passing = Number(passingRaw);
      if (passingRaw === "" || passingRaw === null || passingRaw === undefined || !Number.isFinite(passing) || passing < 0) passing = fallbackPass;
      if (passing > scale) passing = scale;
      return { scale, passing: round2(passing) };
    };
    const global = norm(g.global, 20, 10);
    const cleanSubjects = {};
    if (isPlainObject(g.subjects)) {
      for (const [id, v] of Object.entries(g.subjects)) {
        if (typeof id === "string" && id && isPlainObject(v)) cleanSubjects[id] = norm(v, global.scale, global.passing);
      }
    }
    return { global, subjects: cleanSubjects };
  }

  function readGradeConfigStore() {
    return readLocalJson(GRADE_CONFIG_KEY, { global: { scale: 20, passing: 10 }, subjects: {} }, sanitizeGradeConfig);
  }
  function writeGradeConfigStore(cfg) {
    return writeLocalJson(GRADE_CONFIG_KEY, cfg);
  }
  function getGradeConfig(subjectId) {
    const store = readGradeConfigStore();
    if (subjectId && store.subjects[subjectId]) return { ...store.subjects[subjectId], source: "subject" };
    return { ...store.global, source: "global" };
  }
  function setGradeConfig(subjectId, config, scope) {
    const store = readGradeConfigStore();
    const scale = GRADE_SCALES.includes(Number(config.scale)) ? Number(config.scale) : 20;
    let passing = Number(config.passing);
    if (!Number.isFinite(passing) || passing < 0) passing = scale / 2;
    if (passing > scale) passing = scale;
    const norm = { scale, passing: round2(passing) };
    if (scope === "global") {
      store.global = norm;
      // al aplicar global, mantenemos overrides por materia existentes (no destructivo)
    } else if (subjectId) {
      store.subjects[subjectId] = norm;
    }
    writeGradeConfigStore(store);
    return norm;
  }
  function clearSubjectGradeConfig(subjectId) {
    const store = readGradeConfigStore();
    if (subjectId && store.subjects[subjectId]) { delete store.subjects[subjectId]; writeGradeConfigStore(store); }
  }
  function getPassingGradeForSubject(subjectId) { return getGradeConfig(subjectId).passing; }
  function getScaleForSubject(subjectId) { return getGradeConfig(subjectId).scale; }

  // -------------------- MVP meta adapter (localStorage, no toca storage/db) --------------------
  // Guarda período/semestre, notas_ocultas y nota_referencia sin romper esquemas existentes.
  const MVP_META_KEY = "cursia.mvp.meta.v1";
  function defaultMvpMeta() {
    const g = readGradeConfigStore();
    const scale = (g && g.global && [10,20,100].includes(Number(g.global.scale))) ? Number(g.global.scale) : 20;
    const passing = (g && g.global && Number.isFinite(Number(g.global.passing))) ? Number(g.global.passing) : (scale/2);
    return {
      periods: [{ id: "period_default", name: "Semestre actual", escala_max: scale, nota_minima_aprob: round2(Math.min(Math.max(passing,0), scale)), modo_calculo_default: "porcentaje" }],
      activePeriodId: "period_default",
      subjectMeta: {}, // [subjectId]: { periodo_id, notas_ocultas, color, modo_calculo }
      evalMeta: {}     // [evalId]: { nota_referencia, asistencia }
    };
  }
  function sanitizeMvpMeta(parsed) {
    const base = defaultMvpMeta();
    const src = isPlainObject(parsed) ? parsed : {};
    const periods = Array.isArray(src.periods) ? src.periods.map((p) => {
      if (!isPlainObject(p)) return null;
      const id = typeof p.id === "string" && p.id ? p.id : uid();
      const name = typeof p.name === "string" && p.name.trim() ? p.name.trim().slice(0, 60) : "Semestre";
      const escala = [10,20,100].includes(Number(p.escala_max)) ? Number(p.escala_max) : 20;
      let min = Number(p.nota_minima_aprob);
      if (!Number.isFinite(min) || min < 0) min = escala / 2;
      if (min > escala) min = escala;
      return { id, name, escala_max: escala, nota_minima_aprob: round2(min), modo_calculo_default: p.modo_calculo_default === "equitativo" ? "equitativo" : "porcentaje" };
    }).filter(Boolean) : [];
    const safePeriods = periods.length ? periods : base.periods;
    const activePeriodId = safePeriods.some(p => p.id === src.activePeriodId) ? src.activePeriodId : safePeriods[0].id;
    const subjectMeta = {};
    if (isPlainObject(src.subjectMeta)) {
      for (const [id, v] of Object.entries(src.subjectMeta)) {
        if (typeof id !== "string" || !id || !isPlainObject(v)) continue;
        subjectMeta[id] = {
          periodo_id: typeof v.periodo_id === "string" ? v.periodo_id : activePeriodId,
          notas_ocultas: v.notas_ocultas === true,
          color: typeof v.color === "string" ? v.color.slice(0, 20) : "",
          modo_calculo: v.modo_calculo === "equitativo" ? "equitativo" : v.modo_calculo === "porcentaje" ? "porcentaje" : ""
        };
      }
    }
    const evalMeta = {};
    if (isPlainObject(src.evalMeta)) {
      for (const [id, v] of Object.entries(src.evalMeta)) {
        if (typeof id !== "string" || !id || !isPlainObject(v)) continue;
        const ref = typeof v.nota_referencia === "string" ? v.nota_referencia.trim().slice(0, 140) : "";
        const asistencia = v.asistencia === "A" ? "A" : "";
        if (ref || asistencia) evalMeta[id] = { nota_referencia: ref, asistencia };
      }
    }
    return { periods: safePeriods, activePeriodId, subjectMeta, evalMeta };
  }
  function readMvpMeta() { return readLocalJson(MVP_META_KEY, defaultMvpMeta(), sanitizeMvpMeta); }
  function writeMvpMeta(meta) { return writeLocalJson(MVP_META_KEY, sanitizeMvpMeta(meta)); }
  function getActivePeriod() {
    const meta = readMvpMeta();
    return meta.periods.find(p => p.id === meta.activePeriodId) || meta.periods[0] || defaultMvpMeta().periods[0];
  }
  function getSubjectMeta(subjectId) {
    const meta = readMvpMeta();
    const raw = (subjectId && meta.subjectMeta[subjectId]) || {};
    return {
      periodo_id: raw.periodo_id || meta.activePeriodId,
      notas_ocultas: raw.notas_ocultas === true,
      color: raw.color || "",
      modo_calculo: raw.modo_calculo === "equitativo" ? "equitativo" : raw.modo_calculo === "porcentaje" ? "porcentaje" : ""
    };
  }
  function setSubjectMeta(subjectId, patch) {
    if (!subjectId) return;
    const meta = readMvpMeta();
    meta.subjectMeta[subjectId] = { ...(meta.subjectMeta[subjectId] || { periodo_id: meta.activePeriodId, notas_ocultas:false, color:"" }), ...(patch || {}) };
    writeMvpMeta(meta);
  }
  function getSubjectCalcMode(subjectId) {
    const own = getSubjectMeta(subjectId).modo_calculo;
    if (own) return own;
    const p = getActivePeriod();
    return p && p.modo_calculo_default === "equitativo" ? "equitativo" : "porcentaje";
  }
  function isSubjectHidden(subjectId){ return getSubjectMeta(subjectId).notas_ocultas === true; }
  function getEvalRef(evalId) {
    const meta = readMvpMeta();
    return (evalId && meta.evalMeta[evalId] && meta.evalMeta[evalId].nota_referencia) || "";
  }
  function setEvalRef(evalId, ref) {
    if (!evalId) return;
    const meta = readMvpMeta();
    const entry = meta.evalMeta[evalId] || { nota_referencia: "", asistencia: "" };
    const clean = typeof ref === "string" ? ref.trim().slice(0, 140) : "";
    entry.nota_referencia = clean;
    if (entry.nota_referencia || entry.asistencia) meta.evalMeta[evalId] = entry;
    else delete meta.evalMeta[evalId];
    writeMvpMeta(meta);
  }
  function getEvalAttendance(evalId) {
    const meta = readMvpMeta();
    return (evalId && meta.evalMeta[evalId] && meta.evalMeta[evalId].asistencia === "A") ? "A" : "";
  }
  function setEvalAttendance(evalId, value) {
    if (!evalId) return;
    const meta = readMvpMeta();
    const entry = meta.evalMeta[evalId] || { nota_referencia: "", asistencia: "" };
    entry.asistencia = value === "A" ? "A" : "";
    if (entry.nota_referencia || entry.asistencia) meta.evalMeta[evalId] = entry;
    else delete meta.evalMeta[evalId];
    writeMvpMeta(meta);
  }
  function syncMvpPeriodToGradeConfig() {
    // Mantiene compatibilidad: la config global de notas refleja el período activo.
    const p = getActivePeriod();
    const store = readGradeConfigStore();
    store.global = { scale: [10,20,100].includes(Number(p.escala_max)) ? Number(p.escala_max) : 20, passing: round2(clamp(Number(p.nota_minima_aprob) || 10, 0, [10,20,100].includes(Number(p.escala_max)) ? Number(p.escala_max) : 20)) };
    writeGradeConfigStore(store);
  }

  // Nota actual rápida: store local independiente (storage.js no conoce este campo).
  const CURRENT_GRADE_KEY = "cursia.grade.current.v1";
  function sanitizeCurrentGrades(parsed) {
    const out = {};
    if (!isPlainObject(parsed)) return out;
    for (const [id, v] of Object.entries(parsed)) {
      if (typeof id !== "string" || !id) continue;
      if (typeof v !== "number" && typeof v !== "string") continue;
      if (v === null || v === undefined || v === "") continue;
      const n = Number(v);
      if (Number.isFinite(n)) out[id] = n;
    }
    return out;
  }
  function readCurrentGradeStore() {
    return readLocalJson(CURRENT_GRADE_KEY, {}, sanitizeCurrentGrades);
  }
  function getCurrentGradeValue(subjectId) {
    if (!subjectId) return null;
    const v = readCurrentGradeStore()[subjectId];
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    const scale = getScaleForSubject(subjectId);
    return clamp(n, 0, scale);
  }
  function setCurrentGradeValue(subjectId, value) {
    if (!subjectId) return;
    const store = readCurrentGradeStore();
    if (value === null) delete store[subjectId];
    else store[subjectId] = round2(clamp(value, 0, getScaleForSubject(subjectId)));
    writeLocalJson(CURRENT_GRADE_KEY, store);
  }

  // -------------------- State --------------------
  // Se carga de forma asíncrona en init() (IndexedDB principal + espejo localStorage).
  let state = defaultState();
  let currentView = "hoy"; // hoy | materias | resumen | materiaDetail
  let currentSubjectId = null;
  let survivalMode = false;
  let editingEvalId = null;
  let editingScheduleId = null;
  let confirmCallback = null;
  let notesSaveTimer = null;
  let notesDirty = false;
  let notesSubjectId = null;
  let notesPendingText = "";
  let pendingPersists = 0;
  let stateHydrated = false;
  let lastStorageToastAt = 0;
  let lastSaveResult = null;
  let onboardingStep = 0;
  let hoySubjectFilter = "all"; // "all" | "risk" | "critical" | "s:<id>"
  let hoyFilterQuery = "";
  // -------------------- DOM helpers --------------------
  const $ = (id) => document.getElementById(id);
  const q = (sel, ctx = document) => ctx.querySelector(sel);
  const qa = (sel, ctx = document) => Array.from(ctx.querySelectorAll(sel));

  const dom = {
    // top
    brandHome: $("brandHome"),
    brandSub: $("brandSub"),
    brandAvatar: $("brandAvatar"),
    brandAvatarImg: $("brandAvatarImg"),
    brandAvatarFallback: $("brandAvatarFallback"),
    quickFilterBtn: $("quickFilterBtn"),
    quickFilterBar: $("quickFilterBar"),
    quickFilterInput: $("quickFilterInput"),
    quickFilterClearBtn: $("quickFilterClearBtn"),
    survivalToggle: $("survivalToggle"),
    survivalBanner: $("survivalBanner"),
    survivalBannerClose: $("survivalBannerClose"),
    // onboarding
    onboardingOverlay: $("onboardingOverlay"),
    onboardingSkip: $("onboardingSkip"),
    onboardingBack: $("onboardingBack"),
    onboardingNext: $("onboardingNext"),
    onboardingSteps: $("onboardingSteps"),
    // acceso
    authOverlay: $("authOverlay"),
    authUserInput: $("authUserInput"),
    authPasswordInput: $("authPasswordInput"),
    authTogglePass: $("authTogglePass"),
    authSubmitBtn: $("authSubmitBtn"),
    authError: $("authError"),
    authHint: $("authHint"),
    authLicenseUser: $("authLicenseUser"),
    authLogoutBtn: $("authLogoutBtn"),
    cloudBackupSaveBtn: $("cloudBackupSaveBtn"),
    cloudBackupLoadBtn: $("cloudBackupLoadBtn"),
    cloudBackupMeta: $("cloudBackupMeta"),
    cloudBackupError: $("cloudBackupError"),
    reopenOnboardingBtn: $("reopenOnboardingBtn"),
    // views
    viewHoy: $("viewHoy"),
    viewMaterias: $("viewMaterias"),
    viewMateriaDetail: $("viewMateriaDetail"),
    viewResumen: $("viewResumen"),
    // hoy
    hoyEyebrow: $("hoyEyebrow"),
    hoyTitle: $("hoyTitle"),
    hoySubtitle: $("hoySubtitle"),
    hoyDatePill: $("hoyDatePill"),
    heroCaption: $("heroCaption"),
    heroSecondary: $("heroSecondary"),
    heroRingFill: $("heroRingFill"),
    heroRingLabel: $("heroRingLabel"),
    heroAverage: $("heroAverage"),
    heroApproved: $("heroApproved"),
    heroRisk: $("heroRisk"),
    hoySubjectsCount: $("hoySubjectsCount"),
    hoyUpcomingCount: $("hoyUpcomingCount"),
    hoyFocusCount: $("hoyFocusCount"),
    focusPanel: $("focusPanel"),
    hoyMoreFold: $("hoyMoreFold"),
    upcomingSection: $("upcomingSection"),
    pendingHoySection: $("pendingHoySection"),
    focusTitle: $("focusTitle"),
    focusSubtitle: $("focusSubtitle"),
    focusBlock: $("focusBlock"),
    nextClassBlock: $("nextClassBlock"),
    survivalPanel: $("survivalPanel"),
    survivalPanelSubtitle: $("survivalPanelSubtitle"),
    survivalBlock: $("survivalBlock"),
    openSurvivalFocusBtn: $("openSurvivalFocusBtn"),
    upcomingCountBadge: $("upcomingCountBadge"),
    upcomingList: $("upcomingList"),
    upcomingEmpty: $("upcomingEmpty"),
    addScheduleBtn: $("addScheduleBtn"),
    importScheduleBtn: $("importScheduleBtn"),
    scheduleWeek: $("scheduleWeek"),
    scheduleEmpty: $("scheduleEmpty"),
    // materias
    materiasSubtitle: $("materiasSubtitle"),
    statSubjects: $("statSubjects"),
    statAverage: $("statAverage"),
    statAtRisk: $("statAtRisk"),
    subjectList: $("subjectList"),
    subjectCount: $("subjectCount"),
    emptySubjects: $("emptySubjects"),
    addSubjectFab: $("addSubjectFab"),
    emptyAddSubjectBtn: $("emptyAddSubjectBtn"),
    // detail
    backToMaterias: $("backToMaterias"),
    deleteSubjectBtn: $("deleteSubjectBtn"),
    detailSubjectName: $("detailSubjectName"),
    editSubjectNameBtn: $("editSubjectNameBtn"),
    toggleSubjectHiddenBtn: $("toggleSubjectHiddenBtn"),
    exportSummaryBtn: $("exportSummaryBtn"),
    detailCurrentGrade: $("detailCurrentGrade"),
    detailGradeScale: $("detailGradeScale"),
    gradeScaleSelect: $("gradeScaleSelect"),
    gradePassingInput: $("gradePassingInput"),
    gradeModeSelect: $("gradeModeSelect"),
    gradeDecimalsSelect: $("gradeDecimalsSelect"),
    attendanceDisplaySelect: $("attendanceDisplaySelect"),
    swCacheInfo: $("swCacheInfo"),
    gradeConfigScope: $("gradeConfigScope"),
    gradeBigLabel: $("gradeBigLabel"),
    detailPrevPoints: $("detailPrevPoints"),
    detailProjection: $("detailProjection"),
    modeConsistencyWarning: $("modeConsistencyWarning"),
    gradeCalcResult: $("gradeCalcResult"),
    rescueLine: $("rescueLine"),
    detailEvaluatedPct: $("detailEvaluatedPct"),
    detailRemainingPct: $("detailRemainingPct"),
    detailProgressFill: $("detailProgressFill"),
    neededIndicator: $("neededIndicator"),
    neededIndicatorText: $("neededIndicatorText"),
    evalList: $("evalList"),
    evalEmpty: $("evalEmpty"),
    addEvalBtn: $("addEvalBtn"),
    weightWarning: $("weightWarning"),
    notesTextarea: $("notesTextarea"),
    notesSaveHint: $("notesSaveHint"),
    linksList: $("linksList"),
    linkLabelInput: $("linkLabelInput"),
    linkUrlInput: $("linkUrlInput"),
    addLinkBtn: $("addLinkBtn"),
    linkError: $("linkError"),
    // resumen
    sumSubjects: $("sumSubjects"),
    sumAverage: $("sumAverage"),
    sumApproved: $("sumApproved"),
    sumAtRisk: $("sumAtRisk"),
    sumUpcoming: $("sumUpcoming"),
    sumNextEval: $("sumNextEval"),
    sumNextEvalMeta: $("sumNextEvalMeta"),
    sumTodayBlocks: $("sumTodayBlocks"),
    sumTodayBlocksMeta: $("sumTodayBlocksMeta"),
    resumenUndoImportBtn: $("resumenUndoImportBtn"),
    profileAvatar: $("profileAvatar"),
    profileAvatarImg: $("profileAvatarImg"),
    profileAvatarFallback: $("profileAvatarFallback"),
    profilePhotoInput: $("profilePhotoInput"),
    removeProfilePhotoBtn: $("removeProfilePhotoBtn"),
    sumProgress: $("sumProgress"),
    semesterBars: $("semesterBars"),
    profileNameInput: $("profileNameInput"),
    modeDarkBtn: $("modeDarkBtn"),
    modeLightBtn: $("modeLightBtn"),

    exportJsonBtn: $("exportJsonBtn"),
    importJsonBtn: $("importJsonBtn"),
    importJsonInput: $("importJsonInput"),
    backupHint: $("backupHint"),
    saveStatus: $("saveStatus"),
    saveStatusText: $("saveStatusText"),
    saveStatusTime: $("saveStatusTime"),
    diagnosticsBtn: $("diagnosticsBtn"),
    diagnosticsPanel: $("diagnosticsPanel"),
    diagnosticsContent: $("diagnosticsContent"),
    diagnosticsExportBtn: $("diagnosticsExportBtn"),
    // nav
    navHoy: $("navHoy"),
    navMaterias: $("navMaterias"),
    navResumen: $("navResumen"),
    navAddFab: $("navAddFab"),
    subjectChipsBar: $("subjectChipsBar"),
    hoySubjectsList: $("hoySubjectsList"),
    hoySubjectsEmpty: $("hoySubjectsEmpty"),
    hoySubjectsCountBadge: $("hoySubjectsCountBadge"),
    hoyEmptyAddSubjectBtn: $("hoyEmptyAddSubjectBtn"),
    radarAvg: $("radarAvg"),
    radarCount: $("radarCount"),
    radarOk: $("radarOk"),
    radarRisk: $("radarRisk"),
    radarCritical: $("radarCritical"),
    radarNote: $("radarNote"),
    openQuickAddBtn: $("openQuickAddBtn"),
    // subject modal
    subjectModal: $("subjectModal"),
    subjectModalTitle: $("subjectModalTitle"),
    closeSubjectModal: $("closeSubjectModal"),
    cancelSubjectModal: $("cancelSubjectModal"),
    saveSubjectModal: $("saveSubjectModal"),
    subjectNameInput: $("subjectNameInput"),
    subjectNameError: $("subjectNameError"),
    // eval modal
    evalModal: $("evalModal"),
    evalModalTitle: $("evalModalTitle"),
    closeEvalModal: $("closeEvalModal"),
    cancelEvalModal: $("cancelEvalModal"),
    saveEvalModal: $("saveEvalModal"),
    evalNameInput: $("evalNameInput"),
    evalWeightInput: $("evalWeightInput"),
    evalGradeInput: $("evalGradeInput"),
    evalDateInput: $("evalDateInput"),
    evalTypeInput: $("evalTypeInput"),
    evalRefInput: $("evalRefInput"),
    evalError: $("evalError"),
    evalQuickTitle: $("evalQuickTitle"),
    evalQuickWeight: $("evalQuickWeight"),
    evalQuickGrade: $("evalQuickGrade"),
    evalQuickAddBtn: $("evalQuickAddBtn"),
    evalQuickError: $("evalQuickError"),
    evalQuickChips: $("evalQuickChips"),
    // quick add
    quickAddModal: $("quickAddModal"),
    closeQuickAddModal: $("closeQuickAddModal"),
    cancelQuickAddModal: $("cancelQuickAddModal"),
    saveQuickAddModal: $("saveQuickAddModal"),
    qaSubjectSelect: $("qaSubjectSelect"),
    qaSubjectHint: $("qaSubjectHint"),
    qaEvalSelect: $("qaEvalSelect"),
    qaEvalHint: $("qaEvalHint"),
    qaGradeInput: $("qaGradeInput"),
    qaGradeHint: $("qaGradeHint"),
    qaNewEvalName: $("qaNewEvalName"),
    qaNewEvalWeight: $("qaNewEvalWeight"),
    qaDateInput: $("qaDateInput"),
    qaError: $("qaError"),
    // periodo
    periodNameInput: $("periodNameInput"),
    periodModeSelect: $("periodModeSelect"),
    lastBackupHint: $("lastBackupHint"),
    periodScaleSelect: $("periodScaleSelect"),
    periodPassingInput: $("periodPassingInput"),
    savePeriodConfigBtn: $("savePeriodConfigBtn"),
    periodConfigHint: $("periodConfigHint"),
    // pendientes (entregas y exámenes)
    pendingListHoy: $("pendingListHoy"),
    pendingEmptyHoy: $("pendingEmptyHoy"),
    pendingCountHoy: $("pendingCountHoy"),
    addPendingHoyBtn: $("addPendingHoyBtn"),
    exportIcsHoyBtn: $("exportIcsHoyBtn"),
    pendingListSubject: $("pendingListSubject"),
    pendingEmptySubject: $("pendingEmptySubject"),
    addPendingSubjectBtn: $("addPendingSubjectBtn"),
    exportIcsSubjectBtn: $("exportIcsSubjectBtn"),
    pendingModal: $("pendingModal"),
    pendingModalTitle: $("pendingModalTitle"),
    pendingSubjectSelect: $("pendingSubjectSelect"),
    pendingTitleInput: $("pendingTitleInput"),
    pendingDueDateInput: $("pendingDueDateInput"),
    pendingDoneInput: $("pendingDoneInput"),
    pendingError: $("pendingError"),
    closePendingModal: $("closePendingModal"),
    cancelPendingModal: $("cancelPendingModal"),
    savePendingModal: $("savePendingModal"),
    deletePendingModal: $("deletePendingModal"),
    // schedule modal
    scheduleModal: $("scheduleModal"),
    scheduleModalTitle: $("scheduleModalTitle"),
    closeScheduleModal: $("closeScheduleModal"),
    cancelScheduleModal: $("cancelScheduleModal"),
    saveScheduleModal: $("saveScheduleModal"),
    scheduleSubjectSelect: $("scheduleSubjectSelect"),
    scheduleSubjectHint: $("scheduleSubjectHint"),
    scheduleDaySelect: $("scheduleDaySelect"),
    scheduleStartInput: $("scheduleStartInput"),
    scheduleEndInput: $("scheduleEndInput"),
    scheduleRoomInput: $("scheduleRoomInput"),
    scheduleError: $("scheduleError"),
    // import schedule modal
    importScheduleModal: $("importScheduleModal"),
    importScheduleFile: $("importScheduleFile"),
    importDropzone: $("importDropzone"),
    importPickFileBtn: $("importPickFileBtn"),
    importAddInitialTask: $("importAddInitialTask"),
    undoImportBtn: $("undoImportBtn"),
    undoImportHint: $("undoImportHint"),
    pasteScheduleText: $("pasteScheduleText"),
    importPasteFallback: $("importPasteFallback"),
    pasteScheduleProcessBtn: $("pasteScheduleProcessBtn"),
    pasteScheduleExampleBtn: $("pasteScheduleExampleBtn"),
    importScheduleError: $("importScheduleError"),
    importPreview: $("importPreview"),
    closeImportScheduleModal: $("closeImportScheduleModal"),
    cancelImportScheduleModal: $("cancelImportScheduleModal"),
    confirmImportScheduleModal: $("confirmImportScheduleModal"),
    // confirm
    confirmModal: $("confirmModal"),
    confirmModalTitle: $("confirmModalTitle"),
    confirmModalMessage: $("confirmModalMessage"),
    confirmCancel: $("confirmCancel"),
    confirmOk: $("confirmOk"),
    // portal universitario
    portalOpenLink: $("portalOpenLink"),
    portalEditBtn: $("portalEditBtn"),
    portalLastVisit: $("portalLastVisit"),
    portalModal: $("portalModal"),
    portalUrlInput: $("portalUrlInput"),
    portalUrlError: $("portalUrlError"),
    closePortalModal: $("closePortalModal"),
    cancelPortalModal: $("cancelPortalModal"),
    savePortalUrlBtn: $("savePortalUrlBtn"),
    updateBanner: $("updateBanner"),
    updateAppBtn: $("updateAppBtn"),
    dismissUpdateBtn: $("dismissUpdateBtn"),
    toastContainer: $("toastContainer"),
  };

  function toast(message, type = "success") {
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    dom.toastContainer.appendChild(el);
    setTimeout(() => { el.remove(); }, 2800);
  }

  function notifyStorageError(res = {}) {
    const now = Date.now();
    if (now - lastStorageToastAt < 8000) return; // toast discreto: no repetir en cada escritura
    lastStorageToastAt = now;
    toast(
      res.blocked
        ? "Almacenamiento bloqueado en este navegador. Los cambios podrían no conservarse."
        : "No se pudo guardar. Revisa el espacio del navegador.",
      "error"
    );
  }

  function saveStatusLabel(res) {
    if (!res || res.ok === false) {
      return res && res.blocked ? "Aviso: almacenamiento restringido" : "Aviso: no se pudo guardar";
    }
    const partial = res.mirrored && (!res.mirrored.indexeddb || !res.mirrored.localStorage);
    if (partial) return res.primary === "localStorage" ? "Solo respaldo local" : "Guardado parcial";
    if (res.primary === "localStorage") return "Respaldo local";
    return "Guardado";
  }

  let saveStatusHideTimer = null;
  let saveStatusInitialized = false;
  function setSaveStatus(res) {
    lastSaveResult = res || null;
    if (!dom.saveStatus) return;
    const ok = !!(res && res.ok);
    const blocked = !!(res && res.blocked);
    const localOnly = ok && res.primary === "localStorage";
    const variant = (!ok || blocked) ? "warn" : (localOnly ? "local" : "ok");
    const stateChanged = saveStatusInitialized && dom.saveStatus.dataset.variant !== variant;
    saveStatusInitialized = true;
    dom.saveStatus.dataset.variant = variant;
    const label = saveStatusLabel(res);
    const timeLabel = new Date().toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
    const fullLabel = ok ? `${label} · ${timeLabel}` : label;
    dom.saveStatus.className = `save-status is-${variant}`;
    dom.saveStatus.setAttribute("aria-label", fullLabel);
    dom.saveStatus.title = fullLabel;
    if (dom.saveStatusText) dom.saveStatusText.textContent = label;
    if (dom.saveStatusTime) {
      dom.saveStatusTime.textContent = ok ? timeLabel : "";
      dom.saveStatusTime.hidden = !ok;
    }
    // Solo mostrar el estado cuando cambia o hay un aviso; "Guardado" estable permanece oculto.
    if (saveStatusHideTimer) clearTimeout(saveStatusHideTimer);
    if (!ok || blocked || stateChanged) {
      dom.saveStatus.classList.add("is-visible");
      dom.saveStatus.removeAttribute("aria-hidden");
      if (ok && !blocked) {
        saveStatusHideTimer = setTimeout(() => {
          dom.saveStatus.classList.remove("is-visible");
          dom.saveStatus.setAttribute("aria-hidden", "true");
        }, 2200);
      }
    } else {
      dom.saveStatus.classList.remove("is-visible");
      dom.saveStatus.setAttribute("aria-hidden", "true");
    }
  }

  function isQuotaError(err) {
    if (!err) return false;
    const name = String(err.name || "");
    return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED" || /quota/i.test(String(err.message || ""));
  }

  async function persist() {
    pendingPersists++;
    try {
      const res = await saveState(state);
      setSaveStatus(res);
      if (!res.ok) notifyStorageError(res);
      return res;
    } catch (e) {
      console.error("Error inesperado al guardar:", e);
      // QuotaExceededError explícito: bloquea el guardado y avisa (no finge éxito).
      const res = { ok: false, error: e, blocked: isQuotaError(e) };
      setSaveStatus(res);
      notifyStorageError(res);
      return res;
    } finally {
      pendingPersists = Math.max(0, pendingPersists - 1);
    }
  }

  // Espejo síncrono de emergencia: útil al cerrar la pestaña o en WebView.
  function persistSyncFallback() {
    try {
      const res = saveStateLocalOnly(state);
      setSaveStatus(res);
      if (!res.ok) notifyStorageError(res);
      return res;
    } catch (e) {
      console.error("Error en guardado síncrono:", e);
      const res = { ok: false, error: e };
      setSaveStatus(res);
      notifyStorageError({ blocked: false });
      return res;
    }
  }

  function getSubjectById(id) {
    return state.subjects.find((s) => s.id === id) || null;
  }
  // -------------------- Calculations --------------------
  function calcSubjectStats(subject) {
    const evals = (subject && subject.evaluations) || [];
    const scale = getScaleForSubject(subject && subject.id);
    const passing = getPassingGradeForSubject(subject && subject.id);
    const mode = getSubjectCalcMode(subject && subject.id);

    // Acumuladores de ambos modos (para comparar y avisar diferencias).
    let pesoEvaluado = 0;
    let acumuladoPorcentual = 0;
    let pesoTotalPlan = 0;
    let pendingWeightSum = 0;
    let sumaEquitativa = 0;
    let countNumericas = 0;
    let countPendientes = 0;
    let countAsistencia = 0;

    for (const ev of evals) {
      // Asistencia ("A"): no cuenta para promedio, acumulado ni plan.
      if (ev && ev.id && getEvalAttendance(ev.id) === "A") { countAsistencia++; continue; }
      const wRaw = Number(ev && ev.weight);
      const w = Number.isFinite(wRaw) ? clamp(wRaw, 0, 1000) : 0;
      pesoTotalPlan += w;
      const gRaw = ev ? ev.grade : null;
      const isNumeric = gRaw !== null && gRaw !== undefined && gRaw !== "" && Number.isFinite(Number(gRaw));
      if (isNumeric) {
        const g = clamp(Number(gRaw), 0, scale);
        pesoEvaluado += w;
        acumuladoPorcentual += (g * w) / 100;
        sumaEquitativa += g;
        countNumericas++;
      } else {
        pendingWeightSum += w;
        countPendientes++;
      }
    }

    pesoEvaluado = round2(pesoEvaluado);
    pesoTotalPlan = round2(pesoTotalPlan);
    acumuladoPorcentual = round2(acumuladoPorcentual);
    const promedioEquitativo = countNumericas ? round2(sumaEquitativa / countNumericas) : 0;
    const sumaAcumulada = round2(sumaEquitativa);

    // Aviso de plan incompleto (no bloqueante).
    let planCompleto = true;
    let planIncompletoAviso = "";
    if (Math.abs(pesoTotalPlan - 100) > 0.01) {
      planCompleto = false;
      planIncompletoAviso = `Plan suma ${formatPct(pesoTotalPlan)}%`;
    }

    let acumuladoActual;
    let pesoEvaluadoActivo;
    let pesoPendiente;
    let notaMinimaNecesaria = null;
    let neededStatus = "none";

    if (mode === "equitativo") {
      const totalParaPromedio = countNumericas + countPendientes;
      acumuladoActual = promedioEquitativo;
      pesoEvaluadoActivo = totalParaPromedio > 0 ? round2((countNumericas / totalParaPromedio) * 100) : 0;
      pesoPendiente = totalParaPromedio > 0 ? round2((countPendientes / totalParaPromedio) * 100) : 0;
      if (countPendientes === 0) {
        neededStatus = countNumericas ? (promedioEquitativo >= passing ? "done_pass" : "done_fail") : "none";
      } else {
        const rawNeeded = ((passing * totalParaPromedio) - sumaEquitativa) / countPendientes;
        notaMinimaNecesaria = Number.isFinite(rawNeeded) ? round2(rawNeeded) : null;
        if (notaMinimaNecesaria === null) neededStatus = "none";
        else if (notaMinimaNecesaria <= 0) neededStatus = "ok";
        else if (notaMinimaNecesaria <= scale) neededStatus = "possible";
        else neededStatus = "impossible";
      }
    } else {
      acumuladoActual = acumuladoPorcentual;
      pesoEvaluadoActivo = pesoEvaluado;
      if (pendingWeightSum > 0.0001) {
        pesoPendiente = round2(clamp(pendingWeightSum, 0, 1000));
      } else if (pesoTotalPlan < 99.99) {
        pesoPendiente = round2(clamp(100 - pesoTotalPlan, 0, 100));
      } else {
        pesoPendiente = 0;
      }
      if (pesoPendiente <= 0.0001) {
        neededStatus = acumuladoActual >= passing ? "done_pass" : "done_fail";
        pesoPendiente = 0;
      } else {
        const rawNeeded = ((passing - acumuladoActual) * 100) / pesoPendiente;
        notaMinimaNecesaria = Number.isFinite(rawNeeded) ? round2(rawNeeded) : null;
        if (notaMinimaNecesaria === null) neededStatus = "none";
        else if (notaMinimaNecesaria <= 0) neededStatus = "ok";
        else if (notaMinimaNecesaria <= scale) neededStatus = "possible";
        else neededStatus = "impossible";
      }
    }

    // Proyección final: mantiene el ritmo actual en lo que falta.
    let proyeccionFinal = null;
    let proyeccionFinalRaw = null;
    if (mode === "equitativo") {
      if (countNumericas > 0) {
        const total = countNumericas + countPendientes;
        proyeccionFinalRaw = total > 0 ? (sumaEquitativa + promedioEquitativo * countPendientes) / total : promedioEquitativo;
        proyeccionFinal = round2(proyeccionFinalRaw);
      }
    } else if (pesoEvaluado > 0) {
      proyeccionFinalRaw = clamp(acumuladoActual + (acumuladoActual / pesoEvaluado) * pesoPendiente, 0, scale);
      proyeccionFinal = round2(proyeccionFinalRaw);
    }

    // Comparación entre modos cuando el plan suma 100%.
    const diferenciaModos = (Math.abs(pesoTotalPlan - 100) <= 0.01 && countNumericas > 0)
      ? round2(acumuladoPorcentual - promedioEquitativo)
      : null;

    const remainingWeight = round2(clamp(pesoPendiente, 0, 1000));
    const weightOver = pesoTotalPlan > 100.01;

    return {
      // nombres spec
      mode,
      pesoEvaluado: pesoEvaluadoActivo,
      pesoTotalPlan,
      acumuladoActual,
      pesoPendiente: remainingWeight,
      notaMinimaNecesaria,
      planCompleto,
      planIncompletoAviso,
      // portal / equitativo
      sumaAcumulada,
      promedioEquitativo,
      countNumericas,
      countPendientes,
      countAsistencia,
      proyeccionFinal,
      proyeccionFinalRaw,
      diferenciaModos,
      acumuladoPorcentual,
      // compat con el resto de la app
      evaluatedWeight: pesoEvaluadoActivo,
      totalWeight: pesoTotalPlan,
      currentGrade: acumuladoActual,
      remainingWeight,
      neededOnRemaining: notaMinimaNecesaria,
      neededStatus,
      gradedCount: countNumericas,
      totalCount: evals.length,
      passing,
      scale,
      weightOver
    };
  }

  function getSubjectStatusInfo(subject) {
    const stats = calcSubjectStats(subject);
    const passing = Number.isFinite(stats.passing) ? stats.passing : PASSING_GRADE;
    const scale = Number.isFinite(stats.scale) ? stats.scale : 20;
    let tone = "neutral";
    let label = "Sin notas";
    let statusKey = "none";

    const hasGrades = stats.gradedCount > 0;
    const hasEvals = stats.totalCount > 0;
    const muestraBaja = hasGrades && stats.pesoEvaluado < 25 && stats.pesoPendiente > 0.0001 && stats.neededStatus !== "ok" && stats.neededStatus !== "impossible";

    if (!hasEvals && !hasGrades) {
      tone = "neutral"; label = "Sin notas"; statusKey = "empty";
    } else if (!hasGrades) {
      tone = "neutral"; label = "Sin notas"; statusKey = "fresh";
    } else if (stats.neededStatus === "done_pass" || (stats.pesoPendiente <= 0.0001 && stats.acumuladoActual >= passing)) {
      tone = "good"; label = "Aprobado"; statusKey = "passed";
    } else if (stats.neededStatus === "done_fail" || (stats.pesoPendiente <= 0.0001 && stats.acumuladoActual < passing)) {
      tone = "bad"; label = "Reprobado"; statusKey = "failed";
    } else if (stats.neededStatus === "ok") {
      tone = "good"; label = "Asegurada"; statusKey = "secured";
    } else if (stats.neededStatus === "impossible") {
      // ni con escala_max en lo pendiente alcanza
      tone = "bad"; label = "Fuera de alcance"; statusKey = "critical";
    } else if (muestraBaja) {
      // evitar castigo falso al inicio
      tone = "neutral"; label = "Poca muestra"; statusKey = "low_sample";
    } else if (stats.neededStatus === "possible") {
      // margen ajustado vs nota_minima_aprob => En riesgo; cómodo => Al día
      const needed = Number(stats.notaMinimaNecesaria);
      const tight = Number.isFinite(needed) && needed > (passing * 0.85);
      if (tight) { tone = "warn"; label = "En riesgo"; statusKey = "risk"; }
      else { tone = "good"; label = "Al día"; statusKey = "on_track"; }
    } else {
      tone = "neutral"; label = "Sin notas"; statusKey = "none";
    }

    let gradeTone = "neutral";
    if (!hasGrades) gradeTone = "neutral";
    else if (stats.acumuladoActual >= passing) gradeTone = "good";
    else if (stats.acumuladoActual >= passing * 0.8) gradeTone = "warn";
    else gradeTone = "bad";

    const neededText = buildNeededShortText(stats, { label, statusKey });
    const meta = getSubjectMeta(subject && subject.id);
    return { stats, tone, label, gradeTone, statusKey, neededText, passing, scale, notasOcultas: meta.notas_ocultas === true };
  }

  function buildNeededShortText(stats, ctx = {}) {
    const needed = stats.notaMinimaNecesaria ?? stats.neededOnRemaining;
    const min = `${formatGradeShort(stats.passing)}/${formatGradeShort(stats.scale)}`;
    const restante = `${formatPct(clamp(stats.pesoPendiente,0,100))}%`;
    switch (stats.neededStatus) {
      case "fresh": return `Necesitas ${fmtGrade(stats.passing)} en el ${restante} restante`;
      case "ok": return `Aprobación asegurada (mín. ${min})`;
      case "possible":
        if (ctx.statusKey === "low_sample") return `Poca muestra (${formatPct(stats.pesoEvaluado)}% evaluado)`;
        if (stats.mode === "equitativo") return `Necesitas ${fmtGrade(needed)} en ${stats.countPendientes} restante(s)`;
        return `Necesitas ${fmtGrade(needed)} en el ${restante} restante`;
      case "impossible":
        if (ctx.statusKey === "fresh") return "Agrega notas para calcular";
        return `Ni con ${formatGradeShort(stats.scale)} llegas (techo insuficiente)`;
      case "done_pass": return `Aprobada con ${fmtGrade(stats.acumuladoActual)}`;
      case "done_fail": return `Cerrada en ${fmtGrade(stats.acumuladoActual)} (mín. ${min})`;
      default: return "Agrega evaluaciones para calcular";
    }
  }

  function getAllEvaluationsWithSubject() {
    const items = [];
    for (const subject of state.subjects) {
      for (const ev of (subject.evaluations || [])) {
        items.push({ subject, eval: ev });
      }
    }
    return items;
  }

  function getUpcomingEvaluations(withinDays = 7) {
    const today = todayISO();
    const limit = addDaysISO(today, withinDays);
    return getAllEvaluationsWithSubject()
      .filter((x) => x.eval.date && x.eval.date >= today && x.eval.date <= limit)
      .sort((a, b) => a.eval.date.localeCompare(b.eval.date) || a.subject.name.localeCompare(b.subject.name, "es"));
  }

  function getGlobalNextEvaluation() {
    const today = todayISO();
    let best = null;
    for (const subject of state.subjects) {
      for (const ev of (subject.evaluations || [])) {
        if (!ev.date || ev.date < today) continue;
        if (!best || ev.date < best.eval.date || (ev.date === best.eval.date && (ev.type === "exam" && best.eval.type !== "exam"))) {
          best = { subject, eval: ev };
        }
      }
    }
    return best;
  }

  function getSurvivalTarget() {
    const next = getGlobalNextEvaluation();
    if (!next) return null;
    return { subjectId: next.subject.id, eval: next.eval, subject: next.subject };
  }
  // -------------------- Theme --------------------
  function applyTheme() {
    const mode = state.settings?.themeMode === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", mode);
    // El acento es fijo (Zafiro & Hielo); se ignora cualquier valor guardado previo.
    document.documentElement.removeAttribute("data-accent");
    // update meta theme-color
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", mode === "light" ? "#1E40AF" : "#0F172A");
  }

  function setThemeMode(mode) {
    state.settings = state.settings || {};
    state.settings.themeMode = mode === "light" ? "light" : "dark";
    applyTheme();
    persist();
    render();
  }


  // -------------------- Acceso (usuario + contraseña) --------------------
  async function initAuthGate() {
    getDeviceId(); // asegura un ID persistente por dispositivo
    const session = await getActiveSession();
    renderAuthLicense();
    if (session) { hideAuthScreen(); return true; }
    showAuthScreen();
    return false;
  }

  function showAuthScreen() {
    if (!dom.authOverlay) return;
    dom.authOverlay.hidden = false;
    document.body.classList.add("auth-open");
    if (dom.authError) dom.authError.textContent = "";
    if (dom.authHint) {
      dom.authHint.textContent = isDevBypass()
        ? "Modo desarrollo activo (sin servidor)."
        : "Si ya iniciaste sesión antes, la app abre sin conexión.";
    }
    setTimeout(() => { if (dom.authUserInput) dom.authUserInput.focus(); }, 80);
  }

  function hideAuthScreen() {
    if (!dom.authOverlay) return;
    dom.authOverlay.hidden = true;
    document.body.classList.remove("auth-open");
    if (dom.authPasswordInput) { dom.authPasswordInput.value = ""; dom.authPasswordInput.type = "password"; }
    if (dom.authTogglePass) { dom.authTogglePass.textContent = "Ver"; dom.authTogglePass.setAttribute("aria-pressed", "false"); }
    if (dom.authError) dom.authError.textContent = "";
  }

  async function renderAuthLicense() {
    const session = await getActiveSession();
    if (dom.authLicenseUser) dom.authLicenseUser.textContent = session ? session.username : "Sin sesión";
    if (dom.authLogoutBtn) dom.authLogoutBtn.hidden = !session;
  }

  function toggleAuthPassword() {
    if (!dom.authPasswordInput) return;
    const show = dom.authPasswordInput.type === "password";
    dom.authPasswordInput.type = show ? "text" : "password";
    if (dom.authTogglePass) {
      dom.authTogglePass.textContent = show ? "Ocultar" : "Ver";
      dom.authTogglePass.setAttribute("aria-pressed", show ? "true" : "false");
    }
  }

  async function handleAuthSubmit() {
    if (!dom.authSubmitBtn || dom.authSubmitBtn.disabled) return;
    if (dom.authError) dom.authError.textContent = "";
    const original = dom.authSubmitBtn.textContent;
    dom.authSubmitBtn.disabled = true;
    dom.authSubmitBtn.textContent = "Ingresando…";
    try {
      await login(dom.authUserInput ? dom.authUserInput.value : "", dom.authPasswordInput ? dom.authPasswordInput.value : "");
      hideAuthScreen();
      renderAuthLicense();
      if (!state.settings?.onboardingDone) openOnboarding(0);
      toast("Acceso concedido.", "success");
    } catch (e) {
      if (dom.authError) dom.authError.textContent = sanitizeServerText((e && e.message) || "No se pudo iniciar sesión.", 200);
    } finally {
      dom.authSubmitBtn.disabled = false;
      dom.authSubmitBtn.textContent = original;
    }
  }

  function handleLogout() {
    clearSession();
    renderAuthLicense();
    showAuthScreen();
    toast("Sesión cerrada. Tus materias siguen guardadas.", "success");
  }

  // -------------------- Onboarding --------------------
  function getOnboardingSteps() {
    return Array.from(document.querySelectorAll("[data-onboarding-step]"));
  }
  function renderOnboarding() {
    const steps = getOnboardingSteps();
    steps.forEach((el, i) => { el.hidden = i !== onboardingStep; });
    const chips = Array.from(document.querySelectorAll("[data-step-dot]"));
    chips.forEach((chip, i) => {
      const active = i === onboardingStep;
      chip.classList.toggle("active", active);
      chip.classList.toggle("done", i < onboardingStep);
      chip.setAttribute("aria-selected", active ? "true" : "false");
    });
    if (dom.onboardingBack) dom.onboardingBack.style.visibility = onboardingStep === 0 ? "hidden" : "visible";
    if (dom.onboardingNext) dom.onboardingNext.textContent = "Empezar ahora";
  }
  function openOnboarding(step) {
    onboardingStep = typeof step === "number" ? step : 0;
    if (dom.onboardingOverlay) dom.onboardingOverlay.hidden = false;
    document.body.classList.add("modal-open");
    renderOnboarding();
  }
  function closeOnboarding(markDone) {
    if (dom.onboardingOverlay) dom.onboardingOverlay.hidden = true;
    // only remove modal-open if no other modal is open
    const anyModalOpen = [dom.subjectModal, dom.evalModal, dom.scheduleModal, dom.confirmModal, dom.importScheduleModal, dom.quickAddModal].some(m => m && !m.hidden);
    if (!anyModalOpen) document.body.classList.remove("modal-open");
    if (markDone) {
      state.settings = state.settings || {};
      state.settings.onboardingDone = true;
      persist();
    }
  }
  function nextOnboarding() {
    closeOnboarding(true);
  }
  function prevOnboarding() {
    if (onboardingStep > 0) { onboardingStep -= 1; renderOnboarding(); }
  }
  // -------------------- Navigation / Views --------------------
  function showView(viewName, options = {}) {
    currentView = viewName;
    dom.viewHoy.hidden = viewName !== "hoy";
    dom.viewMaterias.hidden = viewName !== "materias";
    dom.viewMateriaDetail.hidden = viewName !== "materiaDetail";
    dom.viewResumen.hidden = viewName !== "resumen";

    const isHoy = viewName === "hoy";
    const isMaterias = viewName === "materias" || viewName === "materiaDetail";
    const isResumen = viewName === "resumen";
    dom.navHoy.classList.toggle("active", isHoy);
    dom.navMaterias.classList.toggle("active", isMaterias);
    dom.navResumen.classList.toggle("active", isResumen);
    dom.navHoy.setAttribute("aria-current", isHoy ? "page" : "false");
    dom.navMaterias.setAttribute("aria-current", isMaterias ? "page" : "false");
    dom.navResumen.setAttribute("aria-current", isResumen ? "page" : "false");

    if (!options.preserveScroll) window.scrollTo({ top: 0, behavior: "instant" });
    render();
  }

  function render() {
    renderSurvivalBanner();
    syncTopbar();
    if (currentView === "hoy") renderHoy();
    if (currentView === "materias") renderMaterias();
    if (currentView === "materiaDetail") renderMateriaDetail();
    if (currentView === "resumen") renderResumen();
  }

  function getProfileInitials() {
    const name = (state.profile?.name || "").trim();
    if (!name) return "U";
    const parts = name.split(/\s+/).filter(Boolean);
    const first = parts[0]?.[0] || "U";
    const second = parts.length > 1 ? (parts[1]?.[0] || "") : "";
    return (first + second).toUpperCase();
  }

  function syncProfileAvatarUI() {
    const photo = (state.profile?.photoDataUrl || "").trim();
    const initials = getProfileInitials();

    if (dom.profileAvatarFallback) dom.profileAvatarFallback.textContent = initials;
    if (dom.brandAvatarFallback) dom.brandAvatarFallback.textContent = initials;

    const hasPhoto = !!photo;
    if (dom.profileAvatarImg) {
      dom.profileAvatarImg.src = hasPhoto ? photo : "";
      dom.profileAvatarImg.hidden = !hasPhoto;
    }
    if (dom.brandAvatarImg) {
      dom.brandAvatarImg.src = hasPhoto ? photo : "";
      dom.brandAvatarImg.hidden = !hasPhoto;
    }
    if (dom.profileAvatarFallback) dom.profileAvatarFallback.hidden = hasPhoto;
    if (dom.brandAvatarFallback) dom.brandAvatarFallback.hidden = hasPhoto;
  }

  function getDisplayFirstName() {
    const name = (state.profile?.name || "").trim();
    if (!name) return "";
    // Quita separadores finales tipo "Juancho/" del saludo.
    return name.split(/\s+/)[0].replace(/[/\\|,;:·-]+$/g, "");
  }

  function syncTopbar() {
    const firstName = getDisplayFirstName();
    // brandSub may not exist in the redesigned topbar; guard to avoid breaking.
    if (dom.brandSub) dom.brandSub.textContent = firstName ? `Hola, ${firstName}` : "Tu semestre, bajo control";
    if (dom.hoyTitle) dom.hoyTitle.textContent = firstName ? `Hola, ${firstName}` : "Hola";
    syncProfileAvatarUI();
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("No se pudo leer la imagen."));
      reader.readAsDataURL(file);
    });
  }

  function loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("No se pudo cargar la imagen."));
      img.src = dataUrl;
    });
  }

  async function processProfilePhoto(file) {
    const rawDataUrl = await readFileAsDataUrl(file);
    const img = await loadImage(rawDataUrl);
    const maxSize = 256;
    let { width, height } = img;
    if (!width || !height) throw new Error("Imagen inválida.");

    const scale = Math.min(1, maxSize / width, maxSize / height);
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No se pudo procesar la imagen.");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);
    return canvas.toDataURL("image/jpeg", 0.8);
  }

  async function handleProfilePhotoSelected(file) {
    if (!file) return;
    if (!file.type || !file.type.startsWith("image/")) {
      toast("Selecciona un archivo de imagen válido.", "error");
      return;
    }
    try {
      const dataUrl = await processProfilePhoto(file);
      state.profile = state.profile || { name: "", photoDataUrl: "" };
      state.profile.photoDataUrl = dataUrl;
      persist();
      syncProfileAvatarUI();
      renderResumen();
      toast("Foto de perfil actualizada.", "success");
    } catch (err) {
      console.error(err);
      toast("No se pudo procesar la foto.", "error");
    } finally {
      if (dom.profilePhotoInput) dom.profilePhotoInput.value = "";
    }
  }

  function removeProfilePhoto() {
    state.profile = state.profile || { name: "", photoDataUrl: "" };
    if (!state.profile.photoDataUrl) {
      syncProfileAvatarUI();
      return;
    }
    state.profile.photoDataUrl = "";
    persist();
    syncProfileAvatarUI();
    renderResumen();
    toast("Foto de perfil eliminada.", "success");
  }

  // -------------------- Survival mode --------------------
  function setSurvivalMode(on) {
    survivalMode = !!on;
    dom.survivalToggle.setAttribute("aria-pressed", String(survivalMode));
    dom.survivalToggle.classList.toggle("active", survivalMode);
    dom.survivalBanner.hidden = !survivalMode;
    render();
    if (survivalMode) toast("Modo Supervivencia activado.", "warn");
  }
  function toggleSurvivalMode() { setSurvivalMode(!survivalMode); }
  function renderSurvivalBanner() {
    dom.survivalBanner.hidden = !survivalMode;
    dom.survivalToggle.setAttribute("aria-pressed", String(survivalMode));
  }
  // -------------------- HOY --------------------
  function normalizeScheduleRows(schedule) {
    return (Array.isArray(schedule) ? schedule : []).map((it) => ({
      it,
      day: Number(it && it.day),
      start: toTimeMinutes(it && it.start),
      end: toTimeMinutes(it && it.end)
    })).filter((r) => Number.isInteger(r.day) && r.day >= 1 && r.day <= 7 && r.start !== null && (r.end === null || r.end > r.start))
      .sort((a, b) => a.day - b.day || a.start - b.start || (a.end ?? 9999) - (b.end ?? 9999));
  }

  function findNextClassSlot() {
    const now = new Date();
    const todayJs = now.getDay(); // 0 dom ... 6 sáb
    const todayDay = todayJs === 0 ? 7 : todayJs; // 1 lun ... 7 dom
    const minutes = now.getHours() * 60 + now.getMinutes();

    const rows = normalizeScheduleRows(state.schedule)
      .map((r) => ({ ...r, subject: getSubjectById(r.it && r.it.subjectId) }))
      .filter((r) => r.subject);

    const orderedDays = [];
    for (let off = 0; off < 7; off++) orderedDays.push(((todayDay - 1 + off) % 7) + 1);

    for (let offset = 0; offset < orderedDays.length; offset++) {
      const day = orderedDays[offset];
      const dayRows = rows.filter((r) => r.day === day);
      if (!dayRows.length) continue;
      if (day === todayDay) {
        const current = dayRows.find((r) => r.start <= minutes && (r.end === null || r.end >= minutes));
        if (current) return { row: current, dayRows, status: "now", dayOffset: offset };
        const next = dayRows.find((r) => r.start > minutes);
        if (next) return { row: next, dayRows, status: "next", dayOffset: offset };
        // terminó el día: sigue al primer día con clases restantes
        continue;
      }
      return { row: dayRows[0], dayRows, status: "next", dayOffset: offset };
    }
    return null;
  }

  // Bloque en curso / próximo con aula y aviso de cambio de aula.
  function findNextClassBlock() {
    const slot = findNextClassSlot();
    if (!slot) return null;
    return withRoomChange(slot.row, slot.dayRows, slot.status, slot.dayOffset);
  }

  function shortSubjectChipName(name) {
    const text = String(name || "").replace(/\s+/g, " ").trim();
    if (!text) return "Materia";
    return text.length <= 14 ? text : text.slice(0, 13).trimEnd() + "…";
  }

  function matchesSubjectChipFilter(subject, info, filter) {
    if (filter === "all") return true;
    if (filter === "risk") return !info.notasOcultas && info.statusKey === "risk";
    if (filter === "critical") return !info.notasOcultas && (info.statusKey === "critical" || info.statusKey === "failed");
    if (filter.startsWith("s:")) return subject.id === filter.slice(2);
    return true;
  }

  function renderSubjectChipsBar(subjects) {
    const bar = dom.subjectChipsBar;
    if (!bar) return;
    const items = (subjects || []).map((s) => ({ subject: s, info: getSubjectStatusInfo(s) }));
    const validKeys = new Set(["all", "risk", "critical", ...items.map(({ subject }) => "s:" + subject.id)]);
    if (!validKeys.has(hoySubjectFilter)) hoySubjectFilter = "all";

    const specs = [
      { key: "all", label: "Todas" },
      { key: "risk", label: "En riesgo" },
      { key: "critical", label: "Críticas" },
      ...items.map(({ subject }) => ({ key: "s:" + subject.id, label: shortSubjectChipName(subject.name) })),
    ];

    bar.innerHTML = "";
    for (const spec of specs) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "kora-chip" + (spec.key === hoySubjectFilter ? " is-active" : "");
      chip.dataset.filter = spec.key;
      chip.textContent = spec.label;
      chip.setAttribute("aria-pressed", String(spec.key === hoySubjectFilter));
      chip.addEventListener("click", () => {
        if (hoySubjectFilter === spec.key) return;
        hoySubjectFilter = spec.key;
        renderHoy();
        const active = dom.subjectChipsBar && dom.subjectChipsBar.querySelector(".kora-chip.is-active");
        if (active && dom.subjectChipsBar.clientWidth) {
          dom.subjectChipsBar.scrollTo({
            left: Math.max(0, active.offsetLeft - (dom.subjectChipsBar.clientWidth - active.offsetWidth) / 2),
            behavior: "smooth",
          });
        }
      });
      bar.appendChild(chip);
    }
  }

  function openImportScheduleModal() {
    if (!dom.importScheduleBtn) return;
    dom.importScheduleBtn.click();
  }

  function withRoomChange(row, dayRows, status, dayOffset) {
    const idx = dayRows.indexOf(row);
    const prev = idx > 0 ? dayRows[idx - 1] : null;
    const room = String(row.it.room || "").trim();
    const prevRoom = prev ? String(prev.it.room || "").trim() : "";
    const roomChanged = !!(prev && prevRoom && room && prevRoom.toLowerCase() !== room.toLowerCase());
    return { ...row, status, dayOffset, room, prevRoom, roomChanged };
  }

  function renderNextClassBlock() {
    if (!dom.nextClassBlock) return;
    dom.nextClassBlock.innerHTML = "";
    const block = findNextClassBlock();
    if (!block) {
      const hasSchedule = Array.isArray(state.schedule) && state.schedule.length > 0;
      const title = hasSchedule ? "Sin próximas clases" : "Sin horario cargado";
      const text = hasSchedule
        ? "Tu horario está cargado, pero no hay bloques en curso ni próximos para los próximos 7 días."
        : "Importa tu horario para ver aquí tu próxima clase y aula, o agrega un bloque manualmente.";
      dom.nextClassBlock.innerHTML = `
        <div class="next-class-empty">
          <p class="next-class-empty-title">${title}</p>
          <p class="next-class-empty-text">${text}</p>
          <div class="next-class-actions">
            <button class="btn-secondary btn-small" id="nextClassImportBtn" type="button">Importar horario</button>
            <button class="btn-ghost btn-small" id="nextClassAddBtn" type="button">Agregar clase</button>
          </div>
        </div>`;
      q("#nextClassImportBtn", dom.nextClassBlock)?.addEventListener("click", () => openImportScheduleModal());
      q("#nextClassAddBtn", dom.nextClassBlock)?.addEventListener("click", () => openScheduleModal());
      return;
    }

    const subjectName = toTitleCase(block.subject.name);
    const section = sectionFromNote(block.it.note);
    const code = subjectCodeFromName(block.subject.name);
    const dayLabel = block.dayOffset > 0
      ? (block.dayOffset === 1 ? "Mañana" : getDayName(block.day))
      : (block.status === "now" ? "Hoy" : "Hoy, próxima");
    const timeRange = formatTimeRange(block.it.start, block.it.end);
    const roomLabel = roomBadgeLabel(block.room) || "Aula por confirmar";
    const statusLabel = block.status === "now" ? "EN CURSO" : "PRÓXIMA CLASE";

    const wrap = document.createElement("div");
    wrap.className = "next-class-card";
    wrap.innerHTML = `
      <span class="next-class-status ${block.status === "now" ? "is-now" : ""}">
        <span class="next-class-status-dot" aria-hidden="true"></span>
        <span>${escapeHtml(statusLabel)} · ${escapeHtml(dayLabel)}</span>
      </span>
      <p class="next-class-subject">${escapeHtml(subjectName)}</p>
      <div class="next-class-meta">
        <span>${escapeHtml(dayLabel)} · <strong>${escapeHtml(timeRange)}</strong></span>
        ${code ? `<span class="schedule-code-pill">${escapeHtml(code)}</span>` : ""}
        ${section ? `<span class="schedule-code-pill">Sección ${escapeHtml(section)}</span>` : ""}
      </div>
      <div class="next-class-room">${escapeHtml(roomLabel)}</div>
      ${block.roomChanged ? `<div class="next-class-room-change"><span aria-hidden="true">→</span><span>Cambio de aula: antes ${escapeHtml(block.prevRoom)}</span></div>` : ""}
      <div class="next-class-actions">
        <button class="btn-primary btn-small" id="nextClassOpenSubjectBtn" type="button">Abrir materia</button>
        <button class="btn-ghost btn-small" id="nextClassEditBtn" type="button">Editar clase</button>
      </div>`;
    dom.nextClassBlock.appendChild(wrap);
    q("#nextClassOpenSubjectBtn", wrap)?.addEventListener("click", () => navigateToSubjectFromSchedule(block.it.subjectId));
    q("#nextClassEditBtn", wrap)?.addEventListener("click", () => openScheduleModal(block.it.id));
  }

  function renderHoy() {
    const firstName = getDisplayFirstName();
    const dateText = formatDateLong(todayISO());
    dom.hoyEyebrow.textContent = "Hoy";
    dom.hoyTitle.textContent = firstName ? `Hola, ${firstName}` : "Hola";
    dom.hoySubtitle.textContent = "Revisa lo que viene y enfócate en lo importante.";
    if (dom.hoyDatePill) {
      const iso = todayISO();
      const cap = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);
      dom.hoyDatePill.textContent = "";
      const longSpan = document.createElement("span");
      longSpan.className = "topbar-date-long";
      longSpan.textContent = cap(dateText);
      const shortSpan = document.createElement("span");
      shortSpan.className = "topbar-date-short";
      shortSpan.textContent = cap(`${weekdayShort(iso)}, ${dayNum(iso)} ${monthShort(iso)}`);
      dom.hoyDatePill.append(longSpan, shortSpan);
    }

    const subjects = state.subjects || [];
    renderSubjectChipsBar(subjects);
    renderNextClassBlock();

    let pendingEvals = 0;
    let totalEvals = 0;
    let gradedEvals = 0;
    let evaluatedPctTotal = 0;
    for (const s of subjects) {
      const stats = calcSubjectStats(s);
      pendingEvals += Math.max(0, stats.totalCount - stats.gradedCount);
      totalEvals += stats.totalCount;
      gradedEvals += stats.gradedCount;
      evaluatedPctTotal += stats.evaluatedWeight;
    }
    const upcomingAll = getUpcomingEvaluations(7);
    const qf = (hoyFilterQuery || "").trim().toLowerCase();
    const upcoming = qf
      ? upcomingAll.filter(({ subject, eval: ev }) => (`${subject.name} ${ev.name} ${getTypeLabel(ev.type)}`).toLowerCase().includes(qf))
      : upcomingAll;
    const overallProgress = subjects.length ? clamp(evaluatedPctTotal / subjects.length, 0, 100) : 0;

    // Hero (secundario, dentro de "Más herramientas")
    const pct = Math.round(overallProgress);
    if (dom.heroRingLabel) dom.heroRingLabel.textContent = pct + "%";
    if (dom.heroCaption) dom.heroCaption.textContent = subjects.length ? "Evaluado hasta ahora" : "Agrega materias para ver tu progreso";
    if (dom.heroSecondary) {
      dom.heroSecondary.textContent = subjects.length
        ? `${totalEvals} ${totalEvals === 1 ? "evaluación" : "evaluaciones"} · ${gradedEvals} con nota`
        : "Sin materias todavía";
    }
    if (dom.heroRingFill) {
      const C = 314.159; // 2*pi*50
      const offset = C - (clamp(pct, 0, 100) / 100) * C;
      dom.heroRingFill.style.strokeDashoffset = String(offset);
    }
    const heroActionBtn = document.getElementById("heroActionBtn");
    if (heroActionBtn) {
      heroActionBtn.onclick = () => { showView("materias"); };
      heroActionBtn.textContent = subjects.length ? "Ver materias" : "Agregar materia";
    }

    if (dom.hoySubjectsCount) dom.hoySubjectsCount.textContent = String(subjects.length);
    if (dom.hoyUpcomingCount) dom.hoyUpcomingCount.textContent = String(upcoming.length);
    if (dom.hoyFocusCount) dom.hoyFocusCount.textContent = String(pendingEvals);
    document.getElementById("heroProgressCard")?.classList.toggle("is-empty", !subjects.length);

    // Prioridad MVP: estado de materias (nota / probabilidad de aprobar)
    const filteredSubjects = subjects.filter((s) => matchesSubjectChipFilter(s, getSubjectStatusInfo(s), hoySubjectFilter));
    renderHoySubjectsSnapshot(filteredSubjects, subjects.length);
    renderRadarSummary(subjects);

    renderFocusBlock();
    renderSurvivalBlock();
    renderUpcoming(upcoming);
    renderPendingHoy();
    updateHoyMoreFold();
    renderScheduleWeek();
  }

  function updateHoyMoreFold() {
    if (!dom.hoyMoreFold) return;
    const allHidden =
      (!dom.focusPanel || dom.focusPanel.hidden) &&
      (!dom.upcomingSection || dom.upcomingSection.hidden) &&
      (!dom.pendingHoySection || dom.pendingHoySection.hidden);
    dom.hoyMoreFold.hidden = allHidden;
  }

  function renderHoySubjectsSnapshot(subjects, totalSubjects = (subjects || []).length) {
    const list = dom.hoySubjectsList;
    const empty = dom.hoySubjectsEmpty;
    const badge = dom.hoySubjectsCountBadge;
    if (!list) return;
    list.innerHTML = "";
    const items = (subjects || []).map((s) => ({ subject: s, info: getSubjectStatusInfo(s) }));

    // Prioridad: en riesgo/raspa primero, luego aprobando, luego ya pasó, luego sin notas.
    const rank = { critical: 0, failed: 1, risk: 2, low_sample: 3, on_track: 4, secured: 5, passed: 6, fresh: 7, empty: 8, none: 8 };
    items.sort((a, b) => {
      const ra = rank[a.info.statusKey] ?? 9;
      const rb = rank[b.info.statusKey] ?? 9;
      if (ra !== rb) return ra - rb;
      // dentro de riesgo: mayor nota necesaria primero
      const na = a.info.stats.notaMinimaNecesaria ?? -1;
      const nb = b.info.stats.notaMinimaNecesaria ?? -1;
      if (na !== nb) return nb - na;
      return (a.subject.name || "").localeCompare(b.subject.name || "", "es");
    });

    if (badge) badge.textContent = String(items.length);
    if (!items.length) {
      if (empty) empty.hidden = totalSubjects > 0;
      if (totalSubjects > 0) {
        const note = document.createElement("div");
        note.className = "chips-empty-inline";
        note.textContent = "No hay materias en este filtro.";
        list.appendChild(note);
      }
      return;
    }
    if (empty) empty.hidden = true;

    for (const { subject, info } of items) {
      const { stats } = info;
      const row = document.createElement("button");
      row.type = "button";
      row.className = `subject-snapshot ${info.tone ? "tone-" + info.tone : ""}`;
      row.dataset.id = subject.id;
      row.setAttribute("aria-label", `Abrir ${subject.name}`);

      const hidden = info.notasOcultas === true;
      const statusClass = hidden ? "neutral" : (info.tone === "good" ? "good" : info.tone === "warn" ? "warn" : info.tone === "bad" ? "bad" : "neutral");
      const gradeText = hidden ? "••" : (stats.gradedCount > 0 ? fmtGrade(stats.acumuladoActual) : "—");
      const scaleText = formatGradeShort(stats.scale);
      const evaluatedPct = clamp(stats.pesoEvaluado, 0, 100);
      const remainingPct = clamp(stats.pesoPendiente, 0, 100);
      const neededLine = hidden ? "Notas ocultas" : escapeHtml(info.neededText);
      const statusLabel = hidden ? "Ocultas" : info.label;
      const planChip = stats.planCompleto ? "" : `<span class="plan-warn">Plan ${formatPct(stats.pesoTotalPlan)}%</span>`;

      row.innerHTML = `
        <div class="subject-snapshot-main">
          <div class="subject-snapshot-name-row">
            <span class="subject-snapshot-name">${escapeHtml(subject.name)}</span>
            <span class="subject-status-pill ${statusClass}">${escapeHtml(statusLabel)}</span>
          </div>
          <p class="subject-snapshot-need">${neededLine}</p>
          <div class="subject-snapshot-meta">
            <span>${formatPct(evaluatedPct)}% evaluado</span>
            <span class="meta-dot" aria-hidden="true">·</span>
            <span>${formatPct(remainingPct)}% restante</span>
            ${planChip}
          </div>
        </div>
        <div class="subject-snapshot-grade">
          <span class="subject-snapshot-grade-value ${statusClass}">${gradeText}</span>
          <span class="subject-snapshot-grade-scale">/ ${scaleText}</span>
        </div>
      `;
      row.addEventListener("click", () => openSubjectDetail(subject.id));
      list.appendChild(row);
    }
  }

  function renderHomeHero() {
    const subjects = state.subjects || [];
    let totalWeightAll = 0;
    let evaluatedAll = 0;
    let pendingEvals = 0;
    for (const sub of subjects) {
      const st = calcSubjectStats(sub);
      totalWeightAll += 100;
      evaluatedAll += clamp(st.evaluatedWeight, 0, 100);
      for (const ev of (sub.evaluations || [])) {
        if (ev.grade === null || ev.grade === undefined || ev.grade === "") pendingEvals++;
      }
    }
    const pct = totalWeightAll > 0 ? Math.round((evaluatedAll / totalWeightAll) * 100) : 0;
    if (dom.heroRingLabel) dom.heroRingLabel.textContent = pct + "%";
    if (dom.heroCaption) dom.heroCaption.textContent = subjects.length ? "Evaluado hasta ahora" : "Agrega materias para ver tu progreso";
    if (dom.heroSecondary) {
      const totalEvals = subjects.reduce((sum, sub) => sum + (sub.evaluations || []).length, 0);
      const gradedEvals = subjects.reduce((sum, sub) => sum + (sub.evaluations || []).filter((e) => e.grade !== null && e.grade !== undefined && e.grade !== "").length, 0);
      dom.heroSecondary.textContent = subjects.length ? `${totalEvals} evaluaciones · ${gradedEvals} con nota` : "Sin materias todavía";
    }
    if (dom.heroRingFill) {
      const circumference = 314;
      const offset = circumference - (clamp(pct, 0, 100) / 100) * circumference;
      dom.heroRingFill.style.strokeDashoffset = String(offset);
    }

    const graded = subjects.map((sub) => ({ sub, stats: calcSubjectStats(sub) })).filter((x) => x.stats.gradedCount > 0);
    const avg = graded.length ? (graded.reduce((a, x) => a + x.stats.currentGrade, 0) / graded.length) : null;
    const approved = subjects.filter((sub) => { const st = calcSubjectStats(sub); return st.neededStatus === "ok" || st.neededStatus === "done_pass"; }).length;
    const atRisk = subjects.filter((sub) => { const st = calcSubjectStats(sub); return st.neededStatus === "impossible" || st.neededStatus === "hard" || st.neededStatus === "done_fail"; }).length;
    const upcoming = getUpcomingEvaluations(7).length;

    if (dom.heroAverage) dom.heroAverage.textContent = avg === null ? "—" : formatGradeShort(avg);
    if (dom.heroApproved) dom.heroApproved.textContent = String(approved);
    if (dom.heroRisk) dom.heroRisk.textContent = String(atRisk);
    if (dom.hoySubjectsCount) dom.hoySubjectsCount.textContent = String(subjects.length);
    if (dom.hoyUpcomingCount) dom.hoyUpcomingCount.textContent = String(upcoming);
    if (dom.hoyFocusCount) dom.hoyFocusCount.textContent = String(pendingEvals);
  }

  function renderFocusBlock() {
    const target = getSurvivalTarget();
    dom.focusBlock.innerHTML = "";
    if (dom.focusPanel) dom.focusPanel.hidden = !target;

    if (!target) {
      dom.focusBlock.innerHTML = `
        <div class="focus-empty">
          <p class="focus-empty-title">No hay una próxima evaluación con fecha</p>
          <p class="focus-empty-text">Agrega fechas a tus evaluaciones para que Kora te muestre aquí tu enfoque inmediato.</p>
          <button class="btn-primary" id="focusGoMateriasBtn">Ir a Materias</button>
        </div>`;
      q("#focusGoMateriasBtn", dom.focusBlock).addEventListener("click", () => showView("materias"));
      return;
    }

    const { subject, eval: ev } = target;
    const stats = calcSubjectStats(subject);
    const diff = daysBetween(todayISO(), ev.date);
    const countdown = relativeDayLabel(ev.date);
    const urgencyClass = diff === 0 ? "today" : diff !== null && diff <= 2 ? "soon" : "";
    const neededLine = buildNeededLineCompact(stats);

    const wrap = document.createElement("div");
    wrap.className = "focus-card";
    wrap.innerHTML = `
      <div class="focus-main">
        <div class="focus-badge-row">
          <span class="focus-badge ${urgencyClass}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13 3L5 13h6l-1 8 8-11h-6l1-7Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>${escapeHtml(countdown)}</span>
          <span class="badge type-${escapeHtml(ev.type || "other")}">${escapeHtml(getTypeLabel(ev.type))}</span>
        </div>
        <p class="focus-subject">${escapeHtml(subject.name)}</p>
        <h3 class="focus-eval-name">${escapeHtml(ev.name)}</h3>
        <p class="focus-date">${escapeHtml(formatDateLong(ev.date))}</p>
        <p class="focus-needed">${neededLine}</p>
      </div>
      <div class="focus-actions">
        <button class="btn-primary btn-block" id="focusOpenSubjectBtn">Abrir materia</button>
        <button class="btn-secondary btn-block" id="focusOpenSurvivalBtn">Modo supervivencia</button>
      </div>
    `;
    dom.focusBlock.appendChild(wrap);
    q("#focusOpenSubjectBtn", wrap).addEventListener("click", () => openSubject(subject.id));
    q("#focusOpenSurvivalBtn", wrap).addEventListener("click", () => {
      if (!survivalMode) setSurvivalMode(true);
      document.getElementById("survivalPanel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function buildNeededLineCompact(stats) {
    const needed = stats.neededOnRemaining;
    switch (stats.neededStatus) {
      case "fresh": return `Necesitas promedio <strong>${fmtGrade(stats.passing)}</strong> en lo que resta para aprobar.`;
      case "ok": return `<span class="text-good">Ya llevas nota suficiente para aprobar esta materia.</span>`;
      case "possible": return `Necesitas <strong>${fmtGrade(needed)}</strong> en lo que resta para aprobar.`;
      case "hard": return `Necesitas <strong class="text-warn">${fmtGrade(needed)}</strong>. Está ajustada, pero posible.`;
      case "impossible": return `<span class="text-bad">Necesitarías ${fmtGrade(needed)}, fuera de escala.</span>`;
      case "done_pass": return `<span class="text-good">Materia cerrada: aprobada (${fmtGrade(stats.currentGrade)}/${formatGradeShort(stats.scale)}).</span>`;
      case "done_fail": return `<span class="text-bad">Materia cerrada: ${fmtGrade(stats.currentGrade)}/${formatGradeShort(stats.scale)}.</span>`;
      default: return "Agrega evaluaciones para calcular tu objetivo.";
    }
  }

  function renderSurvivalBlock() {
    const target = getSurvivalTarget();
    dom.survivalBlock.innerHTML = "";

    if (!target) {
      dom.survivalPanelSubtitle.textContent = "Prepárate con una lista rápida y tus apuntes clave.";
      dom.survivalBlock.innerHTML = `
        <div class="focus-empty compact">
          <p class="focus-empty-text">Cuando tengas una próxima evaluación con fecha, aquí verás su checklist y apuntes.</p>
        </div>`;
      return;
    }

    const { subject, eval: ev } = target;
    const checklist = subject.survivalChecklist || [];
    dom.survivalPanelSubtitle.textContent = `Para ${subject.name} · ${ev.name} (${relativeDayLabel(ev.date)})`;

    const wrap = document.createElement("div");
    wrap.className = "survival-block";

    const itemsHtml = checklist.length ? checklist.map(item => `
      <label class="check-item ${item.done ? "is-done" : ""}">
        <input type="checkbox" class="check-input" data-check-id="${escapeHtml(item.id)}" ${item.done ? "checked" : ""}>
        <span class="check-box" aria-hidden="true"></span>
        <span class="check-text">${escapeHtml(item.text)}</span>
        <button type="button" class="check-delete" data-check-del="${escapeHtml(item.id)}" aria-label="Eliminar tarea">×</button>
      </label>
    `).join("") : `<p class="muted small-note">Sin tareas aún. Agrega 2 o 3 cosas concretas para este parcial.</p>`;

    const notesPreview = (subject.notes || "").trim();
    const notesPreviewHtml = notesPreview
      ? `<div class="survival-notes-preview">${escapeHtml(notesPreview).slice(0, 280)}${notesPreview.length > 280 ? "…" : ""}</div>`
      : `<p class="muted small-note">No hay apuntes en esta materia todavía.</p>`;

    wrap.innerHTML = `
      <div class="survival-target-row">
        <div>
          <p class="survival-target-label">Próximo parcial/enfoque</p>
          <p class="survival-target-name">${escapeHtml(ev.name)}</p>
          <p class="survival-target-meta">${escapeHtml(subject.name)} · ${escapeHtml(formatDateShort(ev.date))}</p>
        </div>
      </div>

      <div class="survival-subsection">
        <div class="survival-subsection-head">
          <h3 class="survival-subsection-title">Checklist rápido</h3>
          <span class="mini-count">${checklist.filter(i=>i.done).length}/${checklist.length}</span>
        </div>
        <div class="checklist" id="survivalChecklist">${itemsHtml}</div>
        <div class="check-add-row">
          <input type="text" class="input" id="survivalCheckInput" placeholder="Ej: Repasar capítulo 3" maxlength="120">
          <button class="btn-secondary" id="survivalCheckAddBtn">Agregar</button>
        </div>
      </div>

      <div class="survival-subsection">
        <div class="survival-subsection-head">
          <h3 class="survival-subsection-title">Apuntes de la materia</h3>
          <button class="link-btn" id="survivalOpenNotesBtn">Abrir materia</button>
        </div>
        ${notesPreviewHtml}
      </div>
    `;

    dom.survivalBlock.appendChild(wrap);

    // Wire checklist events
    qa("[data-check-id]", wrap).forEach((input) => {
      input.addEventListener("change", () => {
        const item = (subject.survivalChecklist || []).find((i) => i.id === input.dataset.checkId);
        if (!item) return;
        item.done = input.checked;
        persist();
        renderSurvivalBlock();
      });
    });
    qa("[data-check-del]", wrap).forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault(); e.stopPropagation();
        subject.survivalChecklist = (subject.survivalChecklist || []).filter((i) => i.id !== btn.dataset.checkDel);
        persist();
        renderSurvivalBlock();
      });
    });
    q("#survivalCheckAddBtn", wrap).addEventListener("click", () => addSurvivalChecklistItem(subject.id));
    q("#survivalCheckInput", wrap).addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); addSurvivalChecklistItem(subject.id); }
    });
    q("#survivalOpenNotesBtn", wrap).addEventListener("click", () => openSubject(subject.id));
  }

  function addSurvivalChecklistItem(subjectId) {
    const subject = getSubjectById(subjectId);
    if (!subject) return;
    const input = document.getElementById("survivalCheckInput");
    if (!input) return;
    const text = input.value.trim();
    if (!text) { input.focus(); return; }
    subject.survivalChecklist = subject.survivalChecklist || [];
    subject.survivalChecklist.push({ id: uid(), text: text.slice(0, 120), done: false });
    persist();
    renderSurvivalBlock();
    // refocus new input
    const newInput = document.getElementById("survivalCheckInput");
    if (newInput) newInput.focus();
  }
  // -------------------- Upcoming 7 days --------------------
  function renderUpcoming(listOverride) {
    const items = Array.isArray(listOverride) ? listOverride : getUpcomingEvaluations(7);
    const listEl = dom.upcomingList || document.getElementById("upcomingList");
    const badgeEl = dom.upcomingCountBadge || document.getElementById("upcomingCountBadge");
    const emptyEl = dom.upcomingEmpty || document.getElementById("upcomingEmpty");
    if (!listEl || !badgeEl) return;
    const hasAnyUpcoming = getUpcomingEvaluations(7).length > 0;
    if (dom.upcomingSection) dom.upcomingSection.hidden = items.length === 0 && !hasAnyUpcoming;
    listEl.innerHTML = "";
    badgeEl.textContent = String(items.length);
    if (emptyEl) {
      const hasAny = getUpcomingEvaluations(7).length > 0;
      emptyEl.hidden = items.length !== 0;
      const title = emptyEl.querySelector(".friendly-empty-title");
      const text = emptyEl.querySelector(".friendly-empty-text");
      if (title) title.textContent = hasAny ? "Sin resultados para este filtro" : "No hay entregas próximas";
      if (text) text.textContent = hasAny ? "Prueba con otro nombre o limpia la búsqueda." : "Cuando registres evaluaciones con fecha, aparecerán aquí automáticamente.";
    }
    if (!items.length) return;
    for (const item of items) {
      listEl.appendChild(renderAgendaItem(item));
    }
  }

  function renderAgendaItem(item) {
    const { subject, eval: ev } = item;
    const diff = daysBetween(todayISO(), ev.date);
    const el = document.createElement("article");
    el.className = "agenda-item";
    el.tabIndex = 0;
    el.setAttribute("role", "button");
    if (diff === 0) el.classList.add("is-today");
    if (diff !== null && diff < 0) el.classList.add("is-overdue");

    let countdownText = relativeDayLabel(ev.date);
    let countdownClass = diff === 0 ? "today" : (diff !== null && diff <= 2 ? "soon" : "");

    el.innerHTML = `
      <div class="agenda-date">
        <span class="agenda-month">${escapeHtml(monthShort(ev.date))}</span>
        <span class="agenda-day">${escapeHtml(dayNum(ev.date))}</span>
        <span class="agenda-weekday">${escapeHtml(weekdayShort(ev.date))}</span>
      </div>
      <div class="agenda-body">
        <span class="agenda-subject">${escapeHtml(subject.name)}</span>
        <span class="agenda-title">${escapeHtml(ev.name)}</span>
        <div class="agenda-meta">
          <span class="badge type-${escapeHtml(ev.type || "other")}">${escapeHtml(getTypeLabel(ev.type))}</span>
          <span class="badge">Peso: ${escapeHtml(formatPct(Number(ev.weight)||0))}%</span>
        </div>
      </div>
      <div class="agenda-countdown ${countdownClass}">${escapeHtml(countdownText)}</div>
    `;
    el.addEventListener("click", () => openSubject(subject.id));
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openSubject(subject.id); } });
    return el;
  }

  // -------------------- Schedule --------------------
  let scheduleSelectedDay = null;

  function toTitleCase(text) {
    const minor = new Set(["de", "del", "la", "el", "los", "las", "y", "e", "en", "a", "al", "con", "para", "por", "o", "u"]);
    const words = String(text || "").trim().split(/\s+/).filter(Boolean);
    return words.map((word, index) => {
      // Conserva códigos (COE-143), números, siglas sin vocales y numerales romanos.
      if (/[0-9]/.test(word)) return word;
      if (/^[A-ZÁÉÍÓÚÑ]{2,4}$/.test(word) && !/[AEIOUÁÉÍÓÚ]/.test(word)) return word;
      if (/^[IVXLCDM]$/i.test(word)) return word.toUpperCase();
      const lower = word.toLocaleLowerCase("es");
      if (index > 0 && index < words.length - 1 && minor.has(lower)) return lower;
      return lower.charAt(0).toLocaleUpperCase("es") + lower.slice(1);
    }).join(" ");
  }

  function subjectAccentColor(subjectId) {
    const palette = ["#8b5cf6", "#22c55e", "#3b82f6", "#f59e0b", "#ec4899", "#14b8a6", "#ef4444", "#6366f1"];
    const key = String(subjectId || "");
    let hash = 0;
    for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    return palette[hash % palette.length];
  }

  function professorNameFromNote(note) {
    const m = String(note || "").match(/(?:profesor|prof)\.?\s*:?\s*([^·|;]+)/i);
    if (!m) return "";
    return m[1].replace(/\s+/g, " ").replace(/^[\s:.\-]+|[\s:.\-]+$/g, "").trim().slice(0, 60);
  }

  function sectionFromNote(note) {
    const text = String(note || "");
    const m = text.match(/(?:secci[oó]n|secc\.?)\s*[:#]?\s*([A-Z0-9-]{1,8})\b/i) || text.match(/\b([A-Z]\d[A-Z]\d)\b/);
    return m ? m[1].toUpperCase() : "";
  }

  function subjectCodeFromName(name) {
    const m = String(name || "").match(/\b([A-Z]{2,5}-\d{2,4})\b/i);
    return m ? m[1].toUpperCase() : "";
  }

  function roomBadgeLabel(room) {
    const value = String(room || "").trim();
    if (!value) return "";
    if (/^(aula|sal[oó]n|sala|lab|laboratorio)\b/i.test(value)) return value;
    return "Aula " + value;
  }

  function shortScheduleTime(t) {
    const m = String(t || "").match(/^(\d{1,2}):(\d{2})/);
    if (!m) return "";
    return String(m[1]).padStart(2, "0") + ":" + m[2];
  }

  function shortTimeRange(start, end) {
    const a = shortScheduleTime(start);
    const b = shortScheduleTime(end);
    if (a && b) return a + "–" + b;
    return a || b || "";
  }

  function getScheduleSelectedDay() {
    if (scheduleSelectedDay && scheduleSelectedDay >= 1 && scheduleSelectedDay <= 7) return scheduleSelectedDay;
    const today = new Date().getDay(); // 0 = domingo
    return today === 0 ? 7 : today;
  }

  // Bloque actual o siguiente (para el resaltado de Supervivencia).
  function findSurvivalFocusId(schedule) {
    const now = new Date();
    const today = now.getDay() === 0 ? 7 : now.getDay();
    const minutes = now.getHours() * 60 + now.getMinutes();
    const itemsForDay = (day) => schedule
      .filter((it) => Number(it.day) === day)
      .map((it) => ({ id: it.id, start: toTimeMinutes(it.start), end: toTimeMinutes(it.end) }))
      .filter((it) => it.start !== null)
      .sort((a, b) => a.start - b.start);
    const todays = itemsForDay(today);
    const current = todays.find((it) => it.start <= minutes && (it.end === null || it.end >= minutes));
    if (current) return current.id;
    const next = todays.find((it) => it.start > minutes);
    if (next) return next.id;
    for (let offset = 1; offset <= 7; offset++) {
      const day = ((today - 1 + offset) % 7) + 1;
      const upcoming = itemsForDay(day);
      if (upcoming.length) return upcoming[0].id;
    }
    return null;
  }

  function scheduleItemHtml(it, survivalFocusId) {
    const storedColor = String(it.subject.color || "").trim();
    const accent = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(storedColor) ? storedColor : subjectAccentColor(it.subjectId);
    const professor = professorNameFromNote(it.note);
    const section = sectionFromNote(it.note);
    const code = subjectCodeFromName(it.subject.name);
    const codeLabel = [code, section].filter(Boolean).join(" · ");
    const roomLabel = roomBadgeLabel(it.room);
    const timeLabel = shortTimeRange(it.start, it.end) || formatTimeRange(it.start, it.end);
    const classes = ["schedule-item"];
    if (survivalMode && survivalFocusId) {
      classes.push(it.id === survivalFocusId ? "is-survival-focus" : "is-survival-dim");
    }
    return `
      <div class="${classes.join(" ")}" data-schedule-id="${escapeHtml(it.id)}" data-subject-id="${escapeHtml(it.subjectId)}" tabindex="0" role="button" aria-label="Abrir materia ${escapeHtml(it.subject.name)}" style="--sched-accent:${escapeHtml(accent)}">
        <div class="schedule-item-top">
          <span class="schedule-time">${escapeHtml(timeLabel)}</span>
          <div class="schedule-item-actions">
            <button class="mini-icon-btn" data-sched-edit="${escapeHtml(it.id)}" aria-label="Editar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20H20" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M15.5 4.5L19.5 8.5L8.5 19.5H4.5V15.5L15.5 4.5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg></button>
            <button class="mini-icon-btn danger" data-sched-del="${escapeHtml(it.id)}" aria-label="Eliminar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6L18 18M18 6L6 18" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>
          </div>
        </div>
        ${codeLabel ? `<span class="schedule-code-pill">${escapeHtml(codeLabel)}</span>` : ""}
        <p class="schedule-subject">${escapeHtml(toTitleCase(it.subject.name))}</p>
        ${professor ? `<p class="schedule-professor">${escapeHtml(professor)}</p>` : ""}
        ${roomLabel ? `<span class="schedule-room-badge">${escapeHtml(roomLabel)}</span>` : ""}
      </div>`;
  }

  // Abre la materia de una clase del horario y resalta el panel destino.
  function navigateToSubjectFromSchedule(subjectId) {
    const subject = getSubjectById(subjectId);
    if (!subject) {
      toast("No se encontró la materia de esta clase.", "error");
      return;
    }
    currentSubjectId = subjectId;
    showView("materiaDetail", { preserveScroll: true });
    const panel = dom.viewMateriaDetail;
    if (!panel) return;
    panel.classList.remove("is-highlighted");
    void panel.offsetWidth; // reinicia la animación si se repite
    panel.classList.add("is-highlighted");
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
    setTimeout(() => panel.classList.remove("is-highlighted"), 1500);
  }

  function renderScheduleWeek() {
    const container = dom.scheduleWeek;
    if (!container) return;
    container.innerHTML = "";
    const schedule = Array.isArray(state.schedule) ? state.schedule : [];
    if (dom.scheduleEmpty) dom.scheduleEmpty.hidden = schedule.length !== 0;

    const today = new Date().getDay(); // 0-6, domingo = 0
    const todayDay = today === 0 ? 7 : today;
    const selectedDay = getScheduleSelectedDay();
    const survivalFocusId = survivalMode ? findSurvivalFocusId(schedule) : null;

    const byDay = new Map();
    for (const it of schedule) {
      const subject = getSubjectById(it.subjectId);
      if (!subject) continue;
      const day = Number(it.day);
      if (!byDay.has(day)) byDay.set(day, []);
      byDay.get(day).push({ ...it, subject });
    }
    byDay.forEach((items) => items.sort((a, b) => (toTimeMinutes(a.start) ?? 9999) - (toTimeMinutes(b.start) ?? 9999)));

    // Móvil: píldoras de días con scroll-snap + solo las clases del día activo.
    const mobile = document.createElement("div");
    mobile.className = "schedule-mobile";
    const pills = document.createElement("div");
    pills.className = "schedule-day-pills";
    pills.setAttribute("role", "tablist");
    pills.setAttribute("aria-label", "Días de la semana");
    for (let day = 1; day <= 7; day++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "schedule-day-pill";
      if (day === selectedDay) btn.classList.add("is-active");
      if (day === todayDay) btn.classList.add("is-today");
      btn.dataset.day = String(day);
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", day === selectedDay ? "true" : "false");
      btn.textContent = getDayNameShort(day % 7);
      btn.addEventListener("click", () => {
        scheduleSelectedDay = day;
        renderScheduleWeek();
        const active = dom.scheduleWeek && dom.scheduleWeek.querySelector(".schedule-day-pill.is-active");
        const row = active && active.parentElement;
        if (active && row && row.clientWidth) {
          row.scrollLeft = active.offsetLeft - (row.clientWidth - active.offsetWidth) / 2;
        }
      });
      pills.appendChild(btn);
    }
    mobile.appendChild(pills);
    const activePill = pills.querySelector(".is-active");
    if (activePill) {
      // Centrar la píldora activa sin mover la página.
      pills.scrollLeft = Math.max(0, activePill.offsetLeft - (pills.clientWidth - activePill.offsetWidth) / 2);
    }

    const mobileList = document.createElement("div");
    mobileList.className = "schedule-mobile-list";
    const selectedItems = byDay.get(selectedDay) || [];
    mobileList.innerHTML = selectedItems.length
      ? selectedItems.map((it) => scheduleItemHtml(it, survivalFocusId)).join("")
      : `<div class="schedule-empty-day">Sin clases</div>`;
    mobile.appendChild(mobileList);
    container.appendChild(mobile);

    // Escritorio: grilla semanal de 5 columnas (Lun–Vie).
    const grid = document.createElement("div");
    grid.className = "schedule-grid";
    for (const dayIndex of WEEK_ORDER) {
      const dayCol = document.createElement("div");
      dayCol.className = "schedule-day" + (dayIndex === today ? " is-today" : "");
      const items = byDay.get(dayIndex) || [];
      dayCol.innerHTML = `
        <div class="schedule-day-header">
          <span class="schedule-day-name">${escapeHtml(getDayNameShort(dayIndex))}</span>
          ${dayIndex === today ? '<span class="today-dot" title="Hoy"></span>' : ""}
        </div>
        <div class="schedule-day-items">${items.length ? items.map((it) => scheduleItemHtml(it, survivalFocusId)).join("") : `<div class="schedule-empty-day">Sin clases</div>`}</div>
      `;
      grid.appendChild(dayCol);
    }
    container.appendChild(grid);

    // wire edit/delete
    qa("[data-sched-edit]", container).forEach((btn) => {
      btn.addEventListener("click", (e) => { e.stopPropagation(); openScheduleModal(btn.dataset.schedEdit); });
    });
    qa("[data-sched-del]", container).forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const item = state.schedule.find((s) => s.id === btn.dataset.schedDel);
        if (!item) return;
        showConfirm({
          title: "Eliminar clase",
          message: "¿Eliminar este bloque del horario?",
          okLabel: "Eliminar",
          onOk: () => {
            state.schedule = state.schedule.filter((s) => s.id !== btn.dataset.schedDel);
            persist(); render();
          }
        });
      });
    });

    // Abrir la materia al tocar el cuerpo de la tarjeta; editar/borrar no navegan.
    qa(".schedule-item", container).forEach((card) => {
      const go = () => navigateToSubjectFromSchedule(card.dataset.subjectId);
      card.addEventListener("click", (e) => {
        if (e.target.closest("[data-sched-edit],[data-sched-del]")) return;
        go();
      });
      card.addEventListener("keydown", (e) => {
        if (e.target.closest("[data-sched-edit],[data-sched-del]")) return;
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); }
      });
    });
  }
  // -------------------- Materias list --------------------
  function renderMaterias() {
    const subjects = state.subjects.slice();
    const survivalTarget = getSurvivalTarget();

    dom.statSubjects.textContent = String(subjects.length);

    const gradedSubjects = subjects.map((s) => ({ s, stats: calcSubjectStats(s) })).filter((x) => x.stats.gradedCount > 0);
    if (gradedSubjects.length === 0) {
      dom.statAverage.textContent = "—";
      dom.statAverage.parentElement.classList.remove("accent", "warn", "danger");
    } else {
      const avg = gradedSubjects.reduce((sum, x) => sum + x.stats.currentGrade, 0) / gradedSubjects.length;
      dom.statAverage.textContent = formatGradeShort(avg);
      dom.statAverage.parentElement.classList.toggle("accent", avg >= PASSING_GRADE);
      dom.statAverage.parentElement.classList.toggle("warn", avg >= 8 && avg < PASSING_GRADE);
      dom.statAverage.parentElement.classList.toggle("danger", avg < 8);
    }

    const atRisk = subjects.filter((s) => {
      const info = getSubjectStatusInfo(s);
      return info.statusKey === "risk" || info.statusKey === "failing";
    }).length;
    dom.statAtRisk.textContent = String(atRisk);
    dom.statAtRisk.parentElement.classList.toggle("danger", atRisk > 0);

    let visibleSubjects = subjects;
    if (survivalMode) {
      visibleSubjects = survivalTarget ? subjects.filter((s) => s.id === survivalTarget.subjectId) : [];
    }

    visibleSubjects.sort((a, b) => {
      const ia = getSubjectStatusInfo(a);
      const ib = getSubjectStatusInfo(b);
      const rank = { failing: 0, risk: 1, passing: 2, fresh: 3, empty: 4, none: 4, secured: 5, passed: 6 };
      const ra = rank[ia.statusKey] ?? 9;
      const rb = rank[ib.statusKey] ?? 9;
      if (ra !== rb) return ra - rb;
      const na = getNextEvaluationForSubject(a);
      const nb = getNextEvaluationForSubject(b);
      if (na && nb) { const cmp = na.date.localeCompare(nb.date); if (cmp !== 0) return cmp; }
      else if (na) return -1;
      else if (nb) return 1;
      return a.name.localeCompare(b.name, "es", { sensitivity: "base" });
    });

    dom.subjectCount.textContent = String(visibleSubjects.length);
    dom.subjectList.innerHTML = "";

    if (subjects.length === 0) {
      dom.emptySubjects.hidden = false;
      dom.addSubjectFab.hidden = false;
      dom.emptySubjects.querySelector(".empty-title").textContent = "Aún no hay materias";
      dom.emptySubjects.querySelector(".empty-text").textContent = "Agrega tu primera materia para empezar a calcular tus notas y organizar tu semestre.";
      dom.emptyAddSubjectBtn.innerHTML = '<span class="btn-icon" aria-hidden="true">+</span> Agregar materia';
      dom.emptyAddSubjectBtn.onclick = () => openSubjectModal();
      return;
    }

    if (visibleSubjects.length === 0 && survivalMode) {
      dom.emptySubjects.hidden = false;
      dom.emptySubjects.querySelector(".empty-title").textContent = "No hay un próximo examen cercano";
      dom.emptySubjects.querySelector(".empty-text").textContent = "Agrega una fecha a tus evaluaciones para que el Modo Supervivencia sepa en qué enfocarte.";
      dom.emptyAddSubjectBtn.textContent = "Ir a Hoy";
      dom.emptyAddSubjectBtn.onclick = () => showView("hoy");
      dom.addSubjectFab.hidden = true;
      return;
    }

    dom.emptySubjects.hidden = true;
    dom.addSubjectFab.hidden = survivalMode;

    for (const subject of visibleSubjects) {
      dom.subjectList.appendChild(renderSubjectCard(subject, survivalTarget));
    }
  }

  function getNextEvaluationForSubject(subject) {
    const today = todayISO();
    const upcoming = (subject.evaluations || [])
      .filter((ev) => ev.date && ev.date >= today)
      .sort((a, b) => a.date.localeCompare(b.date));
    return upcoming[0] || null;
  }

  function renderSubjectCard(subject, survivalTarget) {
    const info = getSubjectStatusInfo(subject);
    const { stats, label, gradeTone } = info;
    const nextEval = getNextEvaluationForSubject(subject);
    const isSurvivalTarget = survivalMode && survivalTarget && survivalTarget.subjectId === subject.id;

    const card = document.createElement("article");
    card.className = "subject-card";
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.dataset.id = subject.id;
    card.setAttribute("aria-label", `Abrir materia ${subject.name}`);

    const gradeClass = gradeTone === "good" ? "good" : gradeTone === "warn" ? "warn" : gradeTone === "bad" ? "bad" : "";
    const grade = stats.gradedCount > 0 ? formatGradeShort(stats.currentGrade) : "—";
    const gradeScale = `/ ${formatGradeShort(stats.scale)}`;
    const progressTone = gradeTone === "bad" ? "bad" : gradeTone === "warn" ? "warn" : "good";
    const neededLine = escapeHtml(info.neededText || buildNeededShortText(stats));

    card.innerHTML = `
      <div class="subject-card-top">
        <div class="subject-card-name-wrap">
          <div class="subject-card-name">${escapeHtml(subject.name)}</div>
          <div class="subject-card-sub">${neededLine}</div>
        </div>
        <div class="subject-grade ${gradeClass}">
          <span class="subject-grade-value">${grade}</span>
          <span class="subject-grade-scale">${gradeScale}</span>
        </div>
      </div>

      <div class="subject-progress-block">
        <div class="subject-progress-labels">
          <span>Evaluado</span>
          <span>${formatPct(stats.evaluatedWeight)}%</span>
        </div>
        <div class="progress-track" aria-hidden="true">
          <div class="progress-fill ${progressTone}" style="width: ${clamp(stats.evaluatedWeight, 0, 100)}%"></div>
        </div>
      </div>

      <div class="subject-card-bottom">
        <span class="subject-card-status ${gradeClass}">${statusDotHtml(gradeTone)} ${escapeHtml(label)}</span>
        <span class="subject-card-meta">${stats.gradedCount}/${stats.totalCount} evals</span>
      </div>
    `;

    card.addEventListener("click", () => openSubjectDetail(subject.id));
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openSubjectDetail(subject.id); }
    });
    return card;
  }

  function getNextEvaluationForSubject(subject) {
    const today = todayISO();
    const upcoming = (subject.evaluations || [])
      .filter((ev) => ev.date && ev.date >= today)
      .sort((a, b) => a.date.localeCompare(b.date));
    return upcoming[0] || null;
  }

  function renderSubjectCard(subject, survivalTarget) {
    const { stats, label, gradeTone } = getSubjectStatusInfo(subject);
    const nextEval = getNextEvaluationForSubject(subject);
    const isSurvivalTarget = survivalMode && survivalTarget && survivalTarget.subjectId === subject.id;

    const card = document.createElement("article");
    card.className = "subject-card";
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.dataset.id = subject.id;
    card.setAttribute("aria-label", `Abrir materia ${subject.name}`);

    const gradeClass = gradeTone === "good" ? "good" : gradeTone === "warn" ? "warn" : gradeTone === "bad" ? "bad" : "";
    const gradeDisplay = stats.gradedCount > 0 ? formatGradeShort(stats.currentGrade) : "—";
    const progressPct = clamp(stats.evaluatedWeight, 0, 100);
    const progressTone = gradeTone === "bad" ? "bad" : gradeTone === "warn" ? "warn" : "";
    const metaParts = [`${stats.totalCount} eval.${stats.totalCount === 1 ? "" : "s"}`, nextEval ? `Próx: ${formatDateShort(nextEval.date)}` : "Sin fecha próxima"];
    const statusHtml = buildStatusLine(stats);
    const nextEvalBadge = (isSurvivalTarget && survivalTarget.eval)
      ? `<div class="survival-focus-badge"><span class="pulse" aria-hidden="true"></span>Próximo examen: ${escapeHtml(survivalTarget.eval.name)} · ${escapeHtml(relativeDayLabel(survivalTarget.eval.date))}</div>`
      : "";

    card.innerHTML = `
      ${nextEvalBadge}
      <div class="subject-card-top">
        <div class="subject-card-name-wrap">
          <h3 class="subject-card-name">${escapeHtml(subject.name)}</h3>
          <p class="subject-card-meta">
            <span>${escapeHtml(metaParts[0])}</span>
            <span class="dot" aria-hidden="true"></span>
            <span>${escapeHtml(metaParts[1])}</span>
          </p>
        </div>
        <div class="subject-grade">
          <span class="subject-grade-value ${gradeClass}">${escapeHtml(gradeDisplay)}</span>
          <span class="subject-grade-scale">/ ${escapeHtml(formatGradeShort(getScaleForSubject(subject.id)))}</span>
        </div>
      </div>
      <div class="progress-track" aria-hidden="true">
        <div class="progress-fill ${progressTone}" style="width:${progressPct}%"></div>
      </div>
      <div class="subject-card-footer">
        <span><strong>${progressPct}%</strong> evaluado</span>
        <span class="subject-card-status ${statusToneClass(stats)}">${escapeHtml(label)}</span>
      </div>
      <div class="subject-card-need">${statusHtml}</div>
    `;
    card.addEventListener("click", () => openSubject(subject.id));
    card.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openSubject(subject.id); } });
    return card;
  }

  function statusToneClass(stats) {
    switch (stats.neededStatus) {
      case "ok": case "done_pass": return "good";
      case "hard": return "warn";
      case "impossible": case "done_fail": return "bad";
      default: return "";
    }
  }

  function buildStatusLine(stats) {
    const needed = stats.neededOnRemaining;
    const min = `${formatGradeShort(stats.passing)}/${formatGradeShort(stats.scale)}`;
    switch (stats.neededStatus) {
      case "fresh": return `Necesitas promedio <strong style="color:var(--text);">${fmtGrade(stats.passing)}</strong> en lo que resta para aprobar (mín. ${min}).`;
      case "ok": return `<span style="color:var(--good-text);">Ya llevas nota suficiente para aprobar. Mantén el ritmo.</span>`;
      case "possible": return `Necesitas <strong style="color:var(--text);">${fmtGrade(needed)}</strong> en lo que resta para aprobar (mín. ${min}).`;
      case "hard": return `Necesitas <strong style="color:var(--warn-text);">${fmtGrade(needed)}</strong>. Estado ajustada.`;
      case "impossible": return `<span style="color:var(--bad-text);">Necesitas <strong>${fmtGrade(needed)}</strong>, fuera de escala.</span>`;
      case "done_pass": return `<span style="color:var(--good-text);">Curso cerrado: aprobaste con <strong>${fmtGrade(stats.currentGrade)}</strong> / ${formatGradeShort(stats.scale)}.</span>`;
      case "done_fail": return `<span style="color:var(--bad-text);">Curso cerrado: nota final <strong>${fmtGrade(stats.currentGrade)}</strong> / ${formatGradeShort(stats.scale)} (mín. ${min}).</span>`;
      default: return "Agrega evaluaciones para calcular cuánto necesitas.";
    }
  }
  // -------------------- Materia detail --------------------
  function openSubject(subjectId) {
    const subject = getSubjectById(subjectId);
    if (!subject) { toast("No se encontró la materia.", "error"); return; }
    currentSubjectId = subjectId;
    resetQuickEvalForm();
    showView("materiaDetail");
  }

  function renderMateriaDetail() {
    const subject = getSubjectById(currentSubjectId);
    if (!subject) { showView("materias"); return; }
    dom.detailSubjectName.textContent = subject.name;
    syncSubjectHiddenToggle(subject);
    renderGradeSummary(subject);
    renderEvaluations(subject);
    renderPendingSubject(subject);
    renderNotes(subject);
    renderLinks(subject);
  }

  function renderGradeSummary(subject) {
    const stats = calcSubjectStats(subject);
    const remaining = clamp(stats.remainingWeight, 0, 100);
    const evaluatedPct = clamp(stats.evaluatedWeight, 0, 100);
    const remainingPct = stats.mode === "equitativo"
      ? clamp(stats.pesoPendiente, 0, 100)
      : clamp(100 - evaluatedPct, 0, 100);

    if (dom.detailCurrentGrade) dom.detailCurrentGrade.textContent = fmtGrade(stats.currentGrade);
    if (dom.detailGradeScale) dom.detailGradeScale.textContent = `/ ${formatGradeShort(stats.scale)}`;
    if (dom.gradeScaleLabel) dom.gradeScaleLabel.textContent = String(stats.scale);
    if (dom.gradeScaleSelect) dom.gradeScaleSelect.value = String(stats.scale);
    if (dom.detailEvaluatedPct) dom.detailEvaluatedPct.textContent = `${formatPct(evaluatedPct)}%`;
    if (dom.detailRemainingPct) dom.detailRemainingPct.textContent = `${formatPct(remainingPct)}%`;
    if (dom.detailGradeStatus) dom.detailGradeStatus.textContent = evaluatedPct >= 100 ? "Cerrada" : (evaluatedPct > 0 ? "En curso" : "Sin evaluaciones");
    if (dom.detailEvaluatedInfo) dom.detailEvaluatedInfo.textContent = `${formatPct(evaluatedPct)}% evaluado · ${formatPct(remainingPct)}% restante`;
    if (dom.detailProgressFill) dom.detailProgressFill.style.width = `${evaluatedPct}%`;
    if (dom.gradePassingInput && document.activeElement !== dom.gradePassingInput) {
      dom.gradePassingInput.value = String(stats.passing);
    }
    if (dom.gradeScaleSelect) { dom.gradeScaleSelect.max = String(stats.scale); dom.gradeScaleSelect.min = "1"; }
    if (dom.gradePassingInput) { dom.gradePassingInput.max = String(stats.scale); dom.gradePassingInput.min = "0.5"; }
    if (dom.gradeModeSelect) dom.gradeModeSelect.value = stats.mode;
    if (dom.gradeBigLabel) dom.gradeBigLabel.textContent = stats.mode === "equitativo" ? "Promedio actual (equitativo)" : "Nota acumulada actual";
    if (dom.detailPrevPoints) {
      dom.detailPrevPoints.hidden = stats.mode !== "equitativo";
      dom.detailPrevPoints.textContent = `Prev. previa: ${fmtGrade(stats.sumaAcumulada)} pts`;
    }
    if (dom.detailProjection) {
      if (stats.proyeccionFinal === null || stats.proyeccionFinal === undefined) {
        dom.detailProjection.textContent = "Proyección final: --";
      } else {
        const rounding = stats.proyeccionFinalRaw !== null && Math.abs(stats.proyeccionFinalRaw - stats.proyeccionFinal) > 0.0001;
        dom.detailProjection.textContent = `Proyección final: ${fmtGrade(stats.proyeccionFinal)} / ${formatGradeShort(stats.scale)}${rounding ? " (redondeo a 2 dec.)" : ""}`;
      }
    }
    if (dom.modeConsistencyWarning) {
      const diff = stats.diferenciaModos;
      if (diff !== null && Math.abs(diff) > 0.01) {
        dom.modeConsistencyWarning.hidden = false;
        dom.modeConsistencyWarning.textContent = `Modo portal (${fmtGrade(stats.promedioEquitativo)}) y porcentual (${fmtGrade(stats.acumuladoPorcentual)}) difieren en ${fmtGrade(Math.abs(diff))}. Revisa pesos o redondeo.`;
      } else {
        dom.modeConsistencyWarning.hidden = true;
        dom.modeConsistencyWarning.textContent = "";
      }
    }

    const info = getSubjectStatusInfo(subject);
    if (dom.neededIndicatorText) {
      const tone = info.tone === "good" ? "good" : info.tone === "bad" ? "bad" : info.tone === "warn" ? "warn" : "";
      dom.neededIndicatorText.innerHTML = escapeHtml(info.neededText);
      dom.neededIndicatorText.className = `needed-indicator-text ${tone}`.trim();
    }

    const cfg = getGradeConfig(subject.id);
    if (dom.gradeConfigScope) dom.gradeConfigScope.value = cfg.source === "subject" ? "subject" : "global";
    if (dom.gradeScopeDetails) dom.gradeScopeDetails.classList.toggle("is-global", cfg.source !== "subject");

    const result = dom.gradeCalcResult;
    if (result) {
      result.className = "grade-calc-result";
      const statusText = info.label;
      const statusClass = info.tone === "good" ? "is-good" : info.tone === "warn" ? "is-warn" : info.tone === "bad" ? "is-bad" : "";
      if (statusClass) result.classList.add(statusClass);

      let detail = "";
      const restanteLabel = stats.mode === "equitativo"
        ? `las ${stats.countPendientes} evaluación(es) restante(s)`
        : `el ${formatPct(remaining)}% restante`;
      switch (stats.neededStatus) {
        case "ok":
          detail = `Llevas <strong>${fmtGrade(stats.currentGrade)}/${formatGradeShort(stats.scale)}</strong>. Ya aseguraste el mínimo aunque falte evaluar.`;
          break;
        case "done_pass":
          detail = `Nota final <strong>${fmtGrade(stats.currentGrade)}/${formatGradeShort(stats.scale)}</strong>. Aprobada.`;
          break;
        case "fresh":
          detail = stats.gradedCount > 0
            ? `Meta: <strong>${formatGradeShort(stats.passing)}/${formatGradeShort(stats.scale)}</strong>. Sigue cargando notas.`
            : `Agrega tu primera evaluación para calcular cuánto necesitas.`;
          break;
        case "possible":
          detail = `Vas en <strong>${fmtGrade(stats.currentGrade)}</strong>. Necesitas <strong>${fmtGrade(stats.neededOnRemaining)}</strong> en ${restanteLabel} para aprobar.`;
          break;
        case "hard":
          detail = `Vas en <strong>${fmtGrade(stats.currentGrade)}</strong>. Necesitas <strong>${fmtGrade(stats.neededOnRemaining)}</strong> en ${restanteLabel} (ajustado).`;
          break;
        case "impossible":
          if (remaining <= 0) {
            detail = `Nota final <strong>${fmtGrade(stats.currentGrade)}/${formatGradeShort(stats.scale)}</strong>. No alcanza el mínimo (${formatGradeShort(stats.passing)}).`;
          } else {
            detail = `Necesitarías <strong>${fmtGrade(stats.neededOnRemaining)}</strong> en ${restanteLabel}, pero supera la escala (${formatGradeShort(stats.scale)}).`;
          }
          break;
        case "done_fail":
          detail = `Nota final <strong>${fmtGrade(stats.currentGrade)}/${formatGradeShort(stats.scale)}</strong>. No alcanza el mínimo (${formatGradeShort(stats.passing)}).`;
          break;
        default:
          detail = `Agrega evaluaciones para calcular tu estado.`;
      }
      if (stats.weightOver) detail += ` <span class="text-warn">· Peso &gt; 100%</span>`;
      if (!stats.weightOver && !stats.planCompleto) detail += ` <span class="text-warn">· Plan suma ${formatPct(stats.pesoTotalPlan)}%</span>`;
      result.innerHTML = `<span class="grade-calc-kicker">${escapeHtml(statusText)}</span><span class="grade-calc-detail">${detail}</span>`;
    }

    renderRescueLine(subject, stats);
  }

  function handleGradeConfigChange() {
    const subject = getSubjectById(currentSubjectId);
    if (!subject) return;
    const scope = dom.gradeConfigScope && dom.gradeConfigScope.value === "global" ? "global" : "subject";
    const passingRaw = dom.gradePassingInput && dom.gradePassingInput.value;
    let passing = Number(passingRaw);
    const scale = Number(dom.gradeScaleSelect && dom.gradeScaleSelect.value);
    if (!Number.isFinite(scale) || ![10,20,100].includes(scale)) return;
    if (passingRaw === "" || passingRaw === null || passingRaw === undefined || !Number.isFinite(passing) || passing < 0) {
      passing = scale / 2;
      if (dom.gradePassingInput) dom.gradePassingInput.value = String(passing);
    }
    if (passing > scale) { passing = scale; if (dom.gradePassingInput) dom.gradePassingInput.value = String(passing); }
    setGradeConfig(subject.id, { scale, passing }, scope);
    renderGradeSummary(subject);
    renderMaterias();
  }

  function handleGradeModeChange() {
    const subject = getSubjectById(currentSubjectId);
    if (!subject) return;
    const mode = dom.gradeModeSelect && dom.gradeModeSelect.value === "equitativo" ? "equitativo" : "porcentaje";
    setSubjectMeta(subject.id, { modo_calculo: mode });
    renderGradeSummary(subject);
    renderEvaluations(subject);
    renderMaterias();
    toast(mode === "equitativo" ? "Modo equitativo / portal activado." : "Modo porcentual activado.", "success");
  }

  function getNextPendingEvaluation(subject) {
    const pending = ((subject && subject.evaluations) || []).filter((ev) =>
      ev && getEvalAttendance(ev.id) !== "A" && !hasGradeValue(ev.grade)
    );
    if (!pending.length) return null;
    return pending.slice().sort((a, b) => {
      const da = a.date || "9999-99-99";
      const db = b.date || "9999-99-99";
      return da.localeCompare(db);
    })[0];
  }

  // Línea compacta: nota sugerida para el próximo corte pendiente.
  function renderRescueLine(subject, stats) {
    const el = dom.rescueLine;
    if (!el) return;
    const s = stats || calcSubjectStats(subject);
    const scale = Number.isFinite(s.scale) ? s.scale : 20;
    const passing = Number.isFinite(s.passing) ? s.passing : scale / 2;
    const minTxt = `${formatGradeShort(passing)}/${formatGradeShort(scale)}`;
    const next = getNextPendingEvaluation(subject);

    el.className = "rescue-line";
    if (!next) {
      if (!s.countNumericas) { el.hidden = true; el.textContent = ""; return; }
      el.hidden = false;
      el.innerHTML = `Cierre final: <strong>${escapeHtml(fmtGrade(s.acumuladoActual))}/${escapeHtml(formatGradeShort(scale))}</strong> · mínimo ${escapeHtml(minTxt)}`;
      return;
    }

    const weight = Number(next.weight);
    const remaining = Number(s.pesoPendiente ?? s.remainingWeight) || 0;
    const corteWeight = Number.isFinite(weight) && weight > 0 ? weight : remaining;
    let needed = null;
    if (s.mode === "equitativo") {
      needed = s.notaMinimaNecesaria;
    } else if (corteWeight > 0) {
      needed = round2(((passing - s.acumuladoActual) * 100) / corteWeight);
    }

    const name = escapeHtml(next.name || "próximo corte");
    const weightTxt = s.mode === "equitativo" ? "" : ` (${escapeHtml(formatPct(corteWeight))}%)`;
    el.hidden = false;
    if (needed === null) {
      el.innerHTML = `Rescate de corte: <strong>${name}</strong> sin peso definido`;
    } else if (needed <= 0) {
      el.classList.add("is-good");
      el.innerHTML = `Meta cubierta (mín. ${escapeHtml(minTxt)}) · ${name}`;
    } else if (needed > scale) {
      el.classList.add("is-bad");
      el.innerHTML = `Fuera de alcance en este corte (máx. ${escapeHtml(formatGradeShort(scale))}) · ${name}`;
    } else {
      el.classList.add(needed > passing * 0.85 ? "is-warn" : "is-good");
      el.innerHTML = `Rescate de corte: <strong>necesitas ${escapeHtml(fmtGrade(needed))}</strong> en ${name}${weightTxt}`;
    }
  }

  function buildNeededIndicatorMessage(stats) {
    const needed = stats.neededOnRemaining;
    const min = `${formatGradeShort(stats.passing)}/${formatGradeShort(stats.scale)}`;
    switch (stats.neededStatus) {
      case "fresh": return { className: "", html: `Aún no has registrado notas. Para aprobar, necesitas un promedio de <strong>${fmtGrade(stats.passing)} / ${formatGradeShort(stats.scale)}</strong> en el 100% de la materia.` };
      case "ok": return { className: "is-good", html: `<strong>¡Aprobación asegurada!</strong> Ya acumulaste ${fmtGrade(stats.currentGrade)} puntos y eso alcanza el mínimo de ${min}.` };
      case "possible": return { className: "", html: `Necesitas un promedio de <strong>${fmtGrade(needed)} / ${formatGradeShort(stats.scale)}</strong> en el ${formatPct(clamp(stats.remainingWeight,0,100))}% restante para aprobar (mínimo ${min}).` };
      case "hard": return { className: "is-warn", html: `Necesitas un promedio de <strong>${fmtGrade(needed)} / ${formatGradeShort(stats.scale)}</strong> en el ${formatPct(clamp(stats.remainingWeight,0,100))}% restante. Estado: <strong>ajustada</strong>.` };
      case "impossible": return { className: "is-bad", html: `Necesitarías <strong>${fmtGrade(needed)} / ${formatGradeShort(stats.scale)}</strong>, fuera de escala. Ya no es alcanzable.` };
      case "done_pass": return { className: "is-good", html: `<strong>Materia completada.</strong> Nota final <strong>${fmtGrade(stats.currentGrade)} / ${formatGradeShort(stats.scale)}</strong>. ¡Aprobada!` };
      case "done_fail": return { className: "is-bad", html: `<strong>Materia completada.</strong> Nota final <strong>${fmtGrade(stats.currentGrade)} / ${formatGradeShort(stats.scale)}</strong>, por debajo del mínimo de ${min}.` };
      default: return { className: "", html: "Agrega evaluaciones para calcular cuánto necesitas para aprobar." };
    }
  }

  function renderEvaluations(subject) {
    const evals = subject.evaluations || [];
    dom.evalList.innerHTML = "";
    dom.evalEmpty.hidden = evals.length !== 0;
    for (const ev of evals) dom.evalList.appendChild(renderEvalItem(subject, ev));

    const totalWeight = round2(evals.reduce((sum, ev) => sum + (getEvalAttendance(ev.id) === "A" ? 0 : (Number(ev.weight) || 0)), 0));
    if (evals.length === 0) {
      dom.weightWarning.hidden = true; dom.weightWarning.textContent = ""; dom.weightWarning.className = "weight-warning";
    } else if (Math.abs(totalWeight - 100) < 0.01) {
      dom.weightWarning.hidden = false; dom.weightWarning.className = "weight-warning ok";
      dom.weightWarning.textContent = `Peso total: 100%. Perfecto, tu cálculo está completo.`;
    } else if (totalWeight < 100) {
      dom.weightWarning.hidden = false; dom.weightWarning.className = "weight-warning";
      dom.weightWarning.textContent = `Peso total: ${formatPct(totalWeight)}%. Falta ${formatPct(round2(100 - totalWeight))}% por asignar.`;
    } else {
      dom.weightWarning.hidden = false; dom.weightWarning.className = "weight-warning error";
      dom.weightWarning.textContent = `Peso total: ${formatPct(totalWeight)}%. Te pasaste por ${formatPct(round2(totalWeight - 100))}%. Ajusta los porcentajes.`;
    }
  }

  function renderEvalItem(subject, ev) {
    const item = document.createElement("div");
    item.className = "eval-item";
    const attendance = getEvalAttendance(ev.id) === "A";
    const attendancePref = readDisplayPrefs().attendance;
    const hasGrade = !attendance && ev.grade !== null && ev.grade !== undefined && ev.grade !== "";
    const gradeText = attendance ? "A (asistencia)" : hasGrade ? `${fmtGrade(Number(ev.grade))} / ${formatGradeShort(getScaleForSubject(subject.id))}` : "Pendiente";
    const contribution = hasGrade ? round2((Number(ev.grade) * Number(ev.weight)) / 100) : null;
    const contributionText = attendance
      ? (attendancePref === "hide" ? "No promedia" : attendancePref === "label" ? "Asistencia · no promedia" : "A · no promedia")
      : contribution !== null ? `${fmtGrade(contribution)} pts` : "—";
    let dateBadge = "";
    if (ev.date) {
      const diff = daysBetween(todayISO(), ev.date);
      let dateClass = diff < 0 ? "overdue" : diff === 0 ? "today" : diff <= 3 ? "soon" : "";
      const label = (diff === 0 || diff === 1 || diff === -1) ? relativeDayLabel(ev.date) : formatDateShort(ev.date);
      dateBadge = `<span class="badge date ${dateClass}">${escapeHtml(label)}</span>`;
    }
    const sc = getScaleForSubject(subject.id); const pg = getPassingGradeForSubject(subject.id);
    const refText = getEvalRef(ev.id);
    const gradeValueClass = hasGrade ? (Number(ev.grade) >= pg ? "good" : Number(ev.grade) >= pg * 0.8 ? "warn" : "bad") : "muted";
    item.innerHTML = `
      <div class="eval-item-top">
        <div class="eval-item-name-wrap">
          <p class="eval-item-name">${escapeHtml(ev.name)}</p>
          <div class="eval-item-badges">
            <span class="badge type-${escapeHtml(ev.type || "other")}">${escapeHtml(getTypeLabel(ev.type))}</span>
            ${attendance && attendancePref !== "hide" ? `<span class="badge">${attendancePref === "label" ? "Asistencia" : "A"}</span>` : ""}
            ${dateBadge}
          </div>
          ${refText ? `<p class="eval-item-ref">${escapeHtml(refText)}</p>` : ""}
        </div>
        <div class="eval-item-actions">
          <button class="eval-action-btn edit" aria-label="Editar evaluación" data-action="edit" data-eval-id="${escapeHtml(ev.id)}">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20H20" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M15.5 4.5L19.5 8.5L8.5 19.5H4.5V15.5L15.5 4.5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
          </button>
          <button class="eval-action-btn delete" aria-label="Eliminar evaluación" data-action="delete" data-eval-id="${escapeHtml(ev.id)}">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6L18 18M18 6L6 18" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
          </button>
        </div>
      </div>
      <div class="eval-item-stats">
        <label class="eval-stat">
          <span class="eval-stat-label">Peso</span>
          <span class="eval-stat-edit">
            <input class="eval-inline-input" type="number" min="0" max="100" step="0.5" inputmode="decimal" value="${escapeHtml(String(round2(Number(ev.weight) || 0)))}" data-field="weight" data-eval-id="${escapeHtml(ev.id)}" aria-label="Peso de ${escapeHtml(ev.name)}">
            <span class="eval-stat-suffix">%</span>
          </span>
        </label>
        <label class="eval-stat">
          <span class="eval-stat-label">Nota</span>
          <input class="eval-inline-input ${gradeValueClass}" type="text" inputmode="decimal" value="${attendance ? "A" : hasGrade ? escapeHtml(String(Number(ev.grade))) : ""}" placeholder="-- / A" data-field="grade" data-eval-id="${escapeHtml(ev.id)}" aria-label="Nota de ${escapeHtml(ev.name)} (acepta A de asistencia)">
        </label>
        <div class="eval-stat"><span class="eval-stat-label">Aporta</span><span class="eval-stat-value ${contribution !== null ? "" : "muted"}">${escapeHtml(contributionText)}</span></div>
      </div>`;
    q('[data-action="edit"]', item).addEventListener("click", (e) => { e.stopPropagation(); openEvalModal(subject.id, ev.id); });
    q('[data-action="delete"]', item).addEventListener("click", (e) => { e.stopPropagation(); confirmDeleteEvaluation(subject.id, ev.id); });
    for (const input of item.querySelectorAll(".eval-inline-input")) {
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); input.blur(); }
      });
      input.addEventListener("change", () => handleEvalInlineChange(input));
    }
    return item;
  }

  // Edición en línea: actualiza peso o nota y recalcula todo al instante.
  function handleEvalInlineChange(input) {
    if (!input) return;
    const subject = getSubjectById(currentSubjectId);
    if (!subject) return;
    const ev = (subject.evaluations || []).find((e) => e.id === input.dataset.evalId);
    if (!ev) return;
    const field = input.dataset.field;
    const scale = getScaleForSubject(subject.id);
    if (field === "weight") {
      const value = Number(input.value);
      if (!Number.isFinite(value) || value < 0 || value > 100) {
        toast("El peso debe estar entre 0 y 100.", "error");
        render();
        return;
      }
      ev.weight = round2(value);
    } else if (field === "grade") {
      const raw = input.value.trim();
      if (raw === "") {
        ev.grade = null;
        setEvalAttendance(ev.id, "");
      } else if (raw.toUpperCase() === "A") {
        // Asistencia: se guarda en el adaptador local y no promedia.
        ev.grade = null;
        setEvalAttendance(ev.id, "A");
      } else {
        const value = Number(raw);
        if (!Number.isFinite(value) || value < 0 || value > scale) {
          toast(`La nota debe estar entre 0 y ${formatGradeShort(scale)} (o "A" de asistencia).`, "error");
          render();
          return;
        }
        ev.grade = round2(value);
        setEvalAttendance(ev.id, "");
      }
    } else {
      return;
    }
    persist();
    render();
    toast("Evaluación actualizada.", "success");
  }

  function resetQuickEvalForm() {
    if (dom.evalQuickTitle) dom.evalQuickTitle.value = "";
    if (dom.evalQuickWeight) dom.evalQuickWeight.value = "";
    if (dom.evalQuickGrade) dom.evalQuickGrade.value = "";
    if (dom.evalQuickError) dom.evalQuickError.textContent = "";
  }

  function addQuickEvaluation() {
    const subject = getSubjectById(currentSubjectId);
    if (!subject) return;
    const scale = getScaleForSubject(subject.id);
    const title = dom.evalQuickTitle ? dom.evalQuickTitle.value.trim() : "";
    const weightRaw = dom.evalQuickWeight ? dom.evalQuickWeight.value.trim() : "";
    const gradeRaw = dom.evalQuickGrade ? dom.evalQuickGrade.value.trim() : "";
    if (dom.evalQuickError) dom.evalQuickError.textContent = "";
    if (!title) {
      if (dom.evalQuickError) dom.evalQuickError.textContent = "Escribe un título para la evaluación.";
      dom.evalQuickTitle?.focus();
      return;
    }
    const weight = Number(weightRaw);
    if (weightRaw === "" || !Number.isFinite(weight) || weight < 0 || weight > 100) {
      if (dom.evalQuickError) dom.evalQuickError.textContent = "Indica un peso entre 0 y 100.";
      dom.evalQuickWeight?.focus();
      return;
    }
    let grade = null;
    if (gradeRaw !== "") {
      grade = Number(gradeRaw);
      if (!Number.isFinite(grade) || grade < 0 || grade > scale) {
        if (dom.evalQuickError) dom.evalQuickError.textContent = `La nota debe estar entre 0 y ${formatGradeShort(scale)}.`;
        dom.evalQuickGrade?.focus();
        return;
      }
      grade = round2(grade);
    }
    const total = (subject.evaluations || []).reduce((sum, e) => sum + (getEvalAttendance(e.id) === "A" ? 0 : (Number(e.weight) || 0)), 0);
    if (round2(total + weight) > 100.01) {
      if (dom.evalQuickError) dom.evalQuickError.textContent = `El peso total quedaría en ${formatPct(round2(total + weight))}%. Ajusta los porcentajes.`;
      return;
    }
    subject.evaluations = subject.evaluations || [];
    subject.evaluations.push({ id: uid(), name: title.slice(0, 60), weight: round2(weight), grade, date: "", type: "other" });
    persist();
    resetQuickEvalForm();
    render();
    toast("Evaluación agregada.", "success");
  }
  // -------------------- Notes / Links --------------------
  function renderNotes(subject) {
    // Si hay un apunte pendiente de otra materia, se conserva antes de cambiar de vista.
    if (notesDirty && notesSubjectId && notesSubjectId !== subject.id) flushNotesSave();
    // storage.js todavía podría estar migrando/leyendo: no pisar el textarea con vacío.
    if (!stateHydrated) return;
    const notes = typeof subject.notes === "string" ? subject.notes : "";
    if (document.activeElement !== dom.notesTextarea) dom.notesTextarea.value = notes;
    dom.notesSaveHint.textContent = "";
    dom.notesSaveHint.className = "save-hint";
  }

  function showNotesHint(res) {
    if (!dom.notesSaveHint) return;
    dom.notesSaveHint.textContent = res.ok ? "Guardado" : "Sin guardar";
    dom.notesSaveHint.className = res.ok ? "save-hint saved" : "save-hint error";
    setTimeout(() => {
      if (dom.notesSaveHint.textContent === "Guardado") {
        dom.notesSaveHint.textContent = "";
        dom.notesSaveHint.className = "save-hint";
      }
    }, 1500);
  }

  function handleNotesInput() {
    const subjectId = currentSubjectId;
    if (!getSubjectById(subjectId)) return;
    notesSubjectId = subjectId;
    notesPendingText = dom.notesTextarea.value;
    notesDirty = true;
    dom.notesSaveHint.textContent = "Guardando...";
    dom.notesSaveHint.className = "save-hint";
    clearTimeout(notesSaveTimer);
    notesSaveTimer = setTimeout(async () => {
      notesSaveTimer = null;
      if (!notesDirty) return;
      const pendingSubject = getSubjectById(notesSubjectId);
      if (!pendingSubject) { notesDirty = false; notesPendingText = ""; return; }
      // Usa el texto capturado con su subjectId, no el textarea actual (pudo cambiar de materia).
      pendingSubject.notes = notesPendingText;
      notesDirty = false;
      notesPendingText = "";
      const res = await persist();
      if (notesSubjectId === currentSubjectId) showNotesHint(res);
    }, 400);
  }

  // Descarta apuntes pendientes cuando el estado se reemplaza por completo
  // (importar respaldo / deshacer): un autosave atrasado no debe pisar el estado nuevo.
  function discardPendingNotes() {
    if (notesSaveTimer) { clearTimeout(notesSaveTimer); notesSaveTimer = null; }
    notesDirty = false;
    notesPendingText = "";
  }

  function flushNotesSave(withSyncFallback = false) {
    if (!notesDirty && !notesSaveTimer) return;
    if (notesSaveTimer) {
      clearTimeout(notesSaveTimer);
      notesSaveTimer = null;
    }
    if (!notesDirty) return;
    const pendingSubject = getSubjectById(notesSubjectId);
    if (!pendingSubject) { notesDirty = false; notesPendingText = ""; return; }
    pendingSubject.notes = notesPendingText;
    notesDirty = false;
    notesPendingText = "";
    // Al cerrar/recargar se escribe primero de forma síncrona (no depende del await).
    if (withSyncFallback) persistSyncFallback();
    persist().then((res) => { if (notesSubjectId === currentSubjectId) showNotesHint(res); });
  }

  function renderLinks(subject) {
    const links = subject.links || [];
    dom.linksList.innerHTML = "";
    if (links.length === 0) {
      const empty = document.createElement("div");
      empty.className = "links-empty";
      empty.textContent = "No hay enlaces guardados. Agrega el aula virtual, el drive o lo que uses más.";
      dom.linksList.appendChild(empty);
      return;
    }
    for (const link of links) {
      const row = document.createElement("div");
      row.className = "link-item";
      const safeUrl = isValidUrl(link.url) ? link.url : "#";
      const displayUrl = link.url.replace(/^https?:\/\//i, "").replace(/\/$/, "");
      row.innerHTML = `
        <div class="link-item-icon" aria-hidden="true">
          <svg aria-hidden="true" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke-width="1.6"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
        </div>
        <div class="link-item-body">
          <a class="link-item-label" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(link.url)}">${escapeHtml(link.label)}</a>
          <span class="link-item-url" title="${escapeHtml(link.url)}">${escapeHtml(displayUrl)}</span>
        </div>
        <button class="link-delete-btn" aria-label="Eliminar enlace" data-link-id="${escapeHtml(link.id)}">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6L18 18M18 6L6 18" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
        </button>`;
      q(".link-delete-btn", row).addEventListener("click", () => deleteLink(subject.id, link.id));
      dom.linksList.appendChild(row);
    }
  }

  function addLinkFromInput() {
    const subject = getSubjectById(currentSubjectId);
    if (!subject) return;
    const label = dom.linkLabelInput.value.trim();
    let url = dom.linkUrlInput.value.trim();
    dom.linkError.textContent = "";
    if (!label) { dom.linkError.textContent = "Escribe un nombre para el enlace."; dom.linkLabelInput.focus(); return; }
    if (!url) { dom.linkError.textContent = "Pega la URL del enlace."; dom.linkUrlInput.focus(); return; }
    url = normalizeUrl(url);
    if (!isValidUrl(url)) { dom.linkError.textContent = "La URL no es válida. Ejemplo: https://aula.ejemplo.com"; dom.linkUrlInput.focus(); return; }
    subject.links.push({ id: uid(), label: label.slice(0, 60), url });
    persist();
    dom.linkLabelInput.value = ""; dom.linkUrlInput.value = "";
    renderLinks(subject);
    toast("Enlace agregado.", "success");
  }

  function deleteLink(subjectId, linkId) {
    const subject = getSubjectById(subjectId);
    if (!subject) return;
    subject.links = subject.links.filter((l) => l.id !== linkId);
    persist();
    renderLinks(subject);
  }

  // -------------------- Resumen / Semestre --------------------
  function renderResumen() {
    renderPeriodSettings();
    renderLastBackupHint();
    const displayPrefs = readDisplayPrefs();
    if (dom.gradeDecimalsSelect) dom.gradeDecimalsSelect.value = String(displayPrefs.decimals);
    if (dom.attendanceDisplaySelect) dom.attendanceDisplaySelect.value = displayPrefs.attendance;
    renderSwCacheInfo();
    renderAuthLicense();
    renderCloudBackupMeta();
    const subjects = state.subjects || [];
    dom.sumSubjects.textContent = String(subjects.length);

    const graded = subjects.map((s) => ({ s, stats: calcSubjectStats(s) })).filter((x) => x.stats.gradedCount > 0);
    if (!graded.length) {
      dom.sumAverage.textContent = "—";
    } else {
      const avg = graded.reduce((a, x) => a + x.stats.currentGrade, 0) / graded.length;
      dom.sumAverage.textContent = formatGradeShort(avg);
    }

    const approved = subjects.filter((s) => {
      const st = calcSubjectStats(s);
      return st.neededStatus === "ok" || st.neededStatus === "done_pass";
    }).length;
    const atRisk = subjects.filter((s) => {
      const st = calcSubjectStats(s);
      return st.neededStatus === "impossible" || st.neededStatus === "hard" || st.neededStatus === "done_fail";
    }).length;
    dom.sumApproved.textContent = String(approved);
    dom.sumAtRisk.textContent = String(atRisk);

    dom.sumUpcoming.textContent = String(getUpcomingEvaluations(7).length);

    // overall progress
    let totalWeightAll = 0;
    let evaluatedAll = 0;
    for (const s of subjects) {
      const st = calcSubjectStats(s);
      totalWeightAll += 100;
      evaluatedAll += clamp(st.evaluatedWeight, 0, 100);
    }
    const pct = totalWeightAll > 0 ? Math.round((evaluatedAll / totalWeightAll) * 100) : 0;
    dom.sumProgress.textContent = `${pct}%`;

    // per-subject bars
    dom.semesterBars.innerHTML = "";
    if (!subjects.length) {
      dom.semesterBars.innerHTML = `<p class="muted small-note">Agrega materias para ver tu progreso del semestre aquí.</p>`;
    } else {
      for (const s of subjects) {
        const { stats, gradeTone, label } = getSubjectStatusInfo(s);
        const progressPct = clamp(stats.evaluatedWeight, 0, 100);
        const bar = document.createElement("div");
        bar.className = "semester-bar-row";
        bar.innerHTML = `
          <div class="semester-bar-top">
            <span class="semester-bar-name">${escapeHtml(s.name)}</span>
            <span class="semester-bar-grade ${gradeTone}">${stats.gradedCount > 0 ? escapeHtml(formatGradeShort(stats.currentGrade)) : "—"} / 20</span>
          </div>
          <div class="progress-track small" aria-hidden="true">
            <div class="progress-fill ${gradeTone === "bad" ? "bad" : gradeTone === "warn" ? "warn" : ""}" style="width:${progressPct}%"></div>
          </div>
          <div class="semester-bar-meta">
            <span>${progressPct}% evaluado</span>
            <span class="tone-${gradeTone}">${escapeHtml(label)}</span>
          </div>`;
        bar.addEventListener("click", () => openSubject(s.id));
        bar.tabIndex = 0;
        bar.setAttribute("role", "button");
        bar.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openSubject(s.id); } });
        dom.semesterBars.appendChild(bar);
      }
    }

    // próxima evaluación
    const nextEval = getGlobalNextEvaluation();
    if (dom.sumNextEval) dom.sumNextEval.textContent = nextEval ? nextEval.eval.name : "Sin pendientes";
    if (dom.sumNextEvalMeta) {
      dom.sumNextEvalMeta.textContent = nextEval
        ? `${nextEval.subject.name} · ${relativeDayLabel(nextEval.eval.date)}`
        : "Nada por ahora";
    }

    // bloques de hoy
    const todayIndex = new Date().getDay();
    const todayItems = todayIndex >= 1 && todayIndex <= 5
      ? (state.schedule || [])
          .filter((it) => Number(it.day) === todayIndex)
          .map((it) => ({ ...it, subject: getSubjectById(it.subjectId) }))
          .filter((it) => it.subject)
          .sort((a, b) => (toTimeMinutes(a.start) ?? 9999) - (toTimeMinutes(b.start) ?? 9999))
      : [];
    if (dom.sumTodayBlocks) {
      dom.sumTodayBlocks.textContent = todayItems.length
        ? `${todayItems.length} ${todayItems.length === 1 ? "clase" : "clases"}`
        : "Sin clases";
    }
    if (dom.sumTodayBlocksMeta) {
      dom.sumTodayBlocksMeta.textContent = todayItems.length
        ? todayItems.map((it) => `${shortScheduleTime(it.start) || "--:--"} ${it.subject.name}`).join(" · ")
        : "Día libre";
    }

    updateUndoImportUI();

    // profile
    if (document.activeElement !== dom.profileNameInput) {
      dom.profileNameInput.value = state.profile?.name || "";
    }

    // theme mode buttons
    dom.modeDarkBtn.classList.toggle("active", (state.settings?.themeMode || "dark") === "dark");
    dom.modeLightBtn.classList.toggle("active", state.settings?.themeMode === "light");

  }
  // -------------------- Modals: Subject --------------------
  function openSubjectModal(editSubjectId = null) {
    const editing = !!editSubjectId;
    dom.subjectModalTitle.textContent = editing ? "Editar materia" : "Nueva materia";
    dom.subjectNameError.textContent = "";
    dom.subjectNameInput.classList.remove("has-error");
    if (editing) {
      const subject = getSubjectById(editSubjectId);
      dom.subjectNameInput.value = subject ? subject.name : "";
      dom.saveSubjectModal.dataset.editId = editSubjectId;
    } else {
      dom.subjectNameInput.value = "";
      delete dom.saveSubjectModal.dataset.editId;
    }
    openModal(dom.subjectModal);
    setTimeout(() => dom.subjectNameInput.focus(), 60);
  }
  function closeSubjectModal() { closeModal(dom.subjectModal); dom.subjectNameError.textContent = ""; dom.subjectNameInput.classList.remove("has-error"); }
  function saveSubjectFromModal() {
    const name = dom.subjectNameInput.value.trim();
    if (!name) { dom.subjectNameError.textContent = "Escribe un nombre para la materia."; dom.subjectNameInput.classList.add("has-error"); dom.subjectNameInput.focus(); return; }
    if (name.length < 2) { dom.subjectNameError.textContent = "El nombre es muy corto."; dom.subjectNameInput.classList.add("has-error"); dom.subjectNameInput.focus(); return; }
    const editId = dom.saveSubjectModal.dataset.editId;
    if (editId) {
      const subject = getSubjectById(editId);
      if (!subject) { toast("No se encontró la materia.", "error"); closeSubjectModal(); return; }
      subject.name = name;
      persist(); closeSubjectModal(); render(); toast("Materia actualizada.", "success"); return;
    }
    const subject = { id: uid(), name, notes: "", links: [], evaluations: [], survivalChecklist: [], resources: [], createdAt: new Date().toISOString() };
    state.subjects.push(subject);
    persist(); closeSubjectModal(); render(); toast("Materia agregada.", "success");
  }
  function confirmDeleteSubject(subjectId) {
    const subject = getSubjectById(subjectId);
    if (!subject) return;
    showConfirm({
      title: "Eliminar materia",
      message: `¿Seguro que quieres eliminar "${subject.name}"? Se borrarán también sus evaluaciones, apuntes, enlaces y horario asociado.`,
      okLabel: "Eliminar materia",
      onOk: () => {
        state.subjects = state.subjects.filter((s) => s.id !== subjectId);
        state.schedule = (state.schedule || []).filter((it) => it.subjectId !== subjectId);
        writePendings(readPendings().filter((p) => p.subjectId !== subjectId));
        persist();
        currentSubjectId = null;
        showView("materias");
        toast("Materia eliminada.", "success");
      }
    });
  }
  // -------------------- Modals: Evaluation --------------------
  function openEvalModal(subjectId, evalId = null) {
    const subject = getSubjectById(subjectId);
    if (!subject) { toast("No se encontró la materia.", "error"); return; }
    editingEvalId = evalId || null;
    dom.evalError.textContent = "";
    dom.evalNameInput.classList.remove("has-error");
    dom.evalWeightInput.classList.remove("has-error");
    dom.evalGradeInput.classList.remove("has-error");

    if (evalId) {
      const ev = subject.evaluations.find((e) => e.id === evalId);
      if (!ev) { toast("No se encontró la evaluación.", "error"); return; }
      dom.evalModalTitle.textContent = "Editar evaluación";
      dom.evalNameInput.value = ev.name;
      dom.evalWeightInput.value = ev.weight !== null && ev.weight !== undefined ? String(ev.weight) : "";
      dom.evalGradeInput.value = ev.grade !== null && ev.grade !== undefined ? String(ev.grade) : "";
      dom.evalDateInput.value = ev.date || "";
      dom.evalTypeInput.value = ev.type || "other";
      if (dom.evalRefInput) dom.evalRefInput.value = getEvalRef(ev.id);
    } else {
      dom.evalModalTitle.textContent = "Nueva evaluación";
      dom.evalNameInput.value = "";
      dom.evalWeightInput.value = "";
      dom.evalGradeInput.value = "";
      dom.evalDateInput.value = "";
      dom.evalTypeInput.value = "exam";
      if (dom.evalRefInput) dom.evalRefInput.value = "";
    }
    openModal(dom.evalModal);
    setTimeout(() => dom.evalNameInput.focus(), 60);
  }
  function closeEvalModal() { closeModal(dom.evalModal); editingEvalId = null; dom.evalError.textContent = ""; dom.evalNameInput.classList.remove("has-error"); dom.evalWeightInput.classList.remove("has-error"); dom.evalGradeInput.classList.remove("has-error"); }
  function saveEvalFromModal() {
    const subject = getSubjectById(currentSubjectId);
    if (!subject) { toast("No se encontró la materia.", "error"); closeEvalModal(); return; }
    const name = dom.evalNameInput.value.trim();
    const weightRaw = dom.evalWeightInput.value.trim();
    const gradeRaw = dom.evalGradeInput.value.trim();
    const date = dom.evalDateInput.value;
    const type = dom.evalTypeInput.value || "other";
    const notaReferencia = dom.evalRefInput ? dom.evalRefInput.value.trim().slice(0, 140) : "";
    dom.evalError.textContent = "";
    dom.evalNameInput.classList.remove("has-error"); dom.evalWeightInput.classList.remove("has-error"); dom.evalGradeInput.classList.remove("has-error");

    if (!name) { dom.evalError.textContent = "Escribe un nombre para la evaluación."; dom.evalNameInput.classList.add("has-error"); dom.evalNameInput.focus(); return; }
    if (weightRaw === "") { dom.evalError.textContent = "Indica el peso (%) de la evaluación."; dom.evalWeightInput.classList.add("has-error"); dom.evalWeightInput.focus(); return; }
    const weight = Number(weightRaw);
    if (!Number.isFinite(weight) || weight < 0 || weight > 100) { dom.evalError.textContent = "El peso debe ser un número entre 0 y 100."; dom.evalWeightInput.classList.add("has-error"); dom.evalWeightInput.focus(); return; }
    let grade = null;
    if (gradeRaw !== "") {
      grade = Number(gradeRaw);
      if (!Number.isFinite(grade) || grade < 0 || grade > MAX_GRADE) { dom.evalError.textContent = `La nota debe estar entre 0 y ${MAX_GRADE}.`; dom.evalGradeInput.classList.add("has-error"); dom.evalGradeInput.focus(); return; }
      grade = round2(grade);
    }
    let cleanDate = "";
    if (date) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !parseLocalDate(date)) { dom.evalError.textContent = "La fecha no es válida."; return; }
      cleanDate = date;
    }
    const otherWeight = subject.evaluations.filter((e) => e.id !== editingEvalId).reduce((sum, e) => sum + (Number(e.weight) || 0), 0);
    const newTotal = round2(otherWeight + weight);
    if (newTotal > 100.01) { dom.evalError.textContent = `El peso total quedaría en ${formatPct(newTotal)}%. Ajusta los porcentajes para no pasar de 100%.`; dom.evalWeightInput.classList.add("has-error"); dom.evalWeightInput.focus(); return; }

    if (editingEvalId) {
      const ev = subject.evaluations.find((e) => e.id === editingEvalId);
      if (!ev) { toast("No se encontró la evaluación.", "error"); closeEvalModal(); return; }
      ev.name = name.slice(0, 60); ev.weight = round2(weight); ev.grade = grade; ev.date = cleanDate; ev.type = TYPE_LABELS[type] ? type : "other";
      if (grade !== null) setEvalAttendance(ev.id, "");
      if (notaReferencia) setEvalRef(ev.id, notaReferencia); else setEvalRef(ev.id, "");
      persist(); closeEvalModal(); render(); toast("Evaluación actualizada.", "success");
    } else {
      const newEv = { id: uid(), name: name.slice(0, 60), weight: round2(weight), grade, date: cleanDate, type: TYPE_LABELS[type] ? type : "other" };
      subject.evaluations.push(newEv);
      if (notaReferencia) setEvalRef(newEv.id, notaReferencia);
      persist(); closeEvalModal(); render(); toast("Evaluación agregada.", "success");
    }
  }
  function confirmDeleteEvaluation(subjectId, evalId) {
    const subject = getSubjectById(subjectId);
    if (!subject) return;
    const ev = subject.evaluations.find((e) => e.id === evalId);
    if (!ev) return;
    showConfirm({ title: "Eliminar evaluación", message: `¿Eliminar "${ev.name}"? Esta acción no se puede deshacer.`, okLabel: "Eliminar", onOk: () => {
      subject.evaluations = subject.evaluations.filter((e) => e.id !== evalId);
      persist(); render(); toast("Evaluación eliminada.", "success");
    }});
  }
  // -------------------- Pendientes: entregas y exámenes (localStorage) --------------------
  // Store independiente del estado principal para no tocar storage.js.
  const PENDINGS_KEY = "cursia.pendings.v1";
  let editingPendingId = null;

  function sanitizePendings(parsed) {
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    const out = [];
    for (const raw of parsed) {
      if (!isPlainObject(raw)) continue;
      const title = typeof raw.title === "string" ? raw.title.trim().slice(0, 80) : "";
      if (!title) continue;
      let id = typeof raw.id === "string" && raw.id ? raw.id : uid();
      if (seen.has(id)) id = uid();
      seen.add(id);
      const dueRaw = typeof raw.dueDate === "string" ? raw.dueDate : "";
      const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(dueRaw) && parseLocalDate(dueRaw) ? dueRaw : "";
      out.push({
        id,
        subjectId: typeof raw.subjectId === "string" ? raw.subjectId : "",
        title,
        dueDate,
        done: raw.done === true,
        createdAt: typeof raw.createdAt === "string" ? raw.createdAt : ""
      });
    }
    return out.slice(0, 1000);
  }

  function readPendings() {
    return readLocalJson(PENDINGS_KEY, [], sanitizePendings);
  }

  function writePendings(list) {
    return writeLocalJson(PENDINGS_KEY, sanitizePendings(list));
  }

  function sortPendings(list) {
    const when = (p) => (p.dueDate && parseLocalDate(p.dueDate) ? parseLocalDate(p.dueDate).getTime() : Infinity);
    return list.slice().sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      const wa = when(a);
      const wb = when(b);
      if (wa !== wb) return wa - wb;
      return a.title.localeCompare(b.title, "es");
    });
  }

  function pendingDateLabel(iso) {
    if (!iso) return "Sin fecha";
    const diff = daysBetween(todayISO(), iso);
    if (diff === null) return formatDateShort(iso);
    if (diff === 0) return "Hoy";
    if (diff === 1) return "Mañana";
    if (diff < 0) return `Vencido · ${formatDateShort(iso)}`;
    return formatDateShort(iso);
  }

  function pendingItemHtml(p, showSubject) {
    const subject = p.subjectId ? getSubjectById(p.subjectId) : null;
    const diff = p.dueDate ? daysBetween(todayISO(), p.dueDate) : null;
    const dateClass = !p.done && diff !== null && diff < 0 ? "is-overdue" : diff === 0 ? "is-today" : "";
    const meta = [
      `<span class="pending-date ${dateClass}">${escapeHtml(pendingDateLabel(p.dueDate))}</span>`,
      showSubject && subject ? `<span class="pending-subject">${escapeHtml(toTitleCase(subject.name))}</span>` : ""
    ].filter(Boolean).join('<span class="pending-dot" aria-hidden="true">·</span>');
    return `
      <div class="pending-item${p.done ? " is-done" : ""}">
        <label class="pending-check">
          <input type="checkbox" data-pending-toggle data-pending-id="${escapeHtml(p.id)}" ${p.done ? "checked" : ""} aria-label="Marcar ${escapeHtml(p.title)} como completado">
        </label>
        <button class="pending-main" type="button" data-pending-edit data-pending-id="${escapeHtml(p.id)}" data-subject-id="${escapeHtml(p.subjectId || "")}">
          <span class="pending-title">${escapeHtml(p.title)}</span>
          <span class="pending-meta">${meta}</span>
        </button>
        <button class="mini-icon-btn danger pending-del" type="button" data-pending-del data-pending-id="${escapeHtml(p.id)}" aria-label="Eliminar ${escapeHtml(p.title)}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6L18 18M18 6L6 18" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
        </button>
      </div>`;
  }

  function renderPendingHoy() {
    if (!dom.pendingListHoy) return;
    const items = sortPendings(readPendings().filter((p) => !p.subjectId || getSubjectById(p.subjectId)));
    dom.pendingListHoy.innerHTML = items.map((p) => pendingItemHtml(p, true)).join("");
    if (dom.pendingEmptyHoy) dom.pendingEmptyHoy.hidden = items.length !== 0;
    if (dom.pendingCountHoy) dom.pendingCountHoy.textContent = String(items.filter((p) => !p.done).length);
    if (dom.pendingHoySection) dom.pendingHoySection.hidden = items.length === 0;
  }

  function renderPendingSubject(subject) {
    if (!dom.pendingListSubject || !subject) return;
    const items = sortPendings(readPendings().filter((p) => p.subjectId === subject.id));
    dom.pendingListSubject.innerHTML = items.map((p) => pendingItemHtml(p, false)).join("");
    if (dom.pendingEmptySubject) dom.pendingEmptySubject.hidden = items.length !== 0;
  }

  function openPendingModal(subjectId, pendingId = null) {
    if (!dom.pendingModal) return;
    const subjects = state.subjects || [];
    if (!subjects.length) { toast("Agrega una materia primero.", "warn"); return; }
    const pending = pendingId ? readPendings().find((p) => p.id === pendingId) : null;
    if (pendingId && !pending) { toast("No se encontró el pendiente.", "error"); return; }
    editingPendingId = pendingId || null;
    dom.pendingError.textContent = "";
    dom.pendingTitleInput.classList.remove("has-error");
    dom.pendingSubjectSelect.innerHTML = subjects
      .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(toTitleCase(s.name))}</option>`)
      .join("");
    const preferred = pending ? pending.subjectId : (subjectId || "");
    if (preferred && subjects.some((s) => s.id === preferred)) dom.pendingSubjectSelect.value = preferred;
    dom.pendingModalTitle.textContent = pending ? "Editar pendiente" : "Nuevo pendiente";
    dom.pendingTitleInput.value = pending ? pending.title : "";
    dom.pendingDueDateInput.value = pending ? pending.dueDate : "";
    dom.pendingDoneInput.checked = pending ? !!pending.done : false;
    dom.deletePendingModal.hidden = !pending;
    openModal(dom.pendingModal);
    setTimeout(() => { if (dom.pendingTitleInput) dom.pendingTitleInput.focus(); }, 60);
  }

  function closePendingModal() {
    if (!dom.pendingModal) return;
    closeModal(dom.pendingModal);
    editingPendingId = null;
    if (dom.pendingError) dom.pendingError.textContent = "";
    if (dom.pendingTitleInput) dom.pendingTitleInput.classList.remove("has-error");
  }

  function savePendingFromModal() {
    const subject = getSubjectById(dom.pendingSubjectSelect.value);
    const title = dom.pendingTitleInput.value.trim();
    const dueDate = dom.pendingDueDateInput.value || "";
    const done = !!dom.pendingDoneInput.checked;
    dom.pendingError.textContent = "";
    dom.pendingTitleInput.classList.remove("has-error");
    if (!subject) { dom.pendingError.textContent = "Selecciona una materia."; return; }
    if (!title) {
      dom.pendingError.textContent = "Escribe un título para el pendiente.";
      dom.pendingTitleInput.classList.add("has-error");
      dom.pendingTitleInput.focus();
      return;
    }
    if (dueDate && !parseLocalDate(dueDate)) { dom.pendingError.textContent = "La fecha no es válida."; return; }

    const wasEditing = !!editingPendingId;
    const list = readPendings();
    if (editingPendingId) {
      const item = list.find((p) => p.id === editingPendingId);
      if (!item) { closePendingModal(); return; }
      Object.assign(item, { subjectId: subject.id, title: title.slice(0, 80), dueDate, done });
    } else {
      list.push({ id: uid(), subjectId: subject.id, title: title.slice(0, 80), dueDate, done, createdAt: new Date().toISOString() });
    }
    if (!writePendings(list)) {
      dom.pendingError.textContent = "No se pudo guardar: revisa el espacio del navegador.";
      return;
    }
    closePendingModal();
    render();
    toast(wasEditing ? "Pendiente actualizado." : "Pendiente agregado.", "success");
  }

  function togglePending(id, done) {
    const list = readPendings();
    const item = list.find((p) => p.id === id);
    if (!item) return;
    item.done = !!done;
    if (writePendings(list)) render();
  }

  function removePending(id, options = {}) {
    const list = readPendings();
    const next = list.filter((p) => p.id !== id);
    if (next.length === list.length) return;
    if (!writePendings(next)) { toast("No se pudo eliminar el pendiente.", "error"); return; }
    render();
    if (!options.silent) toast("Pendiente eliminado.", "success");
  }

  function deletePendingFromModal() {
    if (!editingPendingId) return;
    const id = editingPendingId;
    closePendingModal();
    removePending(id);
  }

  function icsEscapeText(value) {
    return String(value || "")
      .replace(/\\/g, "\\\\")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,")
      .replace(/\r?\n/g, "\\n");
  }

  function icsDateValue(iso) {
    return String(iso || "").replace(/-/g, "");
  }

  // Calendario .ics con eventos de día completo (DTEND es exclusivo).
  function buildPendingsIcs(items) {
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Kora//Pendientes//ES",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "X-WR-CALNAME:Kora"
    ];
    for (const p of items) {
      if (!p.dueDate) continue;
      const end = addDaysISO(p.dueDate, 1) || p.dueDate;
      const subject = p.subjectId ? getSubjectById(p.subjectId) : null;
      const summary = subject ? `${subject.name} · ${p.title}` : p.title;
      lines.push(
        "BEGIN:VEVENT",
        `UID:${icsEscapeText(p.id)}@cursia`,
        `DTSTAMP:${stamp}`,
        `DTSTART;VALUE=DATE:${icsDateValue(p.dueDate)}`,
        `DTEND;VALUE=DATE:${icsDateValue(end)}`,
        `SUMMARY:${icsEscapeText(summary)}`,
        "TRANSP:TRANSPARENT",
        "END:VEVENT"
      );
    }
    lines.push("END:VCALENDAR");
    return lines.join("\r\n") + "\r\n";
  }

  function exportPendingsIcs(subjectId) {
    const items = readPendings().filter((p) => !p.done && p.dueDate && (!subjectId || p.subjectId === subjectId));
    if (!items.length) {
      toast("No hay pendientes con fecha para exportar.", "warn");
      return;
    }
    try {
      downloadTextFile(`cursia-pendientes-${todayISO()}.ics`, buildPendingsIcs(items), "text/calendar");
      toast(`${items.length} fecha(s) exportadas. Abre el archivo para agregarlas al calendario.`, "success");
    } catch (e) {
      console.error("No se pudo exportar el calendario:", e);
      toast("No se pudo exportar el calendario.", "error");
    }
  }

  function bindPendingList(container) {
    if (!container) return;
    container.addEventListener("change", (e) => {
      const input = e.target.closest("[data-pending-toggle]");
      if (!input) return;
      togglePending(input.dataset.pendingId, input.checked);
    });
    container.addEventListener("click", (e) => {
      const del = e.target.closest("[data-pending-del]");
      if (del) { removePending(del.dataset.pendingId); return; }
      const edit = e.target.closest("[data-pending-edit]");
      if (edit) openPendingModal(edit.dataset.subjectId || "", edit.dataset.pendingId);
    });
  }

  // -------------------- Modals: Schedule --------------------
  let scheduleOverlapAckKey = "";
  function scheduleModalValueKey() {
    return [
      dom.scheduleSubjectSelect?.value || "",
      dom.scheduleDaySelect?.value || "",
      dom.scheduleStartInput?.value || "",
      dom.scheduleEndInput?.value || "",
      dom.scheduleRoomInput?.value || ""
    ].join("|");
  }

  function openScheduleModal(editId = null) {
    editingScheduleId = editId || null;
    scheduleOverlapAckKey = "";
    dom.scheduleError.textContent = "";
    dom.scheduleError.className = "field-error";
    const subjects = state.subjects || [];
    dom.scheduleSubjectSelect.innerHTML = "";

    if (!subjects.length) {
      const opt = document.createElement("option");
      opt.value = ""; opt.textContent = "Primero crea una materia";
      dom.scheduleSubjectSelect.appendChild(opt);
      dom.scheduleSubjectSelect.disabled = true;
      dom.scheduleSubjectHint.style.display = "block";
    } else {
      dom.scheduleSubjectSelect.disabled = false;
      dom.scheduleSubjectHint.style.display = "none";
      for (const s of subjects) {
        const opt = document.createElement("option");
        opt.value = s.id; opt.textContent = s.name;
        dom.scheduleSubjectSelect.appendChild(opt);
      }
    }

    if (dom.deleteScheduleModal) dom.deleteScheduleModal.hidden = !editingScheduleId;

    if (editingScheduleId) {
      const item = (state.schedule || []).find((x) => x.id === editingScheduleId);
      dom.scheduleModalTitle.textContent = "Editar clase";
      if (item) {
        dom.scheduleSubjectSelect.value = item.subjectId || (subjects[0] && subjects[0].id) || "";
        dom.scheduleDaySelect.value = String(item.day);
        dom.scheduleStartInput.value = item.start || "";
        dom.scheduleEndInput.value = item.end || "";
        dom.scheduleRoomInput.value = item.room || "";
      }
    } else {
      dom.scheduleModalTitle.textContent = "Agregar clase al horario";

      // Defaults ?tiles
      const today = new Date().getDay() === 0 ? 7 : new Date().getDay();
      dom.scheduleDaySelect.value = String(today >= 1 && today <= 7 ? today : 1);
      dom.scheduleStartInput.value = "";
      dom.scheduleEndInput.value = "";
      dom.scheduleRoomInput.value = "";
      if (subjects.length && !dom.scheduleSubjectSelect.value) dom.scheduleSubjectSelect.value = subjects[0].id;
    }

    openModal(dom.scheduleModal);
  }

  function closeScheduleModal() { closeModal(dom.scheduleModal); editingScheduleId = null; dom.scheduleError.textContent = ""; }
  function deleteScheduleFromModal() {
    if (!editingScheduleId) return;
    const item = (state.schedule || []).find((x) => x.id === editingScheduleId);
    if (!item) { closeScheduleModal(); return; }
    showConfirm({
      title: "Eliminar clase",
      message: "?Eliminar este bloque del horario?",
      okLabel: "Eliminar",
      onOk: () => {
        state.schedule = (state.schedule || []).filter((x) => x.id !== editingScheduleId);
        closeScheduleModal();
        render();
        persist();
      }
    });
  }

  function findOverlappingScheduleBlocks(candidate, excludeId) {
    const a = scheduleBlockRange(candidate);
    if (!a) return [];
    return (state.schedule || [])
      .map((it) => ({ it, block: scheduleBlockRange({ day: it.day, start: it.start, end: it.end }) }))
      .filter((r) => r.it && r.block && r.it.id !== excludeId && scheduleBlocksOverlap(a, r.block))
      .map((r) => r.it);
  }

  function saveScheduleFromModal() {
    dom.scheduleError.textContent = "";
    dom.scheduleError.className = "field-error";
    const subjectId = dom.scheduleSubjectSelect.value;
    const day = Number(dom.scheduleDaySelect.value);
    const start = dom.scheduleStartInput.value;
    const end = dom.scheduleEndInput.value;
    const room = dom.scheduleRoomInput.value.trim();

    if (!subjectId) { dom.scheduleError.textContent = "Selecciona una materia."; return; }
    if (!Number.isInteger(day) || day < 1 || day > 7) { dom.scheduleError.textContent = "Selecciona un día válido."; return; }
    if (!start) { dom.scheduleError.textContent = "Indica la hora de inicio."; return; }
    const startMin = toTimeMinutes(start);
    const endMin = toTimeMinutes(end);
    if (end && (startMin === null || endMin === null || endMin <= startMin)) {
      dom.scheduleError.textContent = "La hora de fin debe ser mayor que la de inicio.";
      return;
    }

    // Aviso de solapamiento (no bloquea): se confirma con un segundo clic en Guardar.
    const overlap = startMin !== null
      ? (findOverlappingScheduleBlocks({ day, start: start, end: end }, editingScheduleId)[0] || null)
      : null;
    const key = scheduleModalValueKey();
    if (overlap && scheduleOverlapAckKey !== key) {
      const other = getSubjectById(overlap.subjectId);
      const otherName = other ? toTitleCase(other.name) : "otra clase";
      const otherRange = formatTimeRange(overlap.start, overlap.end);
      dom.scheduleError.className = "field-error is-warning";
      dom.scheduleError.textContent = `Aviso: se solapa con ${otherName} (${otherRange}). Pulsa Guardar de nuevo para conservarlo.`;
      scheduleOverlapAckKey = key;
      return;
    }

    if (editingScheduleId) {
      const item = (state.schedule || []).find((x) => x.id === editingScheduleId);
      if (!item) { closeScheduleModal(); return; }
      item.subjectId = subjectId; item.day = day; item.start = start; item.end = end; item.room = room.slice(0, 40);
      persist(); closeScheduleModal(); render(); toast("Horario actualizado.", "success");
    } else {
      state.schedule = state.schedule || [];
      state.schedule.push({ id: uid(), subjectId, day, start, end, room: room.slice(0, 40), note: "" });
      persist(); closeScheduleModal(); render(); toast("Clase agregada al horario.", "success");
    }
  }

  // -------------------- Import schedule by image/PDF --------------------
  const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;
  let pendingImportFile = null;
  let importThumbUrl = null;

  function revokeImportThumb() {
    if (!importThumbUrl) return;
    try { URL.revokeObjectURL(importThumbUrl); } catch (e) { /* ignore */ }
    importThumbUrl = null;
  }

  function makeImportThumb(file) {
    revokeImportThumb();
    const wrap = document.createElement("div");
    wrap.className = "import-thumb-wrap";
    const img = document.createElement("img");
    img.className = "import-thumb";
    img.alt = "Vista previa de " + (file.name || "la imagen");
    importThumbUrl = URL.createObjectURL(file);
    img.src = importThumbUrl;
    img.onerror = () => {
      if (!dom.importScheduleError) return;
      dom.importScheduleError.textContent = "No se pudo mostrar la imagen.";
      dom.importScheduleError.hidden = false;
    };
    wrap.appendChild(img);
    return wrap;
  }

  function validateScheduleImportFile(file) {
    if (!file) return "Selecciona un archivo.";
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      return `El archivo pesa ${fileSizeLabel(file.size)}; el máximo es 10 MB.`;
    }
    const name = String(file.name || "").toLowerCase();
    const isPdf = file.type === "application/pdf" || name.endsWith(".pdf");
    const isImage = file.type.startsWith("image/");
    if (!isPdf && !isImage && !isHtmlFile(file)) {
      return "Formato no compatible. Usa PDF, PNG, JPG, WEBP o HTML.";
    }
    return "";
  }

  function handleImportScheduleFile(fileOverride) {
    const file = fileOverride || (dom.importScheduleFile.files && dom.importScheduleFile.files[0]);
    if (!file) return;
    const problem = validateScheduleImportFile(file);
    if (problem) {
      dom.importScheduleError.textContent = problem;
      dom.importScheduleError.hidden = false;
      return;
    }
    pendingImportFile = file;
    dom.importScheduleError.hidden = true;
    dom.importScheduleError.textContent = "";
    dom.importPreview.hidden = false;
    dom.importPreview.innerHTML = "";
    importedScheduleDraftRows = [];
    resetImportConfirmButton();

    const name = String(file.name || "").toLowerCase();
    const isPdf = file.type === "application/pdf" || name.endsWith(".pdf");

    if (isHtmlFile(file)) {
      const loading = document.createElement("p");
      loading.className = "field-hint";
      loading.textContent = "Leyendo tablas del HTML…";
      dom.importPreview.appendChild(loading);
      extractHtmlSchedule(file).then((items) => {
        dom.importPreview.innerHTML = "";
        if (items.length) {
          importedScheduleDraftRows = items;
          renderImportPreviewTable(importedScheduleDraftRows);
          dom.importScheduleError.hidden = true;
          dom.importScheduleError.textContent = "";
        } else {
          showEditableRowsForCompletion("No se reconocieron filas en el HTML. Completa la tabla editable.");
        }
      }).catch((err) => {
        dom.importPreview.innerHTML = "";
        showEditableRowsForCompletion("Error al leer el HTML: " + (err && err.message ? err.message : "") + " Completa la tabla editable.");
      });
      return;
    }

    if (isPdf) {
      const loading = document.createElement("p");
      loading.className = "field-hint";
      loading.textContent = "Leyendo texto del PDF…";
      dom.importPreview.appendChild(loading);
      extractPdfScheduleText(file).then(({ items, text }) => {
        dom.importPreview.innerHTML = "";
        const status = document.createElement("p");
        status.className = "field-hint";
        if (items.length) {
          importedScheduleDraftRows = items;
          status.textContent = "Texto extraído: filas detectadas localmente. Revísalas y confirma para guardar.";
          renderImportPreviewTable(importedScheduleDraftRows);
          dom.importPreview.insertBefore(status, dom.importPreview.firstChild);
          if (dom.importScheduleError) { dom.importScheduleError.hidden = true; dom.importScheduleError.textContent = ""; }
        } else if (text.trim()) {
          showEditableRowsForCompletion("Se extrajo texto del PDF pero no se reconocieron bloques. Completa la tabla editable.");
        } else {
          showEditableRowsForCompletion("PDF escaneado sin texto. Completa la tabla editable o pega el horario.");
        }
      }).catch((err) => {
        dom.importPreview.innerHTML = "";
        showEditableRowsForCompletion("Error al leer el PDF: " + (err && err.message ? err.message : "") + " Completa la tabla editable.");
      });
      return;
    }

    // Imagen: miniatura + OCR local. Si el OCR no está disponible o falla, no bloquea:
    // se abre la tabla editable con filas vacías y presets de horas.
    const thumb = makeImportThumb(file);
    dom.importPreview.appendChild(thumb);
    const loading = document.createElement("p");
    loading.className = "field-hint";
    loading.textContent = "Leyendo imagen con OCR local…";
    dom.importPreview.appendChild(loading);
    ocrImageSchedule(file).then(({ items, error }) => {
      dom.importPreview.innerHTML = "";
      if (items.length) {
        importedScheduleDraftRows = items;
        renderImportPreviewTable(importedScheduleDraftRows);
        dom.importPreview.insertBefore(thumb, dom.importPreview.firstChild);
        const ok = document.createElement("p");
        ok.className = "field-hint";
        ok.textContent = "OCR completado. Revisa y edita las filas antes de guardar.";
        dom.importPreview.insertBefore(ok, thumb.nextSibling);
        if (dom.importScheduleError) { dom.importScheduleError.hidden = true; dom.importScheduleError.textContent = ""; }
      } else {
        showEditableRowsForCompletion("OCR sin filas" + (error ? " (" + error + ")" : "") + ". Completa la tabla editable; sin necesidad de API key.");
        dom.importPreview.insertBefore(thumb, dom.importPreview.firstChild);
      }
    }).catch((err) => {
      dom.importPreview.innerHTML = "";
      showEditableRowsForCompletion("OCR no disponible: " + (err && err.message ? err.message : "") + ". Completa la tabla editable.");
      dom.importPreview.insertBefore(thumb, dom.importPreview.firstChild);
    });
  }

  // -------------------- OCR local de imágenes (tesseract.js) --------------------
  function tesseractAvailable() {
    const t = typeof window !== "undefined" ? window.Tesseract : null;
    if (!t) return false;
    if (typeof t.recognize === "function") return true;
    return !!(t.worker && typeof t.worker.create === "function");
  }

  // El OCR se carga solo cuando se necesita (no en el arranque).
  const TESSERACT_CDN_URL = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
  function ensureTesseractScript() {
    if (tesseractAvailable() || typeof document === "undefined") return;
    if (document.querySelector("script[data-tesseract-loader]")) return;
    const script = document.createElement("script");
    script.src = TESSERACT_CDN_URL;
    script.async = true;
    script.defer = true;
    script.dataset.tesseractLoader = "1";
    script.addEventListener("error", () => { try { script.remove(); } catch (e) { /* sin script */ } });
    document.head.appendChild(script);
  }

  function waitForTesseract(timeoutMs = 12000) {
    if (tesseractAvailable()) return Promise.resolve(true);
    if (typeof window === "undefined") return Promise.resolve(false);
    ensureTesseractScript();
    return new Promise((resolve) => {
      const started = Date.now();
      const id = setInterval(() => {
        if (tesseractAvailable()) { clearInterval(id); resolve(true); }
        else if (Date.now() - started >= timeoutMs) { clearInterval(id); resolve(false); }
      }, 150);
    });
  }

  function mapOcrLinesToBlocks(text) {
    const lines = String(text || "")
      .split(/\r?\n/)
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    return mapLocalScheduleLines(lines);
  }

  function makeBlankScheduleRow() {
    return { subject: "", section: "", credits: "", professor: "", day: 1, start: "", end: "", room: "" };
  }

  function showEditableRowsForCompletion(message) {
    importedScheduleDraftRows = [makeBlankScheduleRow(), makeBlankScheduleRow(), makeBlankScheduleRow()];
    renderImportPreviewTable(importedScheduleDraftRows);
    const hint = document.createElement("p");
    hint.className = "field-hint";
    hint.textContent = message || "No se detectaron filas. Completa la tabla editable y confirma.";
    dom.importPreview.insertBefore(hint, dom.importPreview.firstChild);
    if (dom.importScheduleError) {
      dom.importScheduleError.textContent = "";
      dom.importScheduleError.hidden = true;
    }
  }

  async function recognizeWithTesseract(file) {
    const T = window.Tesseract;
    if (typeof T.recognize === "function") {
      return T.recognize(file, "spa+eng", { logger: () => {} });
    }
    const worker = await T.worker.create("spa+eng");
    try {
      return await worker.recognize(file);
    } finally {
      try { await worker.terminate(); } catch (e) { /* ignore */ }
    }
  }

  async function ocrImageSchedule(file) {
    const ready = await waitForTesseract();
    if (!ready) return { items: [], error: "OCR no disponible (tesseract.js no cargó)." };
    try {
      const result = await recognizeWithTesseract(file);
      const text = (result && result.data && result.data.text) || "";
      const mapped = mapOcrLinesToBlocks(text);
      const items = parseImportedBlocks(mapped);
      return { items, text, error: "" };
    } catch (e) {
      console.warn("OCR local falló:", e);
      return { items: [], error: (e && e.message) ? e.message : "Error en OCR local." };
    }
  }

  function applyHourPresetToDraft(start, end, target) {
    if (!dom.importPreview || !start || !end || end <= start) return;
    const rows = dom.importPreview.querySelectorAll("tbody tr");
    rows.forEach((tr, idx) => {
      if (target === "first" && idx > 0) return;
      const s = tr.querySelector(".import-preview-start");
      const e = tr.querySelector(".import-preview-end");
      if (!s || !e) return;
      if (target === "empty" && (s.value || e.value)) return;
      const subject = tr.querySelector(".import-preview-subject");
      if (target === "empty" && subject && !subject.value.trim()) return;
      s.value = start;
      e.value = end;
    });
  }

  // Extrae texto y posiciones del PDF, y mapea códigos/secciones/profesores/horas en local.
  async function extractPdfScheduleText(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const loadingTask = pdfjsLib.getDocument({ data: bytes, cmapUrl: "//mozilla.github.io/pdf.js/cmaps/", fontUrl: "//mozilla.github.io/pdf.js/fonts/" });
    const pdf = await loadingTask.promise;
    const lines = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      let content;
      try { content = await pdf.getPage(p).then((pg) => pg.getTextContent()); }
      catch (e) { console.warn("No se pudo extraer texto de la página", p, e); continue; }
      const byY = new Map();
      for (const item of content.items || []) {
        const text = String(item.str || "").trim();
        if (!text) continue;
        const y = Math.round(item.transform[5]);
        if (!byY.has(y)) byY.set(y, []);
        byY.get(y).push({ text, x: item.transform[4] });
      }
      for (const [y, row] of [...byY.entries()].sort((a, b) => b[0] - a[0])) {
        row.sort((a, b) => a.x - b.x);
        lines.push(row.map((r) => r.text).join(" ").replace(/\s+/g, " ").trim());
      }
    }
    const text = lines.join("\n");
    return { text, items: mapLocalScheduleLines(lines) };
  }

  function mapLocalScheduleLines(lines) {
    const dayNames = { l: 1, lun: 1, lunes: 1, m: 2, mar: 2, martes: 2, mi: 3, mie: 3, "miércoles": 3, j: 4, jue: 4, jueves: 4, v: 5, vie: 5, viernes: 5 };
    const timeRe = /(\d{1,2}):(\d{2})\s*(?:a\s*|-\s*|–\s*)?(\d{1,2}):(\d{2})/i;
    const out = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      const tm = line.match(timeRe);
      if (!tm) continue;
      const start = String(tm[1]).padStart(2, "0") + ":" + tm[2];
      const end = String(tm[3]).padStart(2, "0") + ":" + tm[4];
      if (end <= start) continue;
      let day = 0;
      for (const [k, v] of Object.entries(dayNames)) {
        if (new RegExp("\\b" + k + "\\b", "i").test(line)) { day = v; break; }
      }
      if (!day) continue;
      const parts = line.split(/(\d{1,2}:\d{2}\s*(?:a\s*|-\s*|–\s*)?\d{1,2}:\d{2})/i).map((x) => x.trim()).filter(Boolean);
      const subjectPart = parts.find((p) => !timeRe.test(p) && /[A-Z0-9]{2,}/.test(p) && !/^\d/.test(p))
        || parts.find((p) => p && !timeRe.test(p))
        || "Materia";
      const subject = subjectFromHtmlCell(subjectPart).replace(/^(L|M|MI|J|V)\b/i, "").trim() || "Materia";
      const roomMatch = line.match(/(?:aula|salon|salón|sala|lab)\s*[:#]?\s*([A-Z0-9-]+)/i);
      const room = roomMatch ? roomMatch[1].toUpperCase() : "";
      out.push({ subject, day, start, end, room });
    }
    return out;
  }

  // -------------------- Import schedule from HTML tables --------------------
  function isHtmlFile(file) {
    if (!file) return false;
    const name = String(file.name || "").toLowerCase();
    return file.type === "text/html" || name.endsWith(".html") || name.endsWith(".htm");
  }

  function normalizeCellText(el) {
    return String((el && el.textContent) || "").replace(/\s+/g, " ").trim();
  }

  function dayFromText(text) {
    const map = { l: 1, lun: 1, lunes: 1, m: 2, mar: 2, martes: 2, mi: 3, mie: 3, "miércoles": 3, j: 4, jue: 4, jueves: 4, v: 5, vie: 5, viernes: 5 };
    const t = " " + String(text || "").toLowerCase() + " ";
    for (const key of Object.keys(map)) {
      if (new RegExp("\\b" + key + "\\b", "i").test(t)) return map[key];
    }
    return 0;
  }

  function timeRangeFromText(text) {
    const m = String(text || "").match(/(\d{1,2}):(\d{2})\s*(?:a\s*|-\s*|–\s*)?(\d{1,2}):(\d{2})/i);
    if (!m) return null;
    const start = String(m[1]).padStart(2, "0") + ":" + m[2];
    const end = String(m[3]).padStart(2, "0") + ":" + m[4];
    return end > start ? { start, end } : null;
  }

  function roomFromText(text) {
    const m = String(text || "").match(/\b(aula|sal[oó]n|sala|lab(?:oratorio)?)\s*[:#-]?\s*([A-Z0-9][A-Z0-9-]*)\b/i);
    if (!m) return "";
    if (/^aula$/i.test(m[1])) return m[2].toUpperCase();
    return (m[1] + " " + m[2]).toUpperCase().replace(/\s+/g, " ");
  }

  function subjectFromHtmlCell(cellText) {
    let cleaned = String(cellText || "")
      .replace(/\d{1,2}:\d{2}\s*(?:a\s*|-\s*|–\s*)?\d{1,2}:\d{2}/gi, " ")
      .replace(/\b(lunes|martes|miércoles|miercoles|jueves|viernes|lun|mar|mi|mie|jue|vie)\b/gi, " ")
      .replace(/(aula|salon|salón|sala|lab)\s*[:#]?\s*[A-Z0-9-]+/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) return "";
    // Conserva códigos tipo MAT-101 o nombres cortos; la vista previa es editable.
    return cleaned.slice(0, 80);
  }

  function dedupeScheduleItems(items) {
    const seen = new Set();
    const out = [];
    for (const it of items || []) {
      if (!it || !it.subject || !it.day || !it.start || !it.end || it.end <= it.start) continue;
      const key = [String(it.subject).toLowerCase(), it.day, it.start, it.end, String(it.room || "").toLowerCase()].join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(it);
    }
    return out;
  }

  function parseScheduleHtmlTable(table, tableIndex) {
    const rows = Array.from(table.querySelectorAll("tr")).filter((r) => r.closest("table") === table);
    if (!rows.length) return [];
    const cellsOf = (row) => Array.from(row.querySelectorAll("th,td")).filter((c) => c.closest("table") === table && c.closest("tr") === row);
    const headCells = cellsOf(rows[0]);
    const headDays = headCells.map((c) => dayFromText(normalizeCellText(c)));
    const hasDayHeader = headDays.some(Boolean);
    const items = [];

    for (let ri = hasDayHeader ? 1 : 0; ri < rows.length; ri++) {
      const texts = cellsOf(rows[ri]).map(normalizeCellText).filter(Boolean);
      if (!texts.length) continue;
      const joined = texts.join(" ");

      if (!hasDayHeader) {
        // Tabla tipo registro: una fila por clase (Materia, Día, Inicio, Fin, Aula).
        items.push(...mapLocalScheduleLines([joined]));
        continue;
      }

      // Tabla tipo cuadrícula: columnas = días, filas = franjas horarias.
      const rowTime = timeRangeFromText(joined);
      for (let ci = 0; ci < texts.length; ci++) {
        const day = headDays[ci] || dayFromText(texts[ci]);
        if (!day) continue;
        const time = timeRangeFromText(texts[ci]) || rowTime;
        if (!time) continue;
        const subject = subjectFromHtmlCell(texts[ci]);
        if (!subject) continue;
        items.push({ subject, day, start: time.start, end: time.end, room: roomFromText(texts[ci]) || roomFromText(joined) });
      }
    }
    return items;
  }

  async function extractHtmlSchedule(file) {
    const html = await file.text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    const tables = Array.from(doc.querySelectorAll("table"));
    let items = [];
    tables.forEach((table, i) => { items.push(...parseScheduleHtmlTable(table, i)); });
    if (!items.length) {
      // Fallback: líneas de texto suelto dentro del HTML.
      const bodyText = doc.body ? doc.body.textContent : "";
      const lines = String(bodyText).split(/\r?\n/).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
      items = mapLocalScheduleLines(lines);
    }
    return dedupeScheduleItems(items);
  }

function normalizeTime(t) {
    if (!t) return null;
    const m = t.match(/(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    return h * 60 + min;
  }

  function formatTimeMin(minutes) {
    const h = String(Math.floor(minutes / 60)).padStart(2, "0");
    const m = String(minutes % 60).padStart(2, "0");
    return `${h}:${m}`;
  }

  function parseImportedBlocks(rawBlocks) {
    const blocks = mergeScheduleBlocks(rawBlocks || []);
    return blocks
      .map((b) => {
        const start = normalizeTime(b.start);
        const end = normalizeTime(b.end);
        const day = Number(b.day);
        if (!start || !end || end <= start || !Number.isInteger(day) || day < 1 || day > 5) return null;
        return {
          subject: String(b.subject || b.subjectId || "").trim(),
          day,
          start: formatTimeMin(start),
          end: formatTimeMin(end),
          room: String(b.room || "").trim()
        };
      })
      .filter(Boolean);
  }

  // -------------------- Texto pegado de IUTAACO --------------------
  const IUTAACO_LOCAL_SUBJECT_NAMES = {
    "COE-143": "Comunicación y Expresión Oral y Escrita",
    "EST-143": "Estadística",
    "INF-143": "Introducción a la Informática",
    "PRA-133": "Práctica Profesional I",
    "SRC-142": "Sistemas y Redes de Computadoras"
  };
  const IUTAACO_EXAMPLE_TEXT = [
    "Código   Sección   Materia   Profesor",
    "COE-143  01  3 cr.  Comunicación y Expresión Oral y Escrita  Prof. Ana Torres  Lunes 07:00-09:00",
    "EST-143  02  3 cr.  Estadística  Prof. Luis Gómez  Martes 09:00-11:00",
    "INF-143  01  Introducción a la Informática  Prof. María Díaz  Jueves 14:00-16:00",
    "PRA-133  01  Práctica Profesional I  Prof. Carlos Ruiz  Viernes 08:00-10:00",
    "SRC-142  02  Sistemas y Redes de Computadoras  Prof. Javier Pérez"
  ].join("\n");

  const SUBJECT_CODE_RE = /\b([A-Z]{2,5}-\d{2,4})\b/gi;
  const TIME_RANGE_GLOBAL_RE = /\b(\d{1,2}):(\d{2})\s*(?:a\s*|-\s*|–\s*)?(\d{1,2}):(\d{2})\b/gi;
  // Letras acentuadas cuentan como letras: evita que "María" se lea como "mar" (martes).
  const LETTER_CLASS = "a-záéíóúüñ";
  const DAY_WORD_SOURCE = "(lunes|martes|miércoles|miercoles|jueves|viernes|lun|mar|mié|mie|jue|vie)";
  const DAY_WORD_GLOBAL_RE = new RegExp("(^|[^" + LETTER_CLASS + "])" + DAY_WORD_SOURCE + "(?![" + LETTER_CLASS + "])", "gi");
  // Título de profesor seguido de espacio: evita confundir "Profesional" con "Prof.".
  const PROFESSOR_TITLE_SOURCE = "(?:Prof(?:esor|esora)?\\.?|Ing\\.?|Lic\\.?|Msc\\.?|Ms\\.?|Dr\\.?|Dra\\.?)";
  const DAY_NUMBER_MAP = {
    lunes: 1, lun: 1,
    martes: 2, mar: 2,
    "miércoles": 3, miercoles: 3, mié: 3, mie: 3,
    jueves: 4, jue: 4,
    viernes: 5, vie: 5
  };

  function escapeRegExp(value) {
    return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function cleanIutaacoChunk(text) {
    return String(text || "")
      .replace(/\s+/g, " ")
      .replace(/^[\s|;\-–:.]+|[\s|;\-–:.]+$/g, "")
      .trim();
  }

  function firstScheduleIndex(text) {
    const source = String(text || "");
    const indexes = [];
    const timeMatch = source.match(/\d{1,2}:\d{2}/);
    if (timeMatch) indexes.push(timeMatch.index);
    const dayRe = new RegExp("(^|[^" + LETTER_CLASS + "])" + DAY_WORD_SOURCE + "(?![" + LETTER_CLASS + "])", "i");
    const dayMatch = source.match(dayRe);
    if (dayMatch) indexes.push(dayMatch.index + dayMatch[1].length);
    return indexes.length ? Math.min(...indexes) : -1;
  }

  function normalizeDayWord(word) {
    const w = String(word || "").toLowerCase();
    if (w === "miercoles") return "miércoles";
    if (w === "mié") return "miércoles";
    if (w === "mie") return "miércoles";
    if (w === "lun") return "lunes";
    if (w === "mar") return "martes";
    if (w === "jue") return "jueves";
    if (w === "vie") return "viernes";
    return w;
  }

  const NAME_STOPWORDS = new Set(["de", "del", "la", "el", "los", "las", "y", "e", "en", "a", "al", "con", "para", "por", "o", "u", "i", "ii", "iii", "iv", "v", "vi"]);

  function looksLikePersonName(word) {
    const t = String(word || "");
    if (!/^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]{2,}$/.test(t)) return false;
    return !NAME_STOPWORDS.has(t.toLowerCase());
  }

  function extractProfessorFromText(text) {
    const source = String(text || "");
    const labeledRe = new RegExp("\\b" + PROFESSOR_TITLE_SOURCE + "\\s+([^\\n|;]+)", "i");
    const m = source.match(labeledRe);
    if (m) {
      let name = m[1]
        .replace(TIME_RANGE_GLOBAL_RE, " ")
        .replace(DAY_WORD_GLOBAL_RE, " ")
        .replace(/\b(?:Secci[oó]n|Secc\.?|Sect\.?|Grupo|Turno)\s*[:#]?\s*[A-Z0-9-]+\b/gi, " ")
        .replace(/\b(?:cr[eé]ditos?|cred\.?|cr\.?)\s*[:#]?\s*\d{1,2}\b/gi, " ")
        .replace(/^[\s|;:.]+|[\s|;:.]+$/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      name = name.split(/\s+(?=Lunes|Martes|Miércoles|Miercoles|Jueves|Viernes|\d{1,2}:\d{2})/i)[0].trim();
      return name.slice(0, 60);
    }
    // Sin "Prof./Ing.": si las últimas 2 palabras antes del horario parecen nombre propio, son el profesor.
    const firstSchedule = firstScheduleIndex(source);
    const head = firstSchedule >= 0 ? source.slice(0, firstSchedule) : source;
    const words = head.split(/\s+/).filter(Boolean);
    if (words.length < 3) return "";
    const tail = words.slice(-2);
    return tail.every(looksLikePersonName) ? tail.join(" ").slice(0, 60) : "";
  }

  function extractSectionFromText(text) {
    const source = String(text || "");
    const named = source.match(/\b(?:Secci[oó]n|Secc\.?|Sect\.?|Grupo|Turno)\s*[:#]?\s*([A-Z0-9]{1,8})\b/i);
    if (named) return named[1].toUpperCase();
    // Solo busca la sección antes del primer día/hora para no tomar números del horario.
    const firstSchedule = firstScheduleIndex(source);
    const head = firstSchedule >= 0 ? source.slice(0, firstSchedule) : source;
    // Descarta lo que va antes del código (p. ej. el número de fila de la solicitud).
    const codeMatch = head.match(SUBJECT_CODE_RE);
    const scope = codeMatch ? head.slice(head.indexOf(codeMatch[0]) + codeMatch[0].length) : head;
    const clean = scope.replace(SUBJECT_CODE_RE, " ");
    const bare = clean
      .split(/[\t|;]|\s+/)
      .map((t) => t.replace(/^[\s:.\-]+|[\s:.\-]+$/g, ""))
      .find((t) => /^\d{1,2}$/.test(t) || /^[A-Z]\d{1,2}$/.test(t.toUpperCase()));
    if (!bare) return "";
    return bare.length === 1 ? "0" + bare : bare.toUpperCase();
  }

  function extractCreditsFromText(text, section) {
    const source = String(text || "");
    const labeled = source.match(/\b(?:cr[eé]ditos?|cred\.?|cr\.?)\s*[:#]?\s*(\d{1,2})\b/i);
    if (labeled) return labeled[1];
    // Sin etiqueta: el número pequeño que sigue a la sección suele ser créditos.
    if (section) {
      const afterSection = source.match(new RegExp("\\b" + escapeRegExp(section) + "\\b[^\\d]{0,6}(\\d{1,2})\\b", "i"));
      if (afterSection) return afterSection[1];
    }
    return "";
  }

  function extractNameFromText(text, code, section, professor, credits) {
    let cleaned = String(text || "");
    cleaned = cleaned.replace(new RegExp(escapeRegExp(code), "i"), " ");
    // Quita el número de fila o la sección que va justo después del código.
    cleaned = cleaned.replace(/^\s*\d{1,3}\s+/, " ");
    if (professor) {
      const profLabelRe = new RegExp("\\b" + PROFESSOR_TITLE_SOURCE + "\\s+([^\\n|;]+)", "i");
      const profLabel = cleaned.match(profLabelRe);
      cleaned = profLabel ? cleaned.replace(profLabel[0], " ") : cleaned.replace(new RegExp(escapeRegExp(professor), "i"), " ");
    }
    cleaned = cleaned
      .replace(TIME_RANGE_GLOBAL_RE, " ")
      .replace(DAY_WORD_GLOBAL_RE, " ")
      .replace(/\b(?:Secci[oó]n|Secc\.?|Sect\.?|Grupo|Turno)\s*[:#]?\s*[A-Z0-9-]+\b/gi, " ")
      .replace(/\b(?:cr[eé]ditos?|cred\.?|cr\.?)\s*[:#]?\s*\d{1,2}\b/gi, " ")
      .replace(/(?:aula|salon|salón|sala|lab)\s*[:#]?\s*[A-Z0-9-]+/gi, " ");
    if (section) {
      cleaned = cleaned.split(/\s+/).filter((t) => t.toLowerCase() !== section.toLowerCase()).join(" ");
    }
    if (credits) {
      let removed = false;
      cleaned = cleaned.split(/\s+/).filter((t) => {
        if (!removed && t === credits) { removed = true; return false; }
        return true;
      }).join(" ");
    }
    return cleanIutaacoChunk(cleaned).slice(0, 80);
  }

  function extractScheduleFromText(text) {
    const source = String(text || "");
    const days = [];
    const timeRanges = [];
    let match;
    const dayRe = new RegExp(DAY_WORD_GLOBAL_RE.source, "gi");
    while ((match = dayRe.exec(source))) {
      days.push(DAY_NUMBER_MAP[normalizeDayWord(match[2])] || 0);
    }
    const timeRe = new RegExp(TIME_RANGE_GLOBAL_RE.source, "gi");
    while ((match = timeRe.exec(source))) {
      const start = String(match[1]).padStart(2, "0") + ":" + match[2];
      const end = String(match[3]).padStart(2, "0") + ":" + match[4];
      if (end > start) timeRanges.push({ start, end });
    }
    if (!timeRanges.length) return null;
    return {
      day: days[0] || 0,
      start: timeRanges[0].start,
      end: timeRanges[0].end,
      room: roomFromText(source)
    };
  }

  function makePastedRow(info, schedule) {
    const row = {
      code: info.code,
      section: info.section || "",
      credits: info.credits || "",
      subject: info.subject,
      professor: info.professor || "",
      day: 1,
      start: "",
      end: "",
      room: schedule ? (schedule.room || "") : ""
    };
    if (schedule) {
      if (schedule.day >= 1 && schedule.day <= 5) row.day = schedule.day;
      row.start = schedule.start || "";
      row.end = schedule.end || "";
    }
    return row;
  }

  // Extrae código, sección, nombre y profesor de texto pegado de IUTAACO.
  // Si hay día/rango horario en la misma línea (o en líneas posteriores) lo asigna a esa materia.
  function parsePastedSubjectsText(rawText) {
    const source = String(rawText || "");
    if (!source.trim()) return [];
    const rows = [];
    let template = null;
    for (const rawLine of source.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const codeMatch = line.match(SUBJECT_CODE_RE);
      if (codeMatch) {
        const code = codeMatch[0].toUpperCase();
        const afterCode = line.slice(line.indexOf(codeMatch[0]) + codeMatch[0].length);
        const section = extractSectionFromText(line);
        const professor = extractProfessorFromText(line);
        const credits = extractCreditsFromText(afterCode, section);
        const name = extractNameFromText(line, code, section, professor, credits)
          || IUTAACO_LOCAL_SUBJECT_NAMES[code]
          || code;
        const subject = name === code ? code : `${code} · ${name}`;
        template = { code, section, credits, subject, professor };
        rows.push(makePastedRow(template, extractScheduleFromText(line)));
        continue;
      }
      const schedule = extractScheduleFromText(line);
      if (schedule && template) rows.push(makePastedRow(template, schedule));
    }

    const seen = new Set();
    return rows.filter((row) => {
      const key = [
        row.subject.toLowerCase(), row.section.toLowerCase(), row.professor.toLowerCase(),
        row.day, row.start, row.end, row.room.toLowerCase()
      ].join("|");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  let schedulePasteTimer = null;

  // Parsea el texto pegado y refresca la tabla editable. Devuelve las filas o null.
  function runPasteParser(options = {}) {
    try {
      const raw = dom.pasteScheduleText ? dom.pasteScheduleText.value : "";
      if (!raw.trim()) return null;
      const rows = parsePastedSubjectsText(raw);
      if (!rows.length) {
        if (!options.silent) showEditableRowsForCompletion("No se reconocieron códigos IUTAACO. Pega la tabla o carga el ejemplo.");
        return null;
      }
      importedScheduleDraftRows = rows;
      renderImportPreviewTable(rows);
      if (dom.importScheduleError) {
        dom.importScheduleError.textContent = "";
        dom.importScheduleError.hidden = true;
      }
      return rows;
    } catch (e) {
      console.warn("No se pudo procesar el texto pegado:", e);
      if (!options.silent && dom.importScheduleError) {
        dom.importScheduleError.textContent = "No se pudo procesar el texto pegado. Revisa el formato.";
        dom.importScheduleError.hidden = false;
      }
      return null;
    }
  }

  function schedulePasteParseSoon() {
    clearTimeout(schedulePasteTimer);
    schedulePasteTimer = setTimeout(() => {
      schedulePasteTimer = null;
      runPasteParser({ silent: true });
    }, 350);
  }

  function handlePasteDetailsToggle() {
    if (!dom.importPasteFallback || !dom.importPasteFallback.open) return;
    if (!dom.pasteScheduleText || !dom.pasteScheduleText.value.trim()) return;
    runPasteParser({ silent: true });
  }

  let pasteProcessBusy = false;

  function handlePasteScheduleProcess() {
    if (pasteProcessBusy) return; // evita doble clic
    pasteProcessBusy = true;
    try {
      clearTimeout(schedulePasteTimer);
      schedulePasteTimer = null;
      const rows = runPasteParser({ silent: false });
      if (rows) toast(`Texto IUTAACO procesado: ${rows.length} filas listas para revisar.`, "success");
    } catch (e) {
      console.error("Error al procesar texto IUTAACO:", e);
      if (dom.importScheduleError) {
        dom.importScheduleError.textContent = (e && e.message) ? e.message : "No se pudo procesar el texto pegado.";
        dom.importScheduleError.hidden = false;
      }
    } finally {
      pasteProcessBusy = false;
    }
  }

  function handleLoadIutaacoExample() {
    if (!dom.pasteScheduleText) return;
    dom.pasteScheduleText.value = IUTAACO_EXAMPLE_TEXT;
    handlePasteScheduleProcess();
  }

  // Choques de horario: entre las filas importadas y contra el horario actual.
  function scheduleBlockRange(source) {
    const item = source || {};
    const day = Number(item.day);
    const start = toTimeMinutes(item.start);
    if (!Number.isInteger(day) || day < 1 || day > 7 || start === null) return null;
    const end = toTimeMinutes(item.end);
    if (end !== null && end <= start) return null;
    return {
      day,
      start,
      end: end === null ? start + 1 : end,
      subject: String((item.subject || "Materia").trim() || "Materia"),
      source: item
    };
  }

  function scheduleBlocksOverlap(a, b) {
    return a.day === b.day && a.start < b.end && b.start < a.end;
  }

  function findScheduleOverlaps(rows) {
    const valid = (r) => scheduleBlockRange(r) !== null;
    const imported = (rows || []).map((r) => scheduleBlockRange(r)).filter(valid);
    const existing = (state.schedule || []).map((it) => {
      const subject = getSubjectById(it.subjectId);
      return scheduleBlockRange({ subject: subject ? subject.name : "Materia", day: it.day, start: it.start, end: it.end });
    }).filter(valid);
    const sameSubject = (a, b) => {
      const ca = subjectCodeFromName(a.subject);
      const cb = subjectCodeFromName(b.subject);
      return ca && cb ? ca === cb : a.subject.toLowerCase() === b.subject.toLowerCase();
    };
    const blocks = imported.concat(existing);
    const overlaps = [];
    for (let i = 0; i < blocks.length; i++) {
      for (let j = i + 1; j < blocks.length; j++) {
        // El mismo bloque que el upsert actualizará no es un choque.
        if (sameSubject(blocks[i], blocks[j]) && blocks[i].start === blocks[j].start) continue;
        if (scheduleBlocksOverlap(blocks[i], blocks[j])) overlaps.push([blocks[i], blocks[j]]);
      }
    }
    return overlaps;
  }

  function renderImportPreviewTable(rows) {
    if (!dom.importPreview) return;
    dom.importPreview.hidden = false;
    dom.importPreview.innerHTML = "";
    const title = document.createElement("p");
    title.className = "field-hint";
    title.textContent = "Revisa y edita las filas detectadas antes de guardar:";
    dom.importPreview.appendChild(title);

    const overlaps = findScheduleOverlaps(rows);
    if (overlaps.length) {
      const warn = document.createElement("p");
      warn.className = "import-overlap-warning";
      warn.setAttribute("role", "alert");
      const detail = overlaps.slice(0, 2)
        .map(([a, b]) => `${getDayNameShort(a.day)} ${formatTimeMin(a.start)}–${formatTimeMin(a.end)} vs ${formatTimeMin(b.start)}–${formatTimeMin(b.end)} (${b.subject})`)
        .join("; ");
      warn.textContent = `Aviso: ${overlaps.length} solapamiento(s) de horario. ${detail}. Revisa antes de guardar.`;
      dom.importPreview.appendChild(warn);
    }

    const presets = document.createElement("div");
    presets.className = "import-hour-presets";
    presets.setAttribute("aria-label", "Presets rápidos de horas");
    const presetLabel = document.createElement("span");
    presetLabel.className = "field-hint";
    presetLabel.textContent = "Llena horas vacías:";
    presets.appendChild(presetLabel);
    [
      ["07:00", "09:00", "07:00–09:00"],
      ["09:00", "11:00", "09:00–11:00"],
      ["14:00", "16:00", "14:00–16:00"],
      ["16:00", "18:00", "16:00–18:00"]
    ].forEach(([start, end, label]) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-ghost btn-small";
      btn.textContent = label;
      btn.addEventListener("click", () => applyHourPresetToDraft(start, end, "empty"));
      presets.appendChild(btn);
    });
    const addRowBtn = document.createElement("button");
    addRowBtn.type = "button";
    addRowBtn.className = "btn-ghost btn-small";
    addRowBtn.textContent = "+ Agregar fila";
    addRowBtn.addEventListener("click", () => {
      importedScheduleDraftRows.push(makeBlankScheduleRow());
      renderImportPreviewTable(importedScheduleDraftRows);
      const inputs = dom.importPreview.querySelectorAll(".import-preview-subject");
      if (inputs.length) inputs[inputs.length - 1].focus();
    });
    presets.appendChild(addRowBtn);

    const clearTimesBtn = document.createElement("button");
    clearTimesBtn.type = "button";
    clearTimesBtn.className = "btn-ghost btn-small";
    clearTimesBtn.textContent = "Borrar horas";
    clearTimesBtn.addEventListener("click", () => {
      dom.importPreview.querySelectorAll("tbody tr").forEach((tr) => {
        const s = tr.querySelector(".import-preview-start");
        const e = tr.querySelector(".import-preview-end");
        if (s) s.value = "";
        if (e) e.value = "";
      });
    });
    presets.appendChild(clearTimesBtn);
    dom.importPreview.appendChild(presets);

    const scroll = document.createElement("div");
    scroll.className = "import-preview-scroll";
    const table = document.createElement("table");
    table.className = "import-preview-table";
    table.innerHTML = "<thead><tr><th>Materia</th><th>Sección</th><th>Créd.</th><th>Profesor</th><th>Día</th><th>Inicio</th><th>Fin</th><th>Aula</th></tr></thead>";
    const tbody = document.createElement("tbody");
    rows.forEach((row, index) => {
      const tr = document.createElement("tr");
      const makeInput = (className, value, placeholder, type) => {
        const input = document.createElement("input");
        input.className = `input ${className}`;
        input.dataset.index = String(index);
        if (type) input.type = type;
        input.value = value || "";
        input.placeholder = placeholder;
        return input;
      };
      const subjectInput = makeInput("import-preview-subject", row.subject || "", "Materia");
      const sectionInput = makeInput("import-preview-section", row.section || "", "Secc.");
      const creditsInput = makeInput("import-preview-credits", row.credits || "", "Créd.");
      const professorInput = makeInput("import-preview-professor", row.professor || "", "Profesor");
      const daySelect = document.createElement("select");
      daySelect.className = "input import-preview-day";
      daySelect.dataset.index = String(index);
      ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes"].forEach((label, i) => {
        const opt = document.createElement("option");
        opt.value = String(i + 1);
        opt.textContent = label;
        if (row.day === i + 1) opt.selected = true;
        daySelect.appendChild(opt);
      });
      const startInput = makeInput("import-preview-start", row.start || "", "Inicio", "time");
      const endInput = makeInput("import-preview-end", row.end || "", "Fin", "time");
      const roomInput = makeInput("import-preview-room", row.room || "", "Aula");
      [subjectInput, sectionInput, creditsInput, professorInput, daySelect, startInput, endInput, roomInput].forEach((el) => {
        const td = document.createElement("td");
        td.appendChild(el);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    scroll.appendChild(table);
    dom.importPreview.appendChild(scroll);
  }

  function readImportPreviewRows() {
    if (!dom.importPreview) return [];
    const rows = [];
    dom.importPreview.querySelectorAll("tbody tr").forEach((tr) => {
      const subject = tr.querySelector(".import-preview-subject")?.value.trim() || "";
      const section = tr.querySelector(".import-preview-section")?.value.trim() || "";
      const credits = tr.querySelector(".import-preview-credits")?.value.trim() || "";
      const professor = tr.querySelector(".import-preview-professor")?.value.trim() || "";
      const day = Number(tr.querySelector(".import-preview-day")?.value);
      const start = tr.querySelector(".import-preview-start")?.value || "";
      const end = tr.querySelector(".import-preview-end")?.value || "";
      const room = tr.querySelector(".import-preview-room")?.value.trim() || "";
      if (!subject || !start || !end || end <= start || !Number.isInteger(day) || day < 1 || day > 5) return;
      rows.push({ subject, section, credits, professor, day, start, end, room });
    });
    return rows;
  }

  // -------------------- Snapshot / deshacer importación --------------------
  const IMPORT_SNAPSHOT_KEY = "cursia.import.snapshot.v1";

  function sanitizeImportSnapshot(parsed) {
    if (!isPlainObject(parsed) || !isPlainObject(parsed.state)) return null;
    const state = parsed.state;
    if (!Array.isArray(state.subjects) || !Array.isArray(state.schedule)) return null;
    const savedAt = typeof parsed.savedAt === "string" && !Number.isNaN(new Date(parsed.savedAt).getTime())
      ? parsed.savedAt
      : new Date().toISOString();
    return {
      savedAt,
      state
    };
  }

  function readImportSnapshot() {
    return readLocalJson(IMPORT_SNAPSHOT_KEY, null, sanitizeImportSnapshot);
  }

  function formatSnapshotTime(iso) {
    const date = iso ? new Date(iso) : null;
    if (!date || Number.isNaN(date.getTime())) return "";
    return date.toLocaleString("es", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  }

  function updateUndoImportUI() {
    const snap = readImportSnapshot();
    if (dom.undoImportHint) {
      dom.undoImportHint.textContent = snap
        ? `Disponible: importación del ${formatSnapshotTime(snap.savedAt)}.`
        : "No hay importaciones recientes para deshacer.";
    }
    if (dom.resumenUndoImportBtn) {
      dom.resumenUndoImportBtn.hidden = !snap;
      dom.resumenUndoImportBtn.title = snap ? `Deshacer importación del ${formatSnapshotTime(snap.savedAt)}` : "";
    }
  }

  // Copia local del estado ANTES de importar (conserva notes, evaluaciones, etc.).
  function saveImportSnapshot() {
    if (!writeLocalJson(IMPORT_SNAPSHOT_KEY, {
      savedAt: new Date().toISOString(),
      state: JSON.parse(JSON.stringify(state))
    })) {
      toast("No se pudo crear el respaldo previo: revisa el espacio del navegador.", "warn");
      return false;
    }
    updateUndoImportUI();
    return true;
  }

  function clearImportSnapshot() {
    removeLocalJson(IMPORT_SNAPSHOT_KEY);
    updateUndoImportUI();
  }

  async function handleUndoImport() {
    const snap = readImportSnapshot();
    if (!snap) {
      toast("No hay una importación reciente para deshacer.", "warn");
      return;
    }
    try {
      discardPendingNotes();
      const imported = parseImportedJson(JSON.stringify(snap.state));
      state = imported.state;
      const res = await persist();
      if (!res.ok) {
        notifyStorageError(res);
        toast("Se restauró en memoria, pero no se pudo guardar.", "error");
        return;
      }
      clearImportSnapshot();
      closeImportScheduleModal();
      render();
      toast("Importación deshecha: volvieron tus datos anteriores.", "success");
    } catch (e) {
      console.error("Error al deshacer la importación:", e);
      toast("No se pudo deshacer la importación.", "error");
    }
  }

  async function applyImportedScheduleRows(rows) {
    if (!rows.length) throw new Error("La vista previa no contiene filas válidas.");
    saveImportSnapshot();
    state.schedule = Array.isArray(state.schedule) ? state.schedule : [];
    state.subjects = Array.isArray(state.subjects) ? state.subjects : [];
    let added = 0;
    let updated = 0;
    for (const row of rows) {
      const rowCode = subjectCodeFromName(row.subject);
      // Upsert por nombre exacto o, si falta, por código de materia (EST-143, COE-143…).
      let subject = state.subjects.find((s) => String(s.name || "").toLowerCase() === row.subject.toLowerCase())
        || (rowCode ? state.subjects.find((s) => subjectCodeFromName(s.name) === rowCode) : null);
      if (!subject) {
        subject = { id: uid(), name: row.subject, color: "#8b5cf6", evalCount: 0, evaluations: [], survivalChecklist: [] };
        state.subjects.push(subject);
      }
      const existing = state.schedule.find((x) => x.subjectId === subject.id && x.day === row.day && x.start === row.start);
      const patch = { subjectId: subject.id, day: row.day, start: row.start, end: row.end, room: String(row.room || "").slice(0, 40) };
      if (existing) {
        // Upsert: solo actualiza horario/aula; conserva id, notas, evaluaciones y cualquier otro campo.
        Object.assign(existing, patch);
        updated++;
      } else {
        const extras = [];
        if (row.section) extras.push("Secc. " + row.section);
        if (row.credits) extras.push(row.credits + " cr.");
        if (row.professor) extras.push("Prof. " + row.professor);
        state.schedule.push({ id: uid(), ...patch, note: extras.join(" · ").slice(0, 60) });
        added++;
      }
    }
    if (false) {
      const touched = new Set(rows.map((r) => r.subject.toLowerCase()));
      for (const subject of state.subjects) {
        if (!touched.has(String(subject.name || "").toLowerCase())) continue;
        subject.survivalChecklist = Array.isArray(subject.survivalChecklist) ? subject.survivalChecklist : [];
        const hasInitial = subject.survivalChecklist.some((t) => t && String(t.text || "").startsWith("Revisar horario de "));
        if (!hasInitial) {
          subject.survivalChecklist.push({ id: uid(), text: ("Revisar horario de " + subject.name).slice(0, 120), done: false });
        }
      }
    }
    await persist();
    render();
    // Refresca también las otras vistas clave para que las materias nuevas aparezcan ya.
    if (currentView !== "hoy") renderHoy();
    if (currentView !== "materias") renderMaterias();
    toast(`Horario importado: ${added} clases nuevas, ${updated} actualizadas.`, "success");
  }

  let importedScheduleDraftRows = [];

  let importConfirmBusy = false;

  async function handleConfirmImportSchedule() {
    if (importConfirmBusy) return; // evita doble clic mientras procesa
    importConfirmBusy = true;
    const btn = dom.confirmImportScheduleModal;
    let shouldClose = false;
    try {
      if (btn) {
        btn.disabled = true;
        btn.textContent = "Procesando...";
      }
      if (dom.importScheduleError) {
        dom.importScheduleError.hidden = true;
        dom.importScheduleError.textContent = "";
      }

      // Segundo clic: aplicar filas editadas de la vista previa.
      if (dom.importPreview && !dom.importPreview.hidden && dom.importPreview.querySelector("tbody tr")) {
        const rows = readImportPreviewRows();
        if (!rows.length) {
          throw new Error("Completa al menos una fila con materia, día y horas válidas.");
        }
        await applyImportedScheduleRows(rows);
        shouldClose = true;
        return;
      }

      // Texto pegado sin tabla previa: parsea y muestra la vista previa antes de guardar.
      const pastedText = String(dom.pasteScheduleText?.value || "").trim();
      if (pastedText) {
        const rows = runPasteParser({ silent: false });
        if (!rows) throw new Error("No se reconocieron materias en el texto pegado. Revisa el formato o usa «Cargar ejemplo IUTAACO».");
        if (dom.importScheduleError) {
          dom.importScheduleError.textContent = "Vista previa lista. Completa las horas si faltan y pulsa de nuevo «Confirmar importación».";
          dom.importScheduleError.hidden = false;
        }
        return;
      }

      const file = pendingImportFile || (dom.importScheduleFile?.files && dom.importScheduleFile.files[0]);
      if (!file) throw new Error("Selecciona un archivo HTML, PDF o imagen, o pega el texto del horario.");

      let detected = null;
      if (isHtmlFile(file)) {
        detected = await extractHtmlSchedule(file);
        if (!detected.length) throw new Error("No se reconocieron filas de horario en las tablas del HTML.");
      } else if (file.type.startsWith("image/")) {
        // Las imágenes se procesan con OCR local; la vista previa editable ya se mostró al seleccionar.
        const ocr = await ocrImageSchedule(file);
        detected = ocr.items;
        if (!detected.length) {
          showEditableRowsForCompletion("No se detectaron materias" + (ocr.error ? " (" + ocr.error + ")" : "") + "; agrega o pega el texto para crearlas.");
          return;
        }
      } else {
        const isPdf = file.type === "application/pdf" || String(file.name || "").toLowerCase().endsWith(".pdf");
        if (isPdf) {
          const local = await extractPdfScheduleText(file);
          if (local.items.length) {
            detected = local.items;
          } else if (local.text.trim()) {
            showEditableRowsForCompletion("No se detectaron materias en el PDF; agrega o pega el texto para crearlas.");
            return;
          } else {
            showEditableRowsForCompletion("PDF escaneado sin texto. Completa la tabla editable o pega el horario.");
            return;
          }
        } else {
          throw new Error("Formato no compatible. Usa HTML, PDF, imagen o pega el texto del horario.");
        }
      }

      importedScheduleDraftRows = parseImportedBlocks(detected);
      if (!importedScheduleDraftRows.length) {
        showEditableRowsForCompletion("No se detectaron materias; agrega o pega el texto para crearlas.");
        return;
      }
      renderImportPreviewTable(importedScheduleDraftRows);
      if (dom.importScheduleError) {
        dom.importScheduleError.textContent = "Vista previa lista. Edita por materia y vuelve a pulsar «Confirmar importación» para guardar.";
        dom.importScheduleError.hidden = false;
      }
      if (btn) btn.textContent = "Guardar horario importado";
    } catch (e) {
      console.error("Import schedule confirm error:", e);
      if (dom.importScheduleError) {
        dom.importScheduleError.textContent = (e && e.message) ? e.message : "No se pudo importar el horario.";
        dom.importScheduleError.hidden = false;
      }
    } finally {
      importConfirmBusy = false;
      resetImportConfirmButton();
      // Cierre limpio: solo cuando el guardado terminó (éxito); nunca deja el botón bloqueado.
      if (shouldClose) closeImportScheduleModal();
    }
  }

// Fusionar bloques de horario contiguos mismo código/aula
  function mergeScheduleBlocks(blocks) {
    if (!blocks || blocks.length === 0) return [];
    // Normalize each block: ensure day is number, times are minutes, subject/aula exist
    const normalized = blocks.map(b => ({
      subject: String(b.subject || "").trim(),
      subjectId: b.subjectId || (b.subject && getSubjectIdByName(b.subject)),
      day: typeof b.day === "number" ? b.day : (b.day && String(b.day).match(/[1-5]/) ? Number(b.day.match(/[1-5]/)[0]) : 1),
      start: normalizeTime(b.start) || 0,
      end: normalizeTime(b.end) || 0,
      room: String(b.room || "").trim(),
      note: b.note || ""
    }));
    // Sort by day, then start time
    normalized.sort((a, b) => a.day - b.day || a.start - b.start);
    const merged = [];
    for (const blk of normalized) {
      const last = merged[merged.length - 1];
      // Solo fusiona bloques contiguos del MISMO código/materia, día y aula.
      const sameSubject = String(last && (last.subject || last.subjectId) || "").toLowerCase() === String(blk.subject || blk.subjectId || "").toLowerCase();
      if (last && sameSubject && last.day === blk.day && last.room === blk.room && last.end >= blk.start) {
        if (blk.end > last.end) last.end = blk.end;
      } else {
        merged.push({ ...blk });
      }
    }
    // Convert minutes back to time strings
    return merged.map(b => ({
      subject: b.subject,
      subjectId: b.subjectId,
      day: b.day,
      start: formatTimeMin(b.start),
      end: formatTimeMin(b.end),
      room: b.room,
      note: b.note
    }));
  }

  function getSubjectIdByName(name) {
    const s = state.subjects.find((s) => s.name === name);
    return s ? s.id : null;
  }

  // Mostrar vista previa editable antes de confirmar
  function showImportPreview(items) {
    // Build a simple editable table/preview in the import panel
    const previewDiv = document.createElement("div");
    previewDiv.className = "import-preview-grid";
    previewDiv.innerHTML = `
      <p class="field-hint">Vista previa de horario importado. Edita si es necesario:</p>
      ${items.map((it, i) => {
        const subjectName = it.subjectId ? (state.subjects.find(s => s.id === it.subjectId)?.name || it.subjectId) : "Materia";
        return `<div class="import-preview-row" data-index="${i}">
        <span class="import-preview-subject">${escapeHtml(subjectName)}:</span>
        <select class="input import-preview-day" data-index="${i}">
          <option value="1" ${it.day === 1 ? "selected" : ""}>Lunes</option>
          <option value="2" ${it.day === 2 ? "selected" : ""}>Martes</option>
          <option value="3" ${it.day === 3 ? "selected" : ""}>Miércoles</option>
          <option value="4" ${it.day === 4 ? "selected" : ""}>Jueves</option>
          <option value="5" ${it.day === 5 ? "selected" : ""}>Viernes</option>
        </select>
        <span class="import-preview-time">${formatTimeMin(it.start)}-${formatTimeMin(it.end)}</span>
        <input class="input import-preview-room" value="${escapeHtml(it.room || "")}" data-index="${i}" placeholder="Aula">
      </div>`;
      }).join("")}
    `;
    // Insert preview into the import modal body or after it
    const existing = dom.importPreview.parentNode.querySelector(".import-preview-grid");
    if (existing) existing.remove();
    // We'll show it as a toast summary and let user confirm
    const summary = items.map(it => {
      const subj = it.subjectId ? (state.subjects.find(s => s.id === it.subjectId)?.name || it.subjectId) : "Materia";
      return `${subj} - Día ${it.day} ${formatTimeMin(it.start)}-${formatTimeMin(it.end)} ${it.room ? `(${it.room})` : ""}`;
    }).join(" · ");
    toast(`Horario importado: ${summary}`, "success");
    // Store the parsed items in a temp location for when user confirms
    window.__importedSchedule = items;
  }

  // -------------------- Confirm / modal helpers --------------------
  function openModal(overlay) { overlay.hidden = false; document.body.classList.add("modal-open"); }
  function closeModal(overlay) {
    overlay.hidden = true;
    const anyOpen = !dom.subjectModal.hidden || !dom.evalModal.hidden || !dom.confirmModal.hidden || !dom.scheduleModal.hidden
      || (dom.quickAddModal && !dom.quickAddModal.hidden)
      || (dom.pendingModal && !dom.pendingModal.hidden)
      || (dom.portalModal && !dom.portalModal.hidden);
    if (!anyOpen) document.body.classList.remove("modal-open");
  }
  function showConfirm({ title, message, okLabel, onOk }) {
    dom.confirmModalTitle.textContent = title || "Confirmar";
    dom.confirmModalMessage.textContent = message || "";
    dom.confirmOk.textContent = okLabel || "Eliminar";
    confirmCallback = onOk;
    openModal(dom.confirmModal);
  }
  function closeConfirm() { closeModal(dom.confirmModal); confirmCallback = null; }
  // Restaura siempre el botón Confirmar importación (texto + habilitado)
  function resetImportConfirmButton() {
    const btn = dom.confirmImportScheduleModal;
    if (!btn) return;
    btn.disabled = false;
    btn.textContent = "Confirmar importación";
  }
  // Cierre garantizado del modal de importación (X, Cancelar, backdrop, Esc)
  function closeImportScheduleModal() {
    const overlay = dom.importScheduleModal;
    if (!overlay) return;
    overlay.hidden = true;
    overlay.setAttribute("aria-hidden", "true");
    importedScheduleDraftRows = [];
    resetImportConfirmButton();
    if (dom.importScheduleError) { dom.importScheduleError.hidden = true; dom.importScheduleError.textContent = ""; }
    if (dom.importPreview) { dom.importPreview.hidden = true; dom.importPreview.innerHTML = ""; }
    if (dom.importScheduleFile) dom.importScheduleFile.value = "";
    if (dom.pasteScheduleText) dom.pasteScheduleText.value = "";
    pendingImportFile = null;
    revokeImportThumb();
    if (dom.importAddInitialTask) dom.importAddInitialTask.checked = false;
    // Solo libera el scroll si no queda otro modal abierto (onboarding incluido)
    const stillOpen = [dom.subjectModal, dom.evalModal, dom.pendingModal, dom.scheduleModal, dom.confirmModal, dom.onboardingOverlay, dom.quickAddModal]
      .some((m) => m && !m.hidden);
    if (!stillOpen) document.body.classList.remove("modal-open");
  }
  function handleGlobalKeydown(e) {
    if (e.key === "Escape") {
      if (dom.portalModal && !dom.portalModal.hidden) { closePortalModal(); return; }
      if (!dom.confirmModal.hidden) { closeConfirm(); return; }
      if (dom.pendingModal && !dom.pendingModal.hidden) { closePendingModal(); return; }
      if (dom.quickAddModal && !dom.quickAddModal.hidden) { closeQuickAddModal(); return; }
      if (!dom.evalModal.hidden) { closeEvalModal(); return; }
      if (!dom.subjectModal.hidden) { closeSubjectModal(); return; }
      if (!dom.scheduleModal.hidden) { closeScheduleModal(); return; }
      if (dom.importScheduleModal && !dom.importScheduleModal.hidden) { closeImportScheduleModal(); return; }
      if (survivalMode) { setSurvivalMode(false); return; }
      if (currentView === "materiaDetail") { showView("materias"); return; }
    }
  }
  function handleOverlayClick(e, overlay, closeFn) { if (e.target === overlay) closeFn(); }
  // -------------------- Export / Import --------------------
  const LAST_BACKUP_KEY = "cursia.lastBackup.v1";
  function readLastBackupAt() {
    try {
      const v = localStorage.getItem(LAST_BACKUP_KEY);
      return typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) ? v : "";
    } catch (e) { return ""; }
  }
  function markBackupDone() {
    try { localStorage.setItem(LAST_BACKUP_KEY, new Date().toISOString()); } catch (e) { /* sin almacenamiento */ }
  }
  function renderLastBackupHint() {
    if (!dom.lastBackupHint) return;
    const iso = readLastBackupAt();
    if (!iso) { dom.lastBackupHint.hidden = true; dom.lastBackupHint.textContent = ""; return; }
    const time = new Date(iso).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
    dom.lastBackupHint.hidden = false;
    dom.lastBackupHint.textContent = `Último respaldo: ${formatDateShort(iso.slice(0, 10))} · ${time}`;
  }

  async function renderSwCacheInfo() {
    if (!dom.swCacheInfo) return;
    if (!("serviceWorker" in navigator)) {
      dom.swCacheInfo.textContent = "Service Worker: no disponible";
      return;
    }
    try {
      const keys = ("caches" in window) ? await caches.keys() : [];
      const shell = keys.find((k) => k.startsWith("cursia-shell-v")) || "";
      if (shell) { dom.swCacheInfo.textContent = `Caché del shell: ${shell}`; return; }
      const reg = await navigator.serviceWorker.getRegistration();
      dom.swCacheInfo.textContent = reg ? "Service Worker activo (sin caché del shell)" : "Service Worker sin activar";
    } catch (e) {
      dom.swCacheInfo.textContent = "Service Worker: no disponible";
    }
  }

  // -------------------- Respaldo en la nube --------------------
  const CLOUD_BACKUP_LAST_KEY = "kora.cloudBackup.last.v1";
  function readCloudBackupLast() {
    try {
      const v = localStorage.getItem(CLOUD_BACKUP_LAST_KEY);
      return typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) ? v : "";
    } catch (e) { return ""; }
  }
  function writeCloudBackupLast(iso) {
    try { localStorage.setItem(CLOUD_BACKUP_LAST_KEY, iso); } catch (e) { /* sin almacenamiento */ }
  }
  function renderCloudBackupMeta(updatedAt) {
    if (!dom.cloudBackupMeta) return;
    const iso = updatedAt || readCloudBackupLast();
    if (!iso) { dom.cloudBackupMeta.textContent = "Último respaldo: --"; return; }
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) { dom.cloudBackupMeta.textContent = "Último respaldo: --"; return; }
    const time = parsed.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
    dom.cloudBackupMeta.textContent = `Último respaldo: ${formatDateShort(iso.slice(0, 10))} · ${time}`;
  }
  function cloudBackupUrl(path) {
    const base = typeof window !== "undefined" && typeof window.CURSIA_AUTH_ENDPOINT === "string"
      ? window.CURSIA_AUTH_ENDPOINT.trim().replace(/\/+$/, "")
      : "";
    if (!/^https?:\/\/[^\s]+$/i.test(base)) return "";
    return base + path;
  }
  async function getCloudSession() {
    const session = await getActiveSession();
    if (!session) return null;
    return { username: session.username, deviceId: session.deviceId };
  }
  function setCloudBackupBusy(kind) {
    const busy = !!kind;
    if (dom.cloudBackupSaveBtn) {
      dom.cloudBackupSaveBtn.disabled = busy;
      dom.cloudBackupSaveBtn.textContent = kind === "save" ? "Guardando…" : "Guardar respaldo";
    }
    if (dom.cloudBackupLoadBtn) {
      dom.cloudBackupLoadBtn.disabled = busy;
      dom.cloudBackupLoadBtn.textContent = kind === "load" ? "Restaurando…" : "Restaurar respaldo";
    }
  }
  function showCloudBackupError(message) {
    if (dom.cloudBackupError) dom.cloudBackupError.textContent = sanitizeServerText(message, 200);
  }
async function postCloudBackup(path, payload) {
  const isSave = String(path || "").includes("/save") || payload?.action === "save";
  const deviceId = payload?.deviceId || window.KoraCloudBackup?.getKoraDeviceId?.() || "default";
  if (window.KoraCloudBackup) {
    return isSave
      ? await window.KoraCloudBackup.guardarRespaldoNube(payload?.data)
      : await window.KoraCloudBackup.restaurarRespaldoNube();
  }
  const token = localStorage.getItem("kora_kv_token") || localStorage.getItem("kora_token") || localStorage.getItem("auth_token") || localStorage.getItem("token") || "";
  if (!token) throw new Error("Sesión no iniciada (falta token)");
  const url = cloudBackupUrl(path) || "https://kora-auth-admi.thejuanchoapp.workers.dev/api/kv/backup";
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` },
    body: JSON.stringify({ action: isSave ? "save" : "load", deviceId, ...(isSave ? { data: payload?.data } : {}) })
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || json?.ok === false) throw new Error(json?.error || `Error ${response.status} en respaldo`);
  return json;
}
  async function handleCloudBackupSave() {
    showCloudBackupError("");
    const session = await getCloudSession();
    if (!session) { showCloudBackupError("Inicia sesión para usar el respaldo en la nube."); return; }
    let raw = null;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch (e) { raw = null; }
    if (!raw) { showCloudBackupError("No hay datos locales para respaldar."); return; }
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
    if (!parsed || typeof parsed !== "object") { showCloudBackupError("Los datos locales no son válidos."); return; }
    setCloudBackupBusy("save");
    try {
      const data = await postCloudBackup("/backup/save", { username: session.username, deviceId: session.deviceId, data: parsed });
      const updatedAt = (typeof data.updatedAt === "string" && !Number.isNaN(Date.parse(data.updatedAt)))
        ? new Date(data.updatedAt).toISOString()
        : new Date().toISOString();
      writeCloudBackupLast(updatedAt);
      renderCloudBackupMeta(updatedAt);
      toast("Respaldo guardado en la nube.", "success");
    } catch (e) {
      showCloudBackupError((e && e.message) || "No se pudo guardar el respaldo.");
    } finally {
      setCloudBackupBusy("");
    }
  }
  const CLOUD_BACKUP_MAX_BYTES = 2 * 1024 * 1024;
  function normalizeCloudData(data) {
    if (typeof data === "string") {
      const text = data.trim();
      if (!text) return "";
      try {
        const parsed = JSON.parse(text);
        if (typeof parsed === "string") return parsed;
        if (parsed && typeof parsed === "object") return JSON.stringify(parsed);
        return "";
      } catch (e) { return ""; }
    }
    if (data && typeof data === "object") return JSON.stringify(data);
    return "";
  }
  // Evita contaminación de prototipos y profundidad abusiva en datos remotos.
  function stripUnsafeBackupKeys(value, depth = 0) {
    if (depth > 20) throw new Error("El respaldo tiene demasiada profundidad.");
    if (Array.isArray(value)) return value.map((v) => stripUnsafeBackupKeys(v, depth + 1));
    if (value && typeof value === "object") {
      const out = {};
      for (const [key, v] of Object.entries(value)) {
        if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
        out[key] = stripUnsafeBackupKeys(v, depth + 1);
      }
      return out;
    }
    return value;
  }
  function isValidBackupState(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    if (!Array.isArray(value.subjects)) return false;
    if (!value.subjects.every((s) => s && typeof s === "object" && !Array.isArray(s) && typeof s.name === "string")) return false;
    if (value.schedule !== undefined && !Array.isArray(value.schedule)) return false;
    if (value.settings !== undefined && (!value.settings || typeof value.settings !== "object" || Array.isArray(value.settings))) return false;
    if (value.profile !== undefined && (!value.profile || typeof value.profile !== "object" || Array.isArray(value.profile))) return false;
    if (value.version !== undefined && !Number.isFinite(Number(value.version))) return false;
    return true;
  }
    async function applyCloudBackup(data) {
      const payload = normalizeCloudData(data);
      if (!payload) { showCloudBackupError("Respaldo no válido: normalizeCloudData devolvió vacío."); return false; }
      const payloadBytes = typeof Blob !== "undefined" ? new Blob([payload]).size : payload.length;
      if (payloadBytes > CLOUD_BACKUP_MAX_BYTES) { showCloudBackupError("El respaldo supera el límite permitido."); return false; }
      let parsed = null;
      try { parsed = JSON.parse(payload); } catch (e) { parsed = null; }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) { showCloudBackupError("Respaldo no válido: JSON.parse falló o no es objeto."); return false; }
      let clean = null;
      try { clean = stripUnsafeBackupKeys(parsed); } catch (e) { showCloudBackupError("Respaldo no válido: stripUnsafeBackupKeys falló."); return false; }
      if (!isValidBackupState(clean)) {
        const keys = Object.keys(clean || {}).join(",") || "sin-claves";
        const subjInfo = Array.isArray(clean && clean.subjects) ? ("len=" + clean.subjects.length) : typeof (clean && clean.subjects);
        showCloudBackupError("Respaldo no válido: esquema (" + keys + " | subjects:" + subjInfo + ").");
        return false;
      }
      const safePayload = JSON.stringify(clean);
      try { localStorage.setItem(STORAGE_KEY, safePayload); } catch (e) {
        showCloudBackupError("No se pudo guardar el respaldo en este dispositivo.");
        return false;
      }
      clean.meta = Object.assign({}, clean.meta || {}, { updatedAt: new Date().toISOString() });
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(clean)); } catch (e) {}
    try { await idbPutState(clean); } catch (e) { console.warn("No se pudo escribir IndexedDB en restauración:", e); }
    try { await saveState(clean); } catch (e) { console.warn("No se pudo sincronizar el respaldo restaurado."); }
      toast("Respaldo restaurado. Recargando…", "success");
      setTimeout(() => { try { location.reload(); } catch (e) { /* sin recarga */ } }, 350);
      return true;
    }
  function unwrapCloudBackupEnvelope(input, depth = 0) {
  if (!input || depth > 4) return input;
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return input;
    try {
      return unwrapCloudBackupEnvelope(JSON.parse(trimmed), depth + 1);
    } catch (e) {
      return input;
    }
  }
  if (typeof input !== "object" || Array.isArray(input)) return input;
  if (Array.isArray(input.subjects)) return input;
  const keys = ["backup", "payload", "state", "data", "value", "item", "record", "snapshot"];
  for (const k of keys) {
    if (input[k] !== undefined && input[k] !== null) {
      const candidate = unwrapCloudBackupEnvelope(input[k], depth + 1);
      if (candidate && typeof candidate === "object" && Array.isArray(candidate.subjects)) {
        return candidate;
      }
    }
  }
  return input;
}
async function handleCloudBackupLoad() {
    showCloudBackupError("");
    const session = await getCloudSession();
    if (!session) { showCloudBackupError("Inicia sesión para usar el respaldo en la nube."); return; }
    showConfirm({
      title: "Restaurar respaldo",
      message: "Se reemplazarán los datos locales de este dispositivo con el respaldo en la nube. ¿Continuar?",
      okLabel: "Restaurar",
      onOk: async () => {
        setCloudBackupBusy("load");
        try {
          const data = await postCloudBackup("/backup/load", { username: session.username, deviceId: session.deviceId });
          if (typeof data.updatedAt === "string" && !Number.isNaN(Date.parse(data.updatedAt))) {
            const iso = new Date(data.updatedAt).toISOString();
            writeCloudBackupLast(iso);
            renderCloudBackupMeta(iso);
          }
        const rawBackup = unwrapCloudBackupEnvelope(data); console.warn("[cloud-backup] load keys:", data && Object.keys(data)); await applyCloudBackup(rawBackup);
        } catch (e) {
          showCloudBackupError((e && e.message) || "No se pudo restaurar el respaldo.");
        } finally {
          setCloudBackupBusy("");
        }
      }
    });
  }

  function handleExport() {
    try {
      const json = exportStateAsJson(state);
      const stamp = todayISO();
      downloadTextFile(`kora-respaldo-${stamp}.json`, json, "application/json");
      markBackupDone();
      renderLastBackupHint();
      toast("Respaldo exportado (JSON).", "success");
    } catch (e) {
      console.error(e);
      toast("No se pudo exportar el respaldo.", "error");
    }
  }

  function readLocalStorageMeta() {
    let raw;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch (e) {
      return { available: false, updatedAt: null, error: e && e.message ? e.message : "Acceso bloqueado" };
    }
    if (!raw) return { available: false, updatedAt: null, error: null };
    const parsed = parseLocalJson(raw, null);
    if (!isPlainObject(parsed)) {
      return { available: true, updatedAt: null, error: "JSON no legible" };
    }
    return {
      available: true,
      updatedAt: isPlainObject(parsed.meta) && typeof parsed.meta.updatedAt === "string" ? parsed.meta.updatedAt : null,
      error: null,
    };
  }

  function diagnosticRow(label, value, warn) {
    const row = document.createElement("div");
    row.className = warn ? "diagnostics-row is-warn" : "diagnostics-row";
    const key = document.createElement("span");
    key.className = "diagnostics-key";
    key.textContent = label;
    const val = document.createElement("span");
    val.className = "diagnostics-value";
    val.textContent = value;
    row.appendChild(key);
    row.appendChild(val);
    return row;
  }

  async function refreshDiagnostics() {
    const res = await persist(); // escritura fresca: valida ambos almacenes ahora mismo
    const mirrored = res.mirrored || {};
    const local = readLocalStorageMeta();
    const localValue = local.error
      ? `Error: ${local.error}`
      : local.updatedAt || (local.available ? "Sin updatedAt" : "No disponible");

    const rows = [
      diagnosticRow("IndexedDB", mirrored.indexeddb ? "Escritura OK" : "Sin escritura", !mirrored.indexeddb),
      diagnosticRow("localStorage", mirrored.localStorage ? "Escritura OK" : "Sin escritura", !mirrored.localStorage),
      diagnosticRow("Almacén principal", res.primary || "Ninguno", !res.primary),
      diagnosticRow("Último updatedAt", (state.meta && state.meta.updatedAt) || "—", false),
      diagnosticRow("Espejo localStorage", localValue, !!local.error || !local.available),
      diagnosticRow("Resultado", res.message || saveStatusLabel(res), !res.ok || !!res.blocked),
    ];
    if (res.blocked) rows.push(diagnosticRow("Aviso", "Almacenamiento restringido", true));
    dom.diagnosticsContent.textContent = "";
    rows.forEach((row) => dom.diagnosticsContent.appendChild(row));
  }

  async function toggleDiagnostics() {
    const show = dom.diagnosticsPanel.hidden;
    dom.diagnosticsPanel.hidden = !show;
    dom.diagnosticsBtn.setAttribute("aria-expanded", String(show));
    dom.diagnosticsBtn.textContent = show ? "Ocultar diagnóstico" : "Diagnóstico técnico";
    if (show) await refreshDiagnostics();
  }

  async function handleImportFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      if (!text.trim()) {
        toast("El archivo está vacío: no se importó nada.", "warn");
        return;
      }
      const { state: importedState, validation } = parseImportedJson(text);
      const subjectsCount = importedState.subjects.length;
      const scheduleCount = (importedState.schedule || []).length;
      showConfirm({
        title: "Importar respaldo",
        message: `Archivo validado: ${subjectsCount} materia(s) y ${scheduleCount} clase(s). Esto reemplazará los datos actuales en este dispositivo. ¿Quieres continuar?`,
        okLabel: "Importar y reemplazar",
        onOk: async () => {
          discardPendingNotes();
          saveImportSnapshot();
          state = importedState;
          const res = await persist();
          if (!res.ok) {
            notifyStorageError(res);
            toast("No se pudo importar: el respaldo no se pudo guardar.", "error");
            return;
          }
          applyTheme();
          currentSubjectId = null;
          showView("hoy");
          toast("Respaldo importado y guardado correctamente.", "success");
        }
      });
      if (validation && validation.errors.length) console.warn("Se normalizaron anomalías al importar:", validation.errors);
    } catch (e) {
      console.error(e);
      toast(e && e.message ? e.message : "El archivo no es válido o no se pudo importar.", "error");
    } finally {
      dom.importJsonInput.value = "";
    }
  }
  // -------------------- Portal universitario --------------------
  const PORTAL_STORAGE_KEY = "cursia.portal.config.v1";
  const PORTAL_DEFAULT_URL = "https://iutaaco.terna.net/";

  function isValidPortalUrl(url) {
    return /^https?:\/\/[^\s]+$/i.test(String(url || "").trim());
  }

  function normalizePortalUrl(raw) {
    let value = String(raw || "").trim();
    if (!value) return "";
    // Acepta dominios sin esquema, pero nunca convierte un esquema peligroso en http(s).
    if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) value = "https://" + value;
    return isValidPortalUrl(value) ? value : "";
  }

  function sanitizePortalConfig(parsed) {
    const source = isPlainObject(parsed) ? parsed : {};
    return {
      url: isValidPortalUrl(source.url) ? source.url : PORTAL_DEFAULT_URL,
      lastVisitAt: typeof source.lastVisitAt === "string" ? source.lastVisitAt : ""
    };
  }

  function readPortalConfig() {
    return readLocalJson(PORTAL_STORAGE_KEY, { url: PORTAL_DEFAULT_URL, lastVisitAt: "" }, sanitizePortalConfig);
  }

  function savePortalConfig(config) {
    if (!writeLocalJson(PORTAL_STORAGE_KEY, {
      url: config.url || PORTAL_DEFAULT_URL,
      lastVisitAt: config.lastVisitAt || ""
    })) {
      toast("No se pudo guardar la URL del portal.", "error");
      return false;
    }
    return true;
  }

  function formatPortalVisit(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const now = new Date();
    const time = date.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
    if (date.toDateString() === now.toDateString()) return `Última visita: hoy ${time}`;
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return `Última visita: ayer ${time}`;
    return `Última visita: ${date.toLocaleDateString("es", { day: "numeric", month: "short" })} ${time}`;
  }

  function updatePortalUI() {
    const config = readPortalConfig();
    if (dom.portalOpenLink) {
      dom.portalOpenLink.href = isValidPortalUrl(config.url) ? config.url : "#";
      dom.portalOpenLink.title = config.url;
    }
    if (dom.portalLastVisit) {
      const text = formatPortalVisit(config.lastVisitAt);
      dom.portalLastVisit.textContent = text;
      dom.portalLastVisit.hidden = !text;
    }
  }

  function handlePortalOpen(e) {
    const config = readPortalConfig();
    if (!isValidPortalUrl(config.url)) {
      e.preventDefault();
      toast("Configura una URL http(s) válida para el portal.", "error");
      openPortalModal();
      return;
    }
    // Deja que el navegador abra UNA sola pestaña (target=_blank rel=noopener).
    savePortalConfig({ ...config, lastVisitAt: new Date().toISOString() });
    updatePortalUI();
  }

  function openPortalModal() {
    if (!dom.portalModal) return;
    const config = readPortalConfig();
    if (dom.portalUrlInput) dom.portalUrlInput.value = config.url || PORTAL_DEFAULT_URL;
    if (dom.portalUrlError) dom.portalUrlError.textContent = "";
    openModal(dom.portalModal);
    if (dom.portalUrlInput) dom.portalUrlInput.focus();
  }

  function closePortalModal() {
    if (!dom.portalModal) return;
    closeModal(dom.portalModal);
    if (dom.portalUrlError) dom.portalUrlError.textContent = "";
  }

  function savePortalUrlFromModal() {
    const normalized = normalizePortalUrl(dom.portalUrlInput?.value || "");
    if (!normalized) {
      if (dom.portalUrlError) dom.portalUrlError.textContent = "Escribe una URL válida que empiece por http:// o https://.";
      return;
    }
    const config = readPortalConfig();
    if (!savePortalConfig({ ...config, url: normalized })) return;
    updatePortalUI();
    closePortalModal();
    toast("Portal actualizado.", "success");
  }

  // -------------------- Event wiring --------------------
  // -------------------- MVP: Radar, Carga rápida, Período (adapters locales) --------------------
  function openSubjectDetail(subjectId) { openSubject(subjectId); }

  function hasGradeValue(grade) { return !(grade === null || grade === undefined || grade === ""); }

  // Radar del semestre: resumen + conteo por estado (respeta notas_ocultas).
  function renderRadarSummary(subjects) {
    const items = (subjects || []).map((s) => ({ subject: s, info: getSubjectStatusInfo(s) }));
    let okCount = 0, riskCount = 0, criticalCount = 0, hiddenCount = 0;
    let gradeSum = 0, gradeCount = 0;
    for (const { info } of items) {
      if (info.notasOcultas) { hiddenCount++; continue; }
      switch (info.statusKey) {
        case "passed": case "secured": case "on_track": okCount++; break;
        case "risk": riskCount++; break;
        case "critical": case "failed": criticalCount++; break;
        default: break;
      }
      if (info.stats.gradedCount > 0) { gradeSum += info.stats.currentGrade; gradeCount++; }
    }
    if (dom.radarAvg) dom.radarAvg.textContent = gradeCount ? fmtGrade(round2(gradeSum / gradeCount)) : "—";
    if (dom.radarCount) dom.radarCount.textContent = String(items.length);
    if (dom.radarOk) dom.radarOk.textContent = String(okCount);
    if (dom.radarRisk) dom.radarRisk.textContent = String(riskCount);
    if (dom.radarCritical) dom.radarCritical.textContent = String(criticalCount);
    if (dom.radarNote) {
      const p = getActivePeriod();
      dom.radarNote.textContent =
        `${p.name} · escala ${formatGradeShort(p.escala_max)} · mínimo ${formatGradeShort(p.nota_minima_aprob)}` +
        (hiddenCount ? ` · ${hiddenCount} con notas ocultas` : "");
    }
  }

  // -------------------- Carga rápida --------------------
  function fillQuickAddSubjects(preferredId) {
    if (!dom.qaSubjectSelect) return;
    const subjects = state.subjects || [];
    dom.qaSubjectSelect.innerHTML = "";
    if (!subjects.length) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Sin materias";
      dom.qaSubjectSelect.appendChild(opt);
      return;
    }
    for (const s of subjects) {
      const opt = document.createElement("option");
      opt.value = s.id;
      opt.textContent = s.name;
      dom.qaSubjectSelect.appendChild(opt);
    }
    const target = subjects.some((s) => s.id === preferredId) ? preferredId : subjects[0].id;
    dom.qaSubjectSelect.value = target;
  }

  function fillQuickAddEvals() {
    if (!dom.qaEvalSelect) return;
    const subject = getSubjectById(dom.qaSubjectSelect ? dom.qaSubjectSelect.value : "");
    dom.qaEvalSelect.innerHTML = "";
    const evals = (subject && subject.evaluations) || [];
    let firstPendingId = "";
    for (const ev of evals) {
      const opt = document.createElement("option");
      opt.value = ev.id;
      const hasGrade = hasGradeValue(ev.grade);
      if (!hasGrade && !firstPendingId) firstPendingId = ev.id;
      const gradeTxt = hasGrade ? ` · nota ${fmtGrade(Number(ev.grade))}` : " · pendiente";
      opt.textContent = `${ev.name} · ${formatPct(Number(ev.weight) || 0)}%${gradeTxt}`;
      dom.qaEvalSelect.appendChild(opt);
    }
    const neu = document.createElement("option");
    neu.value = "__new__";
    neu.textContent = "Nueva evaluación…";
    dom.qaEvalSelect.appendChild(neu);
    dom.qaEvalSelect.value = firstPendingId || "__new__";
    updateQuickAddHints();
  }

  function updateQuickAddHints() {
    const subject = getSubjectById(dom.qaSubjectSelect ? dom.qaSubjectSelect.value : "");
    const stats = subject ? calcSubjectStats(subject) : null;
    if (dom.qaSubjectHint) {
      dom.qaSubjectHint.textContent = subject
        ? `Escala ${formatGradeShort(stats.scale)} · mínimo para aprobar ${formatGradeShort(stats.passing)}`
        : "Selecciona la materia.";
    }
    const sel = dom.qaEvalSelect ? dom.qaEvalSelect.value : "";
    const evals = (subject && subject.evaluations) || [];
    const ev = evals.find((e) => e.id === sel);
    if (dom.qaEvalHint) {
      dom.qaEvalHint.textContent = ev
        ? `Peso ${formatPct(Number(ev.weight) || 0)}% del total${hasGradeValue(ev.grade) ? ` · ya tiene nota ${fmtGrade(Number(ev.grade))}` : ""}`
        : "Se creará una evaluación nueva (define nombre y peso).";
    }
    if (sel === "__new__" && stats) {
      if (dom.qaNewEvalName && !dom.qaNewEvalName.value.trim()) dom.qaNewEvalName.value = `Corte ${evals.length + 1}`;
      if (dom.qaNewEvalWeight && !dom.qaNewEvalWeight.value.trim()) {
        const remaining = round2(clamp(100 - stats.pesoTotalPlan, 0, 100));
        dom.qaNewEvalWeight.value = remaining > 0 ? String(remaining) : "";
      }
    }
    if (dom.qaGradeHint && stats) dom.qaGradeHint.textContent = `Nota entre 0 y ${formatGradeShort(stats.scale)}.`;
    if (dom.qaGradeInput && stats) dom.qaGradeInput.max = String(stats.scale);
  }

  function openQuickAddModal(subjectId) {
    if (!state.subjects || !state.subjects.length) {
      toast("Primero agrega una materia.", "error");
      showView("materias");
      return;
    }
    fillQuickAddSubjects(subjectId || currentSubjectId);
    if (dom.qaNewEvalName) dom.qaNewEvalName.value = "";
    if (dom.qaNewEvalWeight) dom.qaNewEvalWeight.value = "";
    fillQuickAddEvals();
    if (dom.qaGradeInput) { dom.qaGradeInput.value = ""; dom.qaGradeInput.classList.remove("has-error"); }
    if (dom.qaDateInput) dom.qaDateInput.value = "";
    if (dom.qaError) dom.qaError.textContent = "";
    if (dom.quickAddModal) openModal(dom.quickAddModal);
  }

  function closeQuickAddModal() {
    if (dom.quickAddModal) closeModal(dom.quickAddModal);
    if (dom.qaError) dom.qaError.textContent = "";
  }

  function saveQuickAdd() {
    const subject = getSubjectById(dom.qaSubjectSelect ? dom.qaSubjectSelect.value : "");
    if (dom.qaError) dom.qaError.textContent = "";
    if (!subject) {
      if (dom.qaError) dom.qaError.textContent = "Selecciona una materia.";
      return;
    }
    const scale = getScaleForSubject(subject.id);
    const gradeRaw = dom.qaGradeInput ? dom.qaGradeInput.value.trim() : "";
    const grade = Number(gradeRaw);
    if (gradeRaw === "" || !Number.isFinite(grade) || grade < 0 || grade > scale) {
      if (dom.qaError) dom.qaError.textContent = `La nota debe estar entre 0 y ${formatGradeShort(scale)}.`;
      if (dom.qaGradeInput) { dom.qaGradeInput.classList.add("has-error"); dom.qaGradeInput.focus(); }
      return;
    }
    const evalId = dom.qaEvalSelect ? dom.qaEvalSelect.value : "";
    const date = dom.qaDateInput ? dom.qaDateInput.value : "";
    let targetEv = (subject.evaluations || []).find((e) => e.id === evalId);
    if (targetEv) {
      targetEv.grade = round2(grade);
      if (date) targetEv.date = date;
    } else {
      const name = dom.qaNewEvalName ? dom.qaNewEvalName.value.trim() : "";
      const weightRaw = dom.qaNewEvalWeight ? dom.qaNewEvalWeight.value.trim() : "";
      const weight = Number(weightRaw);
      if (!name) {
        if (dom.qaError) dom.qaError.textContent = "Escribe un nombre para la evaluación nueva.";
        return;
      }
      if (weightRaw === "" || !Number.isFinite(weight) || weight < 0 || weight > 100) {
        if (dom.qaError) dom.qaError.textContent = "Indica un peso entre 0 y 100 para la evaluación nueva.";
        return;
      }
      subject.evaluations = subject.evaluations || [];
      subject.evaluations.push({ id: uid(), name: name.slice(0, 60), weight: round2(weight), grade: round2(grade), date, type: "other" });
    }
    persist();
    closeQuickAddModal();
    render();
    toast("Nota guardada.", "success");
  }

  // -------------------- Período / Ajustes --------------------
  function renderPeriodSettings() {
    const p = getActivePeriod();
    if (dom.periodNameInput && document.activeElement !== dom.periodNameInput) dom.periodNameInput.value = p.name || "";
    if (dom.periodScaleSelect && document.activeElement !== dom.periodScaleSelect) {
      dom.periodScaleSelect.value = String([10, 20, 100].includes(Number(p.escala_max)) ? Number(p.escala_max) : 20);
    }
    if (dom.periodPassingInput && document.activeElement !== dom.periodPassingInput) dom.periodPassingInput.value = String(p.nota_minima_aprob);
    if (dom.periodModeSelect && document.activeElement !== dom.periodModeSelect) {
      dom.periodModeSelect.value = p.modo_calculo_default === "equitativo" ? "equitativo" : "porcentaje";
    }
    if (dom.periodConfigHint) {
      dom.periodConfigHint.textContent =
        `Período activo: ${p.name} · escala ${formatGradeShort(p.escala_max)} · mínimo ${formatGradeShort(p.nota_minima_aprob)}. ` +
        `Se aplica a materias sin configuración propia.`;
    }
  }

  function savePeriodFromSettings() {
    const meta = readMvpMeta();
    const idx = meta.periods.findIndex((p) => p.id === meta.activePeriodId);
    if (idx < 0) return;
    const escala = Number(dom.periodScaleSelect ? dom.periodScaleSelect.value : 20);
    const scale = [10, 20, 100].includes(escala) ? escala : 20;
    let passing = Number(dom.periodPassingInput ? dom.periodPassingInput.value : scale / 2);
    if (!Number.isFinite(passing) || passing < 0) passing = scale / 2;
    passing = round2(clamp(passing, 0, scale));
    const name = ((dom.periodNameInput ? dom.periodNameInput.value.trim() : "") || meta.periods[idx].name || "Semestre").slice(0, 60);
    const modo = dom.periodModeSelect && dom.periodModeSelect.value === "equitativo" ? "equitativo" : "porcentaje";
    meta.periods[idx] = { id: meta.periods[idx].id, name, escala_max: scale, nota_minima_aprob: passing, modo_calculo_default: modo };
    writeMvpMeta(meta);
    syncMvpPeriodToGradeConfig();
    render();
    toast("Período actualizado.", "success");
  }

  // -------------------- Notas ocultas (por materia) --------------------
  function syncSubjectHiddenToggle(subject) {
    if (!dom.toggleSubjectHiddenBtn || !subject) return;
    const hidden = getSubjectMeta(subject.id).notas_ocultas === true;
    dom.toggleSubjectHiddenBtn.classList.toggle("is-active", hidden);
    dom.toggleSubjectHiddenBtn.setAttribute("aria-pressed", hidden ? "true" : "false");
    const label = hidden ? "Mostrar notas" : "Ocultar notas";
    dom.toggleSubjectHiddenBtn.setAttribute("aria-label", label);
    dom.toggleSubjectHiddenBtn.title = label;
  }

  function toggleSubjectNotesHidden() {
    const subject = getSubjectById(currentSubjectId);
    if (!subject) return;
    const meta = getSubjectMeta(subject.id);
    setSubjectMeta(subject.id, { notas_ocultas: !meta.notas_ocultas });
    renderMateriaDetail();
    toast(meta.notas_ocultas ? "Notas visibles de nuevo." : "Notas ocultas en la vista rápida.", "success");
  }

  // -------------------- Exportar resumen (texto) --------------------
  function buildSemesterSummaryText() {
    const p = getActivePeriod();
    const lines = [`Kora · ${p.name}`, `Escala ${p.escala_max} · mínimo ${p.nota_minima_aprob}`, ""];
    const subjects = state.subjects || [];
    if (!subjects.length) lines.push("Sin materias registradas.");
    for (const s of subjects) {
      const info = getSubjectStatusInfo(s);
      const st = info.stats;
      const grade = info.notasOcultas ? "••" : `${fmtGrade(st.acumuladoActual)}/${formatGradeShort(st.scale)}`;
      const plan = st.planCompleto ? "" : ` · Plan suma ${formatPct(st.pesoTotalPlan)}%`;
      lines.push(`• ${s.name} — ${grade} · ${formatPct(st.pesoEvaluado)}% evaluado · ${info.label}${plan}`);
      if (!info.notasOcultas && st.notaMinimaNecesaria !== null && st.pesoPendiente > 0) {
        lines.push(`   Necesitas ${fmtGrade(st.notaMinimaNecesaria)} en el ${formatPct(st.pesoPendiente)}% restante.`);
      }
    }
    return lines.join("\n");
  }

  async function copySemesterSummary() {
    const text = buildSemesterSummaryText();
    const ok = await copyTextToClipboard(text);
    if (ok) { toast("Resumen copiado.", "success"); return; }
    // Fallback sin portapapeles: descarga el resumen como texto.
    try {
      downloadTextFile("resumen-kora.txt", text, "text/plain");
      toast("Resumen descargado como texto.", "success");
    } catch (e) {
      toast("No se pudo exportar el resumen.", "error");
    }
  }

  function bindEvents() {
    // Calculadora de nota mínima (config local) + nota actual rápida (guardada al salir/Enter)
    if (dom.gradeScaleSelect) dom.gradeScaleSelect.addEventListener("change", handleGradeConfigChange);
    if (dom.gradePassingInput) dom.gradePassingInput.addEventListener("change", handleGradeConfigChange);
    if (dom.gradeConfigScope) dom.gradeConfigScope.addEventListener("change", handleGradeConfigChange);
    if (dom.gradeModeSelect) dom.gradeModeSelect.addEventListener("change", handleGradeModeChange);
    // Brand
    dom.brandHome.addEventListener("click", () => { flushNotesSave(); showView("hoy"); });
    dom.brandHome.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flushNotesSave(); showView("hoy"); } });
    // Survival
    dom.survivalToggle.addEventListener("click", toggleSurvivalMode);
    dom.survivalBannerClose.addEventListener("click", () => setSurvivalMode(false));
    if (dom.openSurvivalFocusBtn) dom.openSurvivalFocusBtn.addEventListener("click", () => {
      if (!survivalMode) setSurvivalMode(true);
      document.getElementById("survivalPanel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });

    // Nav
    dom.navHoy.addEventListener("click", () => { flushNotesSave(); showView("hoy"); });
    dom.navMaterias.addEventListener("click", () => { flushNotesSave(); showView("materias"); });
    dom.navResumen.addEventListener("click", () => { flushNotesSave(); showView("resumen"); });
    if (dom.navAddFab) dom.navAddFab.addEventListener("click", () => {
      if (currentView === "materiaDetail" && currentSubjectId) { openEvalModal(currentSubjectId); return; }
      openSubjectModal();
    });

    // Hoy
    dom.quickFilterBtn?.addEventListener("click", () => {
      const bar = dom.quickFilterBar;
      if (!bar) return;
      const willOpen = bar.hidden;
      bar.hidden = !willOpen;
      if (willOpen) { dom.quickFilterInput?.focus(); }
      else {
        hoyFilterQuery = "";
        if (dom.quickFilterInput) dom.quickFilterInput.value = "";
        if (currentView === "hoy") renderHoy();
      }
    });
    dom.quickFilterInput?.addEventListener("input", () => {
      hoyFilterQuery = (dom.quickFilterInput?.value || "").trim();
      if (currentView !== "hoy") return;
      const qf = hoyFilterQuery.toLowerCase();
      const upcomingAll = getUpcomingEvaluations(7);
      const filtered = qf ? upcomingAll.filter(({ subject, eval: ev }) => (`${subject.name} ${ev.name} ${getTypeLabel(ev.type)}`).toLowerCase().includes(qf)) : upcomingAll;
      if (dom.hoyUpcomingCount) dom.hoyUpcomingCount.textContent = String(filtered.length);
      renderUpcoming(filtered);
      updateHoyMoreFold();
    });
    dom.quickFilterClearBtn?.addEventListener("click", () => {
      hoyFilterQuery = "";
      if (dom.quickFilterInput) dom.quickFilterInput.value = "";
      if (dom.quickFilterBar) dom.quickFilterBar.hidden = true;
      if (currentView === "hoy") renderHoy();
    });
    document.getElementById("upcomingEmptyAddBtn")?.addEventListener("click", () => showView("materias"));

    // Carga rápida (MVP)
    if (dom.openQuickAddBtn) dom.openQuickAddBtn.addEventListener("click", () => openQuickAddModal(""));
    if (dom.closeQuickAddModal) dom.closeQuickAddModal.addEventListener("click", closeQuickAddModal);
    if (dom.cancelQuickAddModal) dom.cancelQuickAddModal.addEventListener("click", closeQuickAddModal);
    if (dom.saveQuickAddModal) dom.saveQuickAddModal.addEventListener("click", saveQuickAdd);
    if (dom.quickAddModal) dom.quickAddModal.addEventListener("click", (e) => handleOverlayClick(e, dom.quickAddModal, closeQuickAddModal));
    if (dom.qaSubjectSelect) dom.qaSubjectSelect.addEventListener("change", () => fillQuickAddEvals());
    if (dom.qaEvalSelect) dom.qaEvalSelect.addEventListener("change", updateQuickAddHints);
    if (dom.qaGradeInput) dom.qaGradeInput.addEventListener("input", () => dom.qaGradeInput.classList.remove("has-error"));

    // Período / ajustes
    if (dom.savePeriodConfigBtn) dom.savePeriodConfigBtn.addEventListener("click", savePeriodFromSettings);
    if (dom.exportSummaryBtn) dom.exportSummaryBtn.addEventListener("click", copySemesterSummary);

    // Notas ocultas en el detalle
    if (dom.toggleSubjectHiddenBtn) dom.toggleSubjectHiddenBtn.addEventListener("click", toggleSubjectNotesHidden);
    dom.addScheduleBtn.addEventListener("click", () => { try { openScheduleModal(); } catch (e) { console.error("openScheduleModal error:", e); } });

    // Portal universitario (una sola pestaña, URL editable)
    updatePortalUI();
    if (dom.portalOpenLink) dom.portalOpenLink.addEventListener("click", handlePortalOpen);
    if (dom.portalEditBtn) dom.portalEditBtn.addEventListener("click", openPortalModal);
    if (dom.closePortalModal) dom.closePortalModal.addEventListener("click", closePortalModal);
    if (dom.cancelPortalModal) dom.cancelPortalModal.addEventListener("click", closePortalModal);
    if (dom.savePortalUrlBtn) dom.savePortalUrlBtn.addEventListener("click", savePortalUrlFromModal);
    if (dom.portalModal) dom.portalModal.addEventListener("click", (e) => handleOverlayClick(e, dom.portalModal, closePortalModal));
    if (dom.portalUrlInput) {
      dom.portalUrlInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); savePortalUrlFromModal(); }
      });
    }

    // -------------------- Import schedule modal --------------------
    // Listeners directos más abajo: abrir, cerrar (X / Cancelar / backdrop / Esc) y confirmar

    // Materias
    dom.addSubjectFab.addEventListener("click", () => openSubjectModal());

    if (dom.hoyEmptyAddSubjectBtn) {
      dom.hoyEmptyAddSubjectBtn.addEventListener("click", () => {
        if (currentSubjectId) currentSubjectId = null;
        openSubjectModal("create");
      });
    }
    // emptyAddSubjectBtn click is assigned in renderMaterias() (onclick) to support both contexts.

    // Detail
    dom.backToMaterias.addEventListener("click", () => { flushNotesSave(); showView("materias"); });
    dom.deleteSubjectBtn.addEventListener("click", () => { if (currentSubjectId) confirmDeleteSubject(currentSubjectId); });
    dom.editSubjectNameBtn.addEventListener("click", () => { if (currentSubjectId) openSubjectModal(currentSubjectId); });
    dom.addEvalBtn.addEventListener("click", () => { if (currentSubjectId) openEvalModal(currentSubjectId); });

    // Carga rápida de evaluaciones (inline)
    if (dom.evalQuickAddBtn) dom.evalQuickAddBtn.addEventListener("click", addQuickEvaluation);
    if (dom.evalQuickChips) dom.evalQuickChips.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-quick-title]");
      if (!chip) return;
      if (dom.evalQuickTitle) { dom.evalQuickTitle.value = chip.dataset.quickTitle || ""; dom.evalQuickTitle.focus(); }
    });
    if (dom.evalQuickTitle) dom.evalQuickTitle.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); dom.evalQuickWeight?.focus(); } });
    if (dom.evalQuickWeight) dom.evalQuickWeight.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); dom.evalQuickGrade?.focus(); } });
    if (dom.evalQuickGrade) dom.evalQuickGrade.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addQuickEvaluation(); } });

    // Subject modal
    dom.closeSubjectModal.addEventListener("click", closeSubjectModal);
    dom.cancelSubjectModal.addEventListener("click", closeSubjectModal);
    dom.saveSubjectModal.addEventListener("click", saveSubjectFromModal);
    dom.subjectNameInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); saveSubjectFromModal(); } });

    // Eval modal
    dom.closeEvalModal.addEventListener("click", closeEvalModal);
    dom.cancelEvalModal.addEventListener("click", closeEvalModal);
    dom.saveEvalModal.addEventListener("click", saveEvalFromModal);
    dom.evalNameInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); dom.evalWeightInput.focus(); } });
    dom.evalWeightInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); dom.evalGradeInput.focus(); } });
    dom.evalGradeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); dom.evalDateInput.focus(); } });
    dom.evalDateInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); saveEvalFromModal(); } });

    // Pendientes (entregas y exámenes)
    dom.addPendingHoyBtn?.addEventListener("click", () => openPendingModal(""));
    dom.addPendingSubjectBtn?.addEventListener("click", () => { if (currentSubjectId) openPendingModal(currentSubjectId); });
    dom.exportIcsHoyBtn?.addEventListener("click", () => exportPendingsIcs(""));
    dom.exportIcsSubjectBtn?.addEventListener("click", () => { if (currentSubjectId) exportPendingsIcs(currentSubjectId); });
    bindPendingList(dom.pendingListHoy);
    bindPendingList(dom.pendingListSubject);
    dom.closePendingModal?.addEventListener("click", closePendingModal);
    dom.cancelPendingModal?.addEventListener("click", closePendingModal);
    dom.savePendingModal?.addEventListener("click", savePendingFromModal);
    dom.deletePendingModal?.addEventListener("click", deletePendingFromModal);
    dom.pendingTitleInput?.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); savePendingFromModal(); } });

    // Schedule modal
    dom.closeScheduleModal.addEventListener("click", closeScheduleModal);
    dom.cancelScheduleModal.addEventListener("click", closeScheduleModal);
    dom.saveScheduleModal.addEventListener("click", saveScheduleFromModal);
    if (dom.deleteScheduleModal) dom.deleteScheduleModal.addEventListener("click", deleteScheduleFromModal);
    ["scheduleSubjectSelect","scheduleDaySelect","scheduleStartInput","scheduleEndInput","scheduleRoomInput"].forEach((k) => {
      const el = dom[k];
      if (!el) return;
      const ev = el.tagName === "SELECT" ? "change" : "input";
      el.addEventListener(ev, () => {
        if (dom.scheduleError && dom.scheduleError.classList.contains("is-warning")) {
          dom.scheduleError.textContent = "";
          dom.scheduleError.className = "field-error";
        }
      });
    });

    // Confirm
    dom.confirmCancel.addEventListener("click", closeConfirm);
    dom.confirmOk.addEventListener("click", () => { const cb = confirmCallback; closeConfirm(); if (typeof cb === "function") cb(); });

    // -------------------- Import schedule modal --------------------
    // Listeners directos: abrir desde #importScheduleBtn; cerrar desde X / Cancelar / backdrop / Esc

    // Overlays (direct listeners for other modals)
    dom.subjectModal.addEventListener("click", (e) => handleOverlayClick(e, dom.subjectModal, closeSubjectModal));
    dom.evalModal.addEventListener("click", (e) => handleOverlayClick(e, dom.evalModal, closeEvalModal));
    if (dom.pendingModal) dom.pendingModal.addEventListener("click", (e) => handleOverlayClick(e, dom.pendingModal, closePendingModal));
    dom.scheduleModal.addEventListener("click", (e) => handleOverlayClick(e, dom.scheduleModal, closeScheduleModal));
    dom.confirmModal.addEventListener("click", (e) => handleOverlayClick(e, dom.confirmModal, closeConfirm));

    // Import schedule modal: init + direct listeners
    // JS controls show/hide explicitly: empieza siempre oculto aunque falte el atributo en HTML
    if (dom.importScheduleModal) {
      dom.importScheduleModal.hidden = true;
      dom.importScheduleModal.setAttribute("aria-hidden", "true");
    }
    if (dom.importAddInitialTask) dom.importAddInitialTask.checked = false;
    
    // Open modal when #importScheduleBtn is clicked
    if (dom.importScheduleBtn) {
      dom.importScheduleBtn.addEventListener("click", () => {
        try {
          resetImportConfirmButton();
          updateUndoImportUI();
          dom.importScheduleError.hidden = true;
          dom.importScheduleError.textContent = "";
          dom.importPreview.hidden = true;
          dom.importPreview.innerHTML = "";
          dom.importScheduleModal.hidden = false;
          // Explicitly set visible state for accessibility and z-index above dock
          dom.importScheduleModal.setAttribute("aria-hidden", "false");
          dom.importScheduleModal.removeAttribute("hidden");
          document.body.classList.add("modal-open");
        } catch (e) { console.error("importScheduleBtn click error:", e); }
      });
    }
    // Close modal when #closeImportScheduleModal (X) is clicked
    if (dom.closeImportScheduleModal) {
      dom.closeImportScheduleModal.addEventListener("click", closeImportScheduleModal);
    }
    // Close modal when #cancelImportScheduleModal (Cancelar) is clicked
    if (dom.cancelImportScheduleModal) {
      dom.cancelImportScheduleModal.addEventListener("click", closeImportScheduleModal);
    }
    // Close modal when clicking on the overlay background (only if target is the overlay itself)
    if (dom.importScheduleModal) {
      dom.importScheduleModal.addEventListener("click", (e) => {
        try {
          // Only close if clicking on the overlay background, not the modal dialog
          if (e.target === dom.importScheduleModal) closeImportScheduleModal();
        } catch (e) { console.error("importScheduleModal click error:", e); }
      });
    }
    // Confirmar importación
    if (dom.confirmImportScheduleModal) {
      dom.confirmImportScheduleModal.addEventListener("click", handleConfirmImportSchedule);
    }
    // Subida de PDF/captura: botón, input y arrastrar/soltar.
    if (dom.importPickFileBtn && dom.importScheduleFile) {
      dom.importPickFileBtn.addEventListener("click", () => dom.importScheduleFile.click());
    }
    if (dom.importScheduleFile) {
      dom.importScheduleFile.addEventListener("change", () => {
        const file = dom.importScheduleFile.files && dom.importScheduleFile.files[0];
        if (file) handleImportScheduleFile(file);
      });
    }
    if (dom.importDropzone) {
      const zone = dom.importDropzone;
      ["dragenter", "dragover"].forEach((ev) => zone.addEventListener(ev, (e) => {
        e.preventDefault();
        zone.classList.add("is-dragover");
      }));
      ["dragleave", "dragend", "drop"].forEach((ev) => zone.addEventListener(ev, (e) => {
        e.preventDefault();
        zone.classList.remove("is-dragover");
      }));
      zone.addEventListener("drop", (e) => {
        const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (file) handleImportScheduleFile(file);
      });
    }
    // Texto pegado de IUTAACO
    if (dom.undoImportBtn) {
      dom.undoImportBtn.addEventListener("click", handleUndoImport);
    }
    if (dom.resumenUndoImportBtn) {
      dom.resumenUndoImportBtn.addEventListener("click", handleUndoImport);
    }
    if (dom.pasteScheduleProcessBtn) {
      dom.pasteScheduleProcessBtn.addEventListener("click", handlePasteScheduleProcess);
    }
    if (dom.pasteScheduleExampleBtn) {
      dom.pasteScheduleExampleBtn.addEventListener("click", handleLoadIutaacoExample);
    }
    if (dom.pasteScheduleText) {
      dom.pasteScheduleText.addEventListener("input", schedulePasteParseSoon);
      dom.pasteScheduleText.addEventListener("blur", () => {
        if (!schedulePasteTimer) return;
        clearTimeout(schedulePasteTimer);
        schedulePasteTimer = null;
        runPasteParser({ silent: true });
      });
    }
    if (dom.importPasteFallback) {
      dom.importPasteFallback.addEventListener("toggle", handlePasteDetailsToggle);
    }

    // Notes ("Apuntes rápidos"): debounce al escribir + flush inmediato al salir del campo.
    if (dom.notesTextarea) {
      dom.notesTextarea.addEventListener("input", handleNotesInput);
      dom.notesTextarea.addEventListener("blur", () => flushNotesSave());
    }

    // Links
    dom.addLinkBtn.addEventListener("click", addLinkFromInput);
    dom.linkUrlInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addLinkFromInput(); } });
    dom.linkLabelInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); dom.linkUrlInput.focus(); } });


    // Resumen settings
    dom.profileNameInput.addEventListener("input", () => {
      state.profile = state.profile || {};
      state.profile.name = dom.profileNameInput.value.trim().slice(0, 60);
      persist();
      syncTopbar();
      // Update greeting without full re-render to keep cursor stable
      const firstName = getDisplayFirstName();
      dom.hoyTitle.textContent = firstName ? `Hola, ${firstName}` : "Tu día, en control";
    });
    dom.profilePhotoInput.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) handleProfilePhotoSelected(file);
    });
    dom.removeProfilePhotoBtn.addEventListener("click", removeProfilePhoto);
    dom.modeDarkBtn.addEventListener("click", () => setThemeMode("dark"));
    dom.modeLightBtn.addEventListener("click", () => setThemeMode("light"));
    if (dom.gradeDecimalsSelect) dom.gradeDecimalsSelect.addEventListener("change", () => {
      const prefs = readDisplayPrefs();
      prefs.decimals = Number(dom.gradeDecimalsSelect.value);
      writeDisplayPrefs(prefs);
      render();
    });
    if (dom.attendanceDisplaySelect) dom.attendanceDisplaySelect.addEventListener("change", () => {
      const prefs = readDisplayPrefs();
      prefs.attendance = dom.attendanceDisplaySelect.value;
      writeDisplayPrefs(prefs);
      render();
    });
    if (dom.reopenOnboardingBtn) dom.reopenOnboardingBtn.addEventListener("click", () => openOnboarding(0));
    // Onboarding
    if (dom.onboardingSkip) dom.onboardingSkip.addEventListener("click", () => closeOnboarding(true));
    if (dom.onboardingNext) dom.onboardingNext.addEventListener("click", nextOnboarding);
    if (dom.onboardingSteps) dom.onboardingSteps.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-step-dot]");
      if (!chip) return;
      onboardingStep = Number(chip.dataset.stepDot) || 0;
      renderOnboarding();
    });
    if (dom.onboardingBack) dom.onboardingBack.addEventListener("click", prevOnboarding);

    // Acceso
    if (dom.authSubmitBtn) dom.authSubmitBtn.addEventListener("click", handleAuthSubmit);
    if (dom.authTogglePass) dom.authTogglePass.addEventListener("click", toggleAuthPassword);
    if (dom.authUserInput) dom.authUserInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); handleAuthSubmit(); } });
    if (dom.authPasswordInput) dom.authPasswordInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); handleAuthSubmit(); } });
    if (dom.authLogoutBtn) dom.authLogoutBtn.addEventListener("click", handleLogout);
    if (dom.cloudBackupSaveBtn) dom.cloudBackupSaveBtn.addEventListener("click", handleCloudBackupSave);
    if (dom.cloudBackupLoadBtn) dom.cloudBackupLoadBtn.addEventListener("click", handleCloudBackupLoad);

    // Backup
    dom.exportJsonBtn.addEventListener("click", handleExport);
    dom.diagnosticsExportBtn.addEventListener("click", handleExport);
    dom.diagnosticsBtn.addEventListener("click", toggleDiagnostics);
    dom.importJsonBtn.addEventListener("click", () => dom.importJsonInput.click());
    dom.importJsonInput.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) handleImportFile(file);
    });

    // Global
    document.addEventListener("keydown", handleGlobalKeydown);
    window.addEventListener("beforeunload", () => { flushNotesSave(true); });
    window.addEventListener("pagehide", () => {
      const hadPendingSave = pendingPersists > 0;
      flushNotesSave(true); // escribe de forma síncrona si hay apuntes pendientes
      if (hadPendingSave) persistSyncFallback();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushNotesSave(true);
    });
  }

  function registerServiceWorker() {
    // Nunca en file://: el SW solo existe en http/https.
    if (!/^https?:$/.test(location.protocol)) return;
    if (!("serviceWorker" in navigator)) return;

    let reloadingForUpdate = false;
    const showUpdateBanner = () => {
      if (dom.updateBanner) dom.updateBanner.hidden = false;
    };
    if (dom.updateAppBtn) {
      dom.updateAppBtn.addEventListener("click", async () => {
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg && reg.waiting) {
            reloadingForUpdate = true;
            reg.waiting.postMessage({ type: "SKIP_WAITING" });
          } else {
            reloadingForUpdate = true;
            location.reload();
          }
        } catch (e) {
          console.warn("No se pudo aplicar la actualización:", e);
          location.reload();
        }
      });
    }
    if (dom.dismissUpdateBtn) {
      dom.dismissUpdateBtn.addEventListener("click", () => {
        if (dom.updateBanner) dom.updateBanner.hidden = true;
      });
    }
    // Solo recarga cuando la actualización la pidió el usuario (no en el primer registro).
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloadingForUpdate) location.reload();
    });

    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").then((reg) => {
        // Hay actualización pendiente si ya existía un worker activo (o la página está controlada).
        const canPromptUpdate = () => !!navigator.serviceWorker.controller || !!(reg && reg.active);
        if (reg.waiting && canPromptUpdate()) showUpdateBanner();
        reg.addEventListener("updatefound", () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener("statechange", () => {
            if (installing.state === "installed" && canPromptUpdate()) showUpdateBanner();
          });
        });
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") reg.update().catch(() => {});
        });
      }).catch((err) => {
        console.warn("Service worker no registrado:", err);
      });
    });
  }

  function bindGlobalButtonPop() {
    document.addEventListener("pointerdown", (e) => {
      const target = e.target.closest(
        'button, [role="button"], .btn, .kora-chip, .dock-btn, .icon-btn, .fab-add, a.button'
      );
      if (!target || target.disabled) return;

      // Evita recorte de burbujas data-pop dentro de contenedores con overflow hidden
      const poppedAncestors = [];
      if (target.hasAttribute("data-pop")) {
        let p = target.parentElement;
        let depth = 0;
        while (p && depth < 4) {
          const ov = getComputedStyle(p).overflow;
          const ovx = getComputedStyle(p).overflowX;
          const ovy = getComputedStyle(p).overflowY;
          const hides = [ov, ovx, ovy].some(v => v === "hidden" || v === "clip" || v === "auto" || v === "scroll");
          if (hides) {
            poppedAncestors.push({ el: p, overflow: p.style.overflow, overflowX: p.style.overflowX, overflowY: p.style.overflowY });
            p.style.overflow = "visible";
            p.style.overflowX = "visible";
            p.style.overflowY = "visible";
          }
          p = p.parentElement;
          depth++;
        }
      }

      target.classList.remove("is-popping");
      void target.offsetWidth;
      target.classList.add("is-popping");

      clearTimeout(target._popTimer);
      target._popTimer = setTimeout(() => {
        target.classList.remove("is-popping");
        for (const a of poppedAncestors) {
          a.el.style.overflow = a.overflow;
          a.el.style.overflowX = a.overflowX;
          a.el.style.overflowY = a.overflowY;
        }
      }, 650);
    });
  }

  // -------------------- Blindaje global de errores --------------------
  let lastGlobalError = null;

  function buildDiagnostic(info) {
    const saveInfo = lastSaveResult
      ? `ok=${lastSaveResult.ok} primary=${lastSaveResult.primary || "-"} blocked=${!!lastSaveResult.blocked}`
      : "sin datos";
    return [
      "Kora - diagnóstico",
      "Fecha: " + new Date().toISOString(),
      "URL: " + location.href,
      "Protocolo: " + location.protocol,
      "User agent: " + navigator.userAgent,
      "Viewport: " + window.innerWidth + "x" + window.innerHeight,
      "Tema: " + (document.documentElement.getAttribute("data-theme") || "?"),
      "Último guardado: " + saveInfo,
      "Tipo: " + ((info && info.kind) || "error"),
      "Mensaje: " + ((info && info.message) || ""),
      "Origen: " + ((info && info.source) || ""),
      "Stack:",
      ((info && info.stack) || "(sin stack)")
    ].join("\n");
  }

  async function copyTextToClipboard(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* usa el fallback */ }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  async function copyDiagnostic(info) {
    const text = buildDiagnostic(info || lastGlobalError);
    const ok = await copyTextToClipboard(text);
    if (ok) { toast("Diagnóstico copiado.", "success"); return; }
    // Sin permiso de portapapeles: deja el texto visible y seleccionado para copiar a mano.
    try {
      let box = document.getElementById("globalErrorDiagnostic");
      if (!box) {
        box = document.createElement("textarea");
        box.id = "globalErrorDiagnostic";
        box.className = "global-error-diagnostic";
        box.readOnly = true;
        (document.getElementById("globalErrorBanner") || document.body).appendChild(box);
      }
      box.value = text;
      box.focus();
      box.select();
    } catch (e) { /* ignore */ }
    toast("No se pudo copiar automáticamente. El diagnóstico quedó seleccionado.", "warn");
  }

  function showGlobalError(info) {
    lastGlobalError = info || lastGlobalError;
    try {
      let banner = document.getElementById("globalErrorBanner");
      if (!banner) {
        banner = document.createElement("div");
        banner.id = "globalErrorBanner";
        banner.className = "global-error-banner";
        banner.setAttribute("role", "alert");
        banner.innerHTML = `
          <div class="global-error-copy">
            <strong>Algo falló en Kora</strong>
            <span class="global-error-message"></span>
          </div>
          <div class="global-error-actions">
            <button type="button" class="btn-secondary btn-small" data-error-copy>Copiar diagnóstico</button>
            <button type="button" class="btn-ghost btn-small" data-error-dismiss>Cerrar</button>
          </div>`;
        document.body.appendChild(banner);
        banner.querySelector("[data-error-copy]").addEventListener("click", () => copyDiagnostic(lastGlobalError));
        banner.querySelector("[data-error-dismiss]").addEventListener("click", () => banner.remove());
      }
      const msg = banner.querySelector(".global-error-message");
      if (msg) msg.textContent = (info && info.message) || "Error inesperado";
    } catch (e) {
      console.error("No se pudo mostrar el aviso de error:", e);
    }
  }

  function setupGlobalErrorHandlers() {
    window.addEventListener("error", (event) => {
      if (!event.message) return; // ignora fallos de carga de recursos externos
      showGlobalError({
        kind: "error",
        message: event.message,
        source: event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : "",
        stack: event.error && event.error.stack ? event.error.stack : ""
      });
    });
    window.addEventListener("unhandledrejection", (event) => {
      const reason = event.reason;
      showGlobalError({
        kind: "unhandledrejection",
        message: reason && reason.message ? reason.message : String(reason || "Promesa rechazada"),
        source: "",
        stack: reason && reason.stack ? reason.stack : ""
      });
    });
  }

  function renderSafeStartupFallback() {
    const main = document.getElementById("mainContent");
    if (!main) return;
    if ([...main.querySelectorAll(".view")].some((v) => !v.hidden)) return; // ya hay algo usable
    main.innerHTML = `
      <div class="friendly-empty" style="margin:24px auto;max-width:520px">
        <p class="friendly-empty-title">No se pudo iniciar Kora</p>
        <p class="friendly-empty-text">Tus datos siguen guardados en este dispositivo. Recarga para intentar de nuevo.</p>
        <button class="btn-secondary btn-small" type="button" id="safeReloadBtn">Recargar</button>
      </div>`;
    const btn = document.getElementById("safeReloadBtn");
    if (btn) btn.addEventListener("click", () => location.reload());
  }

  async function init() {
    setupGlobalErrorHandlers();
    try {
      try {
        state = await loadState();
      } catch (e) {
        console.error("No se pudo cargar el estado guardado:", e);
        state = defaultState();
        toast("No se pudo leer el almacenamiento. Se inició una sesión vacía.", "error");
      }
      stateHydrated = true;
      state.settings = state.settings || {};
      state.profile = state.profile || {};
      state.schedule = Array.isArray(state.schedule) ? state.schedule : [];
      state.subjects = Array.isArray(state.subjects) ? state.subjects : [];

      try { applyTheme(); } catch (e) { console.error("applyTheme error:", e); }
      try { bindEvents(); } catch (e) { console.error("bindEvents error:", e); }
      try { bindGlobalButtonPop(); } catch (e) { console.error("bindGlobalButtonPop error:", e); }
      try { render(); } catch (e) { console.error("render error:", e); }
      let authUnlocked = true;
      try { authUnlocked = await initAuthGate(); } catch (e) { console.error("initAuthGate error:", e); }
      try { if (authUnlocked && !state.settings.onboardingDone) openOnboarding(0); } catch (e) { console.error("openOnboarding error:", e); }
      try { registerServiceWorker(); } catch (e) { console.error("registerServiceWorker error:", e); }
    } catch (e) {
      console.error("Error fatal al iniciar Kora:", e);
      showGlobalError({ kind: "startup", message: (e && e.message) || "Error al iniciar", stack: e && e.stack ? e.stack : "" });
      renderSafeStartupFallback();
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

})();
