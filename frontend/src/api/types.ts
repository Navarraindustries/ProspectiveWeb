/* TypeScript mirror of the backend Pydantic models (backend/models/*.py).
   Field names match the JSON contract exactly — see openapi.json. */

/* ── auth ──────────────────────────────────────────────────────────────── */
export interface UserInfo {
  id: number;
  username: string;
  full_name: string;
  role: string;
  institution: string;
  avatar_initials: string;
  has_photo?: boolean;
  /** La cuenta lleva la contraseña inicial: hay que cambiarla antes de seguir. */
  must_change_password?: boolean;
  avatar_config?: AvatarConfig | null;
  avatar_mode?: "avatar" | "foto";
  has_profile_photo?: boolean;
  /** Revisión de la foto de perfil (cambia al sustituirla); null si no hay. */
  profile_photo_rev?: number | null;
  onboarding?: OnboardingState;
}

/** Avatar por piezas de listas cerradas (backend/services/avatar_config.py). */
export interface AvatarConfig {
  v: 1;
  /** Índice 0-5 en la lista de pieles. */
  piel: number;
  peinado: string;
  /** Color hexadecimal de la lista cerrada. */
  pelo: string;
  cabeza: string;
  ojos: string;
  mascarilla: boolean;
  pijama: string;
  fondo: string;
}

export interface OnboardingState {
  estado: "pendiente" | "invitado" | "completado" | "saltado";
  fecha?: string | null;
  pistas_vistas?: number[];
  pistas_activas?: boolean;
  tarjeta_cerrada?: boolean;
}

export interface LoginResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  user: UserInfo;
}

export interface SignupRequest {
  username: string;
  password: string;
  full_name: string;
  national_id?: string;
  professional_id?: string;
  specialty?: string;
  university?: string;
  hospital?: string;
  position?: string;
  orcid?: string;
}

export interface SignupResponse {
  status: string;
  message: string;
}

export interface PendingUser {
  id: number;
  username: string;
  full_name: string;
  national_id: string;
  professional_id: string;
  specialty: string;
  university: string;
  hospital: string;
  position: string;
  orcid: string;
  has_photo: boolean;
  has_cv: boolean;
  created_at: string;
}

/** Una cuenta activa, lo justo para elegir con quién compartir. */
export interface UserBrief {
  id: number;
  username: string;
  full_name: string;
  role: string;
  avatar_config?: AvatarConfig | null;
  avatar_mode?: "avatar" | "foto";
  has_profile_photo?: boolean;
  /** Revisión de la foto de perfil (cambia al sustituirla); null si no hay. */
  profile_photo_rev?: number | null;
}

export interface UserAdminInfo {
  avatar_config?: AvatarConfig | null;
  avatar_mode?: "avatar" | "foto";
  has_profile_photo?: boolean;
  /** Revisión de la foto de perfil (cambia al sustituirla); null si no hay. */
  profile_photo_rev?: number | null;
  id: number;
  username: string;
  full_name: string;
  role: string;
  status: string;
  is_active: boolean;
  specialty: string;
  hospital: string;
  has_photo: boolean;
  has_cv: boolean;
  created_at: string;
  university: string;
  position: string;
  national_id?: string;
  professional_id?: string;
  orcid?: string;
  /** ISO UTC; solo si la solicitud se rechazó (F2-51). */
  rejected_at: string | null;
}

export interface UserUpdate {
  full_name?: string;
  role?: import("../lib/roles").Rol;   // los que acepta el servidor
  is_active?: boolean;
  specialty?: string;
  hospital?: string;
  university?: string;
  position?: string;
  national_id?: string;
  professional_id?: string;
  orcid?: string;
}

/* ── PHASES score ──────────────────────────────────────────────────────── */
export type PhasesPopulation = "other" | "japan" | "finland";
export type PhasesSite = "ica" | "mca" | "aca_pcom_posterior";

export interface PhasesRequest {
  /** Records the score in the session so it reaches the report and the DICOM SR. */
  session_id?: string | null;
  population: PhasesPopulation;
  hypertension: boolean;
  age_years: number;
  size_mm: number;
  earlier_sah: boolean;
  site: PhasesSite;
}

export interface PhasesResult {
  population_pts: number;
  hypertension_pts: number;
  age_pts: number;
  size_pts: number;
  sah_pts: number;
  site_pts: number;
  total_score: number;
  risk_5yr_pct: number;
  risk_band: "low" | "moderate" | "high";
}

/* ── centerline ────────────────────────────────────────────────────────── */
export interface CenterlineRequest {
  session_id: string;
  source: { x: number; y: number; z: number };
  /** Sin destino, la línea termina dentro del saco medido o del candidato elegido. */
  target?: { x: number; y: number; z: number } | null;
  voxel_size_mm: number;
}

export interface CenterlineResult {
  centerline_mesh_url: string;
  n_points: number;
  arc_length_mm: number;
  chord_length_mm: number;
  tortuosity: number;
  tortuosity_index_pct: number;
  mean_diameter_mm: number;
  min_diameter_mm: number;
  max_diameter_mm: number;
  /** Termina dentro de la lesión (no se marcó destino). */
  ends_in_lesion?: boolean;
  /** Curvatura media del vaso portador (1/mm), sin el tramo dentro de la lesión. Null si el tramo es corto. */
  mean_curvature_per_mm?: number | null;
  /** Radio del arco con esa curvatura media (mm). */
  mean_curvature_radius_mm?: number | null;
  /** |Torsión| media donde el vaso se curva (1/mm). Null si es casi recto o corto. */
  mean_torsion_per_mm?: number | null;
  /** Tramo del vaso portador medido, sin los extremos (mm). */
  curvature_length_mm?: number | null;
  /** Suavizado de la línea antes de derivar (mm). */
  curvature_sigma_mm?: number;
  /** Rejilla con la que se midió el radio (mm): el Ø inscrito va a saltos de ese tamaño. Null en líneas viejas. */
  voxel_mm?: number | null;
  warning: string | null;
}

/** Puntos de la línea central (marco del volumen, mm), con radio y arco acumulado. */
export interface CenterlinePoints {
  points: Position3D[];
  radii_mm: number[];
  arc_mm: number[];
  /** El último punto está dentro de la lesión: el recorrido llega hasta él. */
  ends_in_lesion?: boolean;
}

/** Una sección del IVUS virtual (VINI 3D), perpendicular a la línea central.
 *  Coordenadas (u, v) en mm con la línea en (0, 0). */
export interface IvusSection {
  arc_mm: number;
  /** Hay un contorno de luz cerrado alrededor de la línea: las medidas están. */
  valid: boolean;
  in_lesion?: boolean;
  /** Se une otra rama: no vale de referencia. */
  in_branch?: boolean;
  area_mm2?: number | null;
  perimeter_mm?: number | null;
  d_min_mm?: number | null;
  d_max_mm?: number | null;
  d_eq_mm?: number | null;
  eccentricity?: number | null;
  /** P/π: el círculo con el mismo perímetro. */
  d_perimeter_mm?: number | null;
  /** El mayor círculo que cabe en la luz, y su centro (u, v) mm. */
  d_inscribed_mm?: number | null;
  inscribed_center?: number[] | null;
  /** 4πA/P²: 1 = círculo; baja si la luz está aplastada o tiene entrantes. */
  circularity?: number | null;
  /** Dirección de cada diámetro en la sección (0° = +u, antihorario). */
  angle_min_deg?: number | null;
  angle_max_deg?: number | null;
  centroid?: number[] | null;
  contour?: number[][];
  /** El stent desplegado por la línea, si pasa por esta sección. */
  stent?: IvusSectionStent | null;
}

/** El stent en una sección, con la aposición del mapa 3D. */
export interface IvusSectionStent {
  contour: number[][];
  /** Por punto del contorno: + separado de la pared, − comprimido; null frente al cuello (sin pared). */
  apposition_mm: (number | null)[];
  max_gap_mm?: number | null;
  max_compression_mm?: number | null;
  at_neck?: boolean;
}

/** La aposición a lo largo del stent desplegado. */
export interface IvusStentSummary {
  from_arc_mm: number;
  to_arc_mm: number;
  /** Por debajo (un vóxel) una separación no se distingue. */
  noise_mm: number;
  gap_length_mm: number;
  max_gap_mm: number;
  compressed_length_mm: number;
  neck_length_mm: number;
  proximal_gap_mm: number;
  distal_gap_mm: number;
}

/** Área luminal mínima y referencias proximal y distal (convenciones de IVUS). */
export interface IvusSummary {
  mla_mm2: number;
  mla_index: number;
  mla_arc_mm: number;
  d_min_mm: number;
  d_max_mm: number;
  eccentricity: number;
  ref_prox_mm2?: number | null;
  ref_prox_arc_mm?: number | null;
  ref_dist_mm2?: number | null;
  ref_dist_arc_mm?: number | null;
  ref_mm2?: number | null;
  area_stenosis_pct?: number | null;
}

/** Mapa de calibre (POST /api/mesh/{id}/calibre): la copia suave de la malla
 *  con el diámetro local de cada vértice en el campo `campo`, y su resumen. */
export interface CalibreMeshResult {
  url: string;
  campo: string;
  p5_mm: number;
  mediana_mm: number;
  p95_mm: number;
  maximo_mm: number;
}

/** Red de líneas centrales del árbol (POST /api/mesh/{id}/red): tubos finos y
 *  una esfera por unión, con color directo en el campo `colores`. */
export interface VesselNetworkResult {
  url: string;
  tramos: number;
  uniones: number;
  extremos: number;
  largo_total_mm: number;
  segundos: number;
  voxel_mm: number;
}

export interface IvusResult {
  n_sections: number;
  size_px: number;
  fov_mm: number;
  /** Pila uint8 cruda: n_sections × size_px × size_px; fila = v, columna = u. */
  stack_url: string;
  window: number[];
  sections: IvusSection[];
  summary?: IvusSummary | null;
  note?: string;
  stent?: IvusStentSummary | null;
  /** Orígenes de rama visibles sobre la pared de la arteria recorrida (las perforantes no se ven). */
  branches?: IvusBranch[];
  /** Por debajo de este diámetro el barrido no resuelve un vaso; null sin barrido. */
  branch_floor_mm?: number | null;
}

/** Un origen de rama visible a lo largo de la línea central. */
export interface IvusBranch {
  arc_mm: number;
  calibre_mm: number;
  parent_mm: number;
  /** En el marco de la sección (0° = +u, antihorario), como el contorno. */
  angle_deg: number;
  distance_mm: number;
}

/** La sección i del estudio anterior: los mismos planos que el pullback actual. */
export interface IvusCompareSection {
  arc_mm: number;
  valid: boolean;
  in_branch?: boolean;
  area_mm2?: number | null;
  d_min_mm?: number | null;
  d_max_mm?: number | null;
  contour: number[][];
}

/** La línea actual cortando el estudio anterior superpuesto en Seguimiento. */
export interface IvusCompareResult {
  previous_session_id: string;
  sections: IvusCompareSection[];
  summary?: IvusSummary | null;
  /** Ruido de la superposición: un cambio de diámetro menor no se distingue. */
  noise_mm: number;
  residual_median_mm: number;
}

export interface CrossSectionRequest {
  session_id: string;
  n_samples: number;
}

export interface CrossSectionResult {
  arc_positions_mm: number[];
  diameters_mm: number[];
  mean_diameter_mm: number;
  median_diameter_mm: number;
  min_diameter_mm: number;
  max_diameter_mm: number;
  mean_area_mm2: number;
  stenosis_ratio: number;
  stenosis_pct: number;
  /** 'Sin estenosis' | 'Leve' | 'Significativa' | 'Perfil irregular' */
  stenosis_label: string;
  /** Por qué no se gradúa (perfil con saltos de rama, F1-169); «» si se gradúa. */
  stenosis_note: string;
  warning: string | null;
}

/* ── audit (cadena de bloques) ─────────────────────────────────────────────────── */
export interface AuditBlock {
  id: number;
  iso_ts: string;
  username: string;
  action: string;
  patient_hash: string;
  payload_json: string;
  block_hash: string;
  prev_hash: string;
  patient_id: number | null;
  patient_name: string;
}

export interface AuditVerifyResult {
  ok: boolean;
  total_blocks: number;
  broken: { id: number; iso_ts: string; action: string; reason: string }[];
}

/* ── patients ──────────────────────────────────────────────────────────── */
export interface PatientCreate {
  surname: string;
  given_name?: string;
  hospital_id?: string;
  dob?: string;
  sex?: string;
  institution?: string;
  ocupacion?: string;
  antecedentes_patologicos?: string;
  antecedentes_toxicologicos?: string;
  antecedentes_quirurgicos?: string;
  antecedentes_alergicos?: string;
  antecedentes_farmacologicos?: string;
  notes?: string;
}

export interface PatientDetail extends PatientCreate {
  id: number;
}

export interface PatientSummary {
  id: number;
  full_name: string;
  hospital_id: string;
  dob: string;
  sex: string;
  institution: string;
  study_count: number;
  created_at: string;
  /** Cuenta que creó al paciente (F2-75). */
  owner_id: number | null;
  /** Con cuántas cuentas está compartido. */
  shared_with_count: number;
  /** Lo veo porque me lo compartieron, no porque lo creé. */
  is_shared_with_me: boolean;
  /** Última sesión guardada del paciente (F2-19, F2-24); null si no hay. Solo la lista la rellena. */
  last_session_at: string | null;
  /** Paso (índice del pipeline) en que quedó esa sesión. */
  last_session_step: number | null;
  /** Id de esa sesión, para «Reanudar» desde la lista. */
  last_session_id: string | null;
  /** Diagnóstico del caso más reciente; "" si no tiene casos. */
  last_case_label: string;
  /** Riesgo de rotura de esa misma sesión; null si no lo calculó. Solo la lista lo rellena. */
  last_risk_label: string | null;
  /** Captura PNG más reciente del paciente, de cualquier caso; null si no hay. */
  last_capture_id: number | null;
  /** Estudio de imagen más reciente con miniatura, para la vista previa; null si no hay. */
  last_imaging_study_id: number | null;
}

/** Una cuenta con la que está compartido un paciente. */
export interface PatientShareOut {
  user_id: number;
  username: string;
  full_name: string;
  role: string;
  shared_at: string;
}

/** Un evento reciente de un paciente visible (panel lateral de Pacientes). */
export interface PatientActivity {
  patient_id: number;
  patient_name: string;
  /** Acción de la cadena de auditoría; el rótulo en español lo pone `etiquetaAccion`. */
  action: string;
  /** Instante del bloque tal como lo guarda la cadena (ISO 8601, UTC). */
  at: string;
  /** Cuenta que hizo la acción. */
  username: string;
}

/** La lista ENTERA de cuentas con las que queda compartido (sustituye a la anterior). */
export interface PatientSharesIn {
  user_ids: number[];
}

/** Clinical study/case for an existing patient (sections 3-5 of Nuevo Caso). */
export interface StudyCreate {
  study_date?: string;
  sintomas_positivos?: string;
  dx_principal: string;
  dx_secundario?: string;
  tipo_aneurisma?: string;
  tratamiento_propuesto?: string;
  region_anatomica?: string;
  lateralidad?: string;
  angiographer?: string;
  mod_tac?: boolean;
  mod_angio?: boolean;
  mod_rm?: boolean;
  mod_pangio?: boolean;
}

export interface StudySummary {
  id: number;
  patient_id: number;
  dicom_path: string;
  modality: string;
  description: string;
  acquired_at: string;
  session_count: number;
  sintomas_positivos: string;
  dx_principal: string;
  dx_secundario: string;
  tipo_aneurisma: string;
  tratamiento_propuesto: string;
  region_anatomica: string;
  lateralidad: string;
  angiographer: string;
  mod_tac: boolean;
  mod_angio: boolean;
  mod_rm: boolean;
  mod_pangio: boolean;
}

export interface PatientSessionInfo {
  session_id: string;
  label: string;
  current_step: number;
  max_diameter_mm: number | null;
  rupture_risk_label: string | null;
  created_at: string;
  updated_at: string;
  /** Lo que ocupa la sesión guardada en disco. */
  size_bytes: number;
  /** Caso clínico al que pertenece (null si la sesión no está adjunta). */
  case_id: number | null;
  /** Estudio de imagen analizado (null si la sesión no tiene estudio archivado). */
  imaging_study_id: number | null;
  /** Viene de la vía rápida de urgencia (sigue marcada tras adjuntarla a un paciente). */
  urgencia?: boolean;
}

/** Una sesión guardada tal como la devuelve renombrarla (PATCH /api/sessions/saved/{id}). */
export interface SessionListItem {
  id: number;
  session_id: string;
  label: string;
  current_step: number;
  patient_name: string;
  created_at: string;
  updated_at: string;
  file_size_kb: number;
  size_bytes: number;
  /** Sesión abierta por la vía rápida de urgencia. */
  urgencia?: boolean;
}

/** Una urgencia sin paciente (GET /api/sessions/urgencias). */
export interface UrgenciaItem {
  session_id: string;
  created_at: string;
  /** Cuándo se abrió la urgencia; sin ella, `created_at`. Sin zona, en UTC. */
  abierta_en: string;
  /** Qué falta: segmentar, confirmar la lesión, o nada (hay recomendación). */
  estado: "sin_segmentar" | "sin_confirmar" | "lista";
  /** Nivel del semáforo de calidad del estudio; null si no consta. */
  calidad: string | null;
  max_diameter_mm: number | null;
  /** Etiqueta de la vía recomendada, sin cifras. */
  recomendacion: string | null;
  /** La referencia del informe corto (`urgencia.ref`); sin ella, el id de la fila. */
  ref: string;
}

/** Nuevo nombre de una sesión guardada (1–256 caracteres, sin espacios en los extremos). */
export interface SavedSessionRenameIn {
  label: string;
}

/* ── dicom / upload ────────────────────────────────────────────────────── */
export interface SpacingXYZ {
  x: number;
  y: number;
  z: number;
}

export type NivelCalidad = "bueno" | "aceptable" | "limitado" | "no_apto";

export interface MotivoCalidad {
  nivel: NivelCalidad;
  /** grosor, pixel, voxel, campo, cobertura, filtro, derivada, proyeccion… */
  codigo: string;
  texto: string;
}

/** Semáforo de calidad del estudio, calculado al cargar con las cabeceras. */
export interface CalidadEstudio {
  nivel: NivelCalidad;
  /** «Cortes de 0,625 mm; píxel de 0,45 mm; cubre 140 mm.» */
  resumen: string;
  /** Fabricante y modelo del equipo, tal como vienen en el DICOM. */
  equipo: string;
  grosor_corte_mm?: number | null;
  cobertura_mm?: number | null;
  motivos: MotivoCalidad[];
  /** Qué pedir al centro para un estudio mejor; null si no hace falta. */
  recomendacion?: string | null;
}

export interface SeriesInfo {
  session_id: string;
  series_id: string;
  description: string;
  modality: string;
  slices: number;
  spacing: SpacingXYZ;
  window_center: number;
  window_width: number;
  is_projection: boolean;
  projection_warning: string | null;
  /** Cortes que faltan, posiciones repetidas o gantry inclinado. */
  geometry_warning?: string | null;
  /** Ausente en sesiones guardadas antes del semáforo. */
  calidad?: CalidadEstudio | null;
  size_mb: number;
  /** YYYY-MM-DD; vacío si la cabecera no trae fecha (F1-127). */
  acquisition_date: string;
  /** HH:MM; vacío si no hay hora. */
  acquisition_time: string;
  /** Horas tras crearla en que se borra una sesión sin guardar (F1-128). */
  session_ttl_hours: number;
}

export interface UploadResult {
  session_id: string;
  series: SeriesInfo[];
  total_files: number;
}

/* ── MPR / volume ──────────────────────────────────────────────────────── */
export interface VolumeMeta {
  /** [z, y, x] */
  shape: [number, number, number];
  /** [sz, sy, sx] mm */
  spacing: [number, number, number];
  wc: number;
  ww: number;
  modality: string;
  /** Cosenos de dirección LPS de los ejes i, j, k (9 valores, fila mayor), o
   *  null cuando el DICOM no los trae y la orientación es asumida. */
  direction: number[] | null;
  orientation_known: boolean;
  origin_mm: [number, number, number];
  /** Rango robusto [p0.5, p99.9] para inicializar ventana y MIP. */
  intensity_range: [number, number];
  /** Cambia cuando cambia el .npy: clave de la caché del navegador. */
  cache_key: string;
  /** 2 cuando el bloque «full» viene submuestreado en el plano. */
  full_stride: number;
  /** Orientación fijada a mano para un volumen sin etiquetas (vive en el
   *  estado de sesión, así que vuelve al reanudarla), o null. */
  orientation_manual: ManualOrientationBody | null;
}

/** Cuerpo de PUT /api/volume/{sid}/orientation (y lo que devuelve la meta). */
export interface ManualOrientationBody {
  anterior_edge: "top" | "right" | "bottom" | "left";
  first_slice_superior: boolean;
}

/* ── segmentation ──────────────────────────────────────────────────────── */
export interface SuggestedBand {
  lower: number;
  upper: number;
  vmin: number;
  vmax: number;
  /** Techo de HU que aplicará el método tubular (0 = ninguno): 700 en TC, ninguno en 3DRA. */
  tubular_upper?: number;
}

export interface PreviewRequest {
  lower: number;
  upper: number;
  cleanup?: number;
  downsample?: number;
}

export interface PreviewResult {
  mesh_url: string;
  vertices: number;
  voxel_fraction: number;
}

export interface SegmentRequest {
  session_id: string;
  series_id: string;
  lower: number;
  upper: number;
  smoothing: number;
  cleanup: number;
  /** «tubular»: vasos por su forma (Frangi), hueso vetado, sacos recuperados;
   *  ignora `upper`. «threshold»: el umbral clásico. */
  method: "tubular" | "threshold";
  /** Radio (mm, 0–5) de pared y saco que se recupera alrededor del tubo. */
  reclaim_mm: number;
  /** Segmentar a media resolución: más rápido, pero rompe los vasos finos. El
   *  servidor puede forzarla si no le cabe en memoria (lo dice `fallback_note`).
   *  Ausente con el umbral clásico = su regla de 256 de siempre. */
  half_resolution?: boolean;
  /** Quedarse solo con el componente conexo mayor. Medido en los estudios
   *  angiográficos de este proyecto ESE componente es el árbol (case 3: 60,3 %;
   *  case 9: 63,7 %) y lo demás es hueso: bloques de 228–2948 mm³ a 37–92 mm,
   *  que ningún filtro de motas alcanza y ningún umbral HU separa — el 99 % del
   *  hueso cae dentro del rango de intensidad del propio árbol. En angio-TC se
   *  rechaza con un mensaje: allí la pieza mayor es la cabeza entera. */
  main_tree_only?: boolean;
}

export interface SegmentResult {
  mesh_url: string;
  voxel_fraction: number | null;
  strategy: string;
  is_dsa: boolean;
  vertices: number;
  faces: number;
  /** 1 = native resolution; above 1 the mesh is expected to have more gaps. */
  downsample_factor: number;
  /** Share of the thresholded volume kept by the cleanup filter (0–1). */
  kept_fraction: number;
  fragments_removed: number;
  /** Biggest discarded component, mm³. Tens of mm³ = a vessel segment left out. */
  largest_removed_mm3: number;
  /** Si «solo el árbol principal» llegó a aplicarse. */
  main_tree_applied: boolean;
  /** Y si no, por qué: un botón que no hace nada en silencio es peor que uno
   *  que explica. */
  main_tree_warning: string;
  main_tree_removed: number;
  /** Umbral inferior con el que se hizo la malla; el MIP «Vasos» arranca ahí.
   *  Opcional: sesiones guardadas antes de este campo no lo traen. */
  threshold_lower?: number;
  /** Método con el que se hizo la malla. Opcional: sesiones guardadas antes no lo traen. */
  method?: "tubular" | "threshold";
  /** Pared y sacos recuperados junto al tubo, mm³ (tubular). */
  reclaimed_mm3?: number;
  /** Lo que se vetó como lámina (hueso) al recuperar, mm³ (tubular). */
  vetoed_mm3?: number;
  /** Aristas de borde de la malla; 0 = estanca. */
  boundary_edges?: number;
  /** Piezas conexas de la malla. */
  components?: number;
  /** Troncos que sembraron el crecimiento. */
  seeds?: number;
  /** Receta del método tubular: «vessels» en angio-TC (services.cta_vessels), «tubular» en 3DRA. */
  recipe?: string | null;
  /** Umbral bajo adaptativo de la receta «vessels» (HU). */
  weak_hu?: number | null;
  /** No vacío = el servidor cambió algo (sin semillas → umbral; media resolución forzada). */
  fallback_note?: string;
  /** Segundos por fase, en el orden en que corrieron. */
  phase_seconds?: Record<string, number>;
}

/* ── interactive mesh editing: ROI crop + grow-from-seeds ───────────────── */
export interface MeshCropRequest {
  mode: "box" | "sphere";
  center: Position3D;
  radius?: number;
  half_size?: Position3D | null;
  invert?: boolean;
}

export interface MeshCropResult {
  mesh_url: string;
  vertices: number;
  faces: number;
  removed_vertices: number;
  undo_depth: number;
}



/* ── undoing mesh edits ────────────────────────────────────────────────── */
/** "undo" steps back one crop/grow; "original" returns to the segmented mesh. */
export type MeshRestoreScope = "undo" | "redo" | "original";

export interface MeshRestoreResult {
  mesh_url: string;
  vertices: number;
  faces: number;
  scope: MeshRestoreScope;
  undo_depth: number;
  redo_depth: number;
}

/** One recoverable mesh state, named by what produced it. */
export interface MeshHistoryStep {
  label: "segment" | "crop" | "grow" | "edit";
  title: string;
  vertices: number;
  at: number;
}

export interface MeshHistoryResult {
  undo_depth: number;
  redo_depth: number;
  has_original: boolean;
  steps: MeshHistoryStep[];
}

/* ── clearing placed devices ───────────────────────────────────────────── */
/** "stent" covers both the straight catalogue stent and the centreline-guided one. */
export type DeviceKind = "clips" | "coils" | "stent";

export interface DeviceClearResult {
  cleared: DeviceKind[];
  remaining: DeviceKind[];
  meshes_removed: number;
  /** Mesh URL per still-placed family — lets a resumed session redraw its devices. */
  mesh_urls: Partial<Record<DeviceKind, string>>;
  /** La lista editable de clips y su verificación; null sin clips guardados. */
  placed_clips?: PlacedClipsState | null;
  /** F1-188: la familia marcada como estrategia del equipo, o null. */
  strategy?: DeviceStrategy | null;
  /** Cuántos dispositivos hay en el plan por familia (clips, coils, stent, stent_cl). */
  placed_counts?: Record<string, number>;
  /** Los dispositivos colocados con su rótulo y si son los del plan (vídeo del caso). */
  summary?: DeviceSummaryItem[];
}

/** Un dispositivo colocado: `en_plan` es true en la familia de la estrategia,
 *  false en una alternativa y null si no hay estrategia marcada. */
export interface DeviceSummaryItem {
  kind: DeviceStrategy;
  label: string;
  en_plan: boolean | null;
  /** Solo el stent: su diámetro nominal (mm); null en los demás o si no se guardó. */
  diameter_mm?: number | null;
  /** Solo el stent: su longitud guardada (mm); null si no se guardó. */
  length_mm?: number | null;
  /** Solo el stent; su significado depende de `kind` (como en models/plan.py).
   *  stent_cl: Ø del stent / Ø medio del vaso en %, puede pasar de 100. stent
   *  (recto): % del cuello más 5 mm de anclaje a cada lado que cruza el
   *  dispositivo, de 0 a 100. Ninguno es la cobertura metálica del cuello.
   *  Null si no se guardó. */
  coverage_pct?: number | null;
}

/** Las pestañas de Dispositivos que pueden ser la estrategia del equipo. */
export type DeviceStrategy = "clips" | "coils" | "stent" | "stent_cl" | "web";

/** PUT /api/devices/{sid}/strategy. */
export interface DeviceStrategyState {
  strategy: DeviceStrategy | null;
}

/** Un clip de la lista de colocación tal como lo guarda el backend (mismo
 *  dibujo que `PlacedClip` del store, con la posición como lista). */
export interface PlacedClipState {
  key: number;
  clip_id: string;
  name: string;
  position: number[];
  rotation_deg: number;
  azimuthDeg: number;
  elevationDeg: number;
  /** Cuánto baja el canto inferior de la hoja (mm): volver al cuello sube eso. */
  bladeDropMm?: number;
}

export interface PlacedClipsState {
  clips: PlacedClipState[];
  /** La verificación de la última colocación de esta lista. */
  plan?: ClipPlanResult | null;
}

export interface PreprocessStatus {
  applied: boolean;
  ops: string;
}

export interface CenterlineClearResult {
  removed: string[];
  had_centerline: boolean;
}

/* ── surgical approach trajectory ──────────────────────────────────────── */
export interface TrajectoryRequest {
  entry: Position3D;
  target: Position3D;
}

/** Un vaso que el corredor atraviesa antes de llegar al aneurisma. */
export interface VesselCrossingOut {
  distance_from_entry_mm: number;
  position: Position3D;
  calibre_mm: number;
  /** "barrido" = calibre medido; "malla" = estimado por la cuerda del rayo. */
  calibre_source: string;
}

/** Qué hay dentro del corredor de abordaje, y qué se concluye de ello.

    Tres estados, por reglas explícitas sobre lo medido. No hay puntuación: la
    misma razón por la que el motor de tratamiento dejó de enseñarlas. */
export interface CorridorAssessmentOut {
  radius_mm: number;
  vessels_crossed: VesselCrossingOut[];
  nearest_branch_mm: number | null;
  nearest_branch_calibre_mm: number;
  /** Milímetros por material denso que NO es vasculatura, casi siempre hueso.
      No se llama hueso porque no se separa del contraste por intensidad. */
  dense_tissue_mm: number;
  /** False en un estudio sustraído: ahí no hay tejido en la imagen. */
  dense_tissue_measurable: boolean;
  verdict: "viable" | "revisar" | "no_viable";
  verdict_reason: string;
  findings: string[];
  assumptions: string[];
}

/** Una dirección de abordaje que el software propone. */
export interface ProposedCorridorOut {
  entry: Position3D;
  direction: number[];
  depth_mm: number;
  /** La dirección dicha en anatomía, no en coordenadas. */
  description: string;
  /** False = la entrada es el borde del volumen reconstruido, no la piel. En
      una 3DRA el campo no llega al cuero cabelludo, así que lo que se propone
      es la DIRECCIÓN, no el punto de la craneotomía. */
  entry_on_skin: boolean;
  corridor: CorridorAssessmentOut;
}

export interface SuggestCorridorsRequest {
  target?: Position3D;
  radius_mm?: number;
  top?: number;
}

export interface SuggestCorridorsResult {
  proposals: ProposedCorridorOut[];
  target: Position3D;
  /** dicom · dicom_sin_verificar · desconocida. Sin ejes no se propone nada:
      no se podría garantizar que el corredor no entre por la cara. */
  axes_source: string;
  axes_note: string;
  /** Los sectores descartados por no ser operables, dichos. */
  rules: string[];
}

export interface TrajectoryResult {
  entry: number[];
  target: number[];
  depth_mm: number;
  angle_deg: number;
  /** Null mientras no haya malla: sin ella no hay contra qué cruzar nada, y un
      «viable» sin haber mirado sería peor que no dar veredicto. */
  corridor: CorridorAssessmentOut | null;
  /** Hay malla pero el corredor guardado ya no vale (la malla cambió después
   *  de guardarlo): hay que volver a guardar la trayectoria. */
  stale?: boolean;
}

/* ── Puerto tubular: cilindro recto entre una entrada A y una boca B ──── */
export interface PortPlanRequest {
  /** Entrada. */
  a: Position3D;
  /** Centro de la boca. */
  b: Position3D;
  /** Distancia A→C sobre el eje, en mm; null = sin acople. */
  dock_distance_mm?: number | null;
  dock_source?: "manual" | "hueso";
  inner_diameter_mm?: number;
  wall_mm?: number;
  /** El modelo de la pieza que se pinta; null = el cilindro genérico. Solo se
   *  guarda: la medida sigue siendo la del cilindro. */
  model_id?: string | null;
  /** Giro del modelo alrededor del eje, en grados; el servidor lo deja en [0, 360). */
  roll_deg?: number;
  /** La serie sobre la que se marcaron A y B: si la sesión ya está en otra, 409.
   *  No se guarda con el plan. */
  series_id?: string | null;
}

/** Un modelo del puerto de la carpeta de modelos del servidor, con lo medido
 *  sobre su malla. Las cifras son null en un fichero que no cumple la convención. */
export interface PortModelOut {
  id: string;
  name: string;
  /** Luz de la punta, [mayor, menor], en mm. */
  lumen_mm: number[] | null;
  /** Largo nominal del tubo (30, 50, 70…), de la punta al cabezal. */
  tube_length_mm: number | null;
  /** Sección exterior de la punta, [mayor, menor], en mm. */
  tip_outer_mm: number[] | null;
  /** De la punta a lo alto del cabezal. */
  total_length_mm: number | null;
  measured_tube_length_mm: number | null;
  triangles: number;
  /** false: no cumple la convención; `reason` dice por qué y no hay malla. */
  valid: boolean;
  reason: string;
  /** Relativa al origen de la API y ya con `?v=…`; se usa tal cual. Malla en
   *  el marco canónico: origen en el centro de la punta, +Z hacia el cabezal y
   *  +X el eje mayor del óvalo. */
  mesh_url: string | null;
}

export interface PortVesselOut {
  /** Desde A; negativa entre C y A. */
  depth_mm: number;
  calibre_mm: number | null;
  vertices: number;
}

export interface PortResultOut {
  depth_mm: number;
  dock_to_mouth_mm: number | null;
  outer_diameter_mm: number;
  axis: Position3D;
  c: Position3D | null;
  vessels_evaluated: boolean;
  vessels_reason: string;
  min_clearance_mm: number | null;
  clearance_point: Position3D | null;
  clearance_depth_mm: number | null;
  clearance_state: string;
  mesh_resolution_mm: number | null;
  crossed: PortVesselOut[];
  /** (x, y, z) del volumen, si lo hay. */
  voxel_mm: number[] | null;
  computed_at: string;
}

export interface PortState {
  plan: PortPlanRequest | null;
  revision: number;
  result: PortResultOut | null;
  /** Hay plan, no hay resultado y sí malla. */
  stale: boolean;
  /** Por qué no hay acople propuesto, si se pidió. */
  dock_note: string;
}

export interface DockProposalOut {
  distance_mm: number | null;
  reason: string;
}

/* ── Tumor marcado (DICOM SEG) y puerto a medida de un glioma ──────────── */
export interface TumorOut {
  tumor_mesh_url: string;
  /** La parte que capta contraste en la T1: la que la luz azul tiende a encender. */
  enhancing_mesh_url: string | null;
  volume_cc: number;
  enhancing_cc: number;
  center: Position3D;
  /** El SEG nombra la serie cargada entre sus referencias. */
  same_series: boolean;
  source_name: string;
  warnings: string[];
  /** La superficie del cerebro, de su propio DICOM SEG, si se cargó: contexto alrededor del tumor. */
  brain_mesh_url?: string | null;
}

export interface PortTailorRequest {
  a: Position3D;
  b?: Position3D | null;
}

export interface PortTailorOut {
  b: Position3D;
  depth_mm: number;
  /** [mayor, menor] del tumor visto desde el tubo. */
  tumor_width_mm: number[];
  model_id: string | null;
  /** Luz [mayor, menor] de la sección elegida. */
  section_mm: number[] | null;
  roll_deg: number;
  /** La luz de la sección abarca el ancho del tumor. */
  covers: boolean;
  warnings: string[];
}

/* ── Cabeza: piel y hueso de la TC, contexto translúcido del 3D ────────── */
export interface HeadSurfacesOut {
  /** false: no hay ninguna de las dos (no es TC, no hay volumen…) y `reason` dice por qué. */
  available: boolean;
  /** Con `available`, qué malla falta si falta una; vacío si están las dos. */
  reason: string;
  /** Ya con `?v=…`: la malla cambia con el volumen y el nombre no. */
  skin_url: string | null;
  bone_url: string | null;
}

/* ── DICOM volume preprocessing ────────────────────────────────────────── */
export interface PreprocessRequest {
  /** Corrección N4 del campo de sesgo (P9): solo angio-RM; el servidor la omite en otras. */
  n4?: boolean;
  clip_hu?: boolean;
  resample_isotropic?: boolean;
  target_spacing_mm?: number;
  smooth?: boolean;
  smooth_sigma?: number;
}

export interface PreprocessResult {
  shape_before: number[];
  shape_after: number[];
  spacing_before: number[];
  spacing_after: number[];
  note: string;
}

/* ── 3D-print preparation ──────────────────────────────────────────────── */
export interface PrintBed {
  name: string;
  x_mm: number;
  y_mm: number;
  z_mm: number;
}

export interface PrintPrepRequest {
  target_size_mm?: number;
  smooth_iterations?: number;
  smooth_relaxation?: number;
  fill_holes?: boolean;
  hole_size?: number;
  subdivide?: boolean;
  bed_x_mm?: number;
  bed_y_mm?: number;
  bed_z_mm?: number;
}

export interface PrintPrepResult {
  stl_url: string;
  scale_factor: number;
  dimensions_mm: number[];
  volume_cm3: number;
  surface_area_cm2: number;
  is_watertight: boolean;
  open_edge_count: number;
  fits_in_bed: boolean;
  warnings: string[];
}

/* ── centreline-guided stent (cl_stent) ────────────────────────────────── */
export interface ClStentRequest {
  session_id: string;
  stent_diameter_mm: number;
  start_arc_mm?: number | null;
  end_arc_mm?: number | null;
  braid?: boolean;
  braid_count?: number;
  /** Dispositivo del catálogo cuya trenza da el mapa de cobertura (por defecto, Pipeline). */
  device_id?: string | null;
  /** Longitud etiquetada de la talla desplegada, si la eligió el dimensionado:
   *  el resumen de cobertura da esa y no la estimada del tramo. */
  catalogue_length_mm?: number | null;
}

/** Vista previa de un flow diverter para la comparación: no se guarda en el plan. */
export interface ClStentPreviewRequest {
  device_id?: string | null;
  diameter_mm: number;
  length_mm: number;
  start_arc_mm: number;
  end_arc_mm: number;
  /** Hueco de la comparación (0 o 1): decide el fichero `cl_stent_cmp_{slot}.vtp`. */
  slot: number;
}

export interface ClStentResult {
  stent_mesh_url: string;
  length_mm: number;
  nominal_diameter_mm: number;
  mean_vessel_diameter_mm: number;
  coverage_ratio: number;
  total_arc_mm: number;
  warning: string | null;
  /** Aposición a la pared; el mapa va en la malla (`aposicion_mm`). */
  apposition?: ClStentApposition | null;
  /** Cobertura metálica de la trenza; el mapa va en la malla (`cobertura_delta_pct`). */
  coverage?: ClStentCoverage | null;
}

export interface ClStentCoverage {
  device: string;
  nominal_coverage_pct: number;
  nominal_angle_deg: number;
  /** Delante del cuello; null si no hay cuello medido. */
  neck_coverage_pct: number | null;
  min_coverage_pct: number;
  max_coverage_pct: number;
  min_local_diameter_mm: number;
  deployed_length_mm: number;
  /** Longitud de catálogo que, ya alargada por el vaso, cubre el tramo. */
  labelled_length_mm: number;
  /** La etiqueta del dispositivo desplegado, si la eligió el dimensionado
   *  (flow diverter en tres clics). Con ella no se enseña la estimada. */
  catalogue_length_mm?: number | null;
  notes: string[];
  sources: string[];
  /** Poros por mm² delante del cuello (P5); null sin cuello o sin número de hilos. */
  neck_pore_density?: number | null;
  wires?: number | null;
}

export interface ClStentApposition {
  /** Por debajo de esto una separación no se distingue. */
  noise_mm: number;
  gap_area_pct: number;
  compressed_area_pct: number;
  max_gap_mm: number;
  proximal_gap_mm: number;
  distal_gap_mm: number;
  neck_excluded: boolean;
  notes: string[];
}

/* ── detection / morphometry ───────────────────────────────────────────── */
export interface Position3D {
  x: number;
  y: number;
  z: number;
}

export interface AneurysmCandidate {
  id: string;
  center_mm: Position3D;
  max_diameter_mm: number;
  confidence: number;
  dome_mesh_url: string;
  selected: boolean;
  /** Qué criterios encontraron este sitio: «curvatura» (la superficie se
      abomba), «calibre» (es más gruesa que el resto de la vasculatura) y «cociente»
      (más gruesa que el vaso de al lado). Que coincidan varios es información;
      el ORDEN no está validado contra casos anotados. */
  channels: string[];
  /** Qué es la malla azul. «region»: lo que el canal de curvatura detectó.
      «locator»: una bola alrededor del punto — enseña DÓNDE mirar, no qué
      parte es la lesión, e incluye pared de vaso. Ninguno de los dos afecta a
      la morfometría, que se mide sobre el saco aislado desde el volumen a
      partir del plano de cuello marcado. «manual»: un punto que el profesional
      marcó y confirmó como la lesión sin que coincidiera con ningún candidato
      (F1-146); sin malla (`dome_mesh_url` vacío), se mide marcando cuello y
      ápice. */
  patch_kind: "region" | "locator" | "manual";
  /** Posición entre los aceptados (1 = el primero). En un descartado numera
      el orden en que se evaluó; 0 en un marcado a mano (sin puesto). */
  rank: number;
  /** null si el sitio pasó los vetos; si no, el motivo por el que se descartó.
      Los descartados se listan igualmente para que el cirujano pueda verlos
      y discrepar del detector. */
  veto: Veto | null;
  /** HU medio y máximo en 2 mm alrededor del sitio y qué tejido indican
      («hueso» ≥ 700 HU, que también es el calcio de una pared; «contraste»;
      «otro»: partes blandas o trombo). Solo TC; ausentes o null en 3DRA, en
      sesiones de antes de medirlo y en los marcados a mano. Describe, no filtra. */
  hu_mean?: number | null;
  hu_max?: number | null;
  tissue?: "hueso" | "contraste" | "otro" | null;
}

export interface Veto {
  reason: "borde" | "isla" | "bifurcacion" | "forma";
  label: string;
  detail: string;
}

/** Why the detector kept or rejected what it did. An empty result used to be
 *  indistinguishable from a failure; these counts say which gate did it. */
export interface DetectionDiagnostics {
  regions_analyzed: number;
  rejected_too_few_points: number;
  rejected_size: number;
  rejected_mean_curvature: number;
  rejected_positive_gauss: number;
  rejected_compactness: number;
  rejected_sphericity: number;
  merged: number;
  removed_components: number;
  min_radius_mm: number;
  max_radius_mm: number;
  n_rejected: number;
  rejected_by_reason: Record<string, number>;
}

export interface AneurysmDetectionResult {
  found: boolean;
  candidates: AneurysmCandidate[];
  /** Sitios descartados por un veto, con su motivo. */
  rejected: AneurysmCandidate[];
  /** true si el elegido cambió y la morfometría previa ya no le corresponde. */
  morphometry_invalidated: boolean;
  diagnostics: DetectionDiagnostics;
}

/* ── IA en la detección: segundo detector, en pruebas (solo investigación) ── */
export interface IaAvance {
  hecho: number;
  total: number;
  /** Segundos que quedan; null hasta tener con qué calcularlo. */
  quedan_s: number | null;
}

export interface IaCandidato {
  /** «ia-001», en orden de confianza. */
  id: string;
  center_mm: Position3D;
  /** Volumen de lo que marcó la IA; no es la medida del saco. */
  volumen_mm3: number;
  /** De 0 a 1. */
  confianza: number;
  /** La pared del vaso alrededor del centro, ya con `?v=…`; vacía si ahí no hay vaso. */
  mesh_url: string;
  en_vaso: boolean;
  /** El candidato geométrico aceptado a 5 mm como mucho, uno a uno («cand-001»). */
  coincide_con: string | null;
  distancia_mm: number | null;
}

export interface IaDeteccion {
  estado: "no_disponible" | "no_aplica" | "sin_calcular" | "en_curso" | "listo" | "error";
  /** Una frase para la pantalla: por qué está así o qué falta (también puede venir con «listo»). */
  motivo: string | null;
  /** Solo «en_curso»; null hasta que empieza el primer bloque. */
  avance: IaAvance | null;
  candidatos: IaCandidato[];
  calculado_el: string | null;
  segundos: number | null;
  modelo: string | null;
}

export type RiskLabel = "Alto" | "Moderado" | "Bajo";

/** El ± de cada medida por la resolución de la malla (backend
 *  services/margen_medida.py), el mismo de la nota del informe. Cota del error
 *  de discretización: no cuenta el umbral de la segmentación ni dónde se marcó
 *  el cuello. Un campo en null es una medida sin margen. */
export interface MargenMedida {
  /** ± de toda longitud: el lado mayor del vóxel de la malla. */
  lineal_mm: number;
  volumen_mm3: number | null;
  area_mm2: number | null;
  dnr: number | null;
  ar: number | null;
  bf: number | null;
}

export interface MorphometryResult {
  /** null sin vóxel conocido; falta en las sesiones medidas antes. */
  margen?: MargenMedida | null;
  volume_mm3: number;
  surface_area_mm2: number;
  eq_sphere_diam_mm: number;
  /** Mayor distancia entre dos puntos del saco (P17). */
  max_diameter_mm: number;
  /** Ancho máximo del domo: mayor diámetro hidráulico 4·A/P de los cortes
   *  paralelos al cuello (Dmax de CMHA); numerador del DNR y del BF (P17).
   *  Falta en las sesiones medidas antes. */
  dome_width_mm?: number;
  bbox_w_mm: number;
  bbox_h_mm: number;
  neck_mm: number;
  dome_height_mm: number;
  dnr: number;
  ar: number;
  bf: number;
  compactness: number;
  ui: number;
  ei: number;
  nsi: number;
  sr: number;
  /** Arteria portadora estimada en el cuello (la que usa el planificador de
   *  stent recto); null si no se pudo medir. F1-205: siembra el «Diámetro
   *  nominal» del stent en vez del 4 del catálogo. */
  parent_artery_mm?: number | null;
  rupture_risk_label: RiskLabel;
  reliable: boolean;
  /** El saco CERRADO aislado al marcar el cuello. Es la única malla que
      delimita el cuerpo del aneurisma: la del candidato en Detección solo
      señala dónde mirar. Vacío mientras no se marque el cuello.

      No se puede sacar automáticamente de los criterios de detección: el
      calibre se derrama por el tronco, el cociente no tiene corte natural, y
      la gaussiana no frena en un vaso porque un cilindro la tiene cero
      —comprobado con sacos sintéticos de 4, 6 y 8 mm, que devolvían los tres
      la misma región de 27,5 mm—. Lo que lo delimita es el cuello. */
  sac_mesh_url: string;
  /** Ø máximo del cuerpo del saco sin ramas finas pegadas; null sin saco aislado. */
  body_max_diameter_mm?: number | null;
  neck_source: "auto" | "manual" | "rim";
  /** Angle between the neck plane and the neck→dome axis (degrees). Only
   *  meaningful for neck_source "rim": near 0° the two-click method would have
   *  landed in the same place. */
  /** Candidato medido (`cand-00N`); solo lo trae GET /morphometry. */
  candidate_id?: string | null;
  /** Localización elegida en Morfometría (`clinical.site`); vuelve al reanudar.
   *  null si no se eligió o es «Desconocida». */
  site?: AneurysmLocation | null;
  neck_tilt_deg: number;
  /** False when the sac mesh was open or its volume implausible: volume,
   *  equivalent sphere, compactness, UI, EI and NSI were nulled. Independent
   *  of `neck_valid` — an open cap can still yield a good neck. */
  volume_valid: boolean;
  neck_valid: boolean;
  warning: string | null;
  centroid: Position3D | null;
  principal_axis: number[] | null;
  /** Centre of the neck — where a clip/stent goes. Do not re-derive it. */
  /** Origin of the neck plane ACTUALLY used, when one was placed by hand. */
  /** The points marked around the neck rim, echoed back so a resumed session
   *  can restore the marks instead of showing a plane with nothing behind it. */
  rim_points: Position3D[];
  /** El ápice que marcó el usuario; null en la medida automática. */
  dome_seed?: Position3D | null;
  plane_origin: Position3D | null;
  /** Its unit normal, pointing at the dome. The 3D ring used to be rebuilt from
   *  the PCA axis instead, so on an oblique neck it drew a plane that was not
   *  the one that measured the neck. */
  plane_normal: Position3D | null;
  neck_origin: Position3D | null;
  /** Dirección de la arteria madre en el plano del cuello (unitaria): las
   *  palas de un clip van paralelas a ella. Null si el vaso no tiene ahí un
   *  eje claro, y ausente en medidas anteriores. */
  parent_direction?: Position3D | null;
}

/** User-defined neck plane for semi-automatic closed-sac morphometry. */
export interface NeckPlaneRequest {
  origin: Position3D;
  normal: number[];          // [x, y, z] toward the dome
  dome_seed?: Position3D | null;
  /** Points around the neck rim. With three or more the plane is fitted to them
   *  and `origin`/`normal` are ignored — real necks are often oblique to the
   *  dome axis, and assuming perpendicularity overestimates the opening. */
  rim_points?: Position3D[];
  /** Candidato al que corresponde la medida; queda como el elegido. Hace falta
   *  con uno marcado a mano, que la morfometría automática no mide (F1-146). */
  candidate_id?: string | null;
}

/* ── perforators ───────────────────────────────────────────────────────── */
export interface PerforatorCandidate {
  id: string;
  position_mm: Position3D;
  radius_mm: number;
  distance_to_neck_mm: number;
  risk_level: 1 | 2 | 3;
  risk_label: string;
  risk_color: string;
}

export interface PerforatorsResult {
  /** Diámetro por debajo del cual este barrido no resuelve nada, fijado por el
      tamaño de vóxel. Viaja con el resultado para que una lista vacía no se lea
      como «no hay ninguna»: una perforante verdadera mide 0,1–0,5 mm y la
      angiografía no la resuelve. */
  calibre_floor_mm: number;
  scanned_mesh_points: number;
  candidates: PerforatorCandidate[];
  high_count: number;
  medium_count: number;
  low_count: number;
  search_radius_mm: number;
  /** Outer radius of each risk zone [high, medium, low] in mm. Reported so the
   *  legend states the bands actually used — it used to hard-code its own and
   *  had drifted (it said 3–6 mm for a computation that uses 3–5). */
  zone_radii_mm: number[];
  /** Radio de la zona del cuello con todo el detalle, si la malla la tiene (P6). */
  neck_detail_radius_mm?: number | null;
  /** La segmentación guardó su máscara: el cuello se puede rehacer fino. */
  neck_detail_available?: boolean;
}

/* ── treatment decision ────────────────────────────────────────────────── */
export const ANEURYSM_LOCATIONS = [
  "Desconocida / No especificada",
  "ACM — Arteria Cerebral Media",
  "ACA / ACoA — Arteria Comunicante Anterior",
  "ACI proximal (segm. cavernoso / clinoideo)",
  "ACI distal (PCOM / oftálmica)",
  "ACoP — Arteria Comunicante Posterior",
  "Punta basilar",
  "Tronco basilar",
  "AICA",
  "PICA / Vertebral",
  "Otra localización",
] as const;

/** F1-174: la entrada que juntaba punta, tronco y AICA. El menú ya no la
 *  ofrece, pero el servidor la sigue aceptando y devolviendo porque hay
 *  sesiones guardadas que la llevan (Case 3, de tronco). No se traduce a
 *  «punta» sin que nadie lo elija: se enseña como sin precisar. */
export const LEGACY_BASILAR = "Basilar (punta, tronco o AICA)" as const;
export const LEGACY_BASILAR_LABEL = "Basilar (sin precisar: elige punta, tronco o AICA)";

export type AneurysmLocation = (typeof ANEURYSM_LOCATIONS)[number] | typeof LEGACY_BASILAR;

/** PUT /api/morphometry/{sid}/site: la localización, elegida una vez (F1-165). */
export interface ClinicalSiteResult {
  site: AneurysmLocation;
  /** Borrado por describir otra localización: solo puede ser «Decisión». */
  cleared: string[];
  /** Puntuaciones guardadas recalculadas con sus mismas entradas («PHASES», «ELAPSS», «UIATS»). */
  recalculated: string[];
  /** Sin categoría en la nueva localización: salen del informe hasta elegir una. */
  pending: string[];
}

export interface DecisionFactor {
  name: string;
  detail: string;
  direction: "clip" | "endo" | "neutral";
  /** De dónde sale el umbral. El peso ya no viaja: el motor lo suma por dentro
      y no lo publica. */
  source: string;
  /** False para lo que se enseña y no influye: los índices de forma, que vienen
      de literatura de riesgo de rotura y describen la vía endovascular en vez de
      elegir modalidad. Borrarlos los escondería; enseñarlos los deja discutibles. */
  votes: boolean;
}

/** Las perforantes que la anatomía hace esperar en una localización.

    NO es una medida de este paciente: una perforante mide 0,1–0,5 mm y el vóxel
    de una angio-TC ronda 0,5–1,0 mm, así que no llega a la malla. Esto es lo que
    un cirujano usa en su lugar — saber dónde nacen. */
export interface PerforatorTerritory {
  arteries: string;
  supplies: string;
  consequence: string;
  surgical_note: string;
  sources: string[];
  /** Aviso antes de la tarjeta: hoy solo con la localización basilar antigua. */
  notice?: string;
}

/** Cómo sería la vía endovascular para esta geometría. No es una segunda
    recomendación: describe una de las dos opciones. */
export interface EndovascularProfile {
  technique: "simple" | "assisted" | "diverter" | "unknown";
  technique_label: string;
  rationale: string;
  durability: string;
  cautions: string[];
  sources: string[];
}

/** Una de las dos vías valoradas por el Japan Stroke Data Bank: qué la penaliza
    en ESTE paciente, de cara al riesgo de mal resultado al alta (mRS > 2).

    Sin puntos. El modelo puntúa por dentro —así está construido— pero sus
    autores no publican bandas ni un AUC, así que un «4 frente a 2» en pantalla
    se lee como el doble de riesgo, que es justo lo que el modelo no dice. Lo
    que sostiene es la comparación, y esa viaja en `verdict`. */
export interface JsdbArm {
  arm: "clip" | "coil";
  label: string;
  items: { label: string; detail: string }[];
  missing: string[];
}

/** Japan Stroke Data Bank — el único modelo ajustado del paso.

    No vota: sus variables (edad, WFNS, Fisher) ya estaban en el motor copiadas
    a mano, así que sumarlo sería contarlas dos veces. Y es lo único que puede
    decir «las dos vías van mal»: el saldo del motor es una resta, y un 0 ahí
    significa empate, nunca eso.

    Null en un aneurisma no roto: su cohorte entera es hemorragia. */
export interface Jsdb {
  clip: JsdbArm;
  coil: JsdbArm;
  favours: "clip" | "coil" | "tie";
  verdict: string;
  both_poor: boolean;
  known_pct: number;
  missing: string[];
  source: string;
}

export interface TreatmentDecisionRequest {
  session_id: string;
  location: AneurysmLocation;
  is_ruptured: boolean;
  patient_age: number | null;
  has_comorbidities: boolean;
  /** Sólo existen si el aneurisma está roto: gradúan la hemorragia, no el
      aneurisma. Nunca obligatorios. */
  wfns_grade: number | null;
  fisher_grade: number | null;
  /** Número de ictus previos. La única variable del JSDB que esta aplicación no
      recogía en ninguna parte, y es asimétrica: al coiling le penaliza desde el
      primero, al clipaje desde el segundo. No es lo mismo que el `earlier_sah`
      del PHASES, que es más estrecho (HSA previa por OTRO aneurisma). */
  prior_stroke: number | null;
}

export interface TreatmentDecisionResult {
  /* Sin puntuaciones. El motor suma pesos por dentro —de ahí sale la
     recomendación— pero el sumatorio no sale del backend: un «CLIP 72 %» se lee
     como una probabilidad o como la proporción de pacientes a los que les fue
     mejor, y es el cociente de dos sumas con pesos elegidos a mano. Lo que el
     motor sostiene es la recomendación y los factores que la empujan. */
  /** Razonamiento que no es un factor puntuado: por qué un aneurisma pequeño es
      —o no— un caso de vigilancia, y qué dice el PHASES al respecto. */
  notes: string[];
  /** Qué parte del caso se ha podido evaluar. La confianza está limitada por
      esto: el acuerdo entre los factores vistos no cubre a los que faltan. */
  coverage_pct: number;
  missing_inputs: string[];
  /** Se calcula también cuando gana el clipaje: una sesión multidisciplinar
      compara las dos opciones, no sólo la ganadora. */
  endovascular: EndovascularProfile | null;
  /** Null sin localización: inventar un territorio por defecto sería relleno. */
  perforators: PerforatorTerritory | null;
  /** Null si no está roto: el modelo se derivó sólo sobre hemorragias, así que
      sobre un incidental no dice nada — y eso no es un hueco. */
  jsdb: Jsdb | null;
  /** La vía recomendada con palabras, sin cifras. */
  etiqueta: string;
  /** Los motivos, sin cifras de riesgo: una sola regla en el servidor, también para el informe corto. */
  motivos: string[];
  recommendation: string;
  recommendation_key: "clip" | "endo" | "mdt" | "surveillance";
  confidence: "Alta" | "Moderada" | "Baja";
  /** F1-177: por qué la confianza es baja; «» si no lo es. */
  confidence_reason: string;
  factors: DecisionFactor[];
  clip_factors: string[];
  endo_factors: string[];
  /** F1-176: lo que decidió el equipo, aparte de lo que recomienda el motor.
      No se borra al re-evaluar ni al cambiar la localización. */
  team?: TeamDecision | null;
}

/** La decisión del equipo (PUT/GET /api/treatment-decision/{sid}/team). */
export type TeamDecisionKey = "clipaje" | "endovascular" | "vigilar" | "otra";

export interface TeamDecision {
  /** null: no se ha registrado. */
  team_decision: TeamDecisionKey | null;
  /** Quién decide; no se rellena con el usuario conectado. */
  decided_by: string;
  /** Qué, cuando la decisión es «otra». */
  other_text: string;
}

/* ── devices: clips ────────────────────────────────────────────────────── */
export interface ClipLibraryItem {
  id: string;
  name: string;
  manufacturer: string;
  length_mm: number;
  /** Alto de la hoja a lo largo de la normal del clip (mm), de la ficha. */
  blade_height_mm?: number;
  /** Cuánto baja el canto inferior de la hoja desde el centro de la mordaza (mm), de la geometría real. */
  blade_drop_mm?: number;
  angle_deg: number;
  is_fenestrated: boolean;
  closing_force_g: number;
  compatible_applier: string;
}

export interface ClipPlacement {
  clip_id: string;
  position: Position3D;
  normal: number[];
  rotation_deg: number;
}

export interface ClipRecommendation {
  clip_id: string;
  clip_name: string;
  score: number;
  reason: string;
  suggested_placement: ClipPlacement | null;
}

/* ── Criteria-based clip selection ──────────────────────────────────────── */

export type ClipVerdict = "ok" | "warn" | "fail";

export interface ClipCriterion {
  key: string;
  label: string;
  verdict: ClipVerdict;
  detail: string;
}

/** Result of posing the clip on the patient's measured neck plane. */
export interface ClipFitCheck {
  collision: boolean;
  n_contacts: number;
  span_mm: number;
  neck_coverage_pct: number;
  /** Approach angles, of those tried, that clear neighbouring vessels. */
  clean_rolls: number;
  n_rolls: number;
  note: string;
}

export interface ClipCandidateOut {
  clip_id: string;
  clip_name: string;
  manufacturer: string;
  shape: string;
  blade_length_mm: number;
  /** Alto de la hoja a lo largo de la normal del clip (mm). */
  blade_height_mm?: number;
  /** Canto inferior de la hoja bajo el centro de la mordaza (mm), de la geometría real. */
  blade_drop_mm?: number;
  closing_force_g: number;
  score: number;
  verdict: ClipVerdict;
  headline: string;
  coverage_ratio: number;
  safety_margin_mm: number;
  /** 'made_to_order' is a real design manufactured for the case — it competes
   *  like stock, but is not on a shelf today. */
  availability: "stock" | "made_to_order" | "template";
  /** True bend angle; `shape` is only a coarse class. */
  bend_angle_deg: number;
  closing_force_min_g: number;
  closing_force_max_g: number;
  /** True when the force is a design band, not a characterised figure. */
  force_provisional: boolean;
  criteria: ClipCriterion[];
  /** Only present for the candidates checked against the mesh. */
  fit: ClipFitCheck | null;
}

export interface ManufactureSpecOut {
  blade_length_mm: number;
  blade_width_mm: number;
  blade_height_mm: number;
  spring_length_mm: number;
  shape: string;
  angle_deg: number;
  closing_force_g: number;
  /** La banda de diseño de la familia alrededor de `closing_force_g` (el
   *  objetivo). Vacía si la fuerza no es una banda. */
  force_band_g?: number[];
  /** «Fuerza objetivo 120 g dentro de la banda de diseño 120–200 g (sin
   *  caracterizar; se mide en la pieza)», la misma frase que el dossier. */
  force_statement?: string;
  fenestration_mm: number;
  neck_mm: number;
  label: string;
  reasons: string[];
  confidence_notes: string[];
  /** Watertight STL from the NAVARRO™ design. Null when the family has no such
   *  shape yet — a catalogue clip is bought, not made. */
  stl_url: string | null;
  part_no: string;
  /** 'navarro' = made from the family; 'commercial' = buy this catalogue clip
   *  instead; 'unavailable' = neither route serves this neck. */
  source: "navarro" | "commercial" | "unavailable";
  piece_label: string;
  commercial_name: string;
  fallback_reason: string;
  dossier_internal_url: string | null;
  /** For a third-party workshop. Carries no patient data by construction. */
  dossier_workshop_url: string | null;
}

/** Cómo queda el aneurisma con el clip puesto.

    Es la mitad contestable de «simular la deformación»: deformar la pared pide
    su grosor, sus propiedades y la presión intraluminal, y ninguna se mide en
    la imagen. Lo que sí se puede medir es cuánto aneurisma queda. */
export interface OcclusionOut {
  outcome: "completa" | "resto_de_cuello" | "residual" | "sin_saco";
  sac_volume_mm3: number;
  /** Lo que el clip deja fuera de la circulación. */
  excluded_mm3: number;
  /** El muñón que sigue comunicado con la arteria: lo que de verdad importa. */
  remnant_mm3: number;
  remnant_fraction_pct: number;
  remnant_width_mm: number;
  summary: string;
  cautions: string[];
  remnant_mesh_url: string | null;
  clip_name: string;
  /** Hay línea central al alcance del clip con la que medir la arteria madre. */
  parent_measured?: boolean;
  parent_sections?: ParentLumenSection[];
  /** La sección de la arteria madre que más luz pierde. */
  parent_worst?: ParentLumenSection | null;
  /** Orígenes de rama visibles al alcance del clip, peor primero. */
  branch_lumen?: BranchLumenOut[];
  /** Apertura supuesta de la mordaza al aplicarla: el cuello + 0,5 mm por lado. */
  jaw_aperture_mm?: number;
  /** mm que habría que subir el clip hacia el domo para liberar la madre; 0 si ya está libre, null si no se libera en 5 mm. */
  parent_raise_mm?: number | null;
  lumen_summary?: string;
}

/** Una sección de la arteria madre sobre la línea central, con el clip cerrado. */
export interface ParentLumenSection {
  arc_mm: number;
  area_mm2: number;
  /** Área que queda fuera de la mordaza. */
  free_mm2: number;
  free_pct: number;
}

/** Un origen de rama visible al alcance del clip. */
export interface BranchLumenOut {
  index: number;
  position_mm: Position3D;
  calibre_mm: number;
  distance_mm: number;
  /** % de una esfera del calibre de la rama que queda fuera de la mordaza. */
  free_pct: number;
}

/** Veredicto del campo del clip: cuánto cuello cubre, qué presión estima y si cae
 *  dentro de la ventana de fuerza. Es una estimación geométrica, no una medida. */
export type ClipForceVerdict = "sin_contacto" | "sin_fuerza" | "insuficiente" | "optima" | "aceptable" | "exceso";
/** Un clip juzgado con su propia fuerza frente a la ventana del cuello. */
export interface ClipFieldClip { name: string; force_g: number; verdict: ClipForceVerdict }
export interface ClipFieldSummary {
  /** Porcentajes sobre el disco del cuello; sin sentido si `neck_evaluated` es false. */
  covered_pct: number; residual_pct: number; unreached_pct: number;
  contact_area_mm2: number;
  /** Fuerza del peor clip (el que da `pressure_verdict`). */
  force_g: number; force_is_band_min: boolean; force_provisional: boolean;
  /** La cifra de fuerza de la pieza (el objetivo) y su banda: la misma que
   *  Fabricación y el pedido. Opcionales: un backend anterior no las manda. */
  force_target_g?: number; force_band_g?: number[]; force_statement?: string;
  /** g/mm²: solo para la capa del .vtp y por compatibilidad. Presión y ventana se
   *  dividen por la misma área, así que no se enseña: se enseña la fuerza en gramos. */
  pressure_g_mm2: number; window_g_mm2: [number, number, number, number];
  pressure_verdict: ClipForceVerdict;
  /** Ventana de fuerza del cuello en gramos: aceptable mín, óptima mín, óptima máx, aceptable máx. */
  force_window_g: [number, number, number, number];
  /** False si ningún vértice del cuello cae en la banda (clip lejos a lo largo del eje). */
  neck_evaluated: boolean;
  /** Cada clip con su fuerza y su veredicto; `pressure_verdict` es el peor. */
  clips: ClipFieldClip[];
  verdict: "ok" | "warn" | "fail";
  criteria: ClipCriterion[]; clip_name: string; note: string;
}
export interface ClipFieldResult { field_mesh_url: string; scalars: Record<string, string>; summary: ClipFieldSummary }

export interface ClipCaseOut {
  neck_mm: number;
  /** Mordaza mínima que cierra este cuello: NO es el diámetro, sino lo que
   *  mide el cuello una vez aplastado entre las hojas. */
  required_jaw_mm: number;
  /** perimeter (contorno medido) · factor (regla ×1,5) · floor · none */
  required_jaw_source: string;
  required_jaw_detail: string;
  /** Ángulo del corredor establecido contra el eje cuello→domo. Null sin
      trayectoria marcada. */
  approach_angle_deg: number | null;
  /** La acodadura que ese corredor pide: 90° menos el ángulo anterior. Las
      hojas quedan cruzadas sobre el cuello y el mango sale por el corredor; el
      ángulo entre esas dos direcciones ES la acodadura. Geometría, no tabla. */
  approach_bend_deg: number | null;
  dome_height_mm: number;
  max_diameter_mm: number;
  ar: number;
  dnr: number;
  parent_artery_mm: number;
  neck_source: string;
  neck_tilt_deg: number;
  region: string;
  laterality: string;
  aneurysm_type: string;
}

/** A made-to-order clip sized exactly to this case. */
export interface CustomJawOut {
  /** El id con el que se coloca. Vacío hasta que la pieza se genera. */
  clip_id: string;
  series: string;
  shape: NavarroShape;
  angle_deg: number;
  window_mm: number;
  resizable: boolean;
  jaw_mm: number;
  nearest_drawn_mm: number;
  label: string;
  reason: string;
  mesh_url: string | null;
  stl_url: string | null;
}

/** The pieces a viewer needs to play a clip being applied. */
export interface ClipAnimationResult {
  body_url: string;
  blade_a_url: string;
  blade_b_url: string;
  hinge: Position3D;
  hinge_axis: number[];
  swing_deg: number;
  /** True while the opening is inferred from commercial clips rather than
   *  specified by the manufacturer — a closed STL records no mechanism. */
  mechanics_assumed: boolean;
  approach_entry: Position3D;
  approach_target: Position3D;
  approach_is_default: boolean;
  position: Position3D;
  normal: number[];
  rotation_deg: number;
  clip_name: string;
  /** El saco estrechándose entre las hojas, del 25 % al 100 % del cierre.
   *  ILUSTRACIÓN GEOMÉTRICA: no hay pared que ceda, no se conserva el volumen y
   *  no interviene ninguna propiedad del clip ni de su material. Lo único
   *  cierto del dibujo es dónde aplasta y en qué dirección. */
  sac_frames: string[];
  sac_frames_note: string;
  /** Por dónde pasa el clip, en orden; vacío en un servidor anterior (camino de antes). */
  path?: Position3D[];
  path_length_mm?: number;
  /** Si el recorrido se probó contra los vasos con la mordaza abierta. */
  path_checked?: boolean;
  /** Tramos (mm desde el inicio) en los que el clip entra en un vaso fuera del cuello. */
  path_hits?: ClipPathHit[];
  /** Por qué no se comprobó. */
  path_note?: string;
}

/** Un tramo del recorrido del ensayo en el que el clip entra en un vaso. */
export interface ClipPathHit {
  from_mm: number;
  to_mm: number;
}

/** Pedir el giro que deja el mango del clip mirando a la entrada del corredor. */
export interface ClipAlignRequest {
  session_id: string;
  /** El clip tal como se manda al plan; `rotation_deg` en [−180, 180] o es un 422. */
  placement: ClipPlacement;
  trajectory_entry: Position3D;
}

/** El giro pedido y lo que el giro no puede cerrar. Solo cambia el giro
 *  alrededor de la normal; no dice si el aplicador cabe por el corredor. */
export interface ClipAlignResult {
  /** False cuando ningún giro orienta el mango hacia la entrada: `reason` dice por qué. */
  applicable: boolean;
  /** El giro que pone el mango hacia la entrada; si no aplica, el que se mandó. */
  rotation_deg: number;
  /** Ángulo que queda entre el mango ya girado y la entrada. Null si no aplica. */
  residual_deg: number | null;
  reason: string;
  /** El giro que pone el mango justo hacia la entrada, choque o no. */
  ideal_rotation_deg?: number | null;
  /** Si se comprobó que el giro no mete el clip en un vaso fuera del cuello. */
  collision_checked?: boolean;
  /** El ideal chocaba y `rotation_deg` es el giro libre más cercano a él. */
  avoided_collision?: boolean;
}

export type ClipOutcome = "stock" | "marginal" | "manufacture" | "unmeasured";

/** Varias mordazas que juntas cierran un cuello que ninguna cierra sola.

    Es técnica descrita —tándem apilado, «picket fence» con las hojas solapadas
    y escalonadas a lo largo del cuello—, no un apaño. Lo que aporta el software
    es la geometría: cuántas mordazas cubren la línea de cierre y con qué
    solape. Qué técnica corresponde lo decide el cirujano, y eso va en
    `cautions`. */
export interface MultiClipConstructOut {
  n_clips: number;
  jaws_mm: number[];
  /** La línea de cierre a cubrir: el cuello APLASTADO, no su diámetro. */
  required_mm: number;
  /** n·mordaza − (n−1)·solape. Sumar las hojas a pelo dejaría un hueco. */
  covered_mm: number;
  /** SUPUESTO del software: las series describen el solape sin dar distancia. */
  overlap_mm: number;
  shape: string;
  label: string;
  cautions: string[];
}

export interface ClipSelectionResult {
  outcome: ClipOutcome;
  summary: string;
  case: ClipCaseOut;
  recommended: ClipCandidateOut[];
  rejected: ClipCandidateOut[];
  manufacture: ManufactureSpecOut | null;
  custom_jaw: CustomJawOut | null;
  /** Acompaña a `manufacture`, no la sustituye: son las dos salidas de un
      cuello que el inventario no cubre. */
  multiclip: MultiClipConstructOut | null;
  caveats: string[];
  /** Clips de INVENTARIO en el catálogo juzgado. Con 0 todo es bajo pedido: el
   *  veredicto es «Pieza a medida» y nada se llama «del inventario». */
  stock_count?: number;
}

/* ── Global clip library ────────────────────────────────────────────────── */

export interface LibraryClip {
  id: string;
  name: string;
  kind: "stock" | "template";
  manufacturer: string;
  shape: string;
  closing_force_g: number;
  fenestration_mm: number;
  notes: string;
  blade_length_mm: number;
  /** Two blades plus the jaw gap — NOT one blade's width. */
  envelope_width_mm: number;
  envelope_height_mm: number;
  volume_mm3: number;
  source_filename: string;
  created_at: number;
  mesh_url: string;
}

export interface ClipShapeSuggestion {
  shape: string;
  why: string;
  blade_length_mm: number;
  envelope_width_mm: number;
  envelope_height_mm: number;
  volume_mm3: number;
}

export interface CustomClipInfo {
  clip_id: string;
  name: string;
}

export interface ClipPlanRequest {
  session_id: string;
  placements: ClipPlacement[];
  trajectory_entry?: Position3D | null;
  trajectory_target?: Position3D | null;
}

/** Un origen de rama visible al alcance del clip colocado. */
export interface BranchUnderClip {
  index: number;
  position_mm: Position3D;
  calibre_mm: number;
  distance_to_clip_mm: number;
}

export interface ClipPlanResult {
  clips_mesh_url: string;
  trajectory_mesh_url: string | null;
  neck_coverage_pct: number;
  /** Choque con anatomía FUERA del cuello. Tocar el cuello es a lo que va el clip. */
  collision_detected: boolean;
  /** Si se pudo recortar el cuello antes de comprobar. Sin él la cifra no juzga nada. */
  neck_region_excluded: boolean;
  /** Ramas visibles que el clip colocado alcanza, la más próxima primero. Se
      miden contra la geometría del clip y no contra el centro del cuello, porque
      la longitud de la mordaza es lo que decide hasta dónde llega el cierre. */
  branches_under_clip: BranchUnderClip[];
  warning: string | null;
}

/* ── devices: coils ────────────────────────────────────────────────────── */
export interface CoilLibraryItem {
  id: string;
  name: string;
  manufacturer: string;
  diameter_mm: number;
  length_cm: number;
  coil_type: string;
  is_detachable: boolean;
}

export interface CoilPlacement {
  coil_id: string;
  position: Position3D;
  packing_density: number;
}

export interface CoilConstructStep {
  coil_id: string;
  name: string;
  manufacturer: string;
  diameter_mm: number;
  length_cm: number;
  /** framing | filling | finishing */
  role: string;
  count: number;
  rationale: string;
}

/** El catálogo acotado por el domo medido. El desplegable ofrecía los 40
 *  modelos sin filtrar, así que cabía un enmarcado de 12 mm en un saco de 3. */
export interface CoilConstructResult {
  steps: CoilConstructStep[];
  dome_mm: number;
  volume_mm3: number;
  /** Cuenta de volúmenes de hilo, no una predicción de cómo se acomodarán. */
  projected_packing: number;
  feasible: boolean;
  note: string;
  /** F1-203: el cuello medido, primer dato del montaje. 0 = sin medir. */
  neck_mm: number;
  /** Cuello ≥ 4 mm o domo/cuello < 2 (la regla del perfil endovascular);
   *  entonces `note` empieza con «cuello ancho: probable adyuvante». */
  wide_neck: boolean;
}

/** Una fila del montaje editado: modelo del catálogo y cuántos. */
export interface CoilPreviewRow {
  coil_id: string;
  count: number;
}

/** Empaquetamiento proyectado del montaje EDITADO, antes de colocarlo
 *  (decisión nº 24). Misma cuenta que POST /coils/plan; no guarda nada. */
export interface CoilPreviewResult {
  projected_packing: number;
  n_coils: number;
  packing_min: number;
  meets_minimum: boolean;
  durability: string;
  warning?: string | null;
}

export interface CoilPlanResult {
  coils_mesh_url: string;
  /** Medido: volumen de hilo del catálogo / volumen del saco. */
  total_packing_density: number;
  packing_min: number;
  meets_minimum: boolean;
  /** Lo que el empaquetamiento medido permite afirmar. No es un pronóstico de
   *  oclusión: `estimated_occlusion_pct` se retiró porque salía de una
   *  exponencial ajustada a ojo, sin fuente. */
  durability: string;
  sources: string[];
  warning: string | null;
}

/* ── devices: stents ───────────────────────────────────────────────────── */
export interface StentLibraryItem {
  id: string;
  name: string;
  manufacturer: string;
  min_diameter_mm: number;
  max_diameter_mm: number;
  available_lengths_mm: number[];
  type: string;
}

export interface StentParams {
  stent_id: string;
  diameter_mm: number;
  length_mm: number;
  position: Position3D;
  rotation_deg: number;
}

export interface StentPlanResult {
  stent_mesh_url: string;
  /** Cuánto del cuello + anclaje cruza el dispositivo (100 % = lo cruza).
   *  NO es cobertura metálica sobre el ostium: eso depende del diámetro de la
   *  arteria portadora, que este planificador no mide. */
  coverage_pct: number;
  neck_diameter_covered_mm: number;
  required_length_mm: number;
  deployed: boolean;
  /** unknown | undersized | nominal | oversized, siempre contra la arteria
   *  portadora — nunca contra el cuello. */
  sizing: string;
  parent_artery_mm: number;
  /** El dispositivo sigue la curvatura real del vaso en vez de ser un tubo recto. */
  follows_centerline: boolean;
  notes: string[];
  sources: string[];
  warning: string | null;
}

/* ── report / export ───────────────────────────────────────────────────── */
export interface ReportRequest {
  session_id: string;
  patient_name?: string;
  patient_dob?: string;
  patient_sex?: string;
  hospital_id?: string;
  surgeon_name?: string;
  institution?: string;
  report_date?: string;
  clinical_notes?: string;
  include_3d_screenshot?: boolean;
  screenshot_png_b64?: string | null;
  /** Capturas guardadas que entran en el PDF, EN EL ORDEN en que se quieren
   *  ver. Vacío = ninguna: las elige el profesional, una a una. */
  capture_ids?: number[];
}

/** POST /api/report/short: el informe de una página de la vía rápida. */
/** Lo que cierra el borrado de una guardada. */
export interface SavedSessionDeleted {
  /** Ids de las sesiones abiertas que se cerraron con ella (urgencia propia sin paciente). */
  vivas_cerradas: string[];
}

export interface ShortReportRequest {
  session_id: string;
  /** La hora de apertura como la ve la persona («30/11 23:48»), formateada por el navegador. */
  hora_abierta?: string | null;
  /** La hora de generar el informe, formateada igual. */
  hora_generada?: string | null;
  /** Captura PNG del visor en base64 (sin el prefijo data:), como la del informe completo. */
  screenshot_png_b64?: string | null;
}

/** POST /api/report/patient-sheet: la hoja de una página para el paciente. */
export interface PatientSheetRequest {
  session_id: string;
  /** El día que lleva la hoja (AAAA-MM-DD), el del navegador. */
  fecha?: string | null;
  /** Captura PNG del visor en base64 (sin el prefijo data:), como la del informe corto. */
  screenshot_png_b64?: string | null;
}

export interface ReportResult {
  pdf_url: string | null;
  dicom_sr_url: string | null;
  stl_url: string | null;
  generated_at: string;
  page_count: number | null;
}

export interface ExportRequest {
  session_id: string;
  include_vessel_tree?: boolean;
  include_aneurysm_dome?: boolean;
  include_skull?: boolean;
  scale_factor?: number;
}

/* ── sessions ──────────────────────────────────────────────────────────── */
export interface SessionSaveRequest {
  session_id: string;
  label?: string;
  patient_id?: number | null;
  study_id?: number | null;
  imaging_study_id?: number | null;
  current_step?: number;
  /** Tras «Reanudar», guardar sobre la sesión de la que salió en vez de
   *  añadir otra fila a «Sesiones guardadas» (por defecto, sí). */
  overwrite_origin?: boolean;
  /** Marca la sesión como urgencia; solo se pone, nunca se quita. */
  urgencia?: boolean;
  /** Cuándo se abrió la urgencia (ISO). El primer guardado la apunta y no se pisa. */
  urgencia_abierta_en?: string | null;
}

export interface SessionSaveResult {
  file_path: string;
  download_url: string;
  saved_at: string;
}

export interface SessionRestoreResult {
  session_id: string;      // NEW live session id to use from now on
  current_step: number;
  label: string;
  has_segmentation: boolean;
  has_detection: boolean;
  has_morphometry: boolean;
  has_plan: boolean;
  restored_at: string;
  mesh_url: string;
  n_vertices: number;
  n_faces: number;
  modality: string;
  patient_id: number | null;
  study_id: number | null;          // clinical case
  study_label: string;
  imaging_study_id: number | null;  // acquisition being analysed
  series: SeriesInfo | null;        // so step 1 shows the restored series
  /** Submuestreo de la malla restaurada; 0 en sesiones guardadas antes de guardarlo. */
  downsample_factor?: number;
  method?: string;                  // "tubular" | "threshold" | "" (desconocido)
  fallback_note?: string;           // por qué se bajó a media resolución
  /** Umbral inferior con que se hizo la malla (HU); null en sesiones de antes (UNI-88). */
  threshold_lower?: number | null;
  centerline_mesh_url: string;      // "" when the session had no centreline
  centerline_arc_mm: number;
  /** La sesión guardada es una urgencia (vía rápida). */
  urgencia?: boolean;
  /** Cuándo se guardó por primera vez (una urgencia: cuándo se abrió). Sin zona, en UTC. */
  created_at?: string | null;
  /** Cuándo se abrió la urgencia; en una anterior a guardarla, `created_at`. Sin zona, en UTC. */
  abierta_en?: string | null;
  /** La referencia del informe corto (`urgencia.ref`, no cambia al reabrir); sin ella, el id de la fila. */
  ref?: string;
  /** La localización elegida, también «Desconocida / No especificada»; null si no hay. */
  site?: string | null;
  /* Lo hecho después de detectar (familia S); null = no se hizo. */
  treatment?: TreatmentDecisionResult | null;
  treatment_inputs?: TreatmentDecisionRequest | null;
  trajectory?: TrajectoryResult | null;
  port?: PortState | null;
  placed_clips?: PlacedClipsState | null;
  /** Ventana y nivel de los cortes; null = la del DICOM. */
  window?: { wc: number; ww: number } | null;
  /** `*_current`: el documento se generó con el plan que la sesión tiene. */
  report_urls?: {
    pdf_url?: string | null; dicom_sr_url?: string | null;
    pdf_current?: boolean; sr_current?: boolean;
  } | null;
  lesion_confirmed?: boolean;
}

/* ── longitudinal ──────────────────────────────────────────────────────── */
export interface LongitudinalEntry {
  session_date: string;
  session_label: string;
  max_diameter_mm: number;
  neck_mm: number;
  volume_mm3: number;
  ar: number;
  dnr: number;
  rupture_risk_label: string;
}

export interface LongitudinalDelta {
  metric: string;
  label: string;
  value_current: number;
  value_previous: number;
  delta: number;
  delta_pct: number;
  trend: string;
  is_concerning: boolean;
}

export interface LongitudinalResult {
  patient_id: number | null;
  entries: LongitudinalEntry[];
  deltas: LongitudinalDelta[];
  growth_alert: boolean;
  growth_alert_message: string | null;
}

/* ── study gallery ─────────────────────────────────────────────────────── */
export interface StudyCard {
  id: number;            // ImagingStudy id
  case_id: number;       // clinical case it belongs to
  patient_id: number;
  /** Cuenta que creó al paciente: la única (con el administrador) que puede borrar el estudio. */
  owner_id?: number | null;
  patient_name: string;
  hospital_id: string;
  description: string;
  modality: string;
  acquired_at: string;
  dx_principal: string;
  created_at: string;
  archived: boolean;
  has_thumbnail: boolean;
  n_files: number;
  n_slices: number;
  size_mb: number;
  session_count: number;
  last_step: number | null;
  max_diameter_mm: number | null;
  rupture_risk_label: string | null;
  /** Most recent session that can actually be restored, or null. */
  resumable_session_id: string | null;
}

export interface OpenStudyResult {
  session_id: string;
  study_id: number;
  n_files: number;
}

/* ── Pedidos de clip ──────────────────────────────────────────────────────── */

/** Un taller registrado, para reutilizar en pedidos sucesivos. */
export interface Workshop {
  id: string;
  name: string;
  contact_name: string;
  email: string;
  phone: string;
  address: string;
  tax_id: string;
  notes: string;
  created_at: number;
  last_used_at: number;
  order_count: number;
}

export type WorkshopIn = Omit<
  Workshop, "id" | "created_at" | "last_used_at" | "order_count"
>;

/** Con qué arranca el formulario: todo lo que el sistema ya sabe del caso. */
export interface ClipOrderPrefill {
  session_id: string;
  can_order: boolean;
  reason: string;
  advised_series: string;
  advised_angle_deg: number;
  advised_jaw_mm: number;
  advised_label: string;
  advised_shape: string;
  advised_navarro_shape: NavarroShape;
  advised_window_mm: number;
  /** La pieza es la colocada en Dispositivos, no la propuesta del selector.
   *  Opcional: un backend anterior no lo manda. */
  placed_in_plan?: boolean;
  jaw_is_free: boolean;
  stock_window_mm: number[];
  drawn_angles_deg: number[];
  is_drawn_size: boolean;
  outside_drawn_range: boolean;
  commercial_name: string;
  neck_mm: number;
  neck_source: string;
  dome_height_mm: number;
  max_diameter_mm: number;
  parent_artery_mm: number;
  region: string;
  caveats: string[];
  suggested_extra_sizes_mm: number[];
  suggest_extra_sizes: boolean;
  extra_sizes_reason: string;
  stock_sizes_mm: number[];
  force_band_g: number[];
  /** La fuerza objetivo de la pieza (la del clip colocado, si lo hay). */
  force_target_g?: number;
  force_statement?: string;
  max_tip_opening_mm: number;
  material: string;
  tolerance_jaw_mm: number;
  tolerance_other_mm: number;
  requester_name: string;
  can_sign: boolean;
  institution: string;
  patient: string;
  case_label: string;
  workshops: Workshop[];
}

/** Las cuatro series dibujadas de la familia. */
export type NavarroShape = "straight" | "curved" | "angled" | "fenestrated";

export type OrderStatus =
  | "borrador" | "firmado" | "enviado" | "en_fabricacion"
  | "recibida" | "verificada" | "rechazada";

/** Lo que el usuario rellena. Todo lo demás lo pone el sistema. */
export interface ClipOrderIn {
  case_id?: number | null;
  series: string;
  shape: NavarroShape;
  angle_deg: number;
  jaw_mm: number;
  window_mm: number;
  quantity: number;
  extra_sizes_mm: number[];
  override_reason: string;
  intended_use: "implante" | "prototipo" | "inventario";
  needed_by: string;
  urgency: "programada" | "preferente";
  steriliser: "hospital" | "taller";
  marking: "cuerpo" | "ninguno";
  notes: string;
  authorization_ref: string;
  workshop_id: string;
  new_workshop?: WorkshopIn | null;
  surgeon: string;
  sign: boolean;
  accepts_measurements: boolean;
  accepts_force_is_target: boolean;
  accepts_not_approved_device: boolean;
}

/** Lo que la pieza midió al llegar. La fuerza no es un hecho hasta aquí. */
export interface ClipOrderReception {
  received_at?: number;
  by?: string;
  notes?: string;
  measured_jaw_mm?: number;
  measured_force_g?: number;
  jaw_within_tolerance?: boolean;
  force_within_band?: boolean;
  expected_jaw_mm?: number;
  expected_force_band_g?: number[];
  verified_at?: number;
  verified_by?: string;
  deviation_accepted?: string;
  rejected_at?: number;
  rejection_reason?: string;
}

export interface ClipOrder {
  part_no: string;
  status: OrderStatus;
  status_label: string;
  created_at: number;
  updated_at: number;
  session_id: string;
  case_id: number | null;
  patient: string;
  patient_id: number | null;
  case_label: string;
  requested_by: string;
  requested_by_name: string;
  surgeon: string;
  signed_at: number;
  institution: string;
  series: string;
  shape: NavarroShape;
  angle_deg: number;
  jaw_mm: number;
  window_mm: number;
  is_drawn_size: boolean;
  quantity: number;
  extra_sizes_mm: number[];
  total_pieces: number;
  intended_use: string;
  needed_by: string;
  urgency: string;
  steriliser: string;
  marking: string;
  notes: string;
  authorization_ref: string;
  workshop_id: string;
  workshop_name: string;
  advised_label: string;
  override_reason: string;
  spec_snapshot: Record<string, unknown>;
  reception: ClipOrderReception;
  next_states: OrderStatus[];
  files: Record<string, string>;
}

/** Cuántos pedidos hay en cada estado, para la cabecera del registro. */
export interface ClipOrderSummary {
  counts: Record<string, number>;
  labels: Record<string, string>;
}

/* ── Piezas sueltas de la malla ─────────────────────────────────────────── */

/** Una pieza conexa, con la forma que distingue un vaso de una lámina de hueso. */
export interface MeshComponentInfo {
  n_points: number;
  volume_mm3: number;
  extent_mm: number;
  thickness_mm: number;
  sphericity: number;
}

export interface MeshComponentList {
  components: MeshComponentInfo[];
  total: number;
  /** False en angio-TC, donde el contraste toca el hueso y la pieza mayor es
      la cabeza entera (795 000–1 220 000 mm³ medidos). */
  largest_is_tree: boolean;
  warning: string;
}

export interface MeshComponentDeleteResult {
  mesh_url: string;
  vertices: number;
  faces: number;
  /** Null cuando el clic no borró nada. */
  removed: MeshComponentInfo | null;
  components_left: number;
  warning: string;
  undo_depth: number;
}

/* ── Límites de la malla: el rango de los deslizadores del recorte ─────── */

export interface MeshBounds {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
  vertices: number;
}

/** Borrado de tejido PEGADO al árbol. El borrador de piezas no llega ahí:
 *  a resolución completa el hueso toca el árbol y forma parte del componente
 *  mayor. El radio es distancia recta al clic; la propagación va por la
 *  superficie, así que un vaso que cruza la bola sin unirse dentro se salva. */
export interface RegionEraseResult {
  mesh_url: string;
  vertices: number;
  faces: number;
  removed_vertices: number;
  warning: string;
  undo_depth: number;
}

/** La zona del cuello rehecha con todo el detalle (P6): menos desenfoque y sin
 *  decimar dentro de una esfera alrededor del cuello. Se deshace como
 *  cualquier edición de malla. */
export interface NeckDetailResult {
  mesh_url: string;
  vertices: number;
  faces: number;
  added_vertices: number;
  center: Position3D;
  radius_mm: number;
  neck_source: "morfometria" | "candidato";
  branches_in_zone: number;
  branches_in_zone_before: number;
  undo_depth: number;
}

/* ── Comparar el techo del umbral ───────────────────────────────────────── */
/** La casilla «sin límite superior» no puede tener un valor por defecto: los
 *  dos casos anotados piden lo contrario. Y no se puede decidir sola —la regla
 *  evidente se midió y no separa—, así que la app prueba las dos. */
export interface CeilingCompareRequest {
  lower: number;
  upper: number;
  smoothing?: number;
  cleanup?: number;
  main_tree_only?: boolean;
  /** Tiene que ser el mismo que el del botón de segmentar: si no, los puestos
      que se enseñan son de una malla que luego no se obtiene. */
  full_resolution?: boolean;
}

export interface ComparedCandidate {
  position: Position3D;
  diameter_mm: number;
  channels: string[];
  /** Puesto con el techo puesto; null si no aparece así. */
  rank_con_techo: number | null;
  rank_sin_techo: number | null;
  en_ambas: boolean;
}

export interface CeilingCompareResult {
  candidates: ComparedCandidate[];
  vertices_con_techo: number;
  vertices_sin_techo: number;
  n_con_techo: number;
  n_sin_techo: number;
  note: string;
}

/* ── progreso ───────────────────────────────────────────────────────────── */
export interface ProgressState {
  phase: string;
  pct: number;
  running: boolean;
  ok: boolean | null;
  message: string;
  /** De qué trabajo es: «segment», «detect». */
  job?: string;
}

/* ── Capturas del visor adjuntas al caso ─────────────────────────────────── */

/** Una captura guardada. Los bytes NO viajan aquí: `image_url` es el endpoint
 *  autenticado que los sirve, y nunca una ruta bajo /data. */
export interface CaptureOut {
  id: number;
  imaging_study_id: number;
  case_id: number | null;
  patient_id: number | null;
  session_id: string;
  step: string;
  label: string;
  width: number;
  height: number;
  size_bytes: number;
  created_at: string;
  created_by: string;
  image_url: string;
  /** "image/png" en una captura; "video/mp4" o "video/webm" en una grabación.
   *  Opcional para leer filas de un backend anterior, que eran todas PNG. */
  media_type?: string;
  /** Duración de la grabación en segundos; 0 en una captura. */
  duration_s?: number;
  /** Endpoint autenticado del vídeo; vacío en una captura. */
  video_url?: string;
  /** El estado que la produjo: cámara, candidato, umbral, medidas en pantalla.
   *  Es lo que permite situar la imagen dentro de seis semanas. */
  state: Record<string, unknown>;
}

/** ¿Es una grabación y no una imagen? */
export function isRecording(c: Pick<CaptureOut, "media_type">): boolean {
  return (c.media_type ?? "image/png").startsWith("video/");
}

/** Lo que el grabador del visor manda al terminar (el vídeo va aparte). */
export interface RecordingCreate {
  imaging_study_id: number;
  session_id?: string;
  step?: string;
  label?: string;
  width?: number;
  height?: number;
  duration_s?: number;
  state?: Record<string, unknown>;
}

/** Lo que el visor manda al pulsar el botón de captura. */
export interface CaptureCreate {
  imaging_study_id: number;
  session_id?: string;
  step?: string;
  label?: string;
  /** PNG en base64; se acepta también el data URL entero. */
  png_b64: string;
  width?: number;
  height?: number;
  state?: Record<string, unknown>;
}

/* ── La tijera: seccionar un vaso por un anillo de puntos ────────────────── */

export interface ScissorsRequest {
  points: { x: number; y: number; z: number }[];
  /** 0 conserva la pieza mayor (el árbol); 1 la otra. */
  keep_side?: number;
  /** Falso solo calcula la vista previa; cierto corta de verdad. */
  apply?: boolean;
  margin_mm?: number;
}

export interface ScissorsResult {
  applied: boolean;
  /** Falso si el vaso queda cortado pero la malla sigue en una pieza porque
   *  sus extremos se unen por otro camino (un lazo). Entonces la vista previa
   *  es el tajo y no hay «otro lado» que elegir. */
  separated: boolean;
  removed_vertices: number;
  kept_vertices: number;
  /** La pieza que se iría, para pintarla en rojo. Solo en vista previa. */
  preview_url: string | null;
  /** La malla ya cortada. Solo al aplicar. */
  mesh_url: string | null;
  undo_depth: number;
}


/* ── Confirmación de la lesión (verdad de referencia del detector) ─────────── */

export type LesionSource = "candidate" | "marked" | "no_lesion";

export interface LesionConfirmIn {
  session_id: string;
  imaging_study_id: number | null;
  source: LesionSource;
  candidate_id?: string;
  position?: Position3D;
}

export interface LesionConfirmation {
  id: number;
  session_id: string;
  imaging_study_id: number | null;
  source: LesionSource;
  position: Position3D | null;
  /** Puesto del candidato que ES la lesión; null si ninguno lo era. */
  candidate_rank: number | null;
  /** El candidato de la lista que es la lesión ('cand-003'), también si es un
      descartado o el marcado a mano recién creado con el punto (F1-146). */
  candidate_id?: string | null;
  n_candidates: number;
  channels: string;
  modality: string;
  /** Hay estudio archivado: se puede volver a pasar el detector. */
  reproducible: boolean;
  created_at: string;
  created_by: string;
}

export interface LesionSummary {
  confirmed: number;
  no_lesion: number;
  first: number;
  top3: number;
  top5: number;
  missed: number;
  by_modality: Record<string, number>;
  reproducible: number;
}

/* ── Dimensionado de flow-diverter (backend/services/fd_sizing.py) ─────────── */

export interface FdLandingZone {
  arc_from_mm: number;
  arc_to_mm: number;
  /** Mediana de los cortes redondos; 0 = sin medir. */
  diameter_mm: number;
  min_mm: number;
  max_mm: number;
  n_sections: number;
  truncated: boolean;
}

export interface FdOption {
  device_id: string;
  name: string;
  manufacturer: string;
  diameter_mm: number;
  /** Longitud ETIQUETADA. */
  length_mm: number;
  fits: boolean;
  reason: string;
  neck_note: string;
  narrow_end_note: string;
  deploy_arc_mm: [number, number];
  elongated_length_mm: number;
  /** P5: la trenza de este dispositivo en este vaso (null si el catálogo no trae su trenzado). */
  wires?: number | null;
  neck_coverage_pct?: number | null;
  neck_porosity_pct?: number | null;
  neck_pore_density?: number | null;
  nominal_pore_density?: number | null;
  /** Longitud desplegada estimada en este vaso, sin empujar ni tirar. */
  deployed_length_mm?: number | null;
  elongation_pct?: number | null;
  braid_note?: string;
}

export interface FdSizingResult {
  neck_arc_mm: [number, number];
  neck_from_rim: boolean;
  total_arc_mm: number;
  proximal: FdLandingZone;
  distal: FdLandingZone;
  mismatch_mm: number;
  target_diameter_mm: number;
  required_length_mm: number;
  multiple_devices: boolean;
  options: FdOption[];
  warnings: string[];
  notes: string[];
  sources: string[];
}

/* ── Dimensionado de WEB (backend/services/web_sizing.py) ──────────────────── */

export interface WebSacDims {
  width_mm: number;
  width_max_mm: number;
  width_min_mm: number;
  height_mm: number;
  /** "sac" = saco aislado; "morpho" = cifras de la morfometría (orientativo). */
  source: "sac" | "morpho";
}

export interface WebOption {
  shape: "SL" | "SLS";
  width_mm: number;
  height_mm: number;
  added_mm: number;
  target_height_mm: number;
  dav: number | null;
  label: string;
  /** Por qué no cumple la regla al pie de la letra (vacío si la cumple). */
  note: string;
}

/** La talla de WEB elegida «para el plan»: dimensionada, no colocada en el 3D. */
/** PUT /api/web-sizing/{sid}/elegido: una talla del catálogo. */
export interface WebChoiceRequest {
  shape: "SL" | "SLS";
  width_mm: number;
  height_mm: number;
}

export interface WebChoice {
  shape: "SL" | "SLS";
  width_mm: number;
  height_mm: number;
  /** «WEB SL 7 × 4 mm». */
  label: string;
  /** La pieza 3D sobre el plano del cuello; null si no hay plano. */
  mesh_url: string | null;
}

/** POST /api/web-sizing/{sid}/vista-previa: una talla del catálogo para la comparación; no se elige. */
export interface WebPreviewRequest {
  shape: "SL" | "SLS";
  width_mm: number;
  height_mm: number;
  /** Hueco de la comparación (0 o 1): decide el fichero `web_cmp_{slot}.vtp`. */
  slot: number;
}

export interface WebPreviewOut {
  /** La pieza sobre el plano del cuello; null si no hay plano. */
  mesh_url: string | null;
  /** Por qué no hay pieza («Sin plano del cuello»). */
  reason: string;
}

export interface WebSizingResult {
  dims: WebSacDims;
  neck_mm: number;
  dnr: number;
  volume_mm3: number;
  within_indication: boolean;
  fill_ratio: number | null;
  options: WebOption[];
  warnings: string[];
  notes: string[];
  sources: string[];
  chosen: WebChoice | null;
}

/** La escena en glTF binario (backend/services/glb_export.py). */
export interface GlbExportResult {
  glb_url: string;
  /** Objetos incluidos, en orden: «Vaso», «Saco», «Clip»… */
  parts: string[];
  size_kb: number;
}

/* ── Adjuntar una sesión a un caso (backend/routers/attach.py) ─────────────── */

export interface PatientSuggestion {
  surname: string;
  given_name: string;
  hospital_id: string;
  dob: string;
  sex: string;
}

export interface SessionIdentity {
  /** Lo que propone la cabecera DICOM. Nunca se escribe solo. */
  suggestion: PatientSuggestion;
  study_date: string;
  modality: string;
  matches: PatientMatch[];
  attached: boolean;
  /** UNI-178: el paciente al que ya pertenece la sesión (guardada en su ficha).
   *  Se propone ese, no las coincidencias de la cabecera. */
  session_patient: PatientMatch | null;
  session_case_id: number | null;
}

export interface PatientMatch {
  id: number;
  full_name: string;
  hospital_id: string;
  dob: string;
  reason: "hospital_id" | "name" | "session";
}

export interface AttachRequest {
  patient_id?: number;
  new_patient?: PatientSuggestion;
  case_id?: number;
  new_case?: { dx_principal: string; study_date: string };
}

export interface AttachResult {
  patient: PatientSummary;
  case_id: number;
  case_label: string;
  imaging_study_id: number;
  relinked_confirmations: number;
}

/** La segmentación en DICOM SEG, sobre la serie original (backend/services/dicom_seg.py). */
export interface DicomSegResult {
  seg_url: string;
  /** «Vaso» y, si hay saco aislado, «Aneurisma». */
  segments: string[];
  n_frames: number;
  voxel_volumes_mm3: Record<string, number>;
  mesh_volumes_mm3: Record<string, number>;
  warnings: string[];
}

/* ── ELAPSS: riesgo de crecimiento (backend/services/elapss.py) ──────────────── */

export type ElapssPopulation = "other" | "japan" | "finland";
export type ElapssLocation = "ica_aca_acom" | "mca" | "pcom_posterior";

export interface ElapssRequest {
  session_id: string | null;
  earlier_sah: boolean;
  location: ElapssLocation;
  age_years: number;
  population: ElapssPopulation;
  size_mm: number;
  irregular: boolean;
}

export interface ElapssResult {
  earlier_sah_pts: number;
  location_pts: number;
  age_pts: number;
  population_pts: number;
  size_pts: number;
  shape_pts: number;
  total_score: number;
  score_band: string;
  growth_3yr_pct: number;
  growth_5yr_pct: number;
  notes: string[];
  sources: string[];
}

/* ── Superposición de seguimiento (backend/routers/followup.py) ─────────────── */

export interface FollowupStudy {
  imaging_study_id: number;
  session_id: string;
  acquired_at: string;
  modality: string;
  description: string;
  has_sac: boolean;
  has_lesion: boolean;
}

export interface FollowupResult {
  map_url: string;
  ghost_url: string | null;
  /** Por debajo de esto un cambio no se distingue. */
  noise_mm: number;
  residual_median_mm: number;
  max_growth_mm: number;
  max_shrink_mm: number;
  grew_area_pct: number;
  volume_prev_mm3: number | null;
  volume_curr_mm3: number | null;
  rotation_deg: number;
  lesion_source_prev: string;
  lesion_source_curr: string;
  warnings: string[];
}

/* ── UIATS: tratar frente a vigilar (backend/services/uiats.py) ─────────────── */

export interface UiatsRequest {
  session_id: string | null;
  age_years: number;
  risk_factors: string[];
  symptoms: string[];
  patient_other: string[];
  diameter_mm: number;
  morphology: string[];
  location: "basilar_bifurcation" | "vertebrobasilar" | "acom_pcom" | "other";
  aneurysm_other: string[];
  life_expectancy: "lt5" | "5to10" | "gt10" | null;
  comorbid: string[];
  complexity: "high" | "low";
}

export interface UiatsResult {
  repair: number;
  conservative: number;
  difference: number;
  recommendation: "repair" | "conservative" | "not_definitive";
  repair_items: { label: string; points: number }[];
  conservative_items: { label: string; points: number }[];
  notes: string[];
  sources: string[];
}

/** Anotaciones persistentes de la sesión (E2). Aquí va el formato del cable, con
 *  los puntos como Position3D como el resto de la API; el tipo del almacén, con
 *  tuplas, vive en vtk/annotations.ts y el cliente convierte entre ambos. */
export type AnnotationKind = "regla" | "angulo" | "region" | "marcador";
export interface AnnotationPlane { plane: "axial" | "coronal" | "sagital"; index: number }
export interface AnnotationWire {
  id: string; kind: AnnotationKind; points: Position3D[];
  plane: AnnotationPlane | null; label: string; note: string; visible: boolean;
  created_at: string; created_by: string;
}
export interface AnnotationsResult { annotations: AnnotationWire[] }

/** P10: los tres clics del stent virtual (POST /api/stent-tres-clics). */
/** Un dispositivo propio del servidor (GET /api/dispositivos-propios); sus ficheros no están en git. */
export interface DispositivoPropio {
  id: string;
  nombre: string;
  diametro_mm: number;
  largo_mm: number;
  zona_densa_mm: number[];
  hilos: number;
  hilo_mm: number;
  tramos: { desde_mm: number; hasta_mm: number; paso_mm: number; cobertura_pct: number }[];
}
export interface ColocarRequest { id: string; desplazamiento_mm?: number }
/** El dispositivo propio colocado frente al cuello (POST /api/dispositivos-propios/{id}). */
export interface ColocadoOut {
  id: string;
  nombre: string;
  url: string;
  desplazamiento_mm: number;
  desde_mm: number;
  hasta_mm: number;
  cuello_mm: number;
  diametro_proximal_mm: number;
  diametro_denso_mm: number;
  diametro_distal_mm: number;
  avisos: string[];
}
export type DispositivoPropioColocado = ColocadoOut;

/** Una arteria marcada alrededor del aneurisma (PUT /api/control-arterias/{id}). */
export interface ArteriaControl {
  id: string;
  /** «entrada»: lleva sangre al aneurisma. «rama»: sale de él. */
  papel: "entrada" | "rama";
  nombre: string;
  clic: Position3D;
  /** El eje, desde el cuello (o desde donde nace) hacia fuera, en mm. */
  puntos: number[][];
  radios: number[];
  largo_mm: number;
  /** Dónde va el clip temporal, en mm desde el primer punto. */
  cierre_mm: number;
  diametro_mm: number;
  /** La arteria en la que desemboca; null = el cuello. */
  une_a: string | null;
  une_mm: number;
  avisos: string[];
}
export interface ControlArteriasRequest {
  arterias: { id: string; papel: "entrada" | "rama"; nombre: string; clic: Position3D; cierre_mm: number | null }[];
}
export interface ControlArteriasResult { cuello: Position3D; cuello_medido: boolean; arterias: ArteriaControl[] }

/** Ángulo de bifurcación guiado (POST /api/centerline/{id}/bifurcacion): los tres clics. */
export interface BifurcacionRequest {
  madre: Position3D;
  hija_1: Position3D;
  hija_2: Position3D;
}

/** Ángulos de la bifurcación medidos sobre dos líneas centrales (madre → cada hija). */
export interface BifurcacionResult {
  punto: Position3D;
  angulo_hijas_deg: number;
  angulo_hija1_deg: number;
  angulo_hija2_deg: number;
  diametro_madre_mm: number;
  diametro_hija1_mm: number;
  diametro_hija2_mm: number;
  medido_a_mm: number;
  sin_saco: boolean;
  madre: Position3D;
  hija_1: Position3D;
  hija_2: Position3D;
  linea_1: Position3D[];
  linea_2: Position3D[];
}

export interface StentTresClicsRequest {
  source: Position3D;
  target: Position3D;
  sac?: Position3D | null;
  device_id?: string | null;
}

export interface StentTresClicsResult {
  centerline: CenterlineResult;
  sizing: FdSizingResult;
  /** "morfometria" (el cuello medido de ese saco) o "saco" (donde la línea toca su malla). */
  neck_source: string;
  /** Con "morfometria": true si la persona marcó el cuello (punto o borde);
   *  false si es la estimación automática a partir del saco. */
  neck_marked?: boolean;
  lesion_mesh: string;
  device_id: string | null;
  device_name: string | null;
  diameter_mm: number | null;
  labelled_length_mm: number | null;
  deploy_arc_mm: [number, number] | null;
  /** Null cuando ninguna opción del catálogo encaja. */
  stent: ClStentResult | null;
  message: string;
}
