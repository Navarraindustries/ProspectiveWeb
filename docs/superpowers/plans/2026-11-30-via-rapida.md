# Vía rápida de urgencia — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Una entrada «⚡ Urgencia» que sube el estudio, segmenta y detecta sola, exige confirmar la lesión y la localización, y enseña en una pantalla las medidas con margen, la recomendación con motivos y un informe corto; arranca sin paciente y sigue después en los 8 pasos.

**Architecture:** Página nueva (`/app/urgencia`) que usa el **mismo store** (`usePlanning`) y los **mismos endpoints** que el quirófano; por eso «Seguir en planificación completa» solo cambia de pantalla (paso 5) sin reanudar nada. El backend gana una marca `urgencia` en `planning_sessions`, una lista de urgencias sin asignar con la regla de acceso de siempre (quien la abrió o un administrador), el cierre del hueco de `restore` y un PDF corto.

**Tech Stack:** FastAPI + SQLAlchemy + Alembic + ReportLab (backend); React + TypeScript + Vitest + Testing Library (frontend).

**Spec:** `docs/superpowers/specs/2026-11-30-via-rapida-design.md` (commit fc1d671).

## Global Constraints

- Interfaz, comentarios y mensajes de commit en español.
- Repositorio público: sin nombres de instituciones, ids internos de revisión ni datos de pacientes en código, tests o capturas.
- Mismos cálculos que el flujo completo: nada de fórmulas, umbrales o reglas duplicadas para la vía rápida.
- Ningún resultado de la pantalla única sin lesión confirmada y localización marcada.
- Sin cifras de riesgo ni puntuaciones del motor en la pantalla única ni en el informe corto: recomendación + motivos.
- La app no envía correos ni mensajes; los datos del paciente no salen a servicios externos.
- Urgencia sin paciente: la ven y abren **solo quien la abrió y los administradores**.
- Nunca tocar `backend/data/prospective.db`. Trabajar en un worktree; `git pull` antes de empezar.
- Commits solo con permiso de Santiago (se pide al empezar la ejecución); añadir ficheros por nombre, nunca `git add -A`; mensaje en un fichero del scratchpad y `git commit -F`, terminando en las dos líneas `Co-Authored-By`/`Claude-Session` de la sesión. Merge a master solo cuando lo pida.
- Python del backend: `backend\.venv\Scripts\python.exe`. Suites completas en secuencia, no en paralelo.
- Tras cambiar un modelo Pydantic expuesto: `JWT_SECRET=x python scripts/export_openapi.py ../frontend/openapi.json` (desde `backend/`), `npm run gen:api` (desde `frontend/`), actualizar `frontend/src/api/types.ts` y `contract.check.ts`, y `npx tsc --noEmit -p .` limpio.

## Review Focus

1. **Recargar `/app/urgencia` a mitad** (store vacío): debe volver a la etapa de subida sin romperse, y la urgencia ya guardada debe seguir en «Urgencias sin asignar» para reabrirla → test en Tarea 8.
2. **Dos urgencias a la vez** (409 «Ya hay una segmentación tubular en curso»): «En cola…», reintento cada 5 s, sin mensaje de error → test en Tarea 7.
3. **Estudio sin candidatos o detección fallida**: mensaje claro y «Abrir en planificación completa», nunca una pantalla única vacía → test en Tarea 7.
4. **Otro usuario con el `session_id`** de una urgencia sin paciente (reanudar, listar, descartar): 403, también para sesiones antiguas sin `.owner` (solo administrador) → tests en Tareas 2 y 3.
5. **Cambiar «roto» a «no roto» en la pantalla única** con WFNS/Fisher puestos: los grados no se envían y la recomendación se recalcula → test en Tarea 8.

---

### Task 1: Marca `urgencia` en la sesión guardada

**Files:**
- Create: `backend/migrations/versions/0009_sesion_urgencia.py`
- Modify: `backend/services/db_models.py` (`PlanningSession`, tras `label_custom`)
- Modify: `backend/models/session_state.py` (`SessionSaveRequest`, `SessionListItem`, `SessionRestoreResult`)
- Modify: `backend/routers/session_state.py` (guardar: ~L232-290; listar: `list_sessions`; restaurar/reabrir: donde se arma `out`)
- Modify: `frontend/openapi.json`, `frontend/src/api/schema.gen.ts`, `frontend/src/api/types.ts`
- Test: `backend/test_urgencia_sesion.py`

**Interfaces:**
- Produces: columna `PlanningSession.urgencia: bool` (no nula, `server_default=false()`); `SessionSaveRequest.urgencia: bool = False`; `SessionListItem.urgencia: bool = False`; `SessionRestoreResult.urgencia: bool = False`. En TS: los mismos campos opcionales `urgencia?: boolean` en `SessionSaveRequest`, `SessionListItem`, `SessionRestoreResult`.

- [ ] **Step 1: Tests que fallan** en `backend/test_urgencia_sesion.py` (sesión con volumen como en `test_session_restore_state.py::_con_volumen`):
  - `test_guardar_con_urgencia_marca_la_fila`: `POST /api/sessions/save {session_id, urgencia: true}` → fila con `urgencia is True`.
  - `test_guardar_otra_vez_sin_urgencia_no_la_quita`: segundo guardado con `urgencia` omitido → sigue `True` (la marca nunca se quita).
  - `test_restore_y_reopen_devuelven_urgencia`: tras guardar con urgencia, `POST /api/sessions/{sid}/restore` → `json()["urgencia"] is True`.
  - `test_migracion_0009_idempotente`: como en 0007, `upgrade()` sobre una base donde `create_all` ya creó la columna no falla.
- [ ] **Step 2:** `.venv\Scripts\python.exe -m pytest test_urgencia_sesion.py -q` → FAIL (campo desconocido / columna inexistente).
- [ ] **Step 3: Implementar.** Migración con el patrón de `0007_etiqueta_a_mano.py` (`revision = "0009_sesion_urgencia"`, `down_revision = "0008_avatar_y_onboarding"`, comprobar la columna antes de añadirla). Al guardar: `if req.urgencia: ps.urgencia = True` (también cuando se guarda sobre el origen, `overwrite_origin`). `SessionListItem` y `SessionRestoreResult` lo leen de la fila (`False` sin fila).
- [ ] **Step 4:** mismo comando → PASS. Después `.venv\Scripts\python.exe -m pytest test_session_restore_state.py test_session_abc.py test_session_d.py test_session_e.py -q` → PASS.
- [ ] **Step 5:** regenerar contrato (Global Constraints), `npx tsc --noEmit -p .` limpio.
- [ ] **Step 6: Commit** «Sesiones: marca de urgencia en el guardado».

### Task 2: Acceso a sesiones sin paciente y dueño al asignar

**Files:**
- Modify: `backend/services/access.py` (función nueva junto a `can_access_session`)
- Modify: `backend/routers/session_state.py` (`restore_session`, ~L498-506)
- Modify: `backend/routers/attach.py` (`attach_session`, tras ligar el paciente)
- Test: `backend/test_urgencia_acceso.py`

**Interfaces:**
- Produces: `def can_open_unassigned(user: Optional[User], session_id: str) -> bool` en `services/access.py`: `True` si `is_admin(user)` o `session_owner(session_id) == user.id`; **sin dueño → solo administrador** (no se lo queda el primero, a diferencia de `can_access_session`).

- [ ] **Step 1: Tests que fallan** (usuarios con el patrón `_cuenta` + login de `test_auditoria_2026_10.py`; rol `medico`):
  - `test_restore_sin_paciente_de_otro_da_403`: A abre y guarda sin paciente; B `POST /restore` → 403.
  - `test_restore_sin_paciente_del_dueno_y_admin_200`: A → 200; admin → 200.
  - `test_restore_sin_paciente_ni_dueno_solo_admin`: guardada sin `.owner` → B 403, admin 200.
  - `test_el_dueno_viaja_a_la_guardada`: tras guardar, `session_owner(sid)` con la carpeta viva borrada sigue siendo A.
  - `test_asignar_por_otro_comparte_con_quien_abrio`: A abre y guarda; admin adjunta con `new_patient` → existe `PatientShare(patient_id, user_id=A)`; A ve al paciente (`can_access_patient`).
  - `test_asignar_el_mismo_no_crea_compartido`: A adjunta su propia sesión → ningún `PatientShare` nuevo.
  - `test_confirmacion_sobrevive_a_reanudar`: A confirma la lesión, guarda sin paciente y reanuda → `restore` devuelve `lesion_confirmed: true` y el GET de `routers/ground_truth.py::current_confirmation` con `session_id=<nuevo>` la encuentra (hoy ya sigue el linaje; el test lo fija).
- [ ] **Step 2:** `.venv\Scripts\python.exe -m pytest test_urgencia_acceso.py -q` → FAIL en 403 y en el compartido.
- [ ] **Step 3: Implementar.** En `restore_session`: si `ps.patient_id is None` → `if not can_open_unassigned(current_user, session_id): 403 "No autorizado sobre esta sesión."`; con paciente, `require_patient` como hoy. Si `test_el_dueno_viaja_a_la_guardada` falla, el guardado debe copiar `.owner` a la carpeta guardada (`set_session_owner`). En `attach_session`: tras ligar, `dueno = session_owner(session_id)`; si `dueno` y `dueno != current_user.id` y no existe ya, añadir `PatientShare(patient_id=patient.id, user_id=dueno)` en la misma transacción.
- [ ] **Step 4:** mismo comando → PASS; `.venv\Scripts\python.exe -m pytest test_attach_session.py test_session_restore_state.py -q` → PASS.
- [ ] **Step 5: Commit** «Sesiones sin paciente: reanudar solo quien la abrió o un administrador».

### Task 3: Lista de urgencias sin asignar

**Files:**
- Modify: `backend/routers/session_state.py` (endpoint nuevo, antes de `/{session_id}/...` para que la ruta no choque)
- Modify: `backend/models/session_state.py` (modelo nuevo)
- Modify: contrato frontend (`openapi.json`, `schema.gen.ts`, `types.ts`, `contract.check.ts`) y `frontend/src/api/client.ts`
- Test: `backend/test_urgencia_lista.py`

**Interfaces:**
- Consumes: `PlanningSession.urgencia` (T1), `can_open_unassigned` (T2).
- Produces:
  - `GET /api/sessions/urgencias` → `list[UrgenciaItem]`, más reciente primero.
  - `class UrgenciaItem(BaseModel)`: `session_id: str`, `created_at: datetime`, `estado: Literal["sin_segmentar", "sin_confirmar", "lista"]`, `calidad: str | None` (el nivel del semáforo, `None` si no consta), `max_diameter_mm: float | None`, `recomendacion: str | None` (la etiqueta de la vía recomendada, sin cifras).
  - `api.urgencias(): Promise<UrgenciaItem[]>` en `client.ts`; `UrgenciaItem` en `types.ts`.
- Estado: `lista` si hay decisión guardada (`stored_decision`); `sin_confirmar` si hay malla y no hay confirmación vigente (`_lesion_confirmed`); si no, `sin_segmentar`.

- [ ] **Step 1: Tests que fallan:**
  - `test_lista_solo_urgencias_sin_paciente_del_usuario`: A tiene una urgencia sin paciente, una sesión sin paciente no urgente y una urgencia ya adjunta; B una urgencia propia → A ve exactamente la suya.
  - `test_admin_ve_todas_las_sin_asignar`.
  - `test_estados`: recién subida → `sin_segmentar`; con malla → `sin_confirmar`; con decisión guardada → `lista` y `recomendacion` no vacía.
  - `test_al_adjuntar_desaparece`.
- [ ] **Step 2:** `.venv\Scripts\python.exe -m pytest test_urgencia_lista.py -q` → FAIL (404).
- [ ] **Step 3: Implementar** filtrando `PlanningSession.urgencia.is_(True)`, `patient_id.is_(None)` y luego `can_open_unassigned` por fila. Calidad desde lo que ya devuelve el semáforo de calidad (19daef2), sin recalcular.
- [ ] **Step 4:** mismo comando → PASS; contrato regenerado; `npx tsc --noEmit -p .` limpio.
- [ ] **Step 5: Commit** «Urgencias sin asignar: la lista de quien las abrió».

### Task 4: Informe corto en PDF

**Files:**
- Create: `backend/services/informe_corto.py`
- Modify: `backend/routers/report.py` (endpoint nuevo junto a `/report`)
- Modify: `backend/models/report.py` (`ShortReportRequest`)
- Modify: contrato frontend y `client.ts`
- Test: `backend/test_informe_corto.py`

**Interfaces:**
- Produces:
  - `@dataclass class InformeCorto`: `paciente: str` («Paciente sin identificar» sin paciente), `fecha: datetime`, `estudio: str` (modalidad y grosor), `calidad: str | None`, `localizacion: str`, `confirmada_por: str`, `medidas: list[tuple[str, str]]` (rótulo, cifra con margen ya formateada), `clinica: list[str]` («Roto», «WFNS II», «Fisher 3», «64 años»…), `recomendacion: str`, `motivos: list[str]`, `decision_equipo: str | None`.
  - `def datos_informe_corto(session_id: str, db: Session) -> InformeCorto` — **lanza `ValueError` si no hay confirmación de lesión vigente o no hay decisión**.
  - `def pdf_informe_corto(d: InformeCorto, out: Path) -> None` (ReportLab, una página A4).
  - `POST /api/report/short` con `ShortReportRequest {session_id: str}` → `ReportResult` (mismo modelo que `/report`); 409 con el `ValueError` como detalle.
  - `api.shortReport(sessionId: string): Promise<ReportResult>`.
- Medidas fijas (spec §5.4): Ø máximo, cuello, DNR, AR, cada una con `± margen` cuando `margen_morfometria(lado_malla_mm(sid), …)` lo da (mismas funciones que `routers/detect.py`), y formato con `services.numero.cifra`.
- Datos: morfometría y decisión con `build_report_data_from_session` / `stored_decision` / `stored_inputs`; confirmación con `_active` de `routers/ground_truth.py` (sigue el linaje de sesiones); paciente desde `session_row(db, sid).patient`.
- Pie fijo: «Ayuda a la decisión. No sustituye el juicio clínico.»

- [ ] **Step 1: Tests que fallan** (sesión completa como `test_session_restore_state.py::_sesion_completa` + confirmación):
  - `test_sin_confirmacion_409`.
  - `test_datos_sin_paciente`: `paciente == "Paciente sin identificar"`, `medidas` con 4 rótulos en el orden `["Ø máximo", "Cuello", "DNR", "AR"]`.
  - `test_sin_cifras_de_riesgo`: el texto del PDF (pypdf) no contiene `"%"` ni `"PHASES"` ni `"puntos"`.
  - `test_margen_en_las_medidas`: con vóxel conocido, la cifra del Ø máximo contiene `"±"`.
  - `test_pdf_una_pagina`: `len(PdfReader(out).pages) == 1`.
  - `test_otro_usuario_403`: B pide el informe de una urgencia de A sin paciente → 403 (lo cubre `require_session_params`; el test lo fija).
- [ ] **Step 2:** `.venv\Scripts\python.exe -m pytest test_informe_corto.py -q` → FAIL.
- [ ] **Step 3: Implementar** en `services/informe_corto.py`; el router solo arma la ruta del fichero como `/report` y llama a las dos funciones.
- [ ] **Step 4:** mismo comando → PASS; `.venv\Scripts\python.exe -m pytest test_report_contents.py -q` → PASS; contrato regenerado.
- [ ] **Step 5: Commit** «Informe corto: una página para la urgencia».

### Task 5: Valores por defecto de la segmentación, en un solo sitio

**Files:**
- Create: `frontend/src/components/segmentation/segDefaults.ts`
- Modify: `frontend/src/components/segmentation/SegmentPanel.tsx` (estado inicial y banda sugerida, L48-124)
- Test: `frontend/src/components/segmentation/segDefaults.test.ts`

**Interfaces:**
- Produces: `export function segmentRequestPorDefecto(sessionId: string, seriesId: string, banda: SuggestedBand | null): SegmentRequest` → `method: "tubular"`, `smoothing: 3`, `cleanup: 7`, `reclaim_mm: 3`, `half_resolution: false`, `main_tree_only: true`, `lower: Math.round(banda?.lower ?? SEG_LOWER_DEFAULT)`, `upper: Math.round(banda?.upper ?? SEG_UPPER_DEFAULT)`. Mueve aquí `SEG_LOWER_DEFAULT`/`SEG_UPPER_DEFAULT` y los re-exporta desde `SegmentPanel.tsx` para no romper importaciones.

- [ ] **Step 1: Test que falla:** `segmentRequestPorDefecto("s", "1", {lower: 180.4, upper: 610.6, …})` → `{lower: 180, upper: 611, method: "tubular", smoothing: 3, cleanup: 7, reclaim_mm: 3, half_resolution: false, main_tree_only: true}`; con `null` → `lower 150, upper 500`.
- [ ] **Step 2:** `npx vitest run src/components/segmentation/segDefaults.test.ts` → FAIL.
- [ ] **Step 3: Implementar** y hacer que `SegmentPanel` tome su estado inicial de la misma función (sin cambiar su comportamiento).
- [ ] **Step 4:** `npx vitest run src/components/segmentation` → PASS.
- [ ] **Step 5: Commit** «Segmentación: los valores por defecto en un solo sitio».

### Task 6: Pantalla y ruta `/app/urgencia`

**Files:**
- Modify: `frontend/src/store/nav.tsx` (`Screen` + `SCREEN_PATH.urgencia = "/app/urgencia"`)
- Modify: `frontend/src/App.tsx` (rama de vista, `startUrgencia`, comando de paleta)
- Create: `frontend/src/urgencia/UrgenciaPage.tsx` (esqueleto con las tres etapas como estado)
- Test: `frontend/src/urgencia/UrgenciaPage.test.tsx`

**Interfaces:**
- Produces:
  - `type EtapaUrgencia = "subida" | "confirmar" | "resumen"`.
  - `export function UrgenciaPage({ onContinuar, onSalir, onReanudar }: { onContinuar: () => void; onSalir: () => void; onReanudar: (sessionId: string) => void })`.
  - En `App.tsx`: `startUrgencia()` = `planning.reset(); setScreen("urgencia")`; `onContinuar` = `setResumeStep(5); setScreen("workspace")` (sin `planning.reset()`); comando de paleta `{ id: "urgencia", label: "Urgencia" }`, deshabilitado con `bloqueoPipeline` como «Prueba rápida».
  - Etapa inicial: `"subida"` si `planning.sessionId` es nulo; si hay sesión, la deduce del store (`candidates` y confirmación → `"confirmar"`; `treatment` → `"resumen"`).

- [ ] **Step 1: Tests que fallan:** `screenFromPath("/app/urgencia") === "urgencia"`; la página con store vacío enseña la zona de subida (`getByText(/Sube el estudio/)`); con store con `treatment` empieza en el resumen.
- [ ] **Step 2:** `npx vitest run src/urgencia` → FAIL.
- [ ] **Step 3: Implementar** el esqueleto (las etapas reales llegan en T7 y T8) dentro de `AppShell` con migas «Pacientes › Urgencia».
- [ ] **Step 4:** `npx vitest run src/urgencia src/App.paleta.test.tsx` → PASS.
- [ ] **Step 5: Commit** «Urgencia: la pantalla y su ruta».

### Task 7: Encadenar subida, guardado, segmentación y detección

**Files:**
- Create: `frontend/src/urgencia/useUrgencia.ts`
- Create: `frontend/src/urgencia/EtapaSubida.tsx`, `frontend/src/urgencia/FormularioClinico.tsx`
- Test: `frontend/src/urgencia/useUrgencia.test.ts`, `frontend/src/urgencia/EtapaSubida.test.tsx`

**Interfaces:**
- Consumes: `api.upload`, `api.saveSession` (con `urgencia: true`, T1), `api.suggestedBand`, `api.segment`, `api.detect`, `segmentRequestPorDefecto` (T5), setters del store (`setSession`, `setSeries`, `setSeriesList`, `setSegmentation`, `setCandidates`, `setRejectedCandidates`, `setSelectedCandidate`, `setTreatmentInputs`).
- Produces:
  - `type PasoTrabajo = "subiendo" | "guardando" | "en_cola" | "segmentando" | "detectando" | "listo" | "sin_candidatos" | "error"`.
  - `export function useUrgencia(): { paso: PasoTrabajo; error: string | null; subida: { enviados: number; total: number } | null; empezar: (files: File[]) => Promise<void>; guardar: (paso: number) => Promise<void> }`. `guardar(paso)` llama `api.saveSession({ session_id, urgencia: true, current_step: paso })`.
  - Secuencia de `empezar`: subir → poner serie primaria en el store (como `UploadPanel.tsx` L144-157) → `guardar(0)` → banda sugerida → segmentar (con 409: `paso = "en_cola"`, reintento cada 5000 ms sin tope mientras el componente esté montado) → `setSegmentation` → detectar → candidatos al store, `setSelectedCandidate(0)` → `"listo"`, o `"sin_candidatos"` si `!found && rejected.length === 0`. Cualquier otro fallo → `"error"` con `errorText` de siempre.
  - Respeta `planning.epocaActual()` como `SegmentPanel`/`DetectPanel`: si cambia la sesión, la respuesta se descarta.
  - `FormularioClinico({ valor, onCambio }: { valor: DatosClinicos; onCambio: (v: DatosClinicos) => void })` con `type DatosClinicos = { roto: boolean | null; wfns: number | null; fisher: number | null; edad: number | null }`; WFNS y Fisher solo visibles si `roto === true`; edad propuesta desde la identidad DICOM (`api.sessionIdentity`) si viene. Los datos viven en `planning.treatmentInputs` (se escriben con `setTreatmentInputs`).

- [ ] **Step 1: Tests que fallan** (`api` simulado con `vi.mock`):
  - `test orden`: llamadas en orden `upload → saveSession({urgencia:true, current_step:0}) → suggestedBand → segment → detect`.
  - `test en cola`: `segment` rechaza con `ApiError(409)` dos veces y luego resuelve → `paso` pasa por `"en_cola"` y acaba en `"listo"`; nunca `"error"` (timers falsos, avanzar 5000 ms).
  - `test sin candidatos`: `detect` → `{found:false, candidates:[], rejected:[]}` → `"sin_candidatos"`.
  - `test detección falla` → `"error"` con mensaje.
  - `EtapaSubida`: con `paso="sin_candidatos"` enseña «Abrir en planificación completa»; con `"en_cola"` enseña «En cola: otra segmentación en curso».
  - `FormularioClinico`: WFNS/Fisher ocultos con `roto=false`; al pasar `roto` a `false`, `onCambio` recibe `wfns: null, fisher: null`.
- [ ] **Step 2:** `npx vitest run src/urgencia` → FAIL.
- [ ] **Step 3: Implementar** y montar `EtapaSubida` (zona de subida, progreso por pasos, semáforo de calidad en cuanto se conoce, `FormularioClinico` al lado) en `UrgenciaPage`; al llegar a `"listo"` pasa a la etapa `"confirmar"`.
- [ ] **Step 4:** `npx vitest run src/urgencia` → PASS.
- [ ] **Step 5: Commit** «Urgencia: subir, segmentar y detectar sin pulsar nada».

### Task 8: Confirmar la lesión y la pantalla única

**Files:**
- Create: `frontend/src/urgencia/EtapaConfirmar.tsx`, `frontend/src/urgencia/PantallaUnica.tsx`
- Modify: `frontend/src/urgencia/UrgenciaPage.tsx`
- Test: `frontend/src/urgencia/EtapaConfirmar.test.tsx`, `frontend/src/urgencia/PantallaUnica.test.tsx`

**Interfaces:**
- Consumes: `ViewerWorkspace` (`vtk/Viewer.tsx`, `step="detect"` para confirmar y `step="morpho"` en el resumen), `LesionConfirm` (`components/planning/LesionConfirm.tsx`), `api.currentLesion`, `api.setClinicalSite` + `setAneurysmSite`, `api.morphometry(sid, candidateId)`, `api.treatmentDecision`, `Metric` con `margin`, `margenTexto` (exportado de `MorphometryPanel.tsx`), `AttachCaseSheet`, `api.shortReport` (T4), `guardar` (T7).
- Produces:
  - `EtapaConfirmar({ onConfirmada, onAbrirCompleto }: { onConfirmada: () => void; onAbrirCompleto: () => void })` (`onAbrirCompleto` es el `onContinuar` de la página): botón «Continuar» deshabilitado hasta que haya confirmación vigente **con candidato** (`source === "candidate"`) y localización. «Ninguno es el aneurisma» → `onAbrirCompleto`. Al continuar: `morphometry(sid, confirmacion.candidate_id)` al store, `guardar(2)`, `onConfirmada()`.
  - `PantallaUnica({ onContinuar }: { onContinuar: () => void })`: cabecera «Urgencia · {Paciente sin identificar | nombre} · dd/mm hh:mm · {modalidad} · calidad»; medidas Ø máx, cuello, DNR, AR con `margin={margenTexto(...)}`; datos clínicos editables (`FormularioClinico`) y localización; recomendación con motivos **sin** puntuaciones; texto fijo «Se ha confirmado una lesión; si sospechas más de un aneurisma, revísalo en el flujo completo.»; selector «Decisión del equipo» (clipaje / endovascular / otra, opcional, a `team_decision`/`decided_by` con el nombre del usuario); botones «Asignar paciente» (solo sin paciente; abre `AttachCaseSheet` y al terminar `setPatient`), «Informe corto PDF» y «Seguir en planificación completa →».
  - Aviso fijo arriba mientras `planning.patient` sea nulo: «Paciente sin identificar: asígnalo cuando puedas.»
  - Cada cambio clínico o de localización recalcula con `api.treatmentDecision({ session_id, location, is_ruptured, patient_age, wfns_grade, fisher_grade, team_decision, decided_by })` (con `roto=false`, `wfns_grade` y `fisher_grade` van `null`); al entrar en el resumen la primera vez: `guardar(4)`.

- [ ] **Step 1: Tests que fallan:**
  - `EtapaConfirmar`: «Continuar» deshabilitado sin confirmación; deshabilitado con confirmación y sin localización; habilitado con ambas; al pulsarlo, `api.morphometry` recibe el `candidate_id` confirmado (no el candidato 0 si se eligió otro) y `saveSession` recibe `current_step: 2`.
  - `PantallaUnica`: con `margen` enseña `"± 0,5"` junto al Ø máx; no aparece ningún `"%"` ni `"PHASES"`; cambiar «roto» a no → `treatmentDecision` recibe `is_ruptured:false, wfns_grade:null, fisher_grade:null`; sin paciente se ve el aviso y «Asignar paciente»; con paciente no; «Informe corto PDF» llama a `api.shortReport(sid)`.
  - `UrgenciaPage` recargada (store vacío) → etapa de subida, sin errores en consola (Review Focus 1).
- [ ] **Step 2:** `npx vitest run src/urgencia` → FAIL.
- [ ] **Step 3: Implementar.** Disposición: visor a la izquierda, datos a la derecha, como el boceto del spec §5.2; mismos componentes y clases que el resto de la app.
- [ ] **Step 4:** `npx vitest run src/urgencia` → PASS; `npx tsc --noEmit -p .` y `npm run lint` limpios.
- [ ] **Step 5: Commit** «Urgencia: confirmar la lesión y la pantalla única».

### Task 9: Entrada en Pacientes, lista de urgencias y «Reanudar»

**Files:**
- Modify: `frontend/src/pages/Patients.tsx` (acciones, L164-174; lista nueva sobre `TarjetasPacientes`)
- Create: `frontend/src/components/patients/ListaUrgencias.tsx`
- Modify: `frontend/src/App.tsx` (`resumeSession`, L323-: decidir pantalla tras restaurar)
- Modify: `frontend/src/components/ficha/VistaPrevia.tsx`, `frontend/src/components/ficha/ColumnaEstudios.tsx` (etiqueta «Urgencia»)
- Test: `frontend/src/pages/Patients.test.tsx`, `frontend/src/components/patients/ListaUrgencias.test.tsx`, `frontend/src/App.resume.test.tsx`

**Interfaces:**
- Consumes: `api.urgencias()` (T3), `api.deleteSavedSession`, `SessionRestoreResult.urgencia` (T1), `startUrgencia` (T6).
- Produces:
  - Acciones en Pacientes, en este orden: `["Urgencia", "Nuevo paciente", "Nuevo caso", "Prueba rápida sin paciente"]`; «Urgencia» es la principal (`principal: true`) con icono de rayo o el más cercano del set existente; «Nuevo paciente» deja de serlo.
  - `ListaUrgencias({ onAbrir }: { onAbrir: (sessionId: string) => void })`: no pinta nada sin urgencias; cada fila: hora `dd/mm hh:mm`, estado («Sin segmentar» / «Sin confirmar» / «Lista»), calidad, Ø máx y recomendación si existen; «Abrir» y «Descartar» (con `ConfirmDialog`: «Se borrará esta urgencia sin asignar. No se puede deshacer.»). *Decisión del plan:* «Asignar» se hace dentro de la urgencia (necesita la sesión viva para archivar el DICOM), no desde la fila.
  - Regla de «Reanudar»: si `r.urgencia && r.current_step < 5` → pantalla `"urgencia"`; si no, el quirófano como hoy.

- [ ] **Step 1: Tests que fallan:** orden de acciones (actualizar el test existente de `Patients.test.tsx` L336-341); `ListaUrgencias` vacía no pinta nada; con dos filas enseña estados y «Descartar» pide confirmación antes de llamar `deleteSavedSession`; `App.resume`: restaurar con `{urgencia:true, current_step:4}` lleva a `/app/urgencia`, con `{urgencia:true, current_step:5}` al quirófano.
- [ ] **Step 2:** `npx vitest run src/pages/Patients.test.tsx src/components/patients src/App.resume.test.tsx` → FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4:** mismo comando → PASS.
- [ ] **Step 5: Commit** «Pacientes: la entrada de urgencia y las urgencias sin asignar».

### Task 10: Paso al flujo completo, Decisión tras recargar e informe corto en Informe

**Files:**
- Modify: `frontend/src/components/report/` (el panel del paso Informe: botón «Informe corto»)
- Modify: lo que resulte de la investigación de Decisión (probablemente `frontend/src/resume.ts` o `pipeline/stepGate.ts`)
- Test: `frontend/src/resume.test.ts` (o el test del panel que corresponda), test del panel de informe

**Interfaces:**
- Consumes: `api.shortReport` (T4), `onContinuar` (T6).

- [ ] **Step 1: Reproducir «Decisión pierde su marca tras recargar»** (visto en la copia aislada, :8001/:5174): llegar a Decisión, evaluar, recargar. Si se reproduce, escribir el test que falla en el nivel donde se pierde (`resume.ts` aplica `r.treatment` en L122; comprobar que `reopen` lo devuelve y que el store no lo borra después). Si **no** se reproduce, test de regresión: `reopenSession` con `treatment` → `stepDone(4, …) === true`. Usar superpowers:systematic-debugging.
- [ ] **Step 2:** el test falla (o, si era de regresión, pasa y se deja anotado que no se reprodujo).
- [ ] **Step 3: Corregir** en el sitio que diga la investigación.
- [ ] **Step 4: Test** de «Seguir en planificación completa»: desde la pantalla única el quirófano monta en el paso 5 con pasos 0-4 hechos (`stepDone` verdadero) y `treatmentInputs` en Decisión.
- [ ] **Step 5:** botón «Informe corto» en el paso Informe (deshabilitado sin confirmación o sin decisión, con el motivo en `title`); test que llama a `api.shortReport`.
- [ ] **Step 6:** `npx vitest run` de los ficheros tocados → PASS.
- [ ] **Step 7: Commit** «Urgencia: seguir en el flujo completo con Decisión hecha».

### Task 11: Documentación y verificación completa

**Files:**
- Modify: `README.md` (sección del flujo: la vía de urgencia, su lista y el informe corto; tabla de endpoints: `GET /api/sessions/urgencias`, `POST /api/report/short`)

- [ ] **Step 1:** README actualizado.
- [ ] **Step 2:** backend completo, en secuencia: `.venv\Scripts\python.exe -m pytest -q` → PASS.
- [ ] **Step 3:** frontend: `npx tsc --noEmit -p .`, `npm run lint`, `npx vitest run`, `npm run build` → todo limpio.
- [ ] **Step 4:** prueba en el navegador en la copia aislada (:8001/:5174) con un estudio de prueba: subir → confirmar → pantalla única → informe corto → seguir en el flujo completo; y la lista con un segundo usuario (no la ve).
- [ ] **Step 5: Commit** «README: la vía rápida de urgencia».
