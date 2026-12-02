/* PROSPECTIVE Web — root: splash → Login/Signup → Pacientes → Sesión → administración.
   Las pantallas de gestión se envuelven cada una en el shell (barra lateral y
   superior, components/shell); el espacio de trabajo conserva su barra superior propia. */

import { ForcePasswordChange } from "./components/ForcePasswordChange";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { OnboardingProvider } from "./onboarding/OnboardingProvider";
import { glide, glideTransition, motion, useReducedMotion } from "./motion";
import { glass } from "./styles/glass";
import { useBlocker, useLocation, useNavigate } from "react-router-dom";
import { api } from "./api/client";
import type { PatientSummary, StudyCard, StudySummary } from "./api/types";
import { Login } from "./pages/Login";
import { Signup } from "./pages/Signup";
import { Patients } from "./pages/Patients";
import { alDescartarUrgencia } from "./urgencia/descartada";
import { PatientPage } from "./pages/PatientPage";
import { Studies } from "./pages/Studies";
import { Workspace } from "./pages/Workspace";
import { PendingRequests } from "./pages/PendingRequests";
import { UsersAdmin } from "./pages/UsersAdmin";
import { AuditTrail } from "./pages/AuditTrail";
import { UrgenciaPage } from "./urgencia/UrgenciaPage";
import { UnsavedExitDialog } from "./components/UnsavedExitDialog";
import { LoadingScreen } from "./components/LoadingScreen";
import { AuthProvider, alCerrarSesion, useAuth } from "./store/auth";
import { clearReportDrafts } from "./components/planning/reportDraft";
import { olvidarIvus } from "./vtk/hud/HudIvus";
import { PlanningProvider, usePlanning } from "./store/planning";
import { NavProvider, SCREEN_PATH, patientIdFromPath, patientPath, screenFromPath } from "./store/nav";
import { ClipOrdersPage } from "./pages/ClipOrders";
import { WorkshopsPage } from "./pages/Workshops";
import type { Screen } from "./store/nav";
import { pantallaTrasRestaurar, rehydrateSession } from "./resume";
import { leerSesionViva, olvidarSesionViva, type SesionViva } from "./lib/sesionViva";
import { restoreFailure } from "./restoreFailure";
import { ServerDownBanner } from "./components/ServerDownBanner";
import { MORPHO_INVALIDATED } from "./components/planning/detectCopy";

/** FE-10: la sesión caducó con el análisis sin guardar. */
export const CADUCADA_CON_CAMBIOS = "Tu sesión caducó con cambios sin guardar: lo hecho desde el último «Guardar progreso» no se pudo guardar. Entra de nuevo y reanuda la sesión guardada.";
import { CommandPalette } from "./components/CommandPalette";
import { useRegisterCommands } from "./lib/commands";

const SOLO_OPACIDAD = { initial: { opacity: 0 }, animate: { opacity: 1 } };

/** El título de la pestaña del navegador por pantalla (UX-14). */
const TITULO_PANTALLA: Record<Screen, string> = {
  login: "Entrar",
  signup: "Crear cuenta",
  patients: "Pacientes",
  patient: "Ficha del paciente",
  studies: "Estudios",
  orders: "Pedidos de clips",
  workshops: "Talleres",
  workspace: "Planificación",
  pending: "Cuentas pendientes",
  users: "Usuarios",
  audit: "Auditoría",
  urgencia: "Urgencia",
};

function Router() {
  const { user, ready, expiredNotice, logout } = useAuth();
  const planning = usePlanning();
  const location = useLocation();
  const navigate = useNavigate();
  // The URL is the source of truth for which screen is showing, so Back/Forward,
  // a refresh and a shared link all land where the user expects.
  const screen = screenFromPath(location.pathname);
  const setScreen = useCallback(
    (s: Screen) => navigate(SCREEN_PATH[s]),
    [navigate],
  );
  // FE-5: el «Reanudar» vigente (ver resumeSession).
  const turnoReanudar = useRef(0);
  // FE-3: la época que se está reanudando. Mientras dure, el quirófano no se
  // monta: con la sesión a medio rellenar abría en el paso de la ANTERIOR (el
  // paso solo se lee al montar) y sus paneles reaccionaban a un store a medias.
  // Va atado a la época: otra sesión, una prueba rápida o salir lo anulan solos.
  const [reanudandoEpoca, setReanudandoEpoca] = useState<number | null>(null);
  const reanudando = reanudandoEpoca !== null && reanudandoEpoca === planning.epoca;
  // FE-6: al salir, o si entra otra cuenta en la misma pestaña, no queda nada
  // del paciente anterior: ni el store (nombre, medidas, decisión), ni los
  // borradores del informe, ni los cortes del IVUS en memoria. Que la sesión
  // caduque y vuelva a entrar la misma cuenta NO limpia: su trabajo sin guardar
  // sigue ahí para guardarlo.
  const limpiarRef = useRef<() => void>(() => undefined);
  limpiarRef.current = () => { planning.reset(); clearReportDrafts(); olvidarIvus(); olvidarSesionViva(); };
  useEffect(() => alCerrarSesion(() => limpiarRef.current()), []);
  const ultimoUsuario = useRef<number | null>(null);
  useEffect(() => {
    if (!user) return;
    if (ultimoUsuario.current !== null && ultimoUsuario.current !== user.id) limpiarRef.current();
    ultimoUsuario.current = user.id;
  }, [user]);
  // Paciente por el que se abre el registro de pedidos, cuando se llega desde su ficha.
  // El filtro vive en la URL (/app/pedidos?paciente=<id>): así una recarga, un
  // enlace o el «Atrás» conservan el filtro y la vuelta a la ficha. El estado
  // solo guarda el registro ya leído de ese id.
  const [ordersPatient, setOrdersPatient] = useState<PatientSummary | null>(null);
  const ordersParam = screen === "orders" ? Number(new URLSearchParams(location.search).get("paciente")) : NaN;
  const ordersQuery = screen === "orders" ? new URLSearchParams(location.search).get("q") ?? "" : "";
  const ordersPatientId = Number.isInteger(ordersParam) && ordersParam > 0 ? ordersParam : null;
  const ordersFilter = ordersPatient && ordersPatient.id === ordersPatientId ? ordersPatient : null;
  useEffect(() => {
    if (!user || ordersPatientId === null || ordersFilter) return;
    let vivo = true;
    api.listPatients()
      .then((ps) => { if (vivo) setOrdersPatient(ps.find((x) => x.id === ordersPatientId) ?? null); })
      .catch(() => { /* sin el registro, la lista se enseña entera */ });
    return () => { vivo = false; };
  }, [user, ordersPatientId, ordersFilter]);
  const reduced = useReducedMotion();
  const [toast, setToast] = useState<string | null>(null);
  // «Reintentar» del aviso de una restauración fallida (F1-25): el aviso se
  // queda hasta que se pulse, en vez de borrarse a los tres segundos.
  const [toastRetry, setToastRetry] = useState<{ forText: string; run: () => void } | null>(null);
  // Solo vale para el aviso al que pertenece: otro aviso posterior no lo hereda.
  const retryHere = toastRetry && toastRetry.forText === toast ? toastRetry.run : null;
  const [loginNotice, setLoginNotice] = useState<string | null>(null);
  // Transición de marca tras un login correcto (vídeo de carga, 2,2 s): solo
  // al entrar, no al recargar con sesión abierta.
  // `loadingIn` pasa a falso cuando la carga empieza a fundirse (la oficina entra
  // entonces, cruzándose con ella); `showLoading` sigue hasta que acaba el fundido.
  const [loadingIn, setLoadingIn] = useState(false);
  const [showLoading, setShowLoading] = useState(false);
  const [resumeStep, setResumeStep] = useState(0);
  // Leaving the pipeline throws the session away: the store resets on the next
  // patient. Saving is manual, so an accidental click on the logo — or on the
  // browser's Back button — used to cost an entire analysis without a word.
  const dirtyWorkspace = screen === "workspace" && planning.dirty;

  // useBlocker catches EVERY router navigation, including Back/Forward, which a
  // hand-rolled guard around our own click handlers could never see.
  // FE-10: con la sesión caducada (sin usuario) no se pregunta: «Guardar y
  // salir» ya no puede guardar, y el aviso salía encima de «Entrar».
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirtyWorkspace && !!user && currentLocation.pathname !== nextLocation.pathname,
  );
  // Y se dice en «Entrar» qué ha pasado con lo que no estaba guardado.
  const sucioRef = useRef(false);
  sucioRef.current = dirtyWorkspace;

  // «Cerrar sesión» con el análisis sin guardar: cerrar primero desmontaba el
  // quirófano y mataba la cookie, así que el aviso salía cuando «Guardar y
  // salir» ya no podía guardar. Ahora se sale del quirófano primero (el
  // bloqueador pregunta) y la sesión se cierra al llegar fuera.
  const cierrePendiente = useRef(false);
  const cierreVoluntario = useRef(false);
  useEffect(() => {
    if (!user && sucioRef.current && !cierreVoluntario.current) setLoginNotice(CADUCADA_CON_CAMBIOS);
  }, [user]);
  const salir = useCallback(() => {
    if (dirtyWorkspace) {
      cierrePendiente.current = true;
      navigate(SCREEN_PATH.patients);
      return;
    }
    cierreVoluntario.current = true;
    logout();
    navigate(SCREEN_PATH.login);
  }, [dirtyWorkspace, logout, navigate]);
  useEffect(() => {
    if (!cierrePendiente.current || screen === "workspace") return;
    cierrePendiente.current = false;
    cierreVoluntario.current = true;
    logout();
    navigate(SCREEN_PATH.login);
  }, [screen, logout, navigate]);

  useEffect(() => {
    if (!dirtyWorkspace) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirtyWorkspace]);

  // When logged out, only login/signup are reachable.
  const loggedOut: Screen = screen === "signup" ? "signup" : "login";
  const effective: Screen = user ? (screen === "login" || screen === "signup" ? "patients" : screen) : loggedOut;
  // La ficha lleva el id en la URL; el resto de pantallas, su ruta fija.
  const patientId = effective === "patient" ? patientIdFromPath(location.pathname) : null;
  const effectivePath = patientId !== null ? patientPath(patientId) : SCREEN_PATH[effective];
  // UX-14: cada pestaña del navegador decía «Prospective». Sin el nombre del
  // paciente: el título se ve en la barra de tareas y queda en el historial.
  useEffect(() => {
    document.title = `${TITULO_PANTALLA[effective]} · PROSPECTIVE`;
  }, [effective]);

  // Keep the URL honest when the effective screen differs from the one the path
  // names — a logged-out visitor deep-linking to /app/sesion, bare /app, or a
  // ruta antigua que screenFromPath aún reconoce (/app/solicitudes →
  // /app/cuentas-pendientes, F2).
  // `replace`, not push: this correction must not become a Back destination.
  // Quien abre un enlace de la aplicación sin sesión (o con ella caducada) pasa
  // por «Entrar»; al entrar vuelve a la pantalla que pedía, no a la lista. El
  // quirófano no cuenta: sin su sesión de trabajo abriría vacío.
  const destinoTrasEntrar = useRef<string | null>(null);
  useEffect(() => {
    if (!ready) return;
    const enEntrada = screen === "login" || screen === "signup";
    if (enEntrada) cierreVoluntario.current = false;
    if (effectivePath !== location.pathname) {
      // Quien cierra la sesión a propósito no deja destino para el siguiente.
      if (!user && !enEntrada && screen !== "workspace" && !cierreVoluntario.current)
        destinoTrasEntrar.current = location.pathname + location.search;
      // Con sesión y aún en «Entrar»: es el momento de volver a lo que se pedía.
      const destino = user && enEntrada ? destinoTrasEntrar.current : null;
      if (destino) destinoTrasEntrar.current = null;
      navigate(destino ?? effectivePath, { replace: true });
    }
  }, [ready, user, screen, effectivePath, location.pathname, location.search, navigate]);

  // Empezar sin paciente: subir el DICOM y usar el pipeline ya, y decidir
  // después si se guarda («Adjuntar a un caso», en la barra del pipeline).
  const startWithoutPatient = useCallback(() => {
    planning.reset();
    setResumeStep(0);
    setScreen("workspace");
  }, [planning, setScreen]);

  // Vía rápida de urgencia: sesión nueva, sin paciente, en su pantalla. La
  // marca del store es lo que la pantalla de urgencia adopta. Va sin hora: la
  // de apertura (la de su etiqueta y su cabecera) es la de soltar el estudio.
  const startUrgencia = useCallback(() => {
    planning.reset();
    planning.marcarUrgencia(null);
    setScreen("urgencia");
  }, [planning, setScreen]);

  // «Prueba rápida» y «Reanudar · X» cambian de sesión sin cambiar de ruta: el
  // bloqueador no las ve. Con el análisis sin guardar, la paleta las deshabilita.
  const bloqueoPipeline = dirtyWorkspace ? "Guarda o descarta los cambios del análisis antes" : undefined;

  // Mandos globales de la paleta ⌘K; los `run` se leen siempre de la última pasada.
  useRegisterCommands("app", user ? [
    { id: "nuevo-paciente", group: "acciones", label: "Nuevo paciente", run: () => navigate(`${SCREEN_PATH.patients}?nuevo=paciente`) },
    { id: "nuevo-caso", group: "acciones", label: "Nuevo caso", run: () => navigate(`${SCREEN_PATH.patients}?nuevo=caso`) },
    {
      id: "prueba-rapida", group: "acciones", label: "Prueba rápida sin paciente",
      hint: bloqueoPipeline, disabled: !!bloqueoPipeline, run: startWithoutPatient,
    },
    {
      id: "urgencia", group: "acciones", label: "Urgencia",
      hint: bloqueoPipeline, disabled: !!bloqueoPipeline, run: startUrgencia,
    },
  ] : []);

  // FE-9: al recargar en el quirófano, el store está vacío pero la sesión de
  // esta pestaña sigue viva en el servidor: se vuelve a abrir en el paso en que
  // estaba, sin copiarla. Si ya no está (caducó), se dice y se va a Pacientes.
  const reabriendo = useRef(false);
  const reabrirSesion = useCallback(async (viva: SesionViva) => {
    setToast("Recuperando la sesión en curso…");
    try {
      const [r, pacientes] = await Promise.all([
        api.reopenSession(viva.sessionId, viva.paso),
        viva.patientId !== null ? api.listPatients().catch(() => []) : Promise.resolve([]),
      ]);
      planning.reset();
      const epoca = planning.epocaActual();
      setReanudandoEpoca(epoca);
      planning.setAnnotationsLoadState("pendiente");
      planning.setPatient(pacientes.find((x) => x.id === (r.patient_id ?? viva.patientId)) ?? null);
      const { step, faltan = [] } = await rehydrateSession(planning, r);
      if (planning.epocaActual() !== epoca) return;
      setResumeStep(step);
      setReanudandoEpoca(null);
      if (faltan.length) {
        setToast(`No se pudo cargar ${faltan.join(" ni ")} de esta sesión. Vuelve a ese paso para repetirlo.`);
        setTimeout(() => setToast(null), 8000);
      } else {
        setToast(null);
      }
    } catch (e) {
      olvidarSesionViva();
      setReanudandoEpoca(null);
      setToast(e instanceof Error && e.message ? e.message : "No se pudo recuperar la sesión en curso.");
      setTimeout(() => setToast(null), 8000);
      setScreen("patients");
    }
  }, [planning, setScreen]);
  useEffect(() => {
    if (!ready || !user || screen !== "workspace" || planning.sessionId || reabriendo.current) return;
    const viva = leerSesionViva();
    if (!viva || viva.userId !== user.id) return;
    reabriendo.current = true;
    void reabrirSesion(viva);
  }, [ready, user, screen, planning.sessionId, reabrirSesion]);

  if (!ready) return null; // restoring stored token
  // Con la contraseña inicial el servidor responde 403 a todo: una sola
  // pantalla que lo dice, en vez de un error en cada panel.
  if (user?.must_change_password) return <ForcePasswordChange />;

  // Enter the pipeline for a clinical case: patient + case are known upfront, so
  // the upload panel no longer has to ask which case the DICOM belongs to.
  const planCase = (study: StudySummary, p: PatientSummary) => {
    planning.reset();
    planning.setPatient(p);
    planning.setCase(study.id, study.dx_principal || study.description || `Caso ${study.id}`);
    setResumeStep(0);
    setScreen("workspace");
  };

  // Open an archived study from the gallery: its DICOM is copied back into a
  // fresh session and the pipeline starts at step 1 with the volume loaded.
  const openStudy = async (study: StudyCard) => {
    setToast("Abriendo estudio…");
    try {
      const r = await api.openStudy(study.id);
      const patients = await api.listPatients();
      const p = patients.find((x) => x.id === study.patient_id) ?? null;
      planning.reset();
      planning.setPatient(p);
      planning.setCase(study.case_id || null, study.dx_principal || study.description);
      planning.setImagingStudyId(study.id);
      planning.setSession(r.session_id);
      // The backend already activated the best series; mirror it so step 1 shows
      // the study (without this the panel looks empty and "Continuar" is off).
      planning.setSeries(r.series[0] ?? null);
      planning.setSeriesList(r.series);
      setResumeStep(0);
      setToast(null);
      setScreen("workspace");
    } catch (e) {
      setToast(e instanceof Error ? e.message : "No se pudo abrir el estudio. Vuelve a intentarlo.");
      setTimeout(() => setToast(null), 3000);
    }
  };

  // Resume a saved study session: restore its files into a fresh live session,
  // rehydrate the store from what came back (src/resume.ts), and open the
  // workspace at the step it was saved on.
  // Devuelve el fallo (o null) además de avisarlo en el aviso flotante: «Abrir
  // el caso» de Pedidos lo enseña también junto al botón (F2-54).
  const resumeSession = async (
    sessionId: string, p: PatientSummary | null, quiet = false,
  ): Promise<unknown> => {
    setToastRetry(null);
    setToast("Restaurando sesión…");
    // FE-5: cada «Reanudar» toma turno. Si se pulsa otro mientras este espera
    // (la copia tarda hasta dos minutos), gana el último y este no toca nada.
    const turno = ++turnoReanudar.current;
    try {
      const r = await api.restoreSession(sessionId);
      if (turno !== turnoReanudar.current) return null;
      planning.reset();
      const epoca = planning.epocaActual();
      setReanudandoEpoca(epoca);
      // Hasta que llegue su lista, el [] del store no es el de la sesión.
      planning.setAnnotationsLoadState("pendiente");
      planning.setPatient(p);
      // Todo lo que vuelve con la sesión —también la decisión, el corredor, los
      // clips editables, la ventana y los enlaces del informe— y sin rehacer la
      // detección (familia S). Deja la sesión sin cambios pendientes.
      const { step, invalidated, faltan = [] } = await rehydrateSession(planning, r);
      // Otra sesión empezó mientras tanto: es ella la que manda en la pantalla.
      if (planning.epocaActual() !== epoca) return null;
      // En el mismo render: el quirófano se monta ya con el paso de ESTA sesión.
      setResumeStep(step);
      setReanudandoEpoca(null);
      if (invalidated) {
        setToast(MORPHO_INVALIDATED);
        setTimeout(() => setToast(null), 5000);
      } else if (faltan.length) {
        // FE-13: se dice qué no llegó; el paso se puede repetir desde ahí.
        setToast(`No se pudo cargar ${faltan.join(" ni ")} de esta sesión. Vuelve a ese paso para repetirlo.`);
        setTimeout(() => setToast(null), 8000);
      } else {
        setToast(null);
      }
      // Una urgencia sin informe vuelve a su pantalla única; el store ya está lleno.
      setScreen(pantallaTrasRestaurar(r));
      return null;
    } catch (e) {
      // Sin respuesta (pasado el límite del cliente) o con la copia caída en
      // el servidor, la guardada sigue en disco: se dice y se ofrece repetir.
      // «Abrir el caso» de Pedidos enseña el 404 junto a su botón: sin aviso doble.
      if (turno !== turnoReanudar.current) return null;   // ya se pidió otra
      setReanudandoEpoca(null);
      if (quiet && (e as { status?: number })?.status === 404) { setToast(null); return e; }
      const { text, retry } = restoreFailure(e);
      setToast(text);
      if (retry) setToastRetry({ forText: text, run: () => void resumeSession(sessionId, p) });
      else setTimeout(() => setToast(null), 3000);
      return e;
    }
  };

  // F2-54: reabre la sesión que generó un pedido. resumeSession necesita el
  // registro del paciente; una sesión suelta (sin paciente) no tiene a quién
  // abrirse y no existe otro camino de reanudación, así que se dice.
  const openOrderSession = async (sessionId: string, patientId: number | null) => {
    if (patientId == null)
      throw new Error("Esta sesión no tiene paciente: ábrela desde Estudios");
    const patients = await api.listPatients();
    const p = patients.find((x) => x.id === patientId);
    if (!p) throw new Error("No se encontró el paciente de este pedido");
    const failure = await resumeSession(sessionId, p, true);
    if (failure) throw failure;
  };

  // Resuming straight from a gallery card: the card knows its session, but
  // resumeSession needs the patient record the workspace header reads from.
  const resumeStudySession = async (study: StudyCard) => {
    if (!study.resumable_session_id) return void openStudy(study);
    try {
      const patients = await api.listPatients();
      const p = patients.find((x) => x.id === study.patient_id);
      if (!p) {
        setToast("No se encontró el paciente de este estudio");
        setTimeout(() => setToast(null), 3000);
        return;
      }
      await resumeSession(study.resumable_session_id, p);
    } catch (e) {
      setToast(e instanceof Error ? e.message : "No se pudo reanudar la sesión. Vuelve a intentarlo.");
      setTimeout(() => setToast(null), 3000);
    }
  };

  // Al terminar se vuelve a la ficha del paciente, donde queda la sesión recién
  // guardada; sin paciente (prueba rápida), a la lista, y sin decir «vinculada».
  const finish = () => {
    const p = planning.patient;
    setToast(p ? "✓ Sesión guardada en la ficha del paciente" : "✓ Sesión guardada, sin paciente");
    setTimeout(() => {
      setToast(null);
      navigate(p ? patientPath(p.id) : SCREEN_PATH.patients);
    }, 1600);
  };

  let view;
  if (effective === "login")
    // A session that expired mid-study explains itself on the login screen.
    view = (
      <Login
        // Adónde se va lo decide la corrección de URL de arriba (destino pedido o Pacientes).
        onLogin={() => { setLoadingIn(true); setShowLoading(true); }}
        onSignup={() => setScreen("signup")}
        notice={loginNotice ?? expiredNotice}
        noticeTone={loginNotice === CADUCADA_CON_CAMBIOS || (!loginNotice && expiredNotice) ? "warning" : "success"}
      />
    );
  else if (effective === "signup")
    view = (
      <Signup
        onBack={() => { setLoginNotice(null); setScreen("login"); }}
        onDone={(msg) => { setLoginNotice(msg); setScreen("login"); }}
      />
    );
  else if (effective === "patients")
    view = (
      <Patients
        onResume={resumeSession}
        onPlanCase={planCase}
        onStartWithoutPatient={startWithoutPatient}
        onUrgencia={startUrgencia}
        onUrgenciaDescartada={(sid, vivas) => alDescartarUrgencia(planning, sid, vivas)}
      />
    );
  else if (effective === "patient" && patientId !== null)
    view = (
      <PatientPage
        key={patientId}
        patientId={patientId}
        onResume={resumeSession}
        onPlanCase={planCase}
        onOpenStudy={(s) => void openStudy(s)}
        onOpenOrders={(p) => { setOrdersPatient(p); navigate(`${SCREEN_PATH.orders}?paciente=${p.id}`); }}
      />
    );
  else if (effective === "studies")
    view = (
      <Studies
        onOpen={(s) => void openStudy(s)}
        onResume={(s) => resumeStudySession(s)}
        onOpenPatient={(id) => navigate(patientPath(id))}
        onNew={startWithoutPatient}
      />
    );
  else if (effective === "orders")
    view = (
      <ClipOrdersPage
        // La clave remonta la vista si cambia la búsqueda de la URL (enlace desde Talleres).
        key={`pedidos-${ordersQuery}`}
        initialQuery={ordersQuery}
        patientFilter={ordersFilter}
        onClearPatient={() => navigate(SCREEN_PATH.orders)}
        onCrumbPatients={() => navigate(SCREEN_PATH.patients)}
        onOpenSession={openOrderSession}
        // F2-27: se llega aquí desde la ficha con el paciente fijado; la vuelta
        // reabre esa ficha (/app/pacientes/<id>), no la lista.
        onBackToPatient={ordersFilter
          ? () => navigate(patientPath(ordersFilter.id))
          : undefined}
      />
    );
  else if (effective === "workshops") view = <WorkshopsPage />;
  else if (effective === "pending") view = <PendingRequests onBack={() => setScreen("patients")} />;
  else if (effective === "users") view = <UsersAdmin onBack={() => setScreen("patients")} />;
  else if (effective === "urgencia")
    view = (
      <UrgenciaPage
        // «Seguir en planificación completa»: Dispositivos, con Decisión hecha.
        onContinuar={() => { setResumeStep(5); setScreen("workspace"); }}
        // Las salidas por fallo: Segmentación (sin malla) o Detección (con ella).
        onAbrirCompleto={(paso) => { setResumeStep(paso); setScreen("workspace"); }}
        onSalir={() => setScreen("patients")}
      />
    );
  else if (effective === "audit") view = <AuditTrail onBack={() => setScreen("patients")} />;
  // Fondo del quirófano, vacío, con el aviso «Restaurando sesión…» encima.
  else if (reanudando) view = <div className="h-screen w-screen bg-black" aria-busy="true" />;
  else
    view = (
      <Workspace
        // FE-3: otra sesión es otro quirófano. Sin esta clave, «Reanudar · B»
        // desde la paleta dejaba montado el panel de A con su PDF y sus notas.
        key={planning.epoca}
        initialStep={resumeStep}
        onBack={() => setScreen("patients")}
        onOpenPatient={() => navigate(planning.patient ? patientPath(planning.patient.id) : SCREEN_PATH.patients)}
        onFinish={finish}
        aviso={toast ? {
          texto: toast,
          retry: retryHere ? () => { setToastRetry(null); retryHere(); } : undefined,
          onClose: () => { setToastRetry(null); setToast(null); },
        } : null}
      />
    );

  // El onboarding solo envuelve la app con sesión y ya sin cambio de contraseña
  // pendiente (la puerta de arriba devuelve antes); con la sesión cerrada, no.
  const Onboarding = user ? OnboardingProvider : Fragment;
  return (
    <Onboarding>
    <NavProvider value={{
      // La ficha cuenta como «Pacientes» para el resalte de la barra lateral.
      screen: effective === "patient" ? "patients" : effective,
      // F1-94: la entrada del menú abre la lista entera; el filtro por paciente
      // solo lo fija «Pedidos» de la ficha, que no pasa por aquí.
      go: setScreen,
      bloqueoPipeline,
      salir,
    }}>
    <div style={{ height: "100%", position: "relative" }}>
      {/* Mientras dura la carga la oficina espera oculta bajo ella; al acabar entra
          una vez con «glide» (solo opacidad con movimiento reducido). `initial={false}`:
          quien recarga con la sesión abierta no ve ninguna entrada. En reposo el
          transform es «none», así que los elementos fixed de dentro no cambian. */}
      <motion.div
        key="oficina"
        variants={reduced ? SOLO_OPACIDAD : glide}
        initial={false}
        animate={loadingIn ? "initial" : "animate"}
        transition={reduced ? { duration: 0.15 } : glideTransition}
        style={{ height: "100%" }}
      >
        {view}
      </motion.div>
      {user && (
        <CommandPalette
          onOpenPatient={(id) => navigate(patientPath(id))}
          onResume={(sid, p) => void resumeSession(sid, p)}
          reanudarBloqueado={bloqueoPipeline}
        />
      )}
      {showLoading && <LoadingScreen onFading={() => setLoadingIn(false)} onDone={() => setShowLoading(false)} />}
      <UnsavedExitDialog
        open={blocker.state === "blocked"}
        hasPatient={!!planning.patient}
        attached={!!planning.imagingStudyId}
        onStay={() => { cierrePendiente.current = false; blocker.reset?.(); }}
        onLeave={() => blocker.proceed?.()}
        saveNow={planning.saveNow}
      />
      <ServerDownBanner />
      {toast && (effective !== "workspace" || reanudando) && (
        // Contenedor fijo que centra (o alinea) el aviso: así el transform del glide no pelea con el centrado.
        // En el pipeline no se pinta aquí: va como un toast más del apilado de Workspace.
        <div
          style={{
            position: "fixed",
            zIndex: "var(--capa-aviso)",
            pointerEvents: "none",
            display: "flex",
            left: 0,
            right: 0,
            bottom: 24,
            paddingRight: 24,
            justifyContent: "flex-end",
          }}
        >
        <motion.div
          // UX-17: sin rol, un lector de pantalla no anunciaba el aviso.
          role={retryHere ? "alert" : "status"}
          data-glass
          variants={glide}
          initial="initial"
          animate="animate"
          transition={reduced ? { duration: 0 } : glideTransition}
          style={{
            ...glass("dense"),
            pointerEvents: "auto",
            maxWidth: "min(480px, calc(100vw - 48px))",
            color: "var(--foreground)",
            padding: "12px 22px",
            borderRadius: "var(--radius-full)",
            fontSize: 13,
            fontWeight: 600,
          }}
        >
          {toast}
          {retryHere && (
            <>
              <button
                type="button"
                onClick={() => { setToastRetry(null); retryHere(); }}
                style={{ marginLeft: 14, background: "transparent", color: "inherit", border: "1px solid currentColor", borderRadius: "var(--radius-sm)", padding: "3px 10px", font: "inherit", cursor: "pointer" }}
              >
                Reintentar
              </button>
              <button
                type="button"
                aria-label="Cerrar aviso"
                onClick={() => { setToastRetry(null); setToast(null); }}
                style={{ marginLeft: 6, background: "transparent", color: "inherit", border: "none", font: "inherit", cursor: "pointer" }}
              >
                ×
              </button>
            </>
          )}
        </motion.div>
        </div>
      )}
    </div>
    </NavProvider>
    </Onboarding>
  );
}

export default function App() {
  // Sin vídeo de marca al entrar (F2-1): volvía en cada pestaña nueva y también
  // al abrir /app directo, y para quien entra a diario era solo espera.
  return (
    <AuthProvider>
      <PlanningProvider>
        <Router />
      </PlanningProvider>
    </AuthProvider>
  );
}
