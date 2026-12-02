# Vía rápida: pasada visual y arreglos — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dejar la pantalla de urgencia con el aspecto de la maqueta aprobada, usando las piezas y el estilo de Prospective, y corregir los nueve fallos de la prueba en navegador.

**Architecture:** Cambios en `frontend/src/urgencia/` y un helper extraído de `components/upload/`; en el backend, el guardado de la hora de apertura, la localización «Desconocida», «Descartar» con la sesión viva propia y el informe corto.

**Tech Stack:** React + TypeScript + Vitest; FastAPI + ReportLab + pytest.

**Spec:** `docs/superpowers/specs/2026-12-01-via-rapida-visual-design.md` (y el diseño base `2026-11-30-via-rapida-design.md`).

## Global Constraints

- Regla de estilo del spec §2: solo piezas existentes (`Button`, `Badge`, `Metric`, `Pastillas`, `PanelHead`, `ProgressBar`, `EstadoVacio`, `glass()`, aspecto de `StepDock`, HUD del visor) y tokens de `styles/tokens/*.css`; nada de colores, radios ni fuentes propios; tema claro y oscuro; estrecho/tableta como el resto.
- Sin cifras de riesgo ni puntuaciones en pantalla e informe corto; mismos cálculos que el flujo completo.
- Una urgencia sin paciente: solo quien la abrió y los administradores.
- Español; repositorio público sin nombres de instituciones; commits por tarea con mensaje en fichero y las dos líneas finales de la sesión; `git add` por nombre; sin push ni merge.
- Python `C:\UniNavarra\Proyectos\Prospective\ProspectiveWeb\backend\.venv\Scripts\python.exe` con cwd en `backend/` del worktree; contrato regenerado si cambia un modelo Pydantic.

## Review Focus

1. Tema claro: todo lo nuevo legible sin colores fijos de tema oscuro → test o comprobación en T3/T4 (sin literales de color fuera de tokens).
2. Ventana estrecha (≤ 900 px): visor encima, columna debajo, sin desbordes → T3/T4.
3. Carpeta con subcarpetas y ficheros no DICOM arrastrada → T1.
4. Reabrir una urgencia con «Desconocida» y con una localización real → T2.
5. Descartar con una sesión viva propia y con una ajena → T2.

---

### Task 1: Subida de carpetas, visor y error de consola

**Files:** Create `frontend/src/components/upload/leerCarpeta.ts` (+ test); Modify `components/upload/UploadPanel.tsx` (usa el helper), `urgencia/EtapaSubida.tsx`, `urgencia/EtapaConfirmar.tsx`, `urgencia/PantallaUnica.tsx` (caja del visor ya cambiada en el árbol: `position:absolute; inset:0; display:flex; flex-direction:column`).

- [ ] Extraer de `UploadPanel.tsx` (L~20-60 y onDrop L~229-243) la lectura de entradas arrastradas (`webkitGetAsEntry` síncrono + `readEntries` recursivo) a `leerCarpeta.ts`: `export function entradasDelArrastre(dt: DataTransfer): FileSystemEntry[] | null` y `export async function ficherosDeEntradas(entries: FileSystemEntry[]): Promise<File[]>`. UploadPanel pasa a usarlas sin cambiar su comportamiento (sus tests siguen verdes).
- [ ] EtapaSubida: soltar una carpeta funciona (mismo helper); botón «Elegir carpeta» (input con `webkitdirectory` como UploadPanel) junto a «Elegir archivos»; un fallo leyendo ficheros muestra «No se pudieron leer los ficheros: …», no «el servidor no responde». Tests: soltar con entradas de carpeta llama a `empezar` con los ficheros; error de lectura → texto propio.
- [ ] Visor: test de que el contenedor del visor en EtapaConfirmar y PantallaUnica es una caja absoluta a tamaño completo (comprobar estilo) — comentar el porqué en el código.
- [ ] Error «`Infinity` … `left`»: localizar quién pone `left: Infinity` (probablemente un cálculo de posición del HUD/visor con ancho 0 o de `Pastillas`/barra con división por cero) con systematic-debugging; corregir en origen; test que reproduce la división por cero.
- [ ] Commit.

### Task 2: Backend y datos — hora de apertura, «Desconocida», Descartar, informe corto

**Files:** `backend/routers/session_state.py`, `backend/models/session_state.py`, `backend/services/informe_corto.py`, `backend/routers/report.py`, `backend/models/report.py`, `frontend/src/urgencia/useUrgencia.ts`, `frontend/src/resume.ts`, `frontend/src/urgencia/UrgenciaPage.tsx`, `frontend/src/components/patients/ListaUrgencias.tsx`; contrato.

- [ ] **Hora de apertura única** (spec §4.6): `SessionSaveRequest.urgencia_abierta_en: datetime | None`; el primer guardado la escribe en el estado de la sesión (`urgencia.abierta_en`) y nunca se pisa; `SessionRestoreResult` y `UrgenciaItem` la devuelven (`abierta_en`), con respaldo a `created_at` en sesiones antiguas; la etiqueta, la cabecera, la lista y el informe corto usan esa hora. Tests backend (no se pisa; respaldo) y frontend (cabecera y lista muestran la misma hora).
- [ ] **«Desconocida» al reabrir** (§4.5): reproducir con test (elegir «Desconocida / No especificada» → guardar → restaurar → el store vuelve con esa localización, no `null`); corregir donde se pierda (guardado de `clinical.site`, restauración o `SelectorLocalizacion`). Test también con una localización real.
- [ ] **Descartar con la sesión viva propia** (§4.7): en el borrado de una guardada sin paciente bloqueado por ser origen de una sesión viva, si todas las sesiones vivas que salieron de ella son del usuario que borra (`session_owner`), borrarlas también y después la guardada; si alguna es de otra persona, 409 con «La está usando otra persona: no se puede descartar hasta que la cierre o caduque.» En el frontend, si la urgencia descartada es la abierta en el store, `reset()`. Tests de los dos casos.
- [ ] **Informe corto** (§4.9): identificador («Urgencia dd/mm hh:mm · ref XXXXXXXX», 8 primeros caracteres del id de sesión), «Abierta: … · Generado: …», aviso de datos incompletos con `missing_inputs` (sin cifras), «No medido: márcalo en el flujo completo» en cuello/DNR/AR, y una imagen: `ShortReportRequest.screenshot_png_b64: str | None` pintada a media página si llega (mismo tratamiento y límites que `ReportRequest.screenshot_png_b64`); maquetación con la cabecera y estilos del informe completo (`ReportGenerator`: colores y tipos), recomendación destacada. En PantallaUnica y ReportPanel, «Informe corto» envía la captura del visor con el mismo mecanismo que el informe completo (búscalo en `ReportPanel`). Tests: el texto contiene la referencia y las dos horas; con imagen el PDF lleva una imagen y sigue en una página; sin imagen también.
- [ ] Contrato regenerado; commit(s).

### Task 3: Pasada visual — cabecera, etapas y espera

**Files:** `urgencia/UrgenciaPage.tsx`, `urgencia/EtapaSubida.tsx`, `urgencia/FormularioClinico.tsx`; posible `urgencia/BarraEtapas.tsx` (+ tests).

- [ ] `BarraEtapas` con el aspecto de `StepDock` (reutiliza sus clases/estilos o sus subcomponentes si se pueden; no copiar CSS): 5 etapas, estado por `paso` de `useUrgencia` y la etapa de la página; línea corta de estado (incluido «En cola»). Tests de estados.
- [ ] Cabecera: «Urgencia · Paciente sin identificar|nombre · abierta dd/mm hh:mm · mm:ss transcurridos» (reloj que avanza; hora de apertura de T2).
- [ ] Espera: visor a la izquierda en cuanto hay serie (lo que `ViewerWorkspace` pinta sin malla), columna a la derecha con el semáforo de calidad y el formulario.
- [ ] `FormularioClinico` con `Pastillas` (Roto/No roto; WFNS I–V; Fisher 1–4; «Sin dato» posible), roto en tono destructivo con tokens; mismas reglas (no roto → grados a null). Tests existentes adaptados.
- [ ] Commit.

### Task 4: Pasada visual — confirmar y resumen

**Files:** `urgencia/EtapaConfirmar.tsx`, `urgencia/SelectorLocalizacion.tsx`, `urgencia/PantallaUnica.tsx`, `urgencia/RecomendacionUrgencia.tsx` (+ tests).

- [ ] Confirmar: candidatos como botones grandes sobre el visor («n · Ø mm», el seleccionado resaltado) que seleccionan en el store como hace el visor; localización con pastillas de `siteOptions`; mismas reglas de «Continuar».
- [ ] Resumen: medidas en tarjetas `Metric` (cifra grande, margen); la que falta: «No medido · márcalo en el flujo completo»; recomendación destacada en `glass()` con etiqueta, sitio y estado («AComA · roto») y motivos; aviso de datos incompletos con `missing_inputs`; franja «Paciente sin identificar» con «Asignar paciente» dentro. Tests: aviso aparece con `missing_inputs`, no sin ellos; tarjeta «No medido»; sin «%» ni «PHASES».
- [ ] Commit.

### Task 5: Verificación

- [ ] Suites: backend afectadas + `test_urgencia_*`, `test_informe_corto.py`, `test_session_restore_state.py`; frontend `npx vitest run`, `tsc`, `lint`, `build`.
- [ ] Prueba en navegador con el dueño en la copia aislada (la hace el controlador).
- [ ] Commit si hay retoques.
