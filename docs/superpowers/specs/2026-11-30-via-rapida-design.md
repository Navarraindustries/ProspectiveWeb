# Vía rápida de urgencia — diseño

Fecha: 2026-11-30 · Estado: borrador para aprobación del dueño

## 1. Intención

Un neurocirujano que recibe de urgencia a un paciente con un aneurisma —casi
siempre roto (hemorragia subaracnoidea), a veces no roto pero que hay que valorar
ya— no puede recorrer los 8 pasos de la planificación. Necesita, en pocos minutos,
**decidir cómo se trata (clipaje o endovascular) y avisar al equipo que
corresponde** (quirófano o radiología intervencionista).

La vía rápida no sustituye a la planificación: es su arranque. El caso queda
guardado y, si se opera, se abre después en el flujo completo con todo lo hecho.

Viene de feedback clínico: «una sola pantalla, pocos minutos», para el caso roto.

## 2. Objetivos, no objetivos y anti-objetivos

**Objetivos**

- Entrada propia «⚡ Urgencia», elegida a mano por el médico.
- Subir el estudio y que la segmentación y la detección corran solas, sin pulsar nada.
- Aprovechar la espera para recoger lo clínico.
- Confirmación obligatoria de la lesión por el médico, con la localización.
- Una pantalla única con las medidas clave (con su margen), la recomendación con
  sus motivos y un informe corto en PDF.
- Arrancar **sin paciente identificado** y asignarlo después sin perder el caso.
- «Seguir en planificación completa»: abrir los 8 pasos de siempre con lo hecho.

**No objetivos (por ahora)**

- Varios aneurismas en el mismo estudio y cuál sangró: se confirma una sola lesión.
  Si hay más, se dice en pantalla y se remite al flujo completo.
- Medidas o escalas distintas según el caso: el conjunto es fijo (§5.4).
- Leer el TAC sin contraste o decidir solo si es urgencia: lo decide el médico.
- Paralelizar segmentaciones en el servidor (§7).
- Hunt-Hess: hoy no existe en el motor; se añade solo si lo confirma el clínico.

**Anti-objetivos (sería un fracaso aunque funcione)**

- Que la herramienta dé por buena una lesión sin que el médico la confirme: el
  detector solo **ordena** candidatos, no da una probabilidad.
- Que una urgencia sin asignar se pierda, o quede en un sitio donde nadie la encuentra.
- Que la vía rápida acabe siendo lenta: si un paso exige pensar o esperar sin
  necesidad, sobra.
- Duplicar datos o lógica: medidas, recomendación y casos son los mismos que en el
  flujo completo.

## 3. Cómo está hoy (lo que se reutiliza)

| Pieza | Dónde | Estado |
|---|---|---|
| Subida DICOM | `POST /api/upload` (`routers/upload.py`) | Crea la sesión; reutilizable tal cual |
| Segmentación | `POST /api/segment` (`routers/segment.py`) | Se lanza a mano; tubular por defecto; < 1 a ~3 min; **una a la vez** en el servidor (la segunda recibe 409) |
| Detección | `POST /api/detect/{session_id}` (`routers/detect.py`) | El frontend la lanza sola al abrir su paso (~1 min) y elige el candidato 0 |
| Confirmación | `components/planning/LesionConfirm.tsx` | Guarda en ground-truth; hoy no es obligatoria para seguir |
| Morfometría | `GET /api/morphometry/{session_id}` | Automática; trae `margen` (± vóxel de la malla) desde c741c3e |
| Localización | `MorphometryPanel` (`clinical.site`) | La elige el médico; la recomendación la necesita |
| Decisión | `POST /api/treatment-decision` (`routers/treatment.py`) | `is_ruptured`, `patient_age`, `wfns_grade`, `fisher_grade`, `location`…; roto suma a favor de endovascular y activa el modelo JSDB |
| Informe | `POST /api/report` (`routers/report.py`) | Solo el PDF completo (23 secciones) |
| Guardar | `POST /api/save` (`routers/session_state.py`) | Manual; `patient_id` opcional |
| Adjuntar | `routers/attach.py` + `AttachCaseSheet.tsx` | Liga una sesión sin paciente a uno existente o nuevo; la cabecera DICOM propone identidad; busca duplicados |
| Acceso | `services/access.py::can_access_session` | Sin paciente: solo quien la abrió, o un administrador |
| Semáforo de calidad | 19daef2 | Calidad del estudio, ya calculada al subir |

Pasos del flujo completo: `frontend/src/pipeline/steps.ts`; condiciones de paso en
`stepGate.ts`. La página de Pacientes (`pages/Patients.tsx`) tiene arriba «Nuevo
paciente», «Nuevo caso» y «Prueba rápida sin paciente».

## 4. Enfoques considerados

- **A. Pantalla de urgencia propia sobre el mismo caso (elegido).** Página nueva
  con tres momentos (subir → confirmar → pantalla única), apoyada en los mismos
  endpoints y la misma sesión. El médico ve justo lo que pidió, sin los visores de
  cada paso. Coste: una pantalla más que mantener.
- **B. Modo urgencia dentro de los 8 pasos.** El flujo de siempre avanza solo y
  para en confirmación y localización. Casi sin interfaz nueva, pero el médico sigue
  en el marco de 8 pasos cargando cada visor, y la vía rápida hereda cada cambio
  del flujo largo: tiende a volverse lenta. Descartado.
- **Automatización total (estudio → informe sin intervención).** Descartado:
  choca con la confirmación obligatoria.

El dueño eligió **A** y que se pueda **arrancar sin paciente identificado**.

## 5. Diseño

### 5.1 Entrada

En Pacientes, una acción nueva, la primera y destacada:

```
Pacientes          [ ⚡ Urgencia ]  Nuevo paciente  Nuevo caso  Prueba rápida
```

También en la paleta ⌘K («Urgencia»). No pide paciente: abre la vista de urgencia
con una sesión nueva.

### 5.2 Los tres momentos

```
⚡ Urgencia ─► 1. Sube estudio ─► (segmenta + detecta solo) ─► 2. Confirma lesión ─► 3. Pantalla única
                    │                                                                     │
                    └── mientras espera: roto · WFNS · Fisher · edad          «Seguir en planificación completa»
                                                                                          ▼
                                                                         los 8 pasos de siempre, con lo hecho
```

**1. Subir y esperar.** Al terminar la subida arranca la segmentación con los
valores por defecto del flujo completo y, al acabar, la detección. Mientras corre:

- Progreso por etapas (subida, segmentación, detección), con el semáforo de
  calidad del estudio en cuanto se conoce.
- Formulario clínico corto: ¿roto? (sí/no, obligatorio), WFNS y Fisher (solo si
  roto), edad (opcional; se propone desde la cabecera DICOM si viene).
- Si el servidor está ocupado con otra segmentación, se dice («en cola: otra
  segmentación en curso») y se reintenta solo, no se muestra un error.
- Si la segmentación o la detección fallan o no hay candidatos: mensaje claro y
  botón «Abrir en planificación completa» para resolverlo a mano.

**2. Confirmar la lesión.** Visor 3D de la malla con los candidatos numerados por
orden del detector. El médico elige uno (o «ninguno es el aneurisma» → flujo
completo) y marca la localización. Sin las dos cosas no se avanza. El candidato
confirmado es el que se mide (hoy confirmación y candidato medido van por
separado: aquí van juntos). La confirmación debe sobrevivir a «Reanudar», que da
a la sesión otro identificador: hoy ya se busca por el linaje de sesiones
(`session_lineage`), y un test lo fija.
*Decisión del autor:* como el detector no da probabilidad, no se intenta decir
cuántos candidatos «plausibles» quedan; la pantalla única dice siempre, en
neutro, «se ha confirmado una lesión; si sospechas más de un aneurisma,
revísalo en el flujo completo».

**3. Pantalla única.**

```
┌ Urgencia · Paciente sin identificar · 30/11 14:05 · ATC 0,5 mm · calidad: buena ┐
│  [3D del aneurisma confirmado]     Localización: AComA                          │
│                                    Roto · WFNS II · Fisher 3 · 64 años          │
│  Ø máx 7,2 ± 0,5 mm   Cuello 3,1 ± 0,5 mm   DNR 1,9 ± 0,4   AR 2,1 ± 0,4        │
│  Recomendación: favorece endovascular                                           │
│    · roto  · cuello estrecho  · localización anterior                           │
│  [Asignar paciente]  [Informe corto PDF]  [Seguir en planificación completa →]  │
└─────────────────────────────────────────────────────────────────────────────────┘
```

Si se cambia algo de lo clínico (roto, grados, edad, localización), la
recomendación se recalcula al momento.

*Decisiones del autor:*

- **Sin cifras de riesgo.** La recomendación se muestra con sus motivos, como en
  Decisión, sin puntuaciones ni el riesgo JSDB por vía en número: se quitaron
  del motor para que no se leyeran como probabilidades. Revisable cuando
  conteste el clínico.
- **Decisión del equipo, opcional.** Un selector «Decisión del equipo» (clipaje
  / endovascular / otra) bajo la recomendación, que guarda en los campos que ya
  existen (`team_decision`, `decided_by`). Opcional: no frena la urgencia. Sale
  en el informe corto si se rellenó.
- **«Avisar al equipo» lo hace el médico** con el informe corto delante. La app
  no envía correos ni mensajes: no hay infraestructura y chocaría con no sacar
  datos del paciente a servicios externos.

### 5.3 Paciente sin identificar

- La sesión arranca sin paciente y con la marca `urgencia`. En pantalla se
  llama «Paciente sin identificar · urgencia dd/mm hh:mm».
- Aviso fijo en la vista de urgencia mientras no tenga paciente, con «Asignar
  paciente», que abre el `AttachCaseSheet` de siempre: la cabecera propone,
  el médico confirma, se buscan duplicados.
- **Guardado automático desde el principio** (*decisión del autor*): la sesión
  se guarda sola en cuanto termina la subida, y otra vez al confirmar la lesión
  y al llegar a la pantalla única. Una sesión viva sin guardar se purga a las
  24 h (`SESSION_TTL_HOURS`); una urgencia que falla o se abandona antes de
  confirmar también tiene que quedar registrada.
- **Lista «Urgencias sin asignar»** en Pacientes, encima de la lista de
  pacientes y solo si hay alguna: hora, estado («sin segmentar», «sin
  confirmar», «lista»; se deduce de lo guardado, así que un fallo o un abandono
  se ve como el paso en que se quedó), calidad, y Ø máx y recomendación cuando
  existan; «Abrir» / «Descartar» (descartar la borra, con confirmación).
  Asignar se hace dentro de la urgencia: necesita la sesión viva para archivar
  el DICOM. Desaparece de
  ahí al asignarse. Hoy `list_sessions` excluye las sesiones sin paciente para
  quien no es administrador: hace falta una consulta nueva.
- **Hueco de acceso a cerrar:** `restore` usa `require_patient`, que deja pasar
  cualquier sesión con paciente nulo; quien conozca el identificador de una
  sesión sin paciente puede reanudarla. Con urgencias guardadas sin paciente
  esto deja de ser un caso raro: `restore` (y lo que lea sesiones sin paciente)
  pasa a usar la regla de §8.
- **Dueño tras asignar** (*decisión del autor*): el paciente nuevo queda, como
  hoy, de quien asigna (`created_by`); si quien asigna no es quien abrió la
  urgencia, a este se le comparte el paciente automáticamente, para que nadie
  pierda el acceso a un caso que empezó.
- **Roles** (*decisión del autor*): pueden lanzar y confirmar una urgencia los
  mismos roles que hoy pueden planificar; el informe corto dice quién confirmó.
- Quién ve esa lista: ver §8.

### 5.4 Medidas de la pantalla única (conjunto fijo)

Ø máximo, cuello, DNR (domo/cuello), AR (altura/cuello), cada una con su margen
cuando lo hay, y la localización. Es lo que pesa en la decisión clip/endovascular.
Ampliable cuando conteste el clínico, sin rehacer la pantalla.

### 5.5 Informe corto

Un PDF de una página, generado en el backend junto al completo (mismo
`routers/report.py`, endpoint propio), con: identificación (o «sin identificar»),
fecha y hora, estudio y calidad, lesión confirmada (localización y por quién),
las medidas de §5.4 con margen, los datos clínicos, la recomendación con sus
motivos, y la advertencia de que es una ayuda a la decisión. Disponible también
desde el paso Informe del flujo completo.

### 5.6 Paso al flujo completo

«Seguir en planificación completa» abre el quirófano sobre la misma sesión. Carga,
Segmentación, Detección, Morfometría y Decisión aparecen hechos, con los datos
clínicos ya puestos en Decisión, y entra en Dispositivos. En las listas, el caso
lleva la etiqueta «Urgencia», y «Reanudar» lo abre donde se quedó (vista de
urgencia si no pasó al flujo completo).

## 6. Restricciones

- Mismo backend y mismos cálculos: nada de fórmulas o reglas duplicadas para la
  vía rápida.
- La confirmación de lesión es obligatoria; ningún resultado de la pantalla única
  se muestra sin ella.
- La foto o los datos del paciente no salen a servicios externos (como en todo
  Prospective).
- Repositorio público: sin nombres de instituciones ni datos de pacientes en
  código, tests o capturas.
- Interfaz en español, con los mismos componentes y estilo del resto de la app
  (`Metric`, botones, hojas).

## 7. Riesgos conocidos

- **Una segmentación a la vez.** Dos urgencias simultáneas: la segunda espera en
  cola. Aceptable para un piloto; no para un hospital. Fuera de alcance.
- **Recarga en el flujo completo.** Hoy, tras recargar, Decisión pierde su marca
  de hecho. Si la vía rápida entra al flujo completo con Decisión «hecha», debe
  sobrevivir a una recarga: corregirlo como parte de este trabajo.
- **«Reanudar» falla en silencio con 409.** Visto en la copia aislada. Con
  urgencias que se reabren, conviene que diga por qué.

## 8. Decidido por el dueño / pendiente

Decidido:

- Enfoque A.
- Arranque sin paciente identificado.
- **Quién ve y abre las urgencias sin asignar: quien la abrió y los
  administradores.** Es la regla de `can_access_session`, y se aplica a la lista
  nueva, a `restore` y a todo lo que lea o reanude una sesión sin paciente. Si el
  médico cambia de turno, el siguiente no la ve hasta que se asigne el paciente;
  desde ahí se comparte como cualquier paciente. Un grupo de guardia queda fuera
  de alcance.

Pendiente del clínico (no bloquea; los valores de §5.4 y §5.2 son la propuesta):
qué medidas, qué escalas (Hunt-Hess), tiempo aceptable, modalidad en urgencias
(ATC, angio-RM, 3DRA), contenido y destinatario del informe corto, y si los no
rotos pasan por aquí.

## 9. Lo que queda al constructor

- Dónde vive la orquestación (subida → segmentación → detección): en el
  frontend de la vista de urgencia o en un endpoint del backend que la encadene.
- Cómo se guarda la marca `urgencia` (campo en la sesión o en el estado guardado)
  y su migración.
- Disposición fina de las pantallas, dentro del estilo de la app.
- Maquetación del PDF corto.
- Reparto en tareas y orden.
