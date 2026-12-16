/* Thin typed client for the ProspectiveWeb FastAPI backend.
   All routes are same-origin in dev thanks to the Vite proxy. */

import type {
  UiatsRequest, UiatsResult,
  FollowupResult, FollowupStudy,
  ElapssRequest, ElapssResult,
  DicomSegResult,
  AttachRequest, AttachResult, SessionIdentity,
  GlbExportResult, CalibreMeshResult, VesselNetworkResult,
  WebChoice,
  WebChoiceRequest,
  WebPreviewOut,
  WebPreviewRequest,
  WebSizingResult,
  FdSizingResult,
  LesionConfirmIn, LesionConfirmation, LesionSummary,
  AneurysmDetectionResult,
  AuditBlock,
  AuditVerifyResult,
  CaptureCreate,
  RecordingCreate,
  ScissorsRequest,
  ScissorsResult,
  CaptureOut,
  CeilingCompareRequest,
  CeilingCompareResult,
  CenterlineClearResult,
  CenterlineRequest,
  CenterlinePoints,
  IvusResult,
  IvusCompareResult,
  CenterlineResult,
  ClipAlignRequest,
  ClipAlignResult,
  ClipAnimationResult,
  ClipOrder,
  ClipOrderIn,
  ClipOrderPrefill,
  ClipOrderSummary,
  NavarroShape,
  OrderStatus,
  Workshop,
  WorkshopIn,
  ClipLibraryItem,
  ClipFieldResult,
  ClipPlanRequest,
  ClipPlanResult,
  ClipRecommendation,
  ClipSelectionResult,
  ClipShapeSuggestion,
  ClStentPreviewRequest,
  ClStentRequest,
  ClStentResult,
  StentTresClicsRequest, DispositivoPropio, ColocarRequest, ColocadoOut, TumorOut, PortTailorRequest, PortTailorOut, ControlArteriasRequest, ControlArteriasResult, BifurcacionRequest, BifurcacionResult,
  StentTresClicsResult,
  CoilConstructResult,
  CoilLibraryItem,
  CoilPlacement,
  CoilPlanResult,
  CoilPreviewResult,
  CoilPreviewRow,
  CrossSectionRequest,
  CrossSectionResult,
  CustomClipInfo,
  CustomJawOut,
  DeviceClearResult,
  PlacedClipsState,
  DeviceKind,
  ExportRequest,
  LibraryClip,
  LoginResponse,
  LongitudinalResult,
  ManufactureSpecOut,
  MeshCropRequest,
  MeshBounds,
  MeshComponentDeleteResult,
  MeshComponentList,
  MeshCropResult,
  MeshHistoryResult,
  MeshRestoreResult,
  MeshRestoreScope,
  Position3D,
  RegionEraseResult,
  NeckDetailResult,
  MorphometryResult,
  OcclusionOut,
  NeckPlaneRequest,
  PatientCreate,
  PatientDetail,
  PatientSessionInfo,
  PatientActivity,
  PatientShareOut,
  PatientSharesIn,
  PatientSummary,
  PendingUser,
  PerforatorsResult,
  PhasesRequest,
  PhasesResult,
  PreprocessRequest,
  PreprocessResult,
  PreprocessStatus,
  PreviewRequest,
  PreviewResult,
  PrintBed,
  PrintPrepRequest,
  PrintPrepResult,
  ProgressState,
  ReportRequest,
  ReportResult,
  SavedSessionDeleted,
  PatientSheetRequest,
  ShortReportRequest,
  SegmentRequest,
  SegmentResult,
  SeriesInfo,
  SessionRestoreResult,
  SessionListItem,
  UrgenciaItem,
  SavedSessionRenameIn,
  UserBrief,
  SessionSaveRequest,
  SessionSaveResult,
  SignupRequest,
  SignupResponse,
  StentLibraryItem,
  StentParams,
  StentPlanResult,
  StudyCard,
  StudyCreate,
  StudySummary,
  SuggestedBand,
  SuggestCorridorsRequest,
  SuggestCorridorsResult,
  PortModelOut,
  PortPlanRequest,
  PortState,
  DockProposalOut,
  HeadSurfacesOut,
  IaDeteccion,
  TrajectoryRequest,
  TrajectoryResult,
  TreatmentDecisionRequest,
  TreatmentDecisionResult,
  TeamDecision,
  DeviceStrategy,
  DeviceStrategyState,
  AneurysmLocation,
  ClinicalSiteResult,
  UploadResult,
  UserAdminInfo,
  UserInfo, AvatarConfig, OnboardingState,
  UserUpdate,
  VolumeMeta,
  ManualOrientationBody,
  AnnotationsResult,
} from "./types";
import type { Annotation } from "../vtk/annotations";
import { fromWire, toWire } from "./annotationsWire";
import { clearVolumeCache } from "../vtk/volume/volumeCache";
import { NO_RESPONDE, SIN_CONEXION } from "./connectionText";

/* La sesión va SOLO en la cookie `prospective_token`, que es httpOnly: el
   JavaScript de la página no puede leerla. Antes el JWT se guardaba además en
   localStorage, donde cualquier script inyectado (una dependencia
   comprometida, un XSS) podía copiarlo y suplantar al usuario desde fuera.
   Aquí solo queda una marca sin valor: «hubo login», para no preguntar al
   servidor en cada visita a la portada. */
const SESSION_KEY = "prospective.session";
const LEGACY_TOKEN_KEY = "prospective.token";

// Quien tenía la sesión abierta con el token viejo sigue dentro (la cookie es
// la misma); el token se borra del almacenamiento en cuanto carga la página.
try {
  if (localStorage.getItem(LEGACY_TOKEN_KEY) !== null) {
    localStorage.setItem(SESSION_KEY, "1");
    localStorage.removeItem(LEGACY_TOKEN_KEY);
  }
} catch { /* almacenamiento bloqueado */ }

export function hasSession(): boolean {
  try { return localStorage.getItem(SESSION_KEY) === "1"; } catch { return false; }
}
export function markSession(open: boolean) {
  try {
    if (open) localStorage.setItem(SESSION_KEY, "1");
    else localStorage.removeItem(SESSION_KEY);
  } catch { /* se queda en memoria: al recargar se pedirá login */ }
}

/** Notified when the server rejects our credentials, so the app can return to
 *  login instead of leaving the user clicking through per-panel errors with a
 *  token that expired underneath them. */
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorized = fn;
}

/** El servidor ya no acepta el token: se descarta, se borran los volúmenes
 *  del paciente guardados en el navegador y se avisa a la app para volver al
 *  login. La usan request(), getBlob() y la descarga de bloques. */
export function handleUnauthorized() {
  markSession(false);
  void clearVolumeCache();
  onUnauthorized?.();
}

/** Endpoints where a 401 is the expected answer, not a dead session. */
function isAuthAttempt(path: string): boolean {
  return path.startsWith("/api/auth/login") || path.startsWith("/api/auth/signup");
}

export class ApiError extends Error {
  status: number;
  /** ¿Contestó el backend? Falso sin conexión, al pasar el límite y en el 500
   *  vacío que da el proxy de Vite con el backend caído: ahí «Error 500» no
   *  explica nada y los paneles dicen que el servidor no responde. */
  fromServer: boolean;
  /** El `detail` tal como llegó cuando era un objeto (el 401 de «Entrar» trae
   *  `remaining_attempts`); `undefined` si fue texto. */
  data?: unknown;
  constructor(status: number, detail: string, fromServer = status !== 0, data?: unknown) {
    super(detail);
    this.status = status;
    this.fromServer = fromServer;
    this.data = data;
  }
}

/** ¿Falló sin que el backend contestara? (sin conexión, colgado, o tras el proxy) */
export function serverUnreachable(e: unknown): boolean {
  return e instanceof ApiError && !e.fromServer;
}

/** La pareja del doble envío contra CSRF (backend/services/csrf.py): la cookie
 *  que puso el login, devuelta en una cabecera. El servidor la exige en todo
 *  lo que cambia algo, porque la sesión va por cookie. */
function csrfToken(): string | null {
  const m = document.cookie.match(/(?:^|;\s*)prospective_csrf=([^;]+)/);
  return m ? decodeURIComponent(m[1]!) : null;
}

/* ── Servidor que cae o no responde (familia T: F1-24, F1-25, F1-26) ──────────
   La auditoría vio morir el backend tras reanudar: `fetch` lanzaba un
   TypeError que llegaba al panel como «Failed to fetch», o nada, y la persona
   no sabía que el problema era el servidor ni que su sesión seguía en disco. */

/** Los textos de «sin conexión» y «no responde» viven en api/connectionText.ts,
 *  que LoadState también importa: un solo origen para los dos. */
export const NO_CONNECTION = SIN_CONEXION;
export const NO_ANSWER = NO_RESPONDE;
/** Límites por defecto. Sin ellos, con el supervisor de `--reload` reteniendo
 *  el puerto, las peticiones no volvían nunca y la banda no saltaba. Las
 *  lecturas son rápidas; las escrituras incluyen los cálculos largos
 *  (segmentar, detectar, informe, exportar, clips), y la subida del DICOM aún más. */
export const GET_TIMEOUT_MS = 60_000;
export const LONG_TIMEOUT_MS = 300_000;
export const UPLOAD_TIMEOUT_MS = 900_000;
/** Límite de «Reanudar»: por encima del del servidor (90 s,
 *  routers/session_state.py), para que su explicación llegue antes que el corte. */
export const RESTORE_TIMEOUT_MS = 120_000;

let consecutiveFailures = 0;
let serverDown = false;
const downListeners = new Set<(down: boolean) => void>();
let lastFailed: { method: string; replay: () => Promise<unknown> } | null = null;

/** Avisa con `true` tras dos fallos de conexión seguidos y con `false` cuando
 *  el servidor vuelve a contestar. Devuelve la función para darse de baja. */
export function onServerDown(cb: (down: boolean) => void): () => void {
  downListeners.add(cb);
  return () => { downListeners.delete(cb); };
}

/** El «Reintentar» de la banda: un SONDEO, nunca una escritura repetida.
 *
 *  Repite la última llamada fallida solo si era una lectura. Una escritura no
 *  se reenvía: tras el 500 vacío del proxy pudo haberse hecho ya en el backend
 *  (una restauración copiada dos veces, un pedido duplicado), y su resultado
 *  no volvería al panel que la hizo. En su lugar se pregunta `GET /api/auth/me`;
 *  si contesta, la banda se retira y la persona repite la acción en su panel.
 *  Devuelve "replayed" o "probed"; lanza si el servidor sigue sin contestar. */
export async function retryLastFailed(): Promise<"replayed" | "probed"> {
  const last = lastFailed;
  if (last && (last.method === "GET" || last.method === "HEAD")) {
    await last.replay();
    return "replayed";
  }
  await request<unknown>("/api/auth/me");
  return "probed";
}

/** Solo para las pruebas: vuelve al estado de arranque. */
export function resetServerHealth() {
  consecutiveFailures = 0;
  serverDown = false;
  lastFailed = null;
  downListeners.clear();
}

function setServerDown(down: boolean) {
  if (down === serverDown) return;
  serverDown = down;
  for (const cb of [...downListeners]) cb(down);
}

/** Un fallo de conexión: no llegó, o llegó al proxy de Vite y no más allá (su
 *  500 viene sin cuerpo JSON). Un 5xx con `detail` es el servidor contestando
 *  —p. ej. el corredor que falló en el proceso hijo— y no cuenta como caída. */
function noteConnectionFailure(method: string, replay: () => Promise<unknown>) {
  lastFailed = { method, replay };
  consecutiveFailures += 1;
  if (consecutiveFailures >= 2) setServerDown(true);
}

function noteServerAnswered() {
  consecutiveFailures = 0;
  setServerDown(false);
}

/** `fetch` con límite; lo que no llega o no contesta a tiempo es un ApiError 0. */
async function send(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  // La señal de quien llama sigue mandando: se encadena a la del límite.
  const outer = init.signal;
  const onOuterAbort = () => ctrl.abort();
  if (outer) {
    if (outer.aborted) ctrl.abort();
    else outer.addEventListener("abort", onOuterAbort);
  }
  try {
    return await fetch(path, { ...init, signal: ctrl.signal });
  } catch (e) {
    // Un abort pedido por quien llama (cambio de sesión, desmontaje) no es
    // una caída del servidor: se propaga tal cual.
    if (!timedOut && e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError(0, timedOut ? NO_ANSWER : NO_CONNECTION, false);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onOuterAbort);
  }
}

function defaultTimeout(method: string): number {
  return method === "GET" || method === "HEAD" ? GET_TIMEOUT_MS : LONG_TIMEOUT_MS;
}

/** Nombres legibles de los campos que más se validan; el resto sale tal cual. */
const CAMPOS: Record<string, string> = {
  patient_age: "la edad del paciente",
  wfns_grade: "el grado WFNS",
  fisher_grade: "el grado de Fisher",
  prior_stroke: "el ACV previo",
};

/** Un 422 de validación (FastAPI/pydantic: una lista de errores) dicho en
 *  castellano. Antes salía el JSON crudo en pantalla: con la edad «2655» el
 *  panel de Decisión enseñaba `[{"type":"less_than_equal","loc":[…]…}]`
 *  (23-11). Null si `detail` no tiene esa forma. */
export function validationMessage(detail: unknown): string | null {
  if (!Array.isArray(detail) || detail.length === 0) return null;
  const partes = detail.map((e) => {
    const err = (e ?? {}) as { type?: string; loc?: unknown[]; msg?: string; ctx?: Record<string, unknown> };
    const loc = Array.isArray(err.loc) ? err.loc.filter((x) => x !== "body" && x !== "query" && x !== "path") : [];
    const clave = String(loc.at(-1) ?? "");
    const campo = CAMPOS[clave] ?? (clave ? `«${clave}»` : "un dato");
    const c = err.ctx ?? {};
    switch (err.type) {
      case "less_than_equal": return `${campo} debe ser como mucho ${c.le}`;
      case "less_than": return `${campo} debe ser menor que ${c.lt}`;
      case "greater_than_equal": return `${campo} debe ser al menos ${c.ge}`;
      case "greater_than": return `${campo} debe ser mayor que ${c.gt}`;
      case "missing": return `falta ${campo}`;
      case "int_parsing": case "int_from_float": case "float_parsing": return `${campo} debe ser un número`;
      default: return `${campo}: ${err.msg ?? "valor no válido"}`;
    }
  });
  const texto = partes.join("; ");
  return `Revisa los datos: ${texto.charAt(0).toLowerCase()}${texto.slice(1)}.`;
}

async function request<T>(path: string, init: RequestInit = {}, timeoutMs?: number): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const limit = timeoutMs ?? defaultTimeout(method);
  const retry = () => request<T>(path, init, timeoutMs);
  let res: Response;
  try {
    res = await sendRequest(path, init, limit);
  } catch (e) {
    if (e instanceof ApiError && e.status === 0) noteConnectionFailure(method, retry);
    throw e;
  }
  if (!res.ok) {
    let detail = `Error ${res.status}`;
    let fromServer = false;
    let data: unknown;
    try {
      const body = await res.json();
      if (typeof body.detail === "string") { detail = body.detail; fromServer = true; }
      else if (body.detail && typeof body.detail === "object" && typeof body.detail.message === "string") {
        // Detalle con forma de objeto (el 401 de «Entrar» lleva los intentos
        // que quedan): el texto legible es `message`, y el objeto se conserva
        // en `ApiError.data`. Sin esto saldría el JSON crudo en pantalla.
        detail = body.detail.message; data = body.detail; fromServer = true;
      }
      else if (validationMessage(body.detail)) { detail = validationMessage(body.detail)!; data = body.detail; fromServer = true; }
      else if (body.detail) { detail = JSON.stringify(body.detail); fromServer = true; }
    } catch {
      /* non-JSON error body */
    }
    // 4xx sin JSON también es el backend contestando; un 5xx sin `detail` es
    // el proxy diciendo que detrás no hay nadie.
    const answered = fromServer || res.status < 500;
    if (answered) noteServerAnswered();
    else noteConnectionFailure(method, retry);
    throw new ApiError(res.status, detail, answered, data);
  }
  noteServerAnswered();
  // 204 No Content (e.g. DELETE) has no body to parse.
  if (res.status === 204 || res.headers.get("content-length") === "0") {
    return undefined as T;
  }
  return res.json() as Promise<T>;
}

async function sendRequest(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const headers = new Headers(init.headers);
  const method = (init.method ?? "GET").toUpperCase();
  const csrf = method === "GET" || method === "HEAD" ? null : csrfToken();
  if (csrf) headers.set("X-CSRF-Token", csrf);
  if (init.body && !(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }

  const res = await send(path, { ...init, headers, credentials: "same-origin" }, timeoutMs);
  if (res.status === 401 && !isAuthAttempt(path)) {
    // The token is gone or expired: drop it and let the app show the login
    // screen once, rather than surfacing an error in whichever panel asked.
    handleUnauthorized();
  }
  return res;
}

/** Authenticated fetch returning the raw Blob (for images / documents that an
 *  <img src> or download link can't carry the JWT header for). */
async function getBlob(path: string): Promise<Blob> {
  const res = await fetch(path, { credentials: "same-origin" });
  if (res.status === 401) handleUnauthorized();
  if (!res.ok) throw new ApiError(res.status, `Error ${res.status}`);
  return res.blob();
}

/** POST de un FormData informando del avance de la subida. Mismas reglas que
 *  `request`: cookie de sesión, cabecera CSRF, límite de tiempo, 401 → entrar
 *  otra vez y el `detail` del servidor como mensaje. */
function postConProgreso<T>(path: string, form: FormData, timeoutMs: number,
  onProgress: (enviados: number, total: number) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", path);
    xhr.withCredentials = true;
    xhr.timeout = timeoutMs;
    const csrf = csrfToken();
    if (csrf) xhr.setRequestHeader("X-CSRF-Token", csrf);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded, e.total); };
    const sinRespuesta = (msg: string) => {
      const err = new ApiError(0, msg);
      noteConnectionFailure("POST", () => postConProgreso<T>(path, form, timeoutMs, onProgress));
      reject(err);
    };
    xhr.onerror = () => sinRespuesta("Sin conexión con el servidor");
    xhr.ontimeout = () => sinRespuesta("El servidor tardó demasiado en responder");
    xhr.onload = () => {
      if (xhr.status === 401 && !isAuthAttempt(path)) handleUnauthorized();
      let body: unknown = null;
      try { body = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch { body = null; }
      if (xhr.status >= 200 && xhr.status < 300) {
        noteServerAnswered();
        resolve(body as T);
        return;
      }
      const d = (body as { detail?: unknown } | null)?.detail;
      const detail = typeof d === "string" ? d
        : d && typeof d === "object" && typeof (d as { message?: unknown }).message === "string" ? (d as { message: string }).message
        : validationMessage(d) ?? `Error ${xhr.status}`;
      const answered = d !== undefined || xhr.status < 500;
      if (answered) noteServerAnswered();
      reject(new ApiError(xhr.status, detail, answered, typeof d === "object" ? d : undefined));
    };
    xhr.send(form);
  });
}

const get = <T>(path: string) => request<T>(path);
const post = <T>(path: string, body?: unknown, timeoutMs?: number) =>
  request<T>(path, {
    method: "POST",
    body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
  }, timeoutMs);

export const api = {
  /* auth */
  login: (username: string, password: string) =>
    post<LoginResponse>("/api/auth/login", { username, password }),
  me: () => get<UserInfo>("/api/auth/me"),
  logout: () => post<{ status: string }>("/api/auth/logout"),
  changePassword: (current_password: string, new_password: string) =>
    post<{ status: string }>("/api/auth/change-password", { current_password, new_password }),
  resetPassword: (userId: number, new_password: string) =>
    post<{ status: string }>(`/api/auth/users/${userId}/reset-password`, { new_password }),
  /** `rev` (profile_photo_rev) va en la URL: una foto sustituida no sale de la caché del navegador. */
  myProfilePhotoObjectUrl: async (rev?: number | null) =>
    URL.createObjectURL(await getBlob(`/api/auth/me/profile-photo${rev != null ? `?v=${rev}` : ""}`)),
  userProfilePhotoObjectUrl: async (id: number, rev?: number | null) =>
    URL.createObjectURL(await getBlob(`/api/auth/users/${id}/profile-photo${rev != null ? `?v=${rev}` : ""}`)),
  saveAvatar: (config: AvatarConfig | null, modo: "avatar" | "foto") =>
    request<UserInfo>("/api/auth/me/avatar", { method: "PUT", body: JSON.stringify({ config, modo }), headers: { "Content-Type": "application/json" } }),
  uploadProfilePhoto: (file: Blob) => {
    const fd = new FormData();
    fd.append("photo", file, "foto.jpg");
    return post<UserInfo>("/api/auth/me/profile-photo", fd);
  },
  copyRegistroPhoto: () => post<UserInfo>("/api/auth/me/profile-photo", { desde_registro: true }),
  deleteProfilePhoto: () => request<UserInfo>("/api/auth/me/profile-photo", { method: "DELETE" }),
  saveOnboarding: (s: OnboardingState) =>
    request<UserInfo>("/api/auth/me/onboarding", { method: "PUT", body: JSON.stringify(s), headers: { "Content-Type": "application/json" } }),
  signup: (req: SignupRequest, photo?: File | null, cv?: File | null) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(req)) fd.append(k, v ?? "");
    if (photo) fd.append("photo", photo, photo.name);
    if (cv) fd.append("cv", cv, cv.name);
    return post<SignupResponse>("/api/auth/signup", fd);
  },
  listPending: () => get<PendingUser[]>("/api/auth/pending"),
  pendingPhotoObjectUrl: async (id: number) =>
    URL.createObjectURL(await getBlob(`/api/auth/pending/${id}/photo`)),
  downloadPendingCv: async (id: number, username: string) => {
    const url = URL.createObjectURL(await getBlob(`/api/auth/pending/${id}/cv`));
    const a = document.createElement("a");
    a.href = url; a.download = `CV_${username}`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  },
  approvePending: (id: number) => post<{ status: string }>(`/api/auth/pending/${id}/approve`),
  rejectPending: (id: number) => post<{ status: string }>(`/api/auth/pending/${id}/reject`),
  /** `status` filtra por estado de la cuenta: pending | approved | rejected (F2-51). */
  listUsers: (status?: "pending" | "approved" | "rejected") =>
    get<UserAdminInfo[]>(`/api/auth/users${status ? `?status=${status}` : ""}`),
  /** Cambia la foto de perfil de una cuenta (F2-45). */
  setUserPhoto: (id: number, photo: File) => {
    const fd = new FormData();
    fd.append("photo", photo, photo.name);
    return post<UserAdminInfo>(`/api/auth/users/${id}/photo`, fd);
  },
  /** Sustituye el CV de una cuenta: PDF, DOC o DOCX, validado por contenido (UNI-84). */
  setUserCv: (id: number, cv: File) => {
    const fd = new FormData();
    fd.append("cv", cv, cv.name);
    return post<UserAdminInfo>(`/api/auth/users/${id}/cv`, fd);
  },
  createUser: (fields: Record<string, string>, photo?: File | null, cv?: File | null) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v ?? "");
    if (photo) fd.append("photo", photo, photo.name);
    if (cv) fd.append("cv", cv, cv.name);
    return post<UserAdminInfo>("/api/auth/users", fd);
  },
  updateUser: (id: number, u: UserUpdate) =>
    request<UserAdminInfo>(`/api/auth/users/${id}`, { method: "PUT", body: JSON.stringify(u), headers: { "Content-Type": "application/json" } }),
  /** `reassignTo`: cuenta que hereda sus pacientes; sin él, quien borra (F2-46). */
  deleteUser: (id: number, reassignTo?: number) =>
    request<void>(`/api/auth/users/${id}${reassignTo != null ? `?reassign_to=${reassignTo}` : ""}`, { method: "DELETE" }),

  /* patients */
  listPatients: () => get<PatientSummary[]>("/api/patients"),
  /** Últimos eventos de los pacientes visibles, el más reciente primero (`limit` 1–50). */
  patientsActivity: (limit = 8) => get<PatientActivity[]>(`/api/patients/activity?limit=${limit}`),
  /** Lo que propone la cabecera DICOM de la sesión y si ese paciente ya existe. */
  sessionIdentity: (sessionId: string) => get<SessionIdentity>(`/api/sessions/${sessionId}/identity`),
  /** Liga la sesión a un paciente y un caso (nuevos o existentes) y archiva su DICOM. */
  attachSession: (sessionId: string, req: AttachRequest) =>
    post<AttachResult>(`/api/sessions/${sessionId}/attach`, req),
  /** UNI-178: pasa una sesión ya adjunta (con su estudio archivado) a otro paciente o caso. */
  moveSession: (sessionId: string, req: AttachRequest) =>
    post<AttachResult>(`/api/sessions/${sessionId}/move`, req),
  createPatient: (p: PatientCreate) => post<PatientSummary>("/api/patients", p),
  patientStudies: (id: number) => get<StudySummary[]>(`/api/patients/${id}/studies`),
  createStudy: (patientId: number, s: StudyCreate) =>
    post<StudySummary>(`/api/patients/${patientId}/studies`, s),
  updateStudy: (patientId: number, studyId: number, s: StudyCreate) =>
    request<StudySummary>(`/api/patients/${patientId}/studies/${studyId}`, { method: "PUT", body: JSON.stringify(s), headers: { "Content-Type": "application/json" } }),
  deleteStudy: (patientId: number, studyId: number) =>
    request<void>(`/api/patients/${patientId}/studies/${studyId}`, { method: "DELETE" }),
  getPatient: (id: number) => get<PatientDetail>(`/api/patients/${id}`),
  updatePatient: (id: number, p: PatientCreate) =>
    request<PatientSummary>(`/api/patients/${id}`, { method: "PUT", body: JSON.stringify(p), headers: { "Content-Type": "application/json" } }),
  deletePatient: (id: number) =>
    request<void>(`/api/patients/${id}`, { method: "DELETE" }),
  patientSessions: (id: number) =>
    get<PatientSessionInfo[]>(`/api/patients/${id}/sessions`),
  /** Cuentas con las que está compartido el paciente (spec §6.1). */
  patientShares: (id: number) =>
    get<PatientShareOut[]>(`/api/patients/${id}/shares`),
  /** Sustituye la lista ENTERA de cuentas; solo el creador o un administrador (403 si no). */
  setPatientShares: (id: number, user_ids: number[]) =>
    request<PatientShareOut[]>(`/api/patients/${id}/shares`, { method: "PUT", body: JSON.stringify({ user_ids } satisfies PatientSharesIn), headers: { "Content-Type": "application/json" } }),
  /** Las cuentas activas, lo justo para elegir con quién compartir. */
  usersBrief: () => get<UserBrief[]>("/api/auth/users/brief"),

  /* dicom pipeline */
  /** Con `onProgress` va por XMLHttpRequest, que sí informa de los bytes
   *  enviados (fetch no): con 113 MB por la red del hospital eran minutos sin
   *  saber cuánto faltaba (auditoría F3). Sin él, el camino de siempre. */
  upload: (files: File[], onProgress?: (enviados: number, total: number) => void) => {
    const form = new FormData();
    for (const f of files) form.append("files", f, f.name);
    if (onProgress) return postConProgreso<UploadResult>("/api/upload", form, UPLOAD_TIMEOUT_MS, onProgress);
    return post<UploadResult>("/api/upload", form, UPLOAD_TIMEOUT_MS);
  },
  /** Lanza la segmentación en segundo plano y espera su resultado preguntando
   *  cada poco. Antes era una sola petición de minutos, y detrás de un proxy
   *  con tiempo límite corto el navegador recibía un 504 mientras el servidor
   *  terminaba igualmente y sustituía la malla. */
  segment: async (req: SegmentRequest, pollMs = 1500): Promise<SegmentResult> => {
    await post<unknown>("/api/segment?background=true", req);
    for (;;) {
      try {
        return await get<SegmentResult>(`/api/segment/result/${req.session_id}`);
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 409) throw e;
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
  },
  suggestedBand: (sessionId: string) =>
    get<SuggestedBand>(`/api/segment/suggested-band/${sessionId}`),
  /** Progreso de un trabajo largo (segmentación, morfometría…); respaldo por
   *  GET cuando watchProgress no consigue abrir el WebSocket. */
  progress: (sessionId: string) => get<ProgressState>(`/api/progress/${sessionId}`),
  /* confirmación de la lesión */
  confirmLesion: (req: LesionConfirmIn) => post<LesionConfirmation>("/api/ground-truth", req),
  currentLesion: (sessionId: string, imagingStudyId: number | null) =>
    get<LesionConfirmation | null>(
      `/api/ground-truth/current?session_id=${encodeURIComponent(sessionId)}`
      + (imagingStudyId != null ? `&imaging_study_id=${imagingStudyId}` : ""),
    ),
  retractLesion: (id: number) => request<void>(`/api/ground-truth/${id}`, { method: "DELETE" }),
  lesionSummary: () => get<LesionSummary>("/api/ground-truth/summary"),
  /** Segmenta y detecta CON y SIN techo del umbral y devuelve ambas listas.
   *  Cuesta dos segmentaciones y dos detecciones; no toca la malla de la
   *  sesión, así que elegir configuración es un paso aparte. */
  compareCeiling: (sessionId: string, req: CeilingCompareRequest) =>
    post<CeilingCompareResult>(`/api/segment/compare-ceiling/${sessionId}`, req),
  segmentPreview: (sessionId: string, req: PreviewRequest) =>
    post<PreviewResult>(`/api/segment/preview/${sessionId}`, req),
  /** Step the working mesh back: "undo" one crop/grow, or "original" for the
      mesh the segmentation produced. Cheap file ops — no re-segmentation. */
  meshRestore: (sessionId: string, scope: MeshRestoreScope) =>
    post<MeshRestoreResult>(`/api/mesh-restore/${sessionId}`, { scope }),
  meshHistory: (sessionId: string) =>
    get<MeshHistoryResult>(`/api/mesh-restore/${sessionId}`),
  meshCrop: (sessionId: string, req: MeshCropRequest) =>
    post<MeshCropResult>(`/api/mesh-crop/${sessionId}`, req),
  /** La caja de la malla, para dar recorrido real al deslizador del plano. */
  meshBounds: (sessionId: string) =>
    get<MeshBounds>(`/api/mesh-bounds/${sessionId}`),
  /** Corta por un plano y conserva un lado. No hace falta elegir un centro:
      una dirección y una altura. */
  /** Las piezas conexas de la malla, la mayor primero. */
  meshComponents: (sessionId: string) =>
    get<MeshComponentList>(`/api/mesh-components/${sessionId}`),
  /** Borra de un clic la pieza que contiene el punto. El ruido angiográfico
      viene en piezas enteras, así que no hace falta un borrador de pintar. */
  /** Borra el tejido pegado alrededor del punto. Para el hueso que TOCA el
   *  árbol, donde el borrador de piezas no puede hacer nada. */
  meshEraseRegion: (sessionId: string, point: Position3D, radius_mm: number) =>
    post<RegionEraseResult>(`/api/mesh-erase-region/${sessionId}`, { point, radius_mm }),
  /** Rehace la zona del cuello con todo el detalle (P6). 409 si la malla no
      guardó su máscara o aún no hay cuello. */
  meshNeckDetail: (sessionId: string, radius_mm = 10) =>
    post<NeckDetailResult>(`/api/mesh-neck-detail/${sessionId}`, { radius_mm }),
  meshComponentDelete: (
    sessionId: string,
    point: { x: number; y: number; z: number },
    maxDistanceMm = 5,
  ) =>
    post<MeshComponentDeleteResult>(`/api/mesh-component-delete/${sessionId}`, {
      point, max_distance_mm: maxDistanceMm,
    }),
  /** `cached`: la detección guardada en la sesión, sin recalcular (404 si no
   *  hay). «Reanudar» la pide así: recalcular daba otra lista (F1-246). */
  detect: (sessionId: string, opts: { cached?: boolean } = {}) =>
    post<AneurysmDetectionResult>(`/api/detect/${sessionId}${opts.cached ? "?cached=true" : ""}`),
  /** Sin `candidateId`, el backend mide el que se eligió la última vez (o el mejor). */
  morphometry: (sessionId: string, candidateId?: string) =>
    get<MorphometryResult>(
      `/api/morphometry/${sessionId}${candidateId ? `?candidate_id=${encodeURIComponent(candidateId)}` : ""}`),
  morphometryNeckPlane: (sessionId: string, req: NeckPlaneRequest) =>
    post<MorphometryResult>(`/api/morphometry/${sessionId}/neck-plane`, req),
  /** La localización del aneurisma, elegida una vez en Morfometría y guardada en `clinical.site`. */
  setClinicalSite: (sessionId: string, site: AneurysmLocation) =>
    request<ClinicalSiteResult>(`/api/morphometry/${sessionId}/site`,
      { method: "PUT", body: JSON.stringify({ site }) }),
  perforators: (sessionId: string) =>
    get<PerforatorsResult>(`/api/perforators/${sessionId}`),
  longitudinal: (sessionId: string) =>
    get<LongitudinalResult>(`/api/longitudinal/${sessionId}`),
  phases: (req: PhasesRequest) => post<PhasesResult>("/api/phases", req),
  /** Riesgo de crecimiento a 3 y 5 años (no de rotura). */
  elapss: (req: ElapssRequest) => post<ElapssResult>("/api/elapss", req),
  /** Suma a favor de tratar y a favor de vigilar (consenso, no decide). */
  uiats: (req: UiatsRequest) => post<UiatsResult>("/api/uiats", req),
  /** Otros estudios del paciente con una sesión guardada que se pueda superponer. */
  followupStudies: (sessionId: string) => get<FollowupStudy[]>(`/api/followup/${sessionId}/studies`),
  /** Superpone un estudio anterior y devuelve el mapa de cambio. */
  followup: (sessionId: string, previousSessionId: string) =>
    post<FollowupResult>(`/api/followup/${sessionId}`, { previous_session_id: previousSessionId }),
  /** Drop the candidate domes and the morphometry derived from them (including a
      manually marked neck plane, which is otherwise reused by every later run). */
  clearDetection: (sessionId: string) =>
    request<{ status: string; candidate_meshes_removed: number }>(
      `/api/detect/${sessionId}`, { method: "DELETE" },
    ),
  /** Cómo está la IA en esta sesión y, si hay resultado, sus candidatos. */
  iaDeteccion: (sessionId: string) => get<IaDeteccion>(`/api/detect/${sessionId}/ia`),
  /** Empieza el cálculo (unos 40 min, de fondo) y responde al momento; con
   *  resultado guardado devuelve ya «listo». 409 si se calcula otro estudio. */
  iniciarIaDeteccion: (sessionId: string) => post<IaDeteccion>(`/api/detect/${sessionId}/ia`),
  cancelarIaDeteccion: (sessionId: string) =>
    request<IaDeteccion>(`/api/detect/${sessionId}/ia`, { method: "DELETE" }),
  centerline: (sessionId: string, req: CenterlineRequest) =>
    post<CenterlineResult>(`/api/centerline/${sessionId}`, req),
  /** La línea central ya extraída en la sesión (métricas incluidas), o null. */
  getCenterline: (sessionId: string) =>
    get<CenterlineResult | null>(`/api/centerline/${sessionId}`),
  /** Los puntos de la línea central, para recorrerla y para que la gráfica lleve a ellos. */
  centerlinePoints: (sessionId: string) =>
    get<CenterlinePoints>(`/api/centerline/${sessionId}/points`),
  /** IVUS virtual de VINI 3D: una sección por punto de la línea central, con
   *  su contorno y sus medidas. El servidor lo guarda hasta que cambie algo. */
  ivusVirtual: (sessionId: string) =>
    post<IvusResult>(`/api/centerline/${sessionId}/ivus`, undefined, 120_000),
  /** La línea actual cortando el estudio anterior ya superpuesto en Seguimiento
   *  (409 si no se superpuso ese estudio). Mismas secciones que el pullback. */
  ivusCompare: (sessionId: string, previousSessionId: string) =>
    post<IvusCompareResult>(`/api/centerline/${sessionId}/ivus/compare`, { previous_session_id: previousSessionId }, 120_000),
  /** La pila de imágenes del IVUS virtual (uint8 crudo). */
  ivusStack: async (url: string): Promise<Uint8Array> => new Uint8Array(await (await getBlob(url)).arrayBuffer()),
  /** Copia suavizada de una malla de la sesión, solo para verla (picos y aristas fuera). */
  smoothMesh: (sessionId: string, name: string) =>
    post<{ url: string }>(`/api/mesh/${sessionId}/smooth?name=${encodeURIComponent(name)}`),
  /** Mapa de calibre: la copia suave con el diámetro local por vértice y su
   *  resumen (la primera vez se calcula: unos segundos en un árbol real). */
  calibreMesh: (sessionId: string, name: string) =>
    post<CalibreMeshResult>(`/api/mesh/${sessionId}/calibre?name=${encodeURIComponent(name)}`, undefined, 120_000),
  /** Red de líneas centrales de todo el árbol, para verla (la primera vez se
   *  calcula: unos segundos en un árbol real). */
  vesselNetwork: (sessionId: string, name: string) =>
    post<VesselNetworkResult>(`/api/mesh/${sessionId}/red?name=${encodeURIComponent(name)}`, undefined, 180_000),
  /** Discard the centreline, its cached points and any stent built along it. */
  clearCenterline: (sessionId: string) =>
    request<CenterlineClearResult>(`/api/centerline/${sessionId}`, { method: "DELETE" }),
  crossSection: (sessionId: string, req: CrossSectionRequest) =>
    post<CrossSectionResult>(`/api/cross-section/${sessionId}`, req),
  deployClStent: (sessionId: string, req: ClStentRequest) =>
    post<ClStentResult>(`/api/cl-stent/${sessionId}`, req),
  /** Flow diverter para la comparación: se dibuja en el hueco 0 o 1 y no se guarda en el plan. */
  vistaPreviaFd: (sessionId: string, req: ClStentPreviewRequest) =>
    post<ClStentResult>(`/api/cl-stent/${sessionId}/vista-previa`, req),
  /** Anchura y altura del saco y las medidas WEB SL/SLS que cumplen +1/−1. */
  webSizing: (sessionId: string) => post<WebSizingResult>(`/api/web-sizing/${sessionId}`),
  /** Elige una talla del catálogo «para el plan»: la guarda y dibuja su pieza. */
  elegirWeb: (sessionId: string, talla: WebChoiceRequest) =>
    request<WebChoice>(`/api/web-sizing/${sessionId}/elegido`, {
      method: "PUT", body: JSON.stringify(talla), headers: { "Content-Type": "application/json" },
    }),
  /** Talla de WEB para la comparación: dibuja la pieza en el hueco 0 o 1 sin elegirla. */
  vistaPreviaWeb: (sessionId: string, req: WebPreviewRequest) =>
    post<WebPreviewOut>(`/api/web-sizing/${sessionId}/vista-previa`, req),
  /** Quita la talla elegida y su pieza. */
  quitarWeb: (sessionId: string) =>
    request<void>(`/api/web-sizing/${sessionId}/elegido`, { method: "DELETE" }),
  /** Calibre de los anclajes y medida de cada flow-diverter del catálogo. */
  fdSizing: (sessionId: string) =>
    post<FdSizingResult>(`/api/centerline/${sessionId}/fd-sizing`),
  /** Ángulo de bifurcación a partir de tres clics (madre y dos hijas). */
  medirBifurcacion: (sessionId: string, req: BifurcacionRequest) =>
    post<BifurcacionResult>(`/api/centerline/${sessionId}/bifurcacion`, req, 120_000),
  /** El ángulo de bifurcación ya medido en esta sesión, o null. */
  leerBifurcacion: (sessionId: string) =>
    get<BifurcacionResult | null>(`/api/centerline/${sessionId}/bifurcacion`),
  /** Dispositivos propios: el catálogo del servidor (vacío si no tiene) y el colocado en la sesión. */
  dispositivosPropios: () => get<DispositivoPropio[]>("/api/dispositivos-propios"),
  colocarDispositivoPropio: (sessionId: string, req: ColocarRequest) =>
    post<ColocadoOut>(`/api/dispositivos-propios/${sessionId}`, req, 120_000),
  leerDispositivoPropio: (sessionId: string) => get<ColocadoOut | null>(`/api/dispositivos-propios/${sessionId}`),
  quitarDispositivoPropio: (sessionId: string) =>
    request<void>(`/api/dispositivos-propios/${sessionId}`, { method: "DELETE" }),
  /** Control de las arterias: traza las marcadas, en orden, y las guarda. */
  guardarControlArterias: (sessionId: string, req: ControlArteriasRequest) =>
    request<ControlArteriasResult>(`/api/control-arterias/${sessionId}`, { method: "PUT", body: JSON.stringify(req), headers: { "Content-Type": "application/json" } }, 120_000),
  leerControlArterias: (sessionId: string) =>
    get<ControlArteriasResult | null>(`/api/control-arterias/${sessionId}`),
  /** P10: línea central, dimensionado y despliegue a partir de tres clics. */
  stentTresClics: (sessionId: string, req: StentTresClicsRequest) =>
    post<StentTresClicsResult>(`/api/stent-tres-clics/${sessionId}`, req),
  /** Cuánto aneurisma queda con el clip colocado: oclusión completa, resto de
   *  cuello o residual. Geometría, no mecánica. */
  clipOcclusion: (sessionId: string) =>
    get<OcclusionOut>(`/api/clips/occlusion/${sessionId}`),
  setTrajectory: (sessionId: string, req: TrajectoryRequest) =>
    post<TrajectoryResult>(`/api/trajectory/${sessionId}`, req),
  /** Por dónde entrar: barre direcciones y devuelve las despejadas que además
   *  se pueden operar. Sin la orientación del paciente no propone nada. */
  suggestCorridors: (sessionId: string, req: SuggestCorridorsRequest = {}) =>
    post<SuggestCorridorsResult>(`/api/trajectory/${sessionId}/suggest`, req),
  /** La trayectoria guardada, o null. La necesita una sesión reanudada: sin
   *  esto el ensayo volvía a su corredor por defecto aunque hubiera uno
   *  establecido y el informe lo imprimiera. */
  getTrajectory: (sessionId: string) =>
    get<TrajectoryResult | null>(`/api/trajectory/${sessionId}`),
  clearTrajectory: (sessionId: string) =>
    request<void>(`/api/trajectory/${sessionId}`, { method: "DELETE" }),
  /* puerto tubular */
  /** Guarda el plan y lo mide. La señal deja descartar una medida que ya no
   *  vale cuando el usuario sigue moviendo A o B. */
  savePort: (sessionId: string, req: PortPlanRequest, signal?: AbortSignal) =>
    request<PortState>(`/api/port/${sessionId}`, { method: "POST", body: JSON.stringify(req), signal }),
  getPort: (sessionId: string) => get<PortState>(`/api/port/${sessionId}`),
  clearPort: (sessionId: string) =>
    request<PortState>(`/api/port/${sessionId}`, { method: "DELETE" }),
  /** A qué distancia de A poner el acople, según el plan que se manda. */
  proposePortDock: (sessionId: string, req: PortPlanRequest) =>
    post<DockProposalOut>(`/api/port/${sessionId}/proponer-acople`, req),
  /** La ficha en PDF, para abrirla en otra pestaña. */
  portSheetUrl: (sessionId: string) => `/api/port/${sessionId}/ficha`,
  /** El tumor marcado: se sube un DICOM SEG y se lleva a la serie cargada. */
  subirTumor: (sessionId: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file, file.name);
    return post<TumorOut>(`/api/tumor/${sessionId}`, fd, 120_000);
  },
  leerTumor: (sessionId: string) => get<TumorOut | null>(`/api/tumor/${sessionId}`),
  quitarTumor: (sessionId: string) => request<{ ok: boolean }>(`/api/tumor/${sessionId}`, { method: "DELETE" }),
  /** El cerebro marcado (DICOM SEG) como superficie translúcida alrededor del tumor. */
  subirCerebro: (sessionId: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file, file.name);
    return post<TumorOut>(`/api/tumor/${sessionId}/cerebro`, fd, 120_000);
  },
  quitarCerebro: (sessionId: string) => request<{ ok: boolean }>(`/api/tumor/${sessionId}/cerebro`, { method: "DELETE" }),
  /** La boca sobre el tumor, la sección y el giro. No guarda: el panel aplica. */
  ajustarPuertoAlTumor: (sessionId: string, req: PortTailorRequest) =>
    post<PortTailorOut>(`/api/port/${sessionId}/a-medida`, req),
  /** La pieza a medida del plan guardado: STL para el taller y VTP para el visor. */
  piezaPuertoStlUrl: (sessionId: string) => `/api/port/${sessionId}/pieza.stl`,
  piezaPuertoVtpUrl: (sessionId: string, revision: number) => `/api/port/${sessionId}/pieza.vtp?v=${revision}`,
  /** Los modelos del puerto de la carpeta del servidor. Sin carpeta, una lista
   *  vacía: no hay catálogo y el puerto es el cilindro genérico. */
  portModels: () => get<PortModelOut[]>("/api/port/models"),
  /** La piel y el hueso de la TC para el 3D. El servidor los saca la primera
   *  vez que se piden (segundos) y después los reutiliza. Sin TC o sin volumen
   *  responde `available: false` con el motivo, no un error. */
  getHead: (sessionId: string) => get<HeadSurfacesOut>(`/api/head/${sessionId}`),
  /** Las anotaciones de la sesión, ya con los puntos como tuplas del visor. */
  getAnnotations: async (sessionId: string): Promise<Annotation[]> =>
    (await get<AnnotationsResult>(`/api/annotations/${sessionId}`)).annotations.map(fromWire),
  /** Sustituye la lista entera; devuelve la guardada (con autor y fecha del servidor). */
  putAnnotations: async (sessionId: string, list: Annotation[]): Promise<Annotation[]> =>
    (await request<AnnotationsResult>(`/api/annotations/${sessionId}`, {
      method: "PUT", body: JSON.stringify({ annotations: list.map(toWire) }),
      headers: { "Content-Type": "application/json" },
    })).annotations.map(fromWire),
  preprocess: (sessionId: string, req: PreprocessRequest) =>
    post<PreprocessResult>(`/api/preprocess/${sessionId}`, req),
  preprocessStatus: (sessionId: string) =>
    get<PreprocessStatus>(`/api/preprocess/${sessionId}`),
  /** Rebuild the volume from the DICOM still in the session — a full undo of the
      HU clip / resample / smooth, without re-uploading the study. */
  revertPreprocess: (sessionId: string) =>
    request<PreprocessResult>(`/api/preprocess/${sessionId}`, { method: "DELETE" }),
  printBeds: () => get<PrintBed[]>("/api/print-prep/beds"),
  printPrep: (sessionId: string, req: PrintPrepRequest) =>
    post<PrintPrepResult>(`/api/print-prep/${sessionId}`, req),

  /* MPR / DICOM slice preview */
  volumeMeta: (sessionId: string) => get<VolumeMeta>(`/api/volume/${sessionId}/meta`),
  /** Guarda la ventana y el nivel de los cortes con la sesión. */
  putWindow: (sessionId: string, w: { wc: number; ww: number }) =>
    request<{ wc: number; ww: number }>(`/api/volume/${sessionId}/window`, {
      method: "PUT", body: JSON.stringify(w), headers: { "Content-Type": "application/json" },
    }),
  /** Fija a mano la orientación de un volumen sin etiquetas; devuelve la meta. */
  setOrientation: (sessionId: string, body: ManualOrientationBody) =>
    request<VolumeMeta>(`/api/volume/${sessionId}/orientation`, { method: "PUT", body: JSON.stringify(body) }),
  /** Un bloque del volumen para el visor en el cliente. `cacheKey` cambia con
   *  el .npy, así que una resegmentación o un preproceso invalidan la caché. */
  chunkUrl: (sessionId: string, level: "full" | "coarse", z0: number, z1: number, cacheKey: string) =>
    `/api/volume/${sessionId}/chunk/${level}/${z0}-${z1}?v=${encodeURIComponent(cacheKey)}`,
  sliceObliqueUrl: (sessionId: string, tilt: number, pos: number, axis: string, wc?: number, ww?: number) => {
    const q = new URLSearchParams({ tilt: String(tilt), pos: String(pos), axis });
    if (wc !== undefined) q.set("wc", String(Math.round(wc)));
    if (ww !== undefined) q.set("ww", String(Math.round(ww)));
    return `/api/slice-oblique/${sessionId}?${q.toString()}`;
  },
  sliceUrl: (sessionId: string, plane: string, index: number, wc?: number, ww?: number, band?: [number, number] | null) => {
    const q = new URLSearchParams();
    if (wc !== undefined) q.set("wc", String(Math.round(wc)));
    if (ww !== undefined) q.set("ww", String(Math.round(ww)));
    if (band) { q.set("lower", String(Math.round(band[0]))); q.set("upper", String(Math.round(band[1]))); }
    const qs = q.toString();
    return `/api/slice/${sessionId}/${plane}/${index}${qs ? `?${qs}` : ""}`;
  },

  /* treatment planning */
  /** Forget the recommendation, its clinical context and the PHASES score, so
      none of them reach the PDF describing morphometry that no longer exists. */
  clearTreatment: (sessionId: string) =>
    request<{ status: string }>(`/api/treatment-decision/${sessionId}`, { method: "DELETE" }),
  treatmentDecision: (req: TreatmentDecisionRequest) =>
    post<TreatmentDecisionResult>("/api/treatment-decision", req),
  /** F1-176: la decisión del equipo, aparte de la recomendación. `team_decision: null` la quita. */
  setTeamDecision: (sessionId: string, team: TeamDecision) =>
    request<TeamDecision>(`/api/treatment-decision/${sessionId}/team`, {
      method: "PUT", body: JSON.stringify(team), headers: { "Content-Type": "application/json" },
    }),
  getTeamDecision: (sessionId: string) =>
    get<TeamDecision>(`/api/treatment-decision/${sessionId}/team`),
  listClips: () => get<ClipLibraryItem[]>("/api/clips"),
  clipRecommendations: (sessionId: string) =>
    get<ClipRecommendation[]>(`/api/clips/recommendations/${sessionId}`),
  planClips: (req: ClipPlanRequest) => post<ClipPlanResult>("/api/clips/plan", req),
  clipField: (sessionId: string, req: ClipPlanRequest) =>
    post<ClipFieldResult>(`/api/clips/field/${sessionId}`, req),
  listCustomClips: (sessionId: string) =>
    get<CustomClipInfo[]>(`/api/clips/custom/${sessionId}`),
  /** Remove an imported clip from the session catalogue (geometry included). */
  deleteCustomClip: (sessionId: string, clipId: string) =>
    request<CustomClipInfo[]>(
      `/api/clips/custom/${sessionId}/${clipId.replace("custom:", "")}`,
      { method: "DELETE" },
    ),
  uploadCustomClip: (sessionId: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file, file.name);
    return post<CustomClipInfo>(`/api/clips/custom/${sessionId}`, fd);
  },
  /** Criteria-based selection: what fits this case, or what to have made. */
  clipSelection: (sessionId: string, caseId?: number | null, verify = true) =>
    get<ClipSelectionResult>(
      `/api/clips/selection/${sessionId}?verify=${verify ? "true" : "false"}`
      + (caseId ? `&case_id=${caseId}` : ""),
    ),
  /** Generate the STL of the clip this case would need. */
  clipManufacture: (sessionId: string, caseId?: number | null) =>
    post<ManufactureSpecOut>(
      `/api/clips/manufacture/${sessionId}` + (caseId ? `?case_id=${caseId}` : ""),
      {},
    ),
  listClipLibrary: (kind?: "stock" | "made_to_order" | "template") =>
    get<LibraryClip[]>("/api/clip-library" + (kind ? `?kind=${kind}` : "")),
  /** Build a NAVARRO™ clip at any jaw length — drawn size or stretched. */
  buildNavarroClip: (
    sessionId: string, jawMm: number, angleDeg = 0,
    shape: NavarroShape = "straight", windowMm = 0,
  ) => {
    // La forma y la ventana viajan: sin ellas el endpoint solo podía construir
    // rectos y angulados, y una sugerencia fenestrada volvía como hoja maciza.
    const q = new URLSearchParams({
      jaw_mm: String(jawMm), angle_deg: String(angleDeg), shape,
    });
    if (windowMm > 0) q.set("window_mm", String(windowMm));
    return post<CustomJawOut>(`/api/clips/navarro/${sessionId}?${q}`, {});
  },
  /** Measure a mesh before importing, to pre-fill the form. */
  measureClipMesh: (file: File) => {
    const fd = new FormData();
    fd.append("file", file, file.name);
    return post<ClipShapeSuggestion>("/api/clip-library/measure", fd);
  },
  addClipToLibrary: (file: File, spec: {
    name: string; kind: "stock" | "template"; shape: string;
    closing_force_g: number; fenestration_mm: number;
    manufacturer: string; notes: string;
  }) => {
    const fd = new FormData();
    fd.append("file", file, file.name);
    Object.entries(spec).forEach(([k, v]) => fd.append(k, String(v)));
    return post<LibraryClip>("/api/clip-library", fd);
  },
  deleteClipFromLibrary: (clipId: string) =>
    request<{ deleted: string }>(`/api/clip-library/${clipId}`, { method: "DELETE" }),
  /** The body + two blades, the hinge and the approach run, for the rehearsal.
   *  `videoSlot` (0..3), solo el vídeo del caso, y `compararSlot` (0..1), solo la
   *  comparación lado a lado (no se combinan): cada clip escribe sus propios
   *  ficheros y no pisa a los demás ni al ensayo del panel. */
  clipAnimation: (
    sessionId: string, req: ClipPlanRequest,
    opciones: { videoSlot?: number; compararSlot?: number } = {},
  ) => {
    const q = opciones.videoSlot !== undefined ? `?video_slot=${opciones.videoSlot}`
      : opciones.compararSlot !== undefined ? `?comparar_slot=${opciones.compararSlot}` : "";
    return post<ClipAnimationResult>(`/api/clips/animation/${sessionId}${q}`, req);
  },
  /** El giro que deja el mango del clip hacia la entrada del corredor. No coloca ni guarda nada. */
  alignClip: (req: ClipAlignRequest) => post<ClipAlignResult>("/api/clips/align", req),

  /* ── Pedidos de clip ─────────────────────────────────────────────────── */

  /** Everything the form starts with, so nothing measured is retyped. */
  clipOrderPrefill: (sessionId: string, caseId?: number | null) =>
    get<ClipOrderPrefill>(
      `/api/clip-orders/prefill/${sessionId}` + (caseId ? `?case_id=${caseId}` : ""),
    ),
  listWorkshops: () => get<Workshop[]>("/api/clip-orders/workshops"),
  addWorkshop: (w: WorkshopIn) => post<Workshop>("/api/clip-orders/workshops", w),
  updateWorkshop: (id: string, w: WorkshopIn) =>
    request<Workshop>(`/api/clip-orders/workshops/${id}`, {
      method: "PUT", body: JSON.stringify(w),
    }),
  /** Solo admin: un taller borrado desaparece de la lista de todos. */
  deleteWorkshop: (id: string) =>
    request<{ deleted: boolean }>(`/api/clip-orders/workshops/${id}`, { method: "DELETE" }),
  /** Place the request. `sign: false` leaves a draft a resident can prepare. */
  createClipOrder: (sessionId: string, req: ClipOrderIn) =>
    post<ClipOrder>(`/api/clip-orders/${sessionId}`, req),
  listClipOrders: (opts: {
    sessionId?: string; caseId?: number | null; openOnly?: boolean; patientId?: number;
    status?: string; q?: string;
  } = {}) => {
    const p = new URLSearchParams();
    if (opts.sessionId) p.set("session_id", opts.sessionId);
    if (opts.caseId != null) p.set("case_id", String(opts.caseId));
    if (opts.openOnly) p.set("open_only", "true");
    if (opts.patientId != null) p.set("patient_id", String(opts.patientId));
    if (opts.status) p.set("status", opts.status);
    if (opts.q) p.set("q", opts.q);
    const qs = p.toString();
    return get<ClipOrder[]>("/api/clip-orders" + (qs ? `?${qs}` : ""));
  },
  /** Cuántos pedidos hay en cada estado. */
  clipOrdersSummary: () => get<ClipOrderSummary>("/api/clip-orders/summary"),
  /** `declaraciones`: las tres del cirujano; el servidor las exige al firmar. */
  advanceClipOrder: (partNo: string, status: OrderStatus, declaraciones = false) =>
    post<ClipOrder>(`/api/clip-orders/${partNo}/status`, {
      status,
      accepts_measurements: declaraciones,
      accepts_force_is_target: declaraciones,
      accepts_not_approved_device: declaraciones,
    }),
  receiveClipOrder: (
    partNo: string, measured_jaw_mm: number, measured_force_g: number, notes = "",
  ) =>
    post<ClipOrder>(`/api/clip-orders/${partNo}/reception`,
                    { measured_jaw_mm, measured_force_g, notes }),
  verifyClipOrder: (partNo: string, accept_deviation_reason = "") =>
    post<ClipOrder>(`/api/clip-orders/${partNo}/verify`, { accept_deviation_reason }),
  rejectClipOrder: (partNo: string, reason: string) =>
    post<ClipOrder>(`/api/clip-orders/${partNo}/reject`, { reason }),
  deleteClipOrder: (partNo: string) =>
    request<{ deleted: boolean }>(`/api/clip-orders/${partNo}`, { method: "DELETE" }),
  /** The documents are behind auth: the order directory is private. */
  downloadClipOrderFile: async (
    partNo: string, what: "stl" | "dossier_internal" | "dossier_workshop" | "packet",
  ) => {
    const path = what === "packet"
      ? `/api/clip-orders/${partNo}/packet`
      : `/api/clip-orders/${partNo}/files/${what}`;
    const ext = what === "packet" ? "zip" : what === "stl" ? "stl" : "pdf";
    const url = URL.createObjectURL(await getBlob(path));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${partNo}_${what}.${ext}`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  },
  listCoils: () => get<CoilLibraryItem[]>("/api/coils"),
  /** El catálogo acotado al saco medido, con la secuencia enmarcado →
   *  relleno → acabado. Sin morfometría devuelve `feasible: false`. */
  coilRecommendations: (sessionId: string) =>
    get<CoilConstructResult>(`/api/coils/recommendations/${sessionId}`),
  /** Empaquetamiento proyectado de las filas del montaje tal como se editaron. */
  coilConstructPreview: (sessionId: string, rows: CoilPreviewRow[]) =>
    post<CoilPreviewResult>(`/api/coils/${sessionId}/construct/preview`, { rows }),
  planCoils: (sessionId: string, placements: CoilPlacement[]) =>
    post<CoilPlanResult>("/api/coils/plan", { session_id: sessionId, placements }),
  listStents: () => get<StentLibraryItem[]>("/api/stents"),
  /** Which device families still hold a plan (used after resuming a session). */
  placedDevices: (sessionId: string) =>
    get<DeviceClearResult>(`/api/devices/${sessionId}`),
  /** Guarda la lista editable de clips y la verificación de su colocación. */
  putPlacedClips: (sessionId: string, state: PlacedClipsState) =>
    request<PlacedClipsState>(`/api/devices/${sessionId}/placed-clips`, {
      method: "PUT", body: JSON.stringify(state), headers: { "Content-Type": "application/json" },
    }),
  /** F1-188: marca qué familia es la estrategia del equipo (null la quita). */
  setDeviceStrategy: (sessionId: string, strategy: DeviceStrategy | null) =>
    request<DeviceStrategyState>(`/api/devices/${sessionId}/strategy`, {
      method: "PUT", body: JSON.stringify({ strategy }), headers: { "Content-Type": "application/json" },
    }),
  /** Remove a placed device family — mesh AND the record the report reads — so
      another device can be planned on a clean scene. Omit `kind` to clear all. */
  clearDevices: (sessionId: string, kind?: DeviceKind) =>
    request<DeviceClearResult>(
      `/api/devices/${sessionId}${kind ? `?kind=${kind}` : ""}`, { method: "DELETE" },
    ),
  planStent: (sessionId: string, stent: StentParams) =>
    post<StentPlanResult>("/api/plan", { session_id: sessionId, stent }),

  /* report & export */
  report: (req: ReportRequest) => post<ReportResult>("/api/report", req),
  /** `extra`: la captura del visor (como la del informe completo) y las horas que
   *  ve la persona, formateadas por el navegador (el servidor no conoce su zona). */
  shortReport: (
    sessionId: string,
    extra?: { screenshotB64?: string | null; horaAbierta?: string | null; horaGenerada?: string | null },
  ) =>
    post<ReportResult>("/api/report/short", {
      session_id: sessionId,
      ...(extra?.screenshotB64 ? { screenshot_png_b64: extra.screenshotB64 } : {}),
      ...(extra?.horaAbierta ? { hora_abierta: extra.horaAbierta } : {}),
      ...(extra?.horaGenerada ? { hora_generada: extra.horaGenerada } : {}),
    } satisfies ShortReportRequest),
  /** La hoja de una página para el paciente. `extra`: la foto de la lesión y el
   *  día (AAAA-MM-DD) de quien la imprime, que el servidor no conoce. */
  patientSheet: (sessionId: string, extra?: { screenshotB64?: string | null; fecha?: string | null }) =>
    post<ReportResult>("/api/report/patient-sheet", {
      session_id: sessionId,
      ...(extra?.screenshotB64 ? { screenshot_png_b64: extra.screenshotB64 } : {}),
      ...(extra?.fecha ? { fecha: extra.fecha } : {}),
    } satisfies PatientSheetRequest),
  dicomSr: (req: ReportRequest) => post<ReportResult>("/api/report/dicom-sr", req),
  exportStl: (req: ExportRequest) => post<ReportResult>("/api/export/stl", req),
  /** La escena con un objeto por malla y su color, en metros: para verla o
   *  compartirla (visores 3D, PowerPoint, realidad aumentada). */
  exportGlb: (sessionId: string) => post<GlbExportResult>(`/api/export/glb/${sessionId}`),
  /** Vaso y aneurisma como DICOM SEG, para superponerlos a la serie en el PACS. */
  exportDicomSeg: (sessionId: string) => post<DicomSegResult>(`/api/export/dicom-seg/${sessionId}`),

  /* sessions */
  /** Las urgencias sin paciente de quien las abrió (un administrador ve todas). */
  urgencias: () => get<UrgenciaItem[]>("/api/sessions/urgencias"),
  saveSession: (req: SessionSaveRequest) =>
    post<SessionSaveResult>("/api/sessions/save", req),
  /** Con límite de tiempo: un servidor caído dejaba «Restaurando sesión…»
   *  para siempre (F1-25); pasado el límite es un ApiError 0. */
  restoreSession: (sessionId: string) =>
    request<SessionRestoreResult>(`/api/sessions/${sessionId}/restore`, { method: "POST" }, RESTORE_TIMEOUT_MS),
  /** FE-9: vuelve a abrir la sesión viva de esta pestaña tras recargar, en el paso en que estaba. */
  reopenSession: (sessionId: string, step: number) =>
    request<SessionRestoreResult>(`/api/sessions/${sessionId}/reopen?step=${step}`, { method: "POST" }, RESTORE_TIMEOUT_MS),
  /** Cambia el nombre de una sesión guardada (spec §6.2). */
  renameSavedSession: (sessionId: string, label: string) =>
    request<SessionListItem>(`/api/sessions/saved/${encodeURIComponent(sessionId)}`, { method: "PATCH", body: JSON.stringify({ label } satisfies SavedSessionRenameIn), headers: { "Content-Type": "application/json" } }),
  /** Borra la copia guardada; 409 si es el origen de una sesión abierta que no es de quien borra.
   *  Una urgencia sin paciente cierra con ella las sesiones abiertas propias: las devuelve. */
  deleteSavedSession: (sessionId: string) =>
    request<SavedSessionDeleted>(`/api/sessions/saved/${encodeURIComponent(sessionId)}`, { method: "DELETE" }),
  /** Switch which DICOM series of the study the session works on. */
  setActiveSeries: (sessionId: string, seriesId: string) =>
    post<SeriesInfo>(`/api/upload/${sessionId}/series/${encodeURIComponent(seriesId)}`),

  /* study gallery */
  listStudies: (q = "", patientId?: number, caseId?: number) => {
    const p = new URLSearchParams();
    if (q) p.set("q", q);
    if (patientId != null) p.set("patient_id", String(patientId));
    if (caseId != null) p.set("case_id", String(caseId));
    const qs = p.toString();
    return get<StudyCard[]>(`/api/studies${qs ? `?${qs}` : ""}`);
  },
  /** Borra el DICOM archivado de un estudio de imagen (no un caso: para eso
   *  está `deleteStudy`). Solo el creador del paciente o un administrador. */
  deleteImagingStudy: (studyId: number) =>
    request<void>(`/api/studies/${studyId}`, { method: "DELETE" }),
  /** Preview image; needs the JWT, so fetch as a blob and use an object URL. */
  studyThumbnailObjectUrl: async (studyId: number) =>
    URL.createObjectURL(await getBlob(`/api/studies/${studyId}/thumbnail`)),
  /** Archive the session's DICOM as a NEW imaging study of this clinical case. */
  archiveStudy: (caseId: number, sessionId: string) =>
    post<StudyCard>(`/api/studies/cases/${caseId}/archive?session_id=${encodeURIComponent(sessionId)}`),
  /** Restore an archived study into a fresh working session, series already
   *  scanned and activated — same payload shape as `upload`. */
  openStudy: (studyId: number) =>
    post<UploadResult>(`/api/studies/${studyId}/open`),

  /** La tijera: secciona un vaso por el anillo marcado. Sin `apply` solo
   *  calcula qué se iría, para enseñarlo antes de tocar la malla. */
  meshScissors: (sessionId: string, req: ScissorsRequest) =>
    post<ScissorsResult>(`/api/mesh-scissors/${sessionId}`, req),

  /* capturas del visor, adjuntas al estudio de imagen */

  /** Guarda la imagen del visor en el archivo del estudio. */
  saveCapture: (body: CaptureCreate) => post<CaptureOut>("/api/captures", body),
  /** Las capturas de una adquisición, de un caso o de un paciente. */
  listCaptures: (by: { imagingStudyId?: number; caseId?: number; patientId?: number }) => {
    const p = new URLSearchParams();
    if (by.imagingStudyId != null) p.set("imaging_study_id", String(by.imagingStudyId));
    if (by.caseId != null) p.set("case_id", String(by.caseId));
    if (by.patientId != null) p.set("patient_id", String(by.patientId));
    return get<CaptureOut[]>(`/api/captures?${p.toString()}`);
  },
  /** Guarda una grabación del visor: multipart, porque pesa megas. */
  saveRecording: (video: Blob, meta: RecordingCreate) => {
    const fd = new FormData();
    const ext = video.type.includes("mp4") ? "mp4" : "webm";
    fd.append("file", video, `grabacion.${ext}`);
    fd.append("imaging_study_id", String(meta.imaging_study_id));
    fd.append("session_id", meta.session_id ?? "");
    fd.append("step", meta.step ?? "");
    fd.append("label", meta.label ?? "");
    fd.append("width", String(Math.round(meta.width ?? 0)));
    fd.append("height", String(Math.round(meta.height ?? 0)));
    fd.append("duration_s", String(meta.duration_s ?? 0));
    fd.append("state", JSON.stringify(meta.state ?? {}));
    return post<CaptureOut>("/api/captures/video", fd);
  },
  /** El PNG; necesita el JWT, así que va por blob y URL de objeto. */
  captureObjectUrl: async (captureId: number) =>
    URL.createObjectURL(await getBlob(`/api/captures/${captureId}/image`)),
  /** El vídeo de una grabación, igual: blob y URL de objeto. */
  recordingObjectUrl: async (captureId: number) =>
    URL.createObjectURL(await getBlob(`/api/captures/${captureId}/video`)),
  renameCapture: (captureId: number, label: string) =>
    request<CaptureOut>(`/api/captures/${captureId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label }),
    }),
  deleteCapture: (captureId: number) =>
    request<void>(`/api/captures/${captureId}`, { method: "DELETE" }),

  /* audit (cadena de bloques) */
  /** Con `patientId` el servidor calcula la huella del paciente y filtra: la
   *  cadena solo guarda la huella, así que el navegador no puede buscarla. */
  auditBlocks: (opts?: { patientId?: number }) =>
    get<AuditBlock[]>(opts?.patientId != null
      ? `/api/audit/blocks?patient_id=${encodeURIComponent(String(opts.patientId))}`
      : "/api/audit/blocks"),
  auditVerify: () => get<AuditVerifyResult>("/api/audit/verify"),
};
