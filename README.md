<h1 align="center">PROSPECTIVE Web</h1>

<p align="center">
  <b>Planificación asistida por computador de la cirugía de aneurismas cerebrales, en el navegador.</b><br>
  Se sube un estudio DICOM y se obtiene el modelo vascular en 3D, la lesión localizada y medida,<br>
  la comparación entre clipaje y tratamiento endovascular, los dispositivos ajustados y el informe.
</p>

<p align="center">
  <img alt="Pruebas de backend" src="https://img.shields.io/badge/pruebas%20backend-2601-2ea44f">
  <img alt="Archivos de pruebas de frontend" src="https://img.shields.io/badge/pruebas%20frontend-312%20archivos-2ea44f">
  <img alt="API" src="https://img.shields.io/badge/API-184%20operaciones-1f6feb">
  <img alt="Python" src="https://img.shields.io/badge/python-3.11%2B-3776ab">
  <img alt="React" src="https://img.shields.io/badge/react-19-61dafb">
  <img alt="IA" src="https://img.shields.io/badge/detector%20de%20IA-en%20desarrollo-f59e0b">
</p>

> Backend en FastAPI (VTK · SimpleITK · pydicom) y frontend en React/TypeScript con
> visores 3D y MPR en tiempo real: la versión web de la aplicación de escritorio PROSPECTIVE.

| | |
|---|---|
| **Qué hace hoy** | El flujo completo de planificación en ocho pasos, registro de pacientes, archivo de estudios, sesiones que se retoman, roles y una cadena de auditoría a prueba de manipulación |
| **Novedades de noviembre de 2026** | Luz que queda tras el clip, porosidad del flow diverter y despliegue en tres clics, métricas de sección en el SONAR, cuello con todo el detalle, curvatura del vaso portador y un filtro de cerebro para el detector |
| **En desarrollo** | Un detector de aneurismas con IA y un modelo de vasos que separa arterias de venas, entrenados con datasets públicos: ver [Hoja de ruta de IA](#hoja-de-ruta-de-ia-detector-y-modelo-de-vasos) |

---

## Table of Contents

- [Overview](#overview)
- [Status](#status)
- [Hoja de ruta de IA: detector y modelo de vasos](#hoja-de-ruta-de-ia-detector-y-modelo-de-vasos)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Running the App](#running-the-app)
- [Identity and shell](#identity-and-shell)
- [Atajos de teclado](#atajos-de-teclado)
- [Herramientas del visor y de los paneles](#herramientas-del-visor-y-de-los-paneles)
- [Environment Variables](#environment-variables)
- [Data Model](#data-model)
- [Session Lifecycle](#session-lifecycle)
- [Vía rápida de urgencia](#vía-rápida-de-urgencia)
- [Undoing Work](#undoing-work)
- [Choosing a Clip](#choosing-a-clip)
- [Navegación y orientación del visor](#navegación-y-orientación-del-visor)
- [Anotaciones del visor](#anotaciones-del-visor)
- [Pantalla limpia y controles](#pantalla-limpia-y-controles)
- [Navigation & Unsaved Work](#navigation--unsaved-work)
- [Roles y permisos](#roles-y-permisos)
- [Saved sessions](#saved-sessions)
- [Audit](#audit)
- [Deleting an account](#deleting-an-account)
- [Deleting an archived study](#deleting-an-archived-study)
- [API Reference](#api-reference)
- [Candidatos descartados y puesto](#candidatos-descartados-y-puesto)
- [Banco de detección](#banco-de-detección)
- [Running Tests](#running-tests)
- [Development Scripts](#development-scripts)
- [Relationship to the Desktop App](#relationship-to-the-desktop-app)
- [Known Limitations](#known-limitations)
- [Privacy & Security Notes](#privacy--security-notes)
- [License](#license)

---

## Overview

PROSPECTIVE Web is a clinical decision-support system for neurosurgical planning
of cerebral aneurysms. A clinician uploads a DICOM study and walks an eight-step
pipeline, with every step rendered live in 3D:

```
1 DICOM upload  →  2 Segmentation  →  3 Detection  →  4 Morphometry
      →  5 Treatment decision  →  6 Devices  →  7 Manufacture  →  8 Report
```

All medical image processing runs on the server (VTK + SimpleITK); the browser
renders meshes with vtk.js and 2D slices as server-rendered PNGs.

Every step of that pipeline is **reversible**: the mesh carries an undo/redo
history, the preprocessing can be rolled back to the original DICOM, and the
detection, morphometry, centreline, treatment decision and placed devices can each
be cleared without restarting the study. Nothing derived from a result outlives
the result itself, so the 3D scene, the measurements and the PDF can never
disagree with one another.

Beyond the pipeline the platform covers the surrounding clinical workflow:
patient registry, clinical cases, a durable archive of imaging studies with a
searchable preview gallery, resumable planning sessions, user signup with admin
approval, and a tamper-evident audit chain.

---

## Status

Al 20 de noviembre de 2026.

| | |
|---|---|
| Pruebas de backend | **2601** recogidas (`pytest`, 194 archivos) |
| Pruebas de frontend | **312** archivos de pruebas (`vitest`) · `tsc -b` limpio · build de producción limpio |
| Endpoints REST | **184** operaciones (32 routers), todas autenticadas salvo login/signup/logout; `/docs` y `/openapi.json` también piden sesión |
| Paridad con la aplicación de escritorio | **Completa** |
| Modelos de IA | **En desarrollo**: datos preparados y código de entrenamiento escrito |

### Novedades de noviembre de 2026

| Área | Qué cambió |
|---|---|
| Clipaje | Porcentaje de luz que queda en la arteria madre y en sus ramas tras el clip, con secciones sobre la línea central |
| Flow diverters | Cobertura metálica, porosidad y poros/mm² en el cuello a partir del trenzado del catálogo, longitud desplegada en ese vaso y despliegue en tres clics (proximal, distal y saco) |
| SONAR (antes «IVUS virtual») | Diámetro por perímetro, diámetro inscrito y circularidad por sección, con un gráfico de secciones que mueve la cámara |
| Malla | «Ver el cuello con todo el detalle» rehace una esfera de 10 mm con menos desenfoque y sin decimar, para conservar los orígenes de ramas finas |
| Línea central | Curvatura y torsión medias del vaso portador sobre la línea suavizada; un fantoma sintético de tubos vigila la extracción como prueba de regresión |
| Informe | Dice el tamaño de vóxel con el que se tomó cada medida; ningún índice sin validar se presenta como predicción |
| Detector | Máscara de cerebro opcional que quita los candidatos lejos del cerebro; curva FROC y especificidad por paciente sobre el banco de estudios |
| Vía rápida de urgencia | Pantalla única en `/app/urgencia` (subir, confirmar la lesión y su localización, resumen con recomendación y motivos, informe corto) sin identificar al paciente; ver [Vía rápida de urgencia](#vía-rápida-de-urgencia) |
| Angio-RM | Corrección N4 del campo de la antena en el Preprocesado (marcada por defecto en una RM); al segmentar, los vasos se localizan a 1 mm y la malla sale a resolución nativa. Probado con volúmenes sintéticos; falta la prueba con angio-RM reales |

### En desarrollo

| Trabajo | Estado |
|---|---|
| Detector de aneurismas con IA (angio-TC primero, después angio-RM TOF) | Datos de entrenamiento convertidos y repartidos; código de entrenamiento escrito |
| Modelo de vasos (arterias y venas) | En evaluación de modelos publicados |
| Verificador de candidatos | Entrenado con validación cruzada; falta integrarlo en la aplicación |
| Comparación de dispositivos lado a lado y kit de impresión 3D automático | Pendiente |

---

## Hoja de ruta de IA: detector y modelo de vasos

El detector que tiene hoy la aplicación es geométrico: lee la malla de los vasos y
ordena los candidatos por curvatura y calibre. Se están construyendo dos modelos de
IA que trabajan a su lado, sin reemplazarlo. Todo se evalúa sobre el mismo banco:
los 172 estudios de angio-TC de cabeza de Zenodo 15697196 (82 con aneurisma, 122
lesiones y 90 controles), que ningún modelo ve durante el entrenamiento.

### Las piezas

| Pieza | Qué hace | Estado |
|---|---|---|
| **Detector de IA** | Busca aneurismas directamente en la imagen, para cubrir las lesiones que la geometría no propone y poder decir «sin hallazgos» en un estudio sano | Datos y código listos; entrenamiento pendiente |
| **Modelo de vasos** | Clasifica cada vóxel como arteria, vena o resto: de ahí salen la malla arterial que se mide y el filtro que acota los hallazgos | En evaluación de modelos publicados |
| **Filtro de cerebro** | Quita los candidatos que caen lejos del cerebro, con una máscara externa | Medido sobre los 172 estudios; margen por fijar en la aplicación |
| **Verificador de candidatos** | Una red pequeña que revisa cada candidato del detector geométrico y reordena la lista | Entrenado con validación cruzada; falta integrarlo |

### El detector que se entrena

| | |
|---|---|
| Método | nnU-Net (ResEnc M), un modelo por modalidad, empezando por angio-TC |
| Datos de entrenamiento | Series de angio-TC de RSNA Intracranial Aneurysm Detection, convertidas con `ml/rsna_a_nnunet.py`; quedan fuera las de cortes de más de 2 mm y las de hueso sustraído |
| Etiquetas | Una esfera de 4 mm en cada punto anotado (RSNA da puntos, no máscaras) |
| Particiones | Cinco, fijas, por paciente y con la misma proporción de casos con aneurisma |
| Evaluación | Los 172 estudios de Zenodo, con la misma regla de distancia que el detector geométrico |
| Dónde corre | GPU en la nube (AWS SageMaker); cada trabajo lleva un tiempo máximo y un techo de costo |

### Datos y licencias

Los modelos de esta fase son de investigación. La mayor parte de los datos con los
que se pueden entrenar no permite uso comercial.

| Dataset | Para qué se usa | Uso comercial |
|---|---|---|
| RSNA Intracranial Aneurysm Detection | Entrenamiento (angio-TC y angio-RM) | No |
| Zenodo 15697196 | Solo evaluación | Sí (CC BY 4.0) |
| Lausanne y Royal Brisbane TOF-MRA (OpenNeuro) | Entrenamiento y evaluación en angio-RM | Sí (CC0) |
| CMHA | Validación de la morfometría | Sí (CC BY 4.0) |
| TopAneu 2026 | Más angio-TC y angio-RM con máscaras | Con permiso de los dueños |

Un detector comercial de angio-TC necesitaría un acuerdo con el dueño de algún
dataset o datos de un hospital asociado. No existe ningún dataset público de
angiografía 2D (DSA) con aneurismas etiquetados, y solo uno de angiografía
rotacional 3D.

---

## Tech Stack

| Layer | Technology |
|---|---|
| API framework | FastAPI 0.110+ with Uvicorn |
| Medical imaging | SimpleITK 2.3, VTK 9.3, pydicom 2.4, scipy 1.12, Pillow 10 |
| Mesh processing | VTK (Marching Cubes, smoothing, decimation, STL export) |
| Auth | PyJWT (JWT HS256), bcrypt 4.x |
| Database | SQLAlchemy 2.0 + SQLite (WAL mode) |
| Report generation | reportlab 4.x (PDF), pydicom (DICOM SR) |
| Study archive | local filesystem; AWS S3 unfinished (see Security notes) |
| Frontend | React 19 + TypeScript 5.8 + Vite 8 |
| 3D / 2D viewers | @kitware/vtk.js 36 (meshes, MPR, oblique reslice and MIP rendered client-side from a chunked int16 copy of the volume) |
| Routing | react-router-dom 7 |
| Python | 3.11+ (developed on 3.13) · Node 22.12+ (developed and built on 24) |

---

## Project Structure

```
ProspectiveWeb/
├── Makefile                # Dev shortcuts
├── start-all.bat           # Windows: launches backend + frontend in two windows
│
├── ml/                     # IA: conversión de datasets, particiones y lanzador de entrenamiento
│   ├── rsna_a_nnunet.py          # series DICOM de RSNA → volúmenes y etiquetas de nnU-Net
│   ├── convertir_y_subir_rsna.py # convierte por tandas y sube a S3
│   ├── particiones.py            # particiones fijas por paciente a partir del manifest
│   ├── referencia_dkfz.py        # corre un detector publicado y guarda dónde ve cada lesión
│   └── sagemaker/                # entrenamiento y lanzador con techo de costo obligatorio
│
├── backend/
│   ├── main.py             # FastAPI app: lifespan, CORS, static mounts, guarded routers
│   ├── requirements.txt          # dependencias directas
│   ├── requirements-lock.txt     # versiones fijadas: de aquí se instala (CI, Docker, Makefile)
│   ├── models/    (25)     # Pydantic request/response schemas
│   ├── routers/   (32)     # Route handlers, one file per domain
│   ├── services/  (97)     # Qt-free business logic, shared with the desktop app
│   ├── scripts/   (29)     # Bancos de medida, validación y evaluaciones puntuales
│   ├── test_*.py  (194)    # pytest suites
│   ├── data/               # PUBLIC static mount — sessions, meshes, reports
│   ├── clip_library/       # PRIVATE: institutional clips + templates (gitignored)
│   ├── study_files/        # PRIVATE archive: DICOM of archived studies (gitignored)
│   ├── user_files/         # PRIVATE: signup photos and CVs (gitignored)
│   └── secrets/            # PRIVATE: JWT signing key (gitignored)
│
└── frontend/
    ├── src/
    │   ├── pages/          # Landing · Login · Signup · Patients · NuevoCaso
    │   │                   # Studies · Workspace · PendingRequests · UsersAdmin · AuditTrail
    │   ├── components/     # Design-system primitives + one panel per pipeline step
    │   ├── vtk/            # MeshView · VolumeView · MprView · ObliqueMprView · Viewer
    │   ├── store/          # planning · auth · nav · theme contexts
    │   ├── **/*.test.* (312) # vitest + Testing Library suites, next to their code
    │   └── styles/tokens/  # Design tokens (light/dark via [data-theme])
    └── public/media/       # Intro / loading / landing videos
```

Key backend services (all ported from the desktop `prospective/processing`):

| Service | Purpose |
|---|---|
| `dicom_loader.py` | SimpleITK series loading, multi-series scan, Enhanced XA multiframe |
| `thresholds.py` | Auto HU/intensity band per modality (CT · MR · XA · DSA strategies) |
| `preprocess.py` | HU clipping, isotropic resampling, Gaussian smoothing, bone subtraction |
| `segmentation.py` | Marching Cubes → component filter → smoothing → decimation |
| `mesh_crop.py` | Box/sphere ROI clipping · plane cut (no centre to pick) · region eraser |
| `mesh_components.py` | Connected-piece analysis: keep only the vascular tree, or delete one piece by click. Refuses on CTA, where the largest piece is the whole head |
| `aneurysm_detector.py` | Curvature + shape-gate candidate detection |
| `aneurysm_consensus.py` | Three independent channels — curvature, local calibre, calibre vs the neighbouring vessel — merged into one shortlist |
| `morphometrics.py` | Neck / dome / AR / DNR / BF / UI / EI / NSI with reliability guards |
| `sac_isolation.py` | Semi-automatic watertight sac isolation from two clicks |
| `parent_artery.py` | Parent-vessel diameter → size ratio |
| `centerline.py` / `cross_section.py` | Medial-axis extraction · diameter profile · stenosis |
| `perforator_risk.py` | Vertex-valence anomaly → perforator candidates |
| `treatment.py` | Heuristic CLIP vs ENDOVASCULAR scoring, every weight carrying its provenance |
| `jsdb.py` | Japan Stroke Data Bank: fitted poor-outcome risk for EACH route. Ruptured only; describes, never votes |
| `clips.py` / `coils.py` / `devices.py` | Device catalogues, recommendations, real VTK collision |
| `clip_selection.py` | Criteria-based clip choice per case + manufacturing spec |
| `clip_fit.py` | Poses candidates on the measured neck and checks them against the mesh |
| `clip_library.py` | Global store of the institution's clips and manufacturing templates |
| `navarro.py` | The NAVARRO™ made-to-order family: jaw sizing, jaw-only resizing |
| `clip_animation.py` | Splits a clip into body + blades and derives its hinge, for rehearsal |
| `clip_manufacture.py` | The clip to have made: family, commercial fallback, or neither |
| `clip_dossier.py` | The two order PDFs — internal record and workshop copy |
| `clip_orders.py` | The order register and the workshop directory — global, persistent, frozen |
| `stent_deployment.py` | Centerline-guided braided stent along real vessel curvature |
| `phases.py` | PHASES 5-year rupture risk (Greving 2014) |
| `mesh_prep.py` | 3D-print preparation + printer-bed presets |
| `scene_render.py` | Offscreen VTK renders of the scene from named, fixed viewpoints |
| `report_generator.py` / `dicom_sr.py` / `mesh_exporter.py` | PDF · DICOM SR · STL |
| `audit.py` | SkullChain SHA-256 tamper-evident event chain |
| `storage.py` / `study_archive.py` | Durable study archive (local or S3) + previews |
| `mesh_backup.py` | Undo/redo stacks for the working mesh, with a labelled manifest |
| `device_state.py` | Which devices a session has placed; clearing one family |
| `sessions.py` | Session dirs, TTL purge, durable snapshot / rehydrate |

### Segmentación tubular

El método tubular (`services/vascular_mask.py` + `mask_to_surface` en `services/segmentation.py`) rellena el núcleo de la banda de umbral y mide su tubularidad con Frangi por lonchas. Siembra en los troncos (percentil 90, ≥ 50 mm³) y crece por histéresis solo lo conectado a ellos. Después recupera hasta 3 mm de pared y sacos, vetando lo que es lámina (hueso). La superficie sale de marching cubes sobre la máscara suavizada, con un vóxel vacío alrededor que tapa los vasos que salen por el borde del volumen. Cada segmentación informa de las aristas de borde, las piezas, las semillas y los mm³ recuperados y vetados. `backend/scripts/validate_case3.py` mide todo eso sobre Case 3 (384³, 0,32 mm, umbral 1470), y en este equipo (16 núcleos) da estas cifras. La decimación (45 %) usa `vtkDecimatePro` con la topología preservada: la cuadrática abría 25 aristas de borde en una malla que llegaba cerrada.

| Case 3 | Cifra |
|---|---|
| Aristas de borde | 0 (2 no-variedad, aceptadas) |
| Piezas | 6 (1 con «solo el árbol»); ninguna con aspecto de hueso |
| Semillas | 8 |
| Relación de aspecto mediana | 1,43 |
| Lesión conservada (M0 a ≤ 3 mm) | 96,6 % |
| Vértices | 107 176 |
| Tiempo máscara + superficie | 9,0 s (34,1 s con los dos pases de Frangi) |

#### En angio-TC: vasos conectados dentro del cráneo (`services/cta_vessels.py`, 15-11-2026)

En TC el método tubular ya no usa la receta de arriba: la sustituye `segment_cta` (`routers/segment.py`, `CT_RECIPE = "vessels"`; con `ct_recipe="tubular"` se puede seguir pidiendo la antigua para comparar en el banco). La 3DRA no cambia. La receta antigua, en las angio-TC de Zenodo, dejaba mallas con ruido, hueso de la base del cráneo y vasos cortados, por cuatro causas medidas con los volúmenes nativos:

- el umbral fijo de 150 HU: por volumen parcial las ramas distales bajan de 150 en algún tramo y quedan sueltas (Zenodo 050: 574 piezas, la mayor de 11 cm³; con 100 HU, una sola de 37 cm³ con el árbol entero);
- las semillas y el crecimiento por percentiles de tubularidad: en angio-TC las semillas caían en la base del cráneo y el crecimiento perdía las ramas (en 050 se quedaban 6 de 1 794 piezas);
- los tabiques de los senos paranasales y la mastoides (150–700 HU), que la máscara de hueso (> 700) no ve;
- «solo el árbol principal» borraba todo lo que no estaba unido a la pieza mayor, y la carótida, cortada en el peñasco, desaparecía.

La receta nueva:

1. **Hueso denso fuera con margen pequeño** (componentes > 700 HU de ≥ 500 mm³, 0,5 mm) y, a ≤ 3 mm del hueso, una apertura con bola de 1,0 mm: se van las láminas de volumen parcial y los tabiques, y la carótida del canal petroso sobrevive (el margen fijo de 1,5 mm se comía su luz). Con 0,7 mm quedaba pegada al árbol una lámina con la forma de la tabla interna del cráneo en casi todos los estudios (en 130, unos 88 cm³ de lámina frente a unos 40 de vasos); 1,0 mm la reduce sin perder lesiones en 7 estudios (016_1: 1,00 → 0,98), a costa de separar algunas ramas corticales pegadas al hueso. Además, las piezas sueltas con forma de placa pegada al hueso (planas y anchas por PCA, ≥ 30 % de sus vóxeles a ≤ 3 mm del hueso) se quitan: la placa frontal de 002, por ejemplo; los tubos sueltos, como una carótida cortada, no caen (16-11-2026).
2. **Lo pegado a aire no es vaso** (≤ 2,5 mm de < −400 HU): caen los senos paranasales y la mastoides.
3. **Cavidad intracraneal** (`intracranial_cavity`, en rejilla de 1 mm: el cerebro, reconstruido y crecido 6 mm sin atravesar hueso; no depende de la orientación de la cabeza). Fuera quedan el cuero cabelludo, la cara y el cuello, salvo un corredor en la base del cráneo para los tubos gruesos (carótidas y vertebrales).
4. **Histéresis de HU con 6-conectividad** (la de la malla): lo que supera el umbral bajo y está unido a algo que supera el de la interfaz. El umbral bajo se calcula del estudio: media del parénquima + 3σ, entre 90 y 115 HU.
5. **Geometría a media altura**: la malla sale de la máscara y `refine_surface` baja cada vértice por su normal hasta el borde a media altura local entre la luz y el parénquima (techo en el umbral de la interfaz). Así los vasos gruesos no salen inflados por el umbral bajo y la malla no se parte.

Las venas van incluidas: separarlas por reglas se probó de seis maneras, y en los estudios en fase venosa acababa metiendo un aneurisma en la capa venosa (036) o devolviendo el seno sagital a la arterial. Queda para una fase siguiente. En 7 estudios de Zenodo (002, 015, 016, 036, 050, 096, 130) la pieza mayor pasa a ser el 84–92 % de la malla, y el recubrimiento de las 9 lesiones queda igual o mejor que antes en 6, con la misma tolerancia (130: 0,93 → 0,90). Tarda segundos: 050 a resolución nativa, 29 s en total (antes ~230 s), sin Frangi. Hasta 170 M vóxeles en la banda de la cabeza va a resolución nativa; por encima, o si no cabe en el presupuesto de memoria, reduce por 2 promediando bloques (no tomando uno de cada dos, que pierde los vasos de uno o dos vóxeles) y corrige el medio bloque de desplazamiento.

**Pasada de los 172 estudios de Zenodo** (`scripts/eval_zenodo.py --ct-recipe vessels`, 0 errores; misma tolerancia de recubrimiento que la referencia, 1,5 × el vóxel nativo mayor):

| | Referencia (receta anterior) | Receta de vasos |
|---|---|---|
| Lesiones fuera de la malla (recubrimiento < 0,2) | 5 | **0** |
| Recubrimiento mediano de las 122 lesiones | 0,891 | 0,894 (suben 19, bajan 7; la peor, 017_1, 0,91 → 0,77) |
| Piezas por malla (mediana) | 64 | 50 |
| Fracción del volumen en la pieza mayor (mediana) | 0,73 | **0,89** |
| Pieza mayor (mediana) | 21,6 cm³ | 60,4 cm³ |
| «Parece árbol» (`looks_like_tree`) | 172 | 150 (21 pasan del tope de 100 cm³ por las venas) |
| Segmentación (mediana) | 211 s | 57 s |
| Detección: entre 5 · entre 10 · 1.º · en lista · estudios | 72 · 81 · 36 · 95 · 60 | 31 · 40 · 16 · 67 · 28 |

La malla es mejor; la detección sobre ella no: el detector está ajustado a la malla anterior, más fina y sin venas, y 46 lesiones salen de las cinco primeras (solo 10 de ellas en estudios que pasan del tope de árbol). **Mientras se reajusta, la segmentación de TC hace las dos mallas**: `vessel_tree.vtp`, la de vasos, es la que se ve, se recorta, se mide y se exporta; `detect_tree.vtp`, la de la receta anterior, es solo para buscar candidatos (`routers/detect.py`, `_detection_mesh`). Las dos están en el mismo marco del paciente, así que los candidatos caen sobre la malla que se ve. La detección es por construcción la de la referencia (72 · 81 · 36 · 95 · 60) y el banco la mide por defecto así (`--ct-recipe tubular`). Si la malla que se ve se recorta, se borra un trozo o se deshace después de segmentar (su huella, vértices y caras, ya no es `seg.detect_tree_for`), solo quedan los candidatos a ≤ 5 mm de ella. Una segmentación sin malla de detección (umbral clásico, XA) borra la que hubiera; si la receta anterior falla, se detecta sobre la de vasos. Coste: la segmentación de TC tarda lo que las dos recetas, unos 270 s de mediana frente a 211 s antes.

La variable de entorno `PROSPECTIVE_MEM_BUDGET_MB` fija el presupuesto de memoria por encima del cual el método tubular se fuerza a media resolución y lo dice. Si no está definida, el presupuesto es el 70 % de la RAM disponible que detecta el sistema (`/proc/meminfo` en Linux, `GlobalMemoryStatusEx` en Windows), y 1400 MB si no puede leerla.

La detección busca la curvatura sobre una copia de 80 000 vértices cuando la malla es mayor, y calibre y cociente sobre una de 40 000. Las regiones de curvatura que tocan una cara de la caja de la malla (las tapas de los vasos cortados por el borde del volumen) van al final de la lista. En Case 3 (método tubular, 103 978 vértices, «solo el árbol») la lesión confirmada sale 1.ª, la encuentra el canal de curvatura y la detección tarda unos 11–13 s con los vetos incluidos. Eso es **a resolución nativa**. A media resolución (10 594 vértices, «solo el árbol») la misma lesión sale 5.ª, el último puesto de la lista, y solo por el cociente: el objetivo «lesión ≤ 3» no se cumple ahí.

#### Despliegue

- **Memoria y resolución.** Case 3 (56,6 M vóxeles) necesita unos 2,1 GiB para el método tubular a resolución nativa. En una instancia de 2 GB el presupuesto automático (70 % de la RAM disponible) no llega, así que los estudios de ese tamaño se segmentan siempre a media resolución: la tarjeta lo dice («1/2 · Submuestreada») y la lesión de Case 3 cae al 5.º puesto. Recomendado: una instancia de 4 GB, que pasa justo, o fijar `PROSPECTIVE_MEM_BUDGET_MB` a lo que la máquina aguante de verdad.
- **Tiempo.** A media resolución, máscara más superficie de Case 3 tardan unos 27 s en un solo núcleo del equipo de desarrollo, casi todo en los dos pases de Frangi. En una vCPU compartida hay que contar con 40–80 s.
- **Proxy inverso.** La interfaz lanza la segmentación con `POST /api/segment?background=true`, que responde 202 al instante, y recoge el resultado en `GET /api/segment/result/{sid}` (409 mientras sigue en curso), así que ninguna petición dura minutos y el límite típico de 30 s del proxy basta. Sin `background` el endpoint sigue siendo síncrono, para scripts. El progreso va por `/ws/progress/…`, así que el proxy también tiene que reenviar `/ws/` con las cabeceras de actualización:

  ```nginx
  location /ws/ {
      proxy_pass http://127.0.0.1:8000;
      proxy_http_version 1.1;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection "upgrade";
      proxy_read_timeout 180s;
  }
  ```

  Sin eso el panel cae al sondeo por GET cada medio segundo, que funciona igual pero con más peticiones.
- **Un solo proceso.** Arranca uvicorn con un único worker (sin `--workers N`). El progreso de cada trabajo y el semáforo que deja correr una sola segmentación tubular a la vez viven en la memoria del proceso: con varios workers, el progreso se consultaría en un proceso que no es el que segmenta, y dos segmentaciones tubulares podrían correr a la vez y agotar la memoria. Está defendido: al arrancar, cada proceso toma un cerrojo exclusivo del sistema sobre `backend/data/.proceso.lock`, y un segundo proceso sobre los mismos datos (otro worker, o un uvicorn antiguo que siguiera vivo) no arranca y dice por qué. `PROSPECTIVE_ALLOW_MULTI_PROCESS=1` lo desactiva; solo lo usan los tests.

---

## Prerequisites

- **Python 3.11+** and **Node.js 22.12+** (the test runner needs it)
- Windows / macOS / Linux (VTK and SimpleITK are cross-platform)

---

## Installation

```bash
git clone https://github.com/JEsteban1999/ProspectiveWeb.git
cd ProspectiveWeb

# Backend
cd backend
python -m venv .venv
.venv\Scripts\pip install -r requirements-lock.txt      # Windows
# .venv/bin/pip install -r requirements-lock.txt        # macOS / Linux

# Frontend
cd ../frontend
npm install
```

Or, on Windows, with the Makefile from the repo root:

```bash
make install:backend
make install:frontend
```

---

## Running the App

Double-click **`start-all.bat`** (Windows) to launch both servers, or run them
separately:

```bash
# Backend — http://127.0.0.1:8000
cd backend && .venv\Scripts\uvicorn main:app --reload --host 127.0.0.1 --port 8000

# Frontend — http://localhost:5173
cd frontend && npm run dev
```

| URL | Description |
|---|---|
| `http://localhost:5173/` | Public landing page |
| `http://localhost:5173/app` | The application (login → patients → workspace) |
| `http://127.0.0.1:8000/docs` | Swagger UI |
| `http://127.0.0.1:8000/redoc` | ReDoc |
| `http://127.0.0.1:8000/health` | Health check |

On first run an `admin` account is created with a random password, written to
`backend/secrets/admin_inicial.txt` (outside git and the Docker image; in Docker,
`docker compose exec backend cat secrets/admin_inicial.txt`). Set
`ADMIN_INITIAL_PASSWORD` to choose it instead. The app asks for a new password at
the first login; an admin can also reset another user's password from the
Usuarios page. With `PROSPECTIVE_ALLOW_DEFAULT_ADMIN_PASSWORD=1` (tests and local
development only) the account is `admin` / `admin123`.

> **Note on `--reload`**: uvicorn's reloader does not reliably pick up *new*
> modules, and a stale process on :8000 will silently serve old code. Restart the
> backend for real when verifying a change end to end.

### With Docker

```bash
docker compose up --build -d      # → http://localhost:8080
```

Two containers: the API (`backend/Dockerfile`, one uvicorn process — progress
and background results live in memory) and nginx (`frontend/Dockerfile`) with
the built app, which also forwards `/api`, `/data` and `/ws`. Browser and API
share one origin, so the session cookie stays `SameSite` and no CORS is needed.
The database, the study archive, user files, the JWT key and the clip folders
live in named volumes; none of them is copied into the image
(`backend/.dockerignore`). `PROSPECTIVE_PORT` changes the port. Before real
patient data: put HTTPS in front and set `COOKIE_SECURE=1`. CI builds both
images and checks they answer.

---

## Identity and shell

The application has one visual identity ("A": graphite surfaces, one blue
accent) and one shell around every screen after sign-in.

- **Tokens.** Every colour, radius, shadow, control height and font stack lives
  in `frontend/src/styles/tokens/` (`colors.css`, `typography.css`,
  `spacing.css`, `fonts.css`). Screens and the shell use `var(--…)` and never a
  colour written by hand; `styles/tokens.test.ts` fails if a management page or
  a shell component carries a literal. The viewer (`Workspace.tsx`) is the
  exception until its own redesign.
- **Dark by default.** The dark theme is the `:root` block; the light theme is
  `[data-theme="light"]` and must define exactly the same names. The choice is
  stored per browser. The public landing is always dark.
- **Inter and JetBrains Mono, self-hosted.** Both (Latin and Latin Extended
  subsets) are served from `frontend/src/assets/fonts/` (with their licences). Nothing is fetched from a
  font CDN, so the app looks the same offline and on a hospital network.
- **Shell.** A sidebar (sections by role), a top bar and a user menu. **Alt+B**
  folds and unfolds the sidebar without taking focus from a field. The pin
  button keeps it open; that choice is stored in `localStorage` under
  `shell.sidebar` (`pinned` or `collapsed`).
- **Interfaz: dirección D, Quirófano de cristal.** The last redesign (its spec is an internal
  document, kept outside this repository) puts the
  office, the patient sheet and the sign-in screens on the `Entorno` backdrop,
  with surfaces of glass. The landing has its own hero and the operating-room
  view floats its glass over the black viewer.
  - Glass comes from the `--glass*` tokens and the `glass()` helper. The helper
    does **not** set `data-glass`: the element that spreads `glass()` must
    carry the attribute itself, and `styles/cristal.audit.test.ts` fails if it
    does not. Without `backdrop-filter`, the opaque fallback in `[data-glass]`
    takes over. With reduced transparency the glass tokens themselves turn
    into `--glass-solid` and the blur is zero, so even glass without
    `data-glass` (flat cards, CSS rules using `var(--glass)`) becomes opaque.
  - The dock and the narrow-screen bottom sheet use `glass("viewer")` and their
    own token, `--glass-viewer`, which is more opaque because nothing veils the
    image under them.
  - `html[data-blur="bajo"]` is prepared but has no UI yet: nothing sets it, so
    it is switched on by hand. It only lowers the blur (0 on the viewer glass,
    12 px elsewhere); it does not make the glass opaque. Reduced transparency
    wins when both apply.
  - `Entorno` draws the backdrop and listens live to the reduced-transparency
    preference, dropping the image without a reload. Reduced motion is handled
    by `MotionConfig reducedMotion="user"` and a rule in `base.css`: sheets,
    dialogs and the palette fade (`fundido`) and the dock stops magnifying.
  - Ctrl/⌘+K opens the command palette. Mandos are registered in
    `lib/commands.ts`; a screen adds its own with `useRegisterCommands`.
  - Breakpoints: 1280 px (the sidebar starts folded and the planning panel
    becomes a bottom sheet), 900 px (the landing nav folds) and 760 px (the
    landing hero uses the still layout; the sign-in video panel hides at 820).
  - «Lo que lee una persona lleva coma decimal; lo que lee una máquina lleva
    punto.» Screen, PDF, clipboard and labels: «7,5 mm». JSON numbers, params,
    filenames, IDs, exports, logs and `<input type=number>`: dot or raw number.
    Vendor designations keep the vendor's spelling («WEB SL 4.5×3»).
  - Decisions, orders and labels saved before the comma rule keep their dotted
    text (no migration); only the old AR source text is translated on read.
  - Visible figures go through `lib/numero.ts` (`cifra`, `mm`, `coordenadas`);
    human strings built by the backend use `backend/services/numero.py`.
  - `styles/cristal.audit.test.ts` checks glass, contrast and accessible names.

---

## Atajos de teclado

Una sola tabla (`frontend/src/vtk/shortcuts.ts`) decide qué hace cada tecla y
alimenta la hoja «Atajos» del visor (tecla **?** o el botón «?» de la banda).
Ningún atajo actúa con el cursor en un campo de texto.

| Tecla | Acción | Ámbito |
|---|---|---|
| ? | Abrir o cerrar la hoja de atajos | Visor |
| Alt+B | Plegar o desplegar la barra lateral | Aplicación |
| Alt+1 · Alt+2 · Alt+3 · Alt+4 · Alt+5 | Solo esta vista · Vista grande a la izquierda · Vista grande arriba · Todas iguales · Rotar | Visor |
| S | Encender o apagar VINCULAR | Visor |
| L | Centrar en la lesión (3D y cortes) | Visor |
| H | Nivel de textos: completo · esencial · limpio | Visor |
| R · A · G · T | Arman o desarman Regla · Ángulo · Región · Marcador; luego se pincha en un corte (dos puntos, tres puntos, el contorno o un punto y la nota) | Visor |
| Supr | Borrar la anotación seleccionada | Visor |
| Retroceso | Quitar el último punto de la anotación en curso | Visor |
| C | Encuadrar la celda enfocada | Celda |
| Espacio | Reproducir o parar el cine de la celda | Celda |
| + / − | Cine un fotograma por segundo más rápido / lento | Celda |
| ↑ / → · ↓ / ← | Corte siguiente · anterior | Celda |
| Re Pág · Av Pág | Diez cortes adelante · atrás | Celda |
| Inicio · Fin | Primer · último corte | Celda |
| Esc | Cancelar el marcado, parar el cine o cerrar la hoja | Flujo |
| P | Ocultar o mostrar el panel del paso | Flujo |
| 1 … 8 | Ir a ese paso del flujo (si ya está disponible) | Flujo |

### Ratón

La hoja «Atajos» los lista en la columna «Ratón». Solo están los gestos que
existen: la rueda y el arrastre son de las celdas de corte; el doble clic, el
asa de la celda y el divisor, de la rejilla del visor.

| Gesto | Acción |
|---|---|
| Rueda | Corte siguiente o anterior |
| Ctrl+rueda | Acercar o alejar el corte |
| Arrastrar | Ventana y nivel del corte |
| Shift+arrastrar o botón central | Desplazar el corte |
| Doble clic en W/L | Volver a la ventana del estudio |
| Doble clic en el asa | Dejar solo esa vista (otro doble clic devuelve las demás) |
| Arrastrar la celda | Intercambiar dos vistas (desde el borde de arriba de la celda) |
| Arrastrar el divisor | Repartir el sitio entre la principal y las demás |
| Doble clic en el divisor | Volver al reparto por defecto |

## Herramientas del visor y de los paneles

Qué hace cada control y cuándo usarlo. Lo que no está aquí no existe.

### Banda de cabecera
| Herramienta | Qué hace | Cuándo |
|---|---|---|
| PRINCIPAL ▸ 3D · AX · COR · SAG · VOLUMEN | Elige la celda grande; las pequeñas siguen siempre el orden 3D · AX · COR · SAG · VOLUMEN | Para trabajar en una vista |
| Distribución (Alt+1…5) | Solo esta vista · GRANDE IZQ · GRANDE ARR · IGUALAR · ROTAR | Según cuántas vistas quieras a la vez |
| VINCULAR ●/○ (S) | Encendido: un clic en una vista centra las demás en ese punto | Casi siempre encendido |
| REFERENCIAS ●/○ | Líneas de referencia en el 3D: rectángulos de los cortes, sus cruces y el teñido de la malla | Para situar un corte en el árbol |
| CALOR ●/○ | Mapa de calor del clip sobre la malla | En el paso de dispositivos |
| TEXTOS ▸ COMPLETO · ESENCIAL · LIMPIO (H) | Cuánto texto se pinta sobre la imagen; limpio deja lateralidad y escala | Limpio para capturas y presentaciones |
| CAPAS ▾ | Qué se ve en el 3D: marcas del cuello, medidas, línea central, saco y dispositivos; en ámbar, cuántas hay ocultas. Solo cambia lo que se ve | Al presentar: primero la anatomía, luego las medidas y los dispositivos |
| CAPAS ▾ · Cabeza | Deslizador piel → hueso → solo vasos: la piel y el cráneo de la TC, translúcidos, alrededor de los vasos (ver [más abajo](#cabeza-la-piel-y-el-cráneo-alrededor-de-los-vasos-solo-tc)) | Enseñar por dónde entra un abordaje o el puerto tubular; solo en TC |
| ? | Hoja de atajos | — |

### Celda 3D (malla)
| Herramienta | Qué hace | Cuándo |
|---|---|---|
| DESDE ▸ ENCUADRAR · ARRIBA · DELANTE · LADO | Cámara estándar; un segundo clic mira desde el lado opuesto (abajo, detrás, derecha) | Perder la orientación al rotar |
| DESDE ▸ LESIÓN (L) | El botón y L hacen lo mismo: acercan la cámara a la lesión y centran en ella los cortes | Al medir cuello y ápice, al colocar un dispositivo |
| DESDE ▸ ABORDAJE | Mira a lo largo del corredor y pone el Oblicuo perpendicular a él | Con entrada y diana de la trayectoria marcadas |
| CORTES 3D · MALLA ●/○ | Los tres cortes dentro del 3D, con o sin malla translúcida | Relacionar imagen y segmentación |
| Marcado (clic) | Puntos de línea central, cuello, ápice, borde, tijera, recorte, lesión, trayectoria, anotaciones | Según el paso |

### Cortes AX · COR · SAG
| Herramienta | Qué hace | Cuándo |
|---|---|---|
| Rueda · flechas · escalera · cine (espacio) | Recorren los cortes | Siempre |
| Arrastrar · W/L (doble clic restablece) · menú de preajustes | Ventana y nivel; «Vasos» sale de la banda de vasos del estudio | Ver el vaso con el contraste correcto |
| R · A · G · T | Regla, ángulo, región, marcador | Medir y anotar; se guardan con la sesión |

### Oblicuo
| Herramienta | Qué hace | Cuándo |
|---|---|---|
| Arrastrar · botón derecho · rueda · Ctrl+rueda | Arrastrar con el izquierdo cambia ventana y nivel; botón derecho orienta el plano; rueda lo desplaza; Ctrl+rueda hace zoom | Ajustar el contraste y el corte sin salir de la vista |
| Lectura W/L (doble clic restablece) | Muestra ventana y nivel; el doble clic vuelve a los de por defecto | — |
| AZIMUT · ELEVACIÓN | Orientan el plano libre (compartido con VOLUMEN y el 3D) | Cortar el vaso en el ángulo que haga falta |
| ENCUADRAR · AL PUNTO | Reencuadra; devuelve el plano al punto compartido | — |
| RECORRIDO ▸ PLANO · VASO | El cine desplaza el plano o recorre la línea central perpendicular al vaso | Inspeccionar el vaso sección a sección |

### VOLUMEN
| Herramienta | Qué hace | Cuándo |
|---|---|---|
| Arrastrar · Shift o botón central · rueda · Ctrl+rueda | Rota; desplaza; recorre el corte; zoom | Mover la proyección |
| Botón derecho (MIP y COMPUESTO) · doble clic en la lectura | Arrastrar cambia nivel y ventana; con la celda ampliada, el doble clic en la lectura restablece (en la celda compacta el doble clic la amplía) | Contraste de la proyección |
| EJE ▸ AX · COR · SAG | Eje de acumulación | — |
| RECORTE ▸ EJE · LIBRE · CARA ●/○ | Recorta por el eje o por el plano libre del Oblicuo; pinta la cara del corte | Ver el interior del árbol |
| LOCAL ●/○ | Acota la proyección a la caja de la lesión; solo con RECORTE EJE (con LIBRE se atenúa) | Ver el cuello sin que lo tape el resto |
| MIP · COMPUESTO | Proyección de máxima intensidad o composición por tejidos | — |
| Preajustes (VASOS · TODO en angiografía; tejidos en TC) · RESTABLECER | Ventana de la rampa o del preajuste; RESTABLECER vuelve a la de por defecto | Contraste de la proyección |
| ACUMULADO · LÁMINA · DESDE ▸ INICIO · FINAL | Acumula hasta el corte (desde un extremo u otro) o una lámina alrededor | — |
| ENCUADRAR (C) | Reencuadra lo visible | — |

### Paneles por paso
| Paso | Herramientas |
|---|---|
| Cargar | Carga DICOM de paciente y caso; calidad del estudio (buena, aceptable, limitada o no apta para 3D) según grosor de corte, píxel, cobertura, campo de la RM y tipo de imagen, con el equipo y qué pedir al centro. Es informativa: no bloquea ni cambia la imagen, y entra en el informe |
| Segmentar | Preprocesamiento avanzado (recorte HU, remuestreo), método tubular o umbral con vista previa, borrado por radio, pieza suelta y región pegada, tijera, recorte de malla por ROI esférico (radio), caja de recorte, historial de la malla |
| Detectar | Candidatos y descartados, confirmación de la lesión |
| Morfometría | Cuello y ápice (o borde), métricas e índices con su margen de error (± un vóxel de la malla, propagado al volumen, al área y a los cocientes), seguimiento, ramas cerca del cuello, línea central y calibre (clic, arrastre o flechas en la gráfica llevan al sitio) |
| Decisión | Factores y recomendación terapéutica; escalas de riesgo PHASES · ELAPSS · UIATS (edad desde la ficha), plegadas |
| Dispositivos | Clips (trayectoria de abordaje con valoración del corredor y su ángulo respecto al eje del aneurisma —sin morfometría, respecto al eje vertical del estudio—, campo, ensayo de colocación), coils, stents, Stent CL, WEB |
| Fabricación | Fabricación de la pieza a medida, pedidos de clips y preparación del modelo para impresión 3D |
| Informe | Informe PDF, malla STL, escena GLB, DICOM SR, DICOM SEG, Guardar sesión |

La captura y la grabación están en la barra superior (y en ⌘K / Ctrl+K); no tienen tecla propia. Las anotaciones están en la columna derecha, en cualquier paso, y entran en el informe PDF.

### Cabeza: la piel y el cráneo alrededor de los vasos (solo TC)

Los vasos, la trayectoria de abordaje y el puerto tubular se dibujaban flotando: faltaba la cabeza que atraviesan. En una TC, el deslizador **Cabeza** de «CAPAS ▾» la enseña como dos superficies translúcidas en el 3D. Recorre piel → hueso → solo vasos: a la izquierda la piel (al 50 %) con el hueso debajo (25 %), a mitad solo el hueso (35 %), y a la derecha solo los vasos, que es donde empieza y como se veía siempre.

- **Cuándo se calculan.** El servidor saca las dos superficies de la TC (`GET /api/head/{sid}`) la primera vez que se baja el deslizador; tarda unos segundos y mientras tanto el control dice «calculando…». Después se reutilizan. Cambiar de serie, preprocesar el volumen o abrir otro estudio las tira y devuelve el deslizador a «solo vasos».
- **Es contexto, no una medida.** No cambian ninguna cifra, no entran en el plan ni en el informe (la foto 3D del informe se toma sin ellas, estén como estén). Lo que no se guarda con la sesión es la posición del deslizador: al reanudar vuelve a «solo vasos». Las dos mallas sí: viven en la carpeta de mallas de la sesión, «Guardar progreso» se las lleva con ella y al reanudar se reutilizan sin volver a calcularlas. No se pueden pinchar: un clic de marcado (cuello, candidato, anotación, trayectoria) cae en el vaso que tapan. Tampoco cambian lo que encuadran ENCUADRAR, las vistas estándar ni LESIÓN. Sí salen en las capturas y grabaciones de la barra superior.
- **Solo en TC.** En angiografía rotacional y en RM la imagen no contiene piel ni cráneo: el deslizador está apagado y lo dice. También está apagado sin malla 3D de los vasos, porque se ven alrededor de ella.
- **No es una segmentación de hueso.** El hueso y el contraste comparten intensidad: el cráneo sale por umbral, pico de hueso cortical y pieza mayor, y puede arrastrar algún tramo de arteria gruesa pegada a la base. Si la imagen no llega al borde de la cabeza puede faltar la piel (o el hueso); el control dice cuál falta y enseña la otra.
- **La piel es la cara del paciente.** Una captura o un vídeo con la piel encendida puede identificarlo. La superficie se saca a resolución gruesa (3 mm) y suavizada, pero sigue siendo una cara: antes de compartir una captura fuera del equipo, lleva el deslizador a «hueso» o a «solo vasos». Por eso una sesión guardada también la contiene: si la piel llegó a calcularse, su malla va en la carpeta de mallas que «Guardar progreso» copia, esté como esté el deslizador.
- **Vista por el tubo.** Dentro de ella no se pintan (taparían lo que se mira por el tubo); vuelven al salir. El puerto atraviesa el cráneo a la vista: no se abre un agujero donde pasa.

---

## Environment Variables

The server runs out of the box with sensible defaults.

| Variable | Default | Description |
|---|---|---|
| `PROSPECTIVE_DB_URL` | `sqlite:///backend/data/prospective.db` | SQLAlchemy connection string |
| `JWT_SECRET` | auto-generated into `backend/secrets/jwt_secret.txt` | HS256 signing key |
| `SESSION_TTL_HOURS` | `24` | Age at which an idle working session is purged |
| `PROSPECTIVE_SESSIONS_ROOT` | `backend/data/sessions` | Folder for working sessions (tests point it at a temp dir) |
| `PROSPECTIVE_SAVES_ROOT` | `backend/data/session_saves` | Folder for saved sessions (tests point it at a temp dir) |
| `STUDY_FILES_ROOT` | `backend/study_files` | Root of the durable study archive |
| `STORAGE_BACKEND` | `local` | `local` (filesystem) or `s3` (unfinished: needs `pip install boto3`, untested against real S3) |
| `STORAGE_S3_BUCKET` | — | Required when `STORAGE_BACKEND=s3`; bucket must be private |
| `STORAGE_S3_PREFIX` | — | Optional key prefix inside the bucket |
| `COOKIE_SECURE` | off | Force the `Secure` mark on the cookies. Requests that arrive over HTTPS (or with `X-Forwarded-Proto: https` from nginx) get it anyway |
| `ADMIN_INITIAL_PASSWORD` | random | Initial password of the seeded `admin` on a new database. Unset, a random one is written to `backend/secrets/admin_inicial.txt` |
| `AUDIT_HMAC_KEY` | file | Key that signs the audit chain. Unset, one is created in `backend/secrets/audit_key.txt`: back it up, blocks signed with a lost key no longer verify |
| `PROSPECTIVE_SIGNUP_PER_HOUR` | `5` | Account requests per address and hour on the public signup |
| `PROSPECTIVE_LOG_LEVEL` | `INFO` | Server log level |
| `PROSPECTIVE_LOG_DIR` | `data/logs` | Folder of the rotated server log (`backend.log`) |
| `PROSPECTIVE_USER_FILES` | `backend/user_files` | Profile photos and CVs of the accounts |
| `AUDIT_DB_PATH` | `data/audit/chain.db` | The audit chain database (the tests point it at a temporary file) |
| `CLIP_ORDERS_ROOT` | `backend/clip_orders` | Clip orders and workshops |
| `CLIP_LIBRARY_ROOT` | `backend/clip_library` | Private clip library |
| `NAVARRO_ROOT` | repo's `NAVARRO™ - Variantes/` | CAD of the NAVARRO™ clip series |
| `PUERTO_MODELOS_ROOT` | repo's `modelos_puerto/` | Tubular port models (STL files, outside git); missing or empty means no catalogue and the generic cylinder |
| `PROSPECTIVE_IA_MODELO` | — | AI aneurysm detector (research only): folder with `plans.json`, `dataset.json` and `fold_1/checkpoint_final.pth`. The weights are trained on RSNA data (non-commercial) and stay out of git. Without it the server cannot compute, only show stored results |
| `PROSPECTIVE_IA_PYTHON` | — | The `python.exe` that has torch and nnunetv2; the server runs `ml/ia_sesion.py` with it, one study at a time (about 40 min and 5 GB of RAM on CPU) |
| `PROSPECTIVE_IA_RESULTADOS` | `backend/data/ia_resultados` | Stored AI results, one JSON per DICOM series. `backend/scripts/importar_ia_zenodo.py` fills it with results computed outside the app. With none of the three set and no such folder, the feature does not exist |
| `PROSPECTIVE_ALLOW_MULTI_PROCESS` | off | `1` lets several server processes share the data folder (tests only) |
| `PROSPECTIVE_ARCHIVOS_DICOM` | found upwards | The real studies used by the regression tests |
| `PROSPECTIVE_ALLOW_DEFAULT_ADMIN_PASSWORD` | off | `1` seeds `admin` / `admin123` and skips the forced change (tests, local dev only) |
| `CORS_ORIGINS` | Vite dev server | Comma-separated origins allowed to call the API with credentials. `*` is refused |
| `PROSPECTIVE_PLAN_VIEWS` | probed | `0` / `1` forces the report's server-rendered plan views off / on. Unset, a child process probes once whether offscreen OpenGL works: on a machine without it VTK does not raise, it kills the process |
| `BACKEND_URL` | `http://127.0.0.1:8000` | Where the Vite dev server proxies `/api`, `/data`, `/static` |

Token lifetime is currently a constant (`ACCESS_TOKEN_EXPIRE_MIN`, 24 h) in
`services/auth_service.py`, not an environment variable.

For production, always set `JWT_SECRET` from the deployment environment and never
commit it.

---

## Data Model

The clinical hierarchy is deliberately four levels deep, so one episode of care
can carry several acquisitions without duplicating records:

```
Patient  ──<  Study (clinical case)  ──<  ImagingStudy (one acquisition)
                      │                            │
                      └──────<  PlanningSession  >─┘
```

- **Patient** — demographics, history, institution.
- **Study** — the *clinical case*: diagnosis, aneurysm type, region, laterality,
  proposed treatment. Created via "Nuevo caso" against an existing patient.
- **ImagingStudy** — one archived acquisition (CT, angiography, follow-up) with
  its DICOM in durable storage plus a rendered preview. A case may hold several.
- **PlanningSession** — a saved run of the pipeline, linked to both the case and
  the acquisition it analysed, resumable from the step it was saved at.

The **Studies gallery** (the "Estudios" tab, and inside each patient sheet) lists
archived imaging studies as preview cards. The search runs **on the server**, so
it covers the whole archive — filtering only the page that happened to be loaded
made an older patient come back empty with nothing to explain why.

Each card shows the step its planning reached and offers two actions:
**«Reanudar»** restores the saved session at that step, and **«De cero»** starts a
fresh session at step 1 and says so. A card only offers to resume when the
snapshot is really on disk: sessions saved before durable saving existed, or
purged since, would otherwise fail on restore.

---

## Session Lifecycle

Every pipeline interaction is scoped to a **session** — a UUID directory:

```
backend/data/sessions/{uuid}/
├── .created_at          # ISO timestamp used for TTL cleanup
├── state.txt            # Key-value store (dicom.*, seg.*, morpho.*, treatment.*)
├── dicom/               # Uploaded DICOM files
├── meshes/              # Meshes (.vtp) + cached volume (_volume.npy)
│   ├── _undo/           # Mesh edit history + index.json manifest
│   └── _redo/           # States stepped back past, replayable
├── reports/             # Generated PDFs
└── exports/             # Exported STL files
```

Sessions are working scratch and are purged after `SESSION_TTL_HOURS`. Two
mechanisms make work survive that sweep:

- **Archiving a study** copies its DICOM into `study_files/` (or S3) and creates
  an `ImagingStudy`. This is what puts it in the gallery.
- **Saving progress** snapshots the session directory into
  `data/session_saves/{uuid}`. The DICOM is hard-linked rather than copied
  (studies are ~1 GB and copying them filled the disk); meshes and the volume
  cache are copied, because re-running a step rewrites them in place and a
  snapshot must stay a point-in-time image. The mesh undo/redo stacks are pruned
  out of the snapshot — they are a working convenience, and carrying every
  intermediate state multiplied the size of each save.

A restored session starts its own clock. `_clone_tree` copies every file in the
snapshot, `.created_at` included, so a session restored from a week-old save came
back already past the TTL and the next purge sweep deleted it mid-session, with
no message — any session older than `SESSION_TTL_HOURS` was effectively
unresumable. The live session is stamped with the time it was actually created.

What survives a save → restore, verified end to end: the segmentation and every
mesh edit, the detection, the morphometry *including the fitted neck plane and
the points marked around the rim*, the centreline, the treatment decision, the
placed devices (and so the report), and any made-to-order clip built for the
case. The marks matter as much as the measurement: the plane can be rebuilt from
its origin and normal, but a resumed session used to show that plane with
nothing behind it, and refining it meant marking the rim again from scratch.

Typical flow:

```
POST /api/upload                       → session_id + detected series
GET  /api/segment/suggested-band/{id}  → auto HU band for this modality
POST /api/segment                      → vessel_tree.vtp
POST /api/detect/{id}                  → aneurysm candidates
GET  /api/morphometry/{id}             → neck/dome measurements
POST /api/treatment-decision           → CLIP vs ENDO recommendation
POST /api/report                       → PDF assembled from session state
POST /api/studies/cases/{case}/archive → DICOM into durable storage
POST /api/sessions/save                → resumable snapshot + DB link
```

---

## Vía rápida de urgencia

Entrada para cuando no hay tiempo de montar el flujo completo: **«⚡ Urgencia»**
en Pacientes (la primera y destacada) o el comando «Urgencia» de la paleta. Abre
`/app/urgencia`, una sola página con tres etapas:

1. **Subir.** Al soltar el estudio, la segmentación y la detección arrancan solas.
   Si otra segmentación tubular está en marcha se muestra «En cola». Mientras se
   espera se rellena el formulario clínico. Si la segmentación o la detección
   fallan, o no hay candidatos: «Reintentar» (sobre el mismo estudio, sin volver
   a subirlo) y «Abrir en planificación completa» (en Segmentación sin malla, en
   Detección con ella). Una urgencia reabierta sin candidatos ofrece «Continuar
   con este estudio».
2. **Confirmar.** Hay que confirmar la lesión y marcar su localización; sin ambas
   no se muestra ningún resultado.
3. **Resumen.** Una pantalla con las medidas y su margen de error, la
   recomendación (etiqueta) con sus motivos, **sin cifras de riesgo ni
   puntuaciones del motor**, y la decisión del equipo opcional. Desde aquí:
   «Asignar paciente», «Informe corto PDF» (una página) y «Seguir en
   planificación completa».

Los cálculos son los del flujo completo: no hay fórmulas ni umbrales propios.

- **Sin paciente identificado.** La sesión se guarda sola tras subir, con la
  malla, con los candidatos, al confirmar y tras cada cambio del resumen
  (recomendación nueva o decisión del equipo, con una espera corta y nunca dos
  guardados a la vez), marcada con `planning_sessions.urgencia` (migración 0009)
  y con la etiqueta «Urgencia dd/mm hh:mm» si nadie le puso otra.
- **«Urgencias sin asignar»** (Pacientes): las lista `GET /api/sessions/urgencias`
  con Abrir y Descartar. Solo las ven quien las abrió y los administradores. Una
  sesión guardada sin paciente solo la reanuda, renombra o borra su autor o un
  administrador (sin autor apuntado, solo un administrador), y nadie la reclama
  por tocarla primero; si la abre un administrador, sigue siendo de su autor.
- **Asignar paciente** la comparte con quien la abrió (queda en la auditoría).
- En la ficha del paciente la sesión lleva la etiqueta «Urgencia»; «Reanudar»
  abre la vista de urgencia mientras `current_step` < 5.
- `TreatmentDecisionResult` añade `etiqueta` y `motivos`; `PatientSessionInfo`
  añade `urgencia`; `SessionRestoreResult` añade `urgencia` y `created_at` (la
  hora de apertura que enseña la cabecera del resumen).
- El informe corto responde 409 si la medida guardada es de otro candidato que
  el confirmado.
- **Retoques de la pasada visual** (lo que cambia para quien la usa):
  - La subida tiene «Elegir carpeta» junto a «Elegir archivos», y admite soltar
    carpetas enteras.
  - Una barra de etapas (Subida, Segmentación, Detección, Confirmar, Resumen) con
    su línea de estado y su barra de progreso, y en la cabecera el reloj con la
    hora de apertura.
  - Si el motor calculó sin algún dato, la recomendación lo avisa («Con datos
    incompletos: faltan localización y cuello…») con lo que le faltó.
  - El informe corto lleva la referencia de la urgencia, la imagen del visor y
    la hora de apertura. La referencia (`urgencia.ref`) la apunta el primer
    guardado y viaja en el snapshot: reabrir y guardar no la cambia, y la
    enseñan también la cabecera y la lista (`SessionRestoreResult.ref`,
    `UrgenciaItem.ref`). El informe corto de una sesión normal dice «Sesión ·
    ref …», sin la etiqueta de urgencia ni la hora de apertura.
  - Descartar una urgencia que se tiene abierta cierra esa copia viva con el
    descarte (`DELETE /api/sessions/saved/{id}`, `vivas_cerradas`).
- **Retoques tras la prueba con un estudio real:**
  - La hora de apertura es la de **soltar el estudio**, no la de entrar en la
    pantalla: hasta entonces la cabecera no enseña hora ni reloj.
  - Lo que no se midió dice «No medido»: el cuello, «Márcalo en el flujo
    completo»; el DNR y el AR, «Necesita el cuello» (antes «Sin cuello»).
  - El motivo de «roto» solo cita la circulación anterior si la localización
    elegida está en ella; sin localizar dice «si es abordable por ambas vías».
    Cambia el texto del motor (también en el informe completo), no su peso.
  - Un motivo ya no repite su etiqueta, y lo que falta se nombra pieza a pieza
    («localización, cuello y relación domo-cuello»).
  - La imagen del informe corto enseña solo la zona de la lesión: lo que queda
    delante y detrás no se pinta, para que los vasos que se cruzan no tapen el
    saco. La del informe completo no cambia.
  - Los candidatos sobre el visor van en una sola fila que se desplaza.
  - Subir otro estudio en el quirófano después de una urgencia quita la marca
    de urgencia del store: la sesión nueva es una sesión normal.

Session files are served statically under `/data/sessions/` so vtk.js can fetch
mesh URLs directly — behind a middleware that requires the same token as the API,
since those directories also hold the uploaded DICOM.

---

## Undoing Work

A planning session is exploratory: thresholds get retuned, a crop takes a vessel
with it, a case is evaluated with the wrong location. Every step therefore
has a way back that does not cost a re-upload or a re-segmentation.

| What | How to undo it | Cost |
|---|---|---|
| ROI crop · region eraser · re-segmentation | «Deshacer» — `POST /api/mesh-restore/{sid}` `scope=undo` | file copy |
| Every interactive mesh edit at once | «Restaurar malla original» — `scope=original` | file copy |
| An undo taken one step too far | «Rehacer» — `scope=redo` | file copy |
| HU clipping · resampling · smoothing · bone subtraction | «Revertir» — `DELETE /api/preprocess/{sid}` | rebuild from the session's DICOM |
| Candidates + morphometry + the neck plane | «Limpiar detección» — `DELETE /api/detect/{sid}` | instant |
| Neck or dome marker placed on the wrong spot | Clear that one marker in the morphometry panel | instant |
| The medial axis and any stent deployed along it | `DELETE /api/centerline/{sid}` | instant |
| The recommendation, its clinical context and PHASES | `DELETE /api/treatment-decision/{sid}` | instant |
| A placed clip, coil packing or stent | `DELETE /api/devices/{sid}?kind=…` | instant |
| A wrongly imported custom clip | `DELETE /api/clips/custom/{sid}/{index}` | instant |

Two rules keep the session honest while all of this happens:

- **Nothing derived outlives its source.** Restoring a mesh clears the candidates,
  morphometry and centreline measured on the old one; clearing the detection also
  clears the treatment recommendation and the PHASES score, because both are
  computed *from* the morphometry. Leaving them behind produced a PDF that
  recommended a treatment for an aneurysm the same PDF reported as unmeasured.
  A mesh edit clears them in the same worker thread that writes the new mesh,
  not after it: if the browser drops the request halfway (a closed tab, a lost
  connection) the thread still finishes the edit, and what was measured on the
  old mesh used to stay (`test_mesh_edit_cortada.py`).
- **Generated outputs are cache-busted and dated.** A PDF, a DICOM SR and an STL
  are snapshots of the mesh, the measurements and the devices at the moment they
  were written. The filename is fixed per session, so the URLs carry a version
  token and the panel says when a download no longer matches what is on screen.

The mesh history lives inside the session directory, so a session that is saved
and resumed still offers «Deshacer» — the browser has no memory of edits it did
not make, and `GET /api/mesh-restore/{sid}` is what the panel asks on mount. The
same applies to the preprocessing (`GET /api/preprocess/{sid}`), the placed
devices (`GET /api/devices/{sid}`) and the imported clips
(`GET /api/clips/custom/{sid}`).

---

## Choosing a Clip

The devices step answers a specific question: **does anything we own fit this
aneurysm, and if not, what has to be made?**

### Two stages

1. **Analytic** — every clip in the catalogue is judged against the case,
   criterion by criterion. Each verdict carries the measurement that produced it,
   because "score 92.6" is not something a surgeon can check.

   | Criterion | What it compares |
   |---|---|
   | Longitud de hoja | Blade length against the **flattened** neck (see below). A blade shorter than that fails; one longer than ×3 the neck only warns (provisional rule, like the force band) |
   | Fenestración | Window calibre against the measured parent artery |
   | Alcance | Shape against dome depth (AR) |
   | Forma / localización | Shape against the anatomical region on the case |
   | Fuerza de cierre | Spring force against neck width |

2. **Geometric** — the best candidates are built at their real dimensions,
   posed on the measured neck plane and checked against the patient's own mesh.

   Two details make this mean anything. A clip across the neck necessarily
   intersects the vessel — *the neck is vessel* — so the sac and neck region are
   cut away first and the collision test runs against what remains; a hit then
   means the blade reaches a **neighbouring** structure. And several approach
   angles are tried: reporting only the best pose made a clip that clears its
   neighbours at every angle look identical to one that clears them at exactly
   one. Both numbers are reported (`clean_rolls` of `n_rolls`).

### Four outcomes, never an empty list

| Outcome | Meaning |
|---|---|
| `stock` | At least one clip meets every criterion |
| `marginal` | Usable clips exist, but all carry a caveat — the custom alternative is offered too |
| `manufacture` | Nothing fits; the answer is a specification to have one made |
| `unmeasured` | No reliable neck, so no selection is possible — mark the neck plane first |

The old recommender returned an empty list for a 1 mm neck and for a 20 mm neck
alike. An empty list *is* the answer "nothing made fits this patient"; it just
has to be delivered as a specification rather than as silence.

### The manufacturing specification

Blade length, width, height, spring, shape, angle, target closing force, and the
window diameter taken from the measured parent artery. Width, height and spring
follow the median proportions of the real catalogue rather than being invented —
but never below the smallest part that demonstrably exists. Scaling every
dimension with the blade treats a clip as one shape at different zooms, and a
2.5 mm neck then specified a 2.8 mm spring, 44 % under the shortest real one.
The spread of spring/blade across the catalogue (0.45–1.14) already says the
relation is not proportional, and the NAVARRO™ family settles it: 60 designs from
7 to 22 mm of jaw, all on the same 14.3 mm body (and the redrawn T1 on its own
14.42 mm body across 8–20 mm). A spring is sized by the force
it holds, not by the blade in front of it. When a dimension is floored the spec
says so. `POST /api/clips/manufacture/{sid}` writes the STL.

**The STL comes from the drawn designs.** It used to come from the box builder —
348 triangles with 696 boundary edges for a 10 mm clip, an open surface that no
workshop or printer can take. Anything meant to be MADE is now built from the
NAVARRO™ family, which is watertight.

**A shape the family cannot build is never substituted in silence.** Available
shapes are read off the disk, so the curved and fenestrated series become
selectable by dropping their files in. Until then a fenestrated case is offered a
commercial clip of that shape — and if no commercial clip of that shape can close
the neck either, the answer is `unavailable` rather than a near-miss presented as
an alternative.

**Two dossiers.** The internal PDF records which patient, which case and which
measurements produced the dimensions, so the order can be re-derived a year
later. The workshop PDF carries no patient data by construction — dimensions,
tolerances, material and the checks to run on the finished part. They share a
part number, which is the only thread between them.

**Both dossiers show the piece.** Three renders of the very solid that goes
into the STL — superior, anterior and oblique — so a workshop can see the shape
it is quoting. A dimension table catches an order that is dimensionally wrong; a
picture catches one that is dimensionally right and shaped wrong. They carry no
patient data: they are pictures of a clip.

**The closing force is a target, never a result.** It comes from the spring, the
alloy and the heat treatment; an STL has no material. Both dossiers demand it be
measured on the finished part before anyone calls the order done.

The spec always lists what a machinist still has to confirm — a specification
that hides its assumptions is worse than one that states them. In particular,
**no parent-artery measurement means no window diameter**: the spec says so
instead of quietly falling back to a plain clip.

### The NAVARRO™ family (made to order)

`NAVARRO™ - Variantes/` holds the institution's own designs — **67 of them,
across all four series**:

| Serie | Diseños | Se varía |
|---|---|---|
| **T1 recta** | 7 (8–20 mm de mordaza, de 2 en 2; resorte doble) | mordaza |
| **T2 curva** | 6 | mordaza, **solo tallas dibujadas** |
| **T3 angulada** | 36 (6 acodados × 6 mordazas) | mordaza y acodado |
| **T4 fenestrada** | 18 (6 mordazas × 3 ventanas) | mordaza y ventana (3/5/7 mm) |

The curved and fenestrated series arrived by being dropped into the folder, with
no import step and no code change to read them — which was the point of reading
the library off disk. All 66 exports are watertight solids in millimetres, on the
same frame, verified before wiring them in.

**T1 redrawn with a double spring (14-12-2026).** The straight series was
replaced by `NAVARRO_T1_RESORTE X2_<jaw>mm.stl`, 8–20 mm in steps of 2, read by
its own file-name pattern. Same frame and units as the rest, one solid each
(the 16 and 20 mm exports carry a 0.02 mm sliver hole in the body that changes
nothing). Its body is a different part: thicker (X ±2.35 against ±1.80), wider
(Y ±5.00 against ±4.81) and 14.42 mm long, with the jaw leaving it at z = 1.50
instead of 2.50. So the body length and the drawn sizes are per series
(`body_length_mm`, `stock_jaw_mm(shape)`): a straight 12 mm is drawn and a
straight 13 mm is a stretch, while the curved series still draws 13 and not 12.
The closing-force band is unchanged and still provisional — the double spring
has not been characterised either.

**Only this family is offered.** Clips from Sugita, Aesculap, Yasargil and Codman
are no longer proposed to a surgeon: the family now covers every shape the
selector can ask for, and a clip nobody here can obtain was a dead end — it could
not be personalised and it dragged the wrong piece into the manufacturing
dossier. That table is not deleted, because it is also the dimensional reference
the manufacturing spec derives its proportions and its floors from. Reference,
never an offer (`OFFER_COMMERCIAL_CLIPS`).

Three things about them are easy to get wrong, and each is enforced in code:

- **Use the STL, never the OBJ.** The `.obj` exports are in CENTIMETRES (measured
  ratio 9.996–10.008 against the STL across all 41 pairs) *and* unwelded — the
  7 mm clip reads as 14 334 loose triangles with 43 002 boundary edges, a
  triangle soup that cannot be collision-tested. The `.stl` are already in
  millimetres and watertight. Nothing is rescaled.
- **The name states the JAW, not the clip.** A "7mm" NAVARRO grips 7 mm on a part
  21.30 mm long (`total = jaw + 14.30 mm`, constant across T2–T4; `jaw + 14.42`
  on the redrawn T1). Measuring
  the envelope and recording it as the blade makes the selector reject, as
  "oversized ×5.3", the very clip that fits a 4 mm neck. `add_clip` therefore
  accepts a declared `blade_length_mm` that overrides the measurement.
- **The closing force is a band, not a figure.** 120–200 g by design, not yet
  characterised. It travels as a band and the force criterion is capped at
  `warn` for these clips however well the band sits — "meets the criterion" is a
  claim nobody can make yet.

**Visibility.** Stock and made-to-order answer different questions — what can be
picked up today, and what would be made for this case — so the recommendation
always shows at least the best of each. Ranking alone hid the family: a design
whose closing force is still a band is capped at `warn` on that criterion, and
with a 6 mm neck 28 of the 42 designs were viable while the best ranked 12th of
60, so every visible slot went to stock. The scores are untouched; only
visibility changed.

**Resizing.** These are manufactured per case, so the jaw is not restricted to
the drawn sizes: `POST /api/clips/navarro/{sid}` builds any jaw length, and
the panel both suggests the one the neck asks for and lets it be set by hand.
The stretch applies to the **jaw only, along its own axis** — the body and spring
are left exactly as drawn, because a uniform scale would resize the spring too
and its closing force would no longer be the family's. That is legitimate rather
than invented: sampling the jaw taper at ten stations and normalising by length,
the profiles agree to within ~0.05 mm across the drawn sizes, so the designs are
one shape stretched. Where the jaw *starts* is read off each mesh rather than
assumed — it is 2.50 mm at 0° and 90° but 3.95 mm at 15°, because the knee takes
up room. A stretched mesh is a faithful preview for display and collision
testing, **not** the manufacturing master.

### «Fabricación», a step of its own

Ordering a piece is not planning a case. Everything in **Dispositivos** answers
*what do I put in this patient, and where* — one sitting, all inside the session.
Ordering answers *how do I get the piece made*: it takes weeks, involves an
outside workshop, its register lives outside the session, and it stays alive
after the plan is closed, because the piece still has to arrive and be measured.

So it is step 7 of 8, between Dispositivos and Informe, and it is **optional** —
most cases are served by a catalogue clip and never go near it. The rail labels
it as such: a new step between two mandatory ones reads as mandatory unless
something says otherwise.

It took the manufacturing sheet (STL and dossiers) and the order workflow out of
the clips tab: **844 lines, more than a third of a step that held ~2,270.**

Two things that had to move with it. The step list was written out **four
times** — the workspace rail, the landing page, the patient sheet and the study
gallery — and sessions store the step they were saved at as an **integer**. With
four copies, inserting a step renumbers some views and not others; and every
session saved on «Informe» (index 6) would have resumed on «Fabricación». The
list now lives in `frontend/src/pipeline/steps.ts` alone, and a recorded
migration renumbers saved sessions once. Data migrations that are not idempotent
now register themselves in `applied_migrations` rather than relying on luck.

### The perforator detector was measuring the triangulation, not the vessel

Asked to explain what the feature does. Its docstring states the premise:
«Branching points have significantly higher vertex valence than straight vessel
segments». Measured on a marching-cubes isosurface with three real bifurcations,
that premise does not hold:

    valence:  median 6.00 · std 0.31 · range 4-8

On a manifold triangulation every vertex has ~6 triangles wherever it sits —
valence describes the mesh, not the shape. With the threshold it used (z ≥ 1.5)
the result was worse than chance:

    near a junction ..........  30.3 % of the surface
    of the FLAGGED vertices ..  20.9 %      → enrichment ×0.69

A flagged vertex was *less* likely than a random one to be at a branch. And the
`radius_mm` the API reported as «estimated vessel radius» was the constant 0.4,
identical for every candidate, because the valence algorithm computes no calibre.

**`services/branch_origins.py` measures calibre instead**, which is what a branch
actually is — a thin tube attached to a thick one:

1. Rasterise the interior (`vtkPolyDataToImageStencil`: 42 M voxels in 0.1 s,
   against minutes for `vtkSelectEnclosedPoints`).
2. Euclidean distance transform → distance to the wall.
3. From each vertex, march inward along its normal and keep the largest distance
   found: the radius of the tube that vertex belongs to. A max over a cubic
   window cannot do this — the window must be at least as wide as your own
   radius to see your own axis, and once it is that wide a branch vertex reaches
   the *trunk's* axis and stops looking thin. The march stops on leaving the
   vessel, so a neighbouring artery cannot lend its radius.
4. Connected thin regions are branches, accepted only if what they attach to is
   ≥1.6× thicker — which is what separates a branch from a vessel that tapers.

On the same synthetic tree: **3 of 3 junctions, at x = −6.01, 3.00, 7.97**
(truth −6, 3, 8), with the calibre and the parent calibre measured rather than
assumed.

### Why real perforators cannot be seen, and what to do instead

Asked directly: why can the app not see real perforators — is something missing?
Nothing in the software. Measured across the 2 725 DICOM files in the project,
the typical CT voxel is **0.963 × 0.963 × 0.800 mm** and the best is
**0.500 × 0.500 × 0.670**. A perforator is 0.1–0.5 mm.

With a lumen around 350 HU against parenchyma at 40, partial volume settles it:

| vessel | voxel | fills | reads as | passes a 150 HU threshold? |
|---|---|---:|---:|---|
| **0.3 mm** | 0.96 × 0.96 × 0.80 | 8 % | **64 HU** | **no** |
| **0.3 mm** | 0.50 × 0.50 × 0.67 | 28 % | **128 HU** | **no** |
| 1.0 mm | 0.96 × 0.96 × 0.80 | 85 % | 303 HU | yes |
| 0.3 mm | 0.23 iso (XA) | 100 % | 350 HU | yes |

A 0.3 mm perforator lifts its voxel 24 HU above parenchyma in the common series.
No threshold separates that from noise, and no algorithm reconstructs data that
is not in the voxel — super-resolution would be guessing, which is worse than
silence. Only the rotational-angiography series in the corpus (0.23 mm isotropic)
could resolve one, and that is an invasive study, not routine planning.

What a surgeon uses instead is the microscope, and knowing **where they arise**.
`services/perforator_anatomy.py` is the second of those: a table from location to
expected perforator territory, with what it supplies, what an infarct looks like,
the surgical note, and a source for every entry that claims a risk — there is a
test that fails if one does not have one.

It is stated for what it is: anatomy of that location, **not a measurement of
this patient**, with variants common. And the entry for the cavernous carotid
says the territory does not apply there, because a silence at the basilar apex
and a silence in the cavernous segment mean different things.

It surfaces in the decision step beside the recommendation, and in the report
inside the branch section — where it completes a short or empty list. A basilar
apex report that said only «ninguna rama visible» would be withholding the one
thing that matters at that location: thalamoperforators arise there, within
0.4–4.7 mm of the apex and sometimes **from the apex itself**, and injuring them
means thalamic infarct, coma or death.

### The warning now reaches the decisions it should inform

The scan was computed from the beginning and died in a collapsible card under
Morfometría. `perforator` appeared nowhere in `report_generator`, `dicom_sr`,
`clip_selection` or `clip_fit` — so the branches near the neck never entered the
choice of clip, and never reached the PDF.

**In the device step**, `POST /clips/plan` now returns the branch origins the
placed clip actually reaches, nearest first, with their measured calibre. The
distance is to the **clip's geometry**, not to the neck centre, and that is the
whole point: the jaw length is what decides how far the closing line extends, so
measuring from the neck would answer identically for a 7 mm jaw and a 22 mm one.

Two implementation notes worth keeping. A point locator measures to the nearest
**vertex**, so on a coarsely tessellated blade a branch the clip crosses can sit
several millimetres from the closest corner and fall out of the warning; it uses
`vtkImplicitPolyDataDistance` against the surface. And the check never sinks a
plan — a failure logs and returns nothing.

**In the report**, a «Ramas visibles cerca del cuello» table with distance,
calibre and parent calibre. It prints **even when the list is empty**, and that
is deliberate: without the calibre floor beside it, «none found» reads as «none
there», and those are different claims.

### The feature is now called what it is

«Perforantes» promised something the imaging cannot give, in both directions: no
row was necessarily a perforator, and an empty list was being read as «there are
none» when it means «none are visible».

It reads **«Ramas cerca del cuello»** now — in the panel, in the workflow rail,
in the viewer legend and on the landing page — and says the rest out loud:

- each row carries its **measured calibre** (`⌀1.1`), where every row used to
  show the same 0.4 mm constant under an API field that called it «estimated
  vessel radius»;
- with results, a line stating that these are not perforators and why: below the
  scan's calibre floor the image does not resolve a vessel, and a perforator is
  0.1–0.5 mm;
- with no results, the same floor turns «none found» into «none visible above
  N mm», which is the only claim the scan can support.

The endpoint description says the same, so the OpenAPI page cannot promise
perforators either.

### Why the scan runs at segmentation and not later

The question that prompted this: after cropping the mesh to a box or a sphere,
where are the branches in the full tree?

Cropping **overwrites `vessel_tree.vtp`** — the endpoint's own description says
«re-run segmentation to restore» — and the analysis reads that file. Measured on
the test tree cropped to ±5 mm: the junction at x = −6 is simply gone, and the
open rim left by the cut reads as thin-attached-to-thick, **inventing an origin
at x = −4.3 where no junction exists**.

So the scan runs on the full tree the moment segmentation finishes, and its world
coordinates are frozen into the session. They keep landing where they belong over
the cropped mesh, because it is the same coordinate frame. The detector also
ignores open boundary rims now, so a cut can no longer manufacture a branch.

**What it still is not.** A true perforator is 0.1–0.5 mm and CT or MR
angiography does not resolve it, so it never reaches the mesh. This finds
*visible branch origins*. The result carries `calibre_floor_mm` — the diameter
the voxel size cannot resolve — so an empty list cannot be read as «there are
none».

### The verdict was breaking one letter per line

Reported from the application with a screenshot. «Recomendación: TRATAMIENTO
ENDOVASCULAR» rendered as `TRAT / AMIE / NTO / ENDO / VASC / ULAR` in the 265 px
side panel.

The heading shared a flex row with badges that do not shrink, and it carried
`overflow-wrap: anywhere`. Adding the coverage badge left the text roughly sixty
pixels, and `anywhere` does exactly what it says: it breaks mid-word rather than
overflow. The heading now owns its line and the badges wrap on their own row
below, with normal word wrapping — no rule that can shatter a word.

**And the provenance was shouting.** Every factor carried its full source
underneath, so seven factors meant seven paragraphs burying the thing being read.
The sources are now one line each — the long reasoning lives in the PDF and in
this file, where there is room — and they sit behind a «Ver procedencia» toggle,
folded by default. Still there, no longer in the way. The endovascular profile's
copy was trimmed on the same grounds.

### A recommendation outliving the measurements it came from

`_clear_detection_state` had guarded this since it was written, with the reason
next to it: «leaving them behind made the PDF recommend a treatment for an
aneurysm the same PDF reported as unmeasured». It guarded the re-detect path.
Two routes by which the same numbers change in ordinary use were not guarded.

**Re-measuring the neck by hand.** The automatic morphometry of an open detector
cap reports a neck of 0. The clinician evaluates the treatment anyway — the neck
factor is skipped — then marks the neck plane and the neck becomes 3 mm.
Measured, before the fix:

    2) decisión: CLIPPING QUIRÚRGICO · cobertura 59 %   ← computed with neck 0.0
    3) neck re-measured by hand: 2.99 mm (manual)
    4) stored decision: CLIPPING QUIRÚRGICO             ← the old one, untouched

The report would print a hand-marked 2.99 mm neck beside a recommendation
computed when that neck did not exist.

**Recomputing PHASES.** Since the small-aneurysm branch started consulting the
risk band, correcting the hypertension flag or a previous SAH changes what the
engine would have answered, and nothing told the stored decision.

Both now invalidate — and **only when the number actually changes**. That
condition is not caution, it is required: resuming a session re-runs the
morphometry to replay the hand-marked plane, so clearing on every read would make
the decision vanish by opening the step.

The frontend keeps its own copy, so it had the same hole on both routes.
`DetectPanel` and `MeshEditTools` already cleared it; `MorphometryPanel` and
`PhasesCalculator` were the two that had been missed.

**Still open, and deliberately not fixed here:** placed clips survive a neck
re-measurement. Their coordinates are what the surgeon chose, so a clip is not
wrong — but it was placed on the neck *as it was measured then*, and after
re-marking it may no longer sit on it. Silently deleting someone's placed devices
because they refined a rim is the wrong fix; the right one is a warning, and that
needs a design decision rather than a patch.

### The shape indices stopped voting and started describing

Three of the eight factors — aspect ratio, bottleneck factor, undulation index —
came from rupture-risk literature (Dhar 2008, Raghavan 2005). Neither paper
studies the choice between clipping and coiling, and neither validated
modality-selection model uses a shape index. They were 42 of the available
points.

Looking for where morphology *does* have backing turned up something sharper than
«unvalidated». The engine gave **+20 to endovascular for AR > 2**, reasoning
«geometry favourable for coiling». The most direct evidence about aspect ratio and
coiling says the opposite about durability: **AR ≥ 1.6 is associated with
recanalisation, OR 4.15 (95 % CI 1.57–11.00)**, in 307 unruptured aneurysms with
79 months' mean follow-up (Neurol Med Chir 2022).

Both claims are true and they are about different moments. A deep dome on a narrow
neck holds coils well on the day and recanalises more afterwards. Collapsing that
into one vote lost exactly the distinction that matters, so now both are said.

**`services/endovascular.py`** describes the endovascular option instead of voting
on it, using the morphology that is published for that question:

| what it says | from |
|---|---|
| Coiling simple / asistido (balón o stent) | the wide-neck definition exists *because* it predicts the need for adjuncts, with a measured gradient: above 1.6 usually not needed, below 1.2 almost always (Brinjikji, AJNR 2009) |
| Valorar diversor de flujo | large and giant aneurysms, and it prints the complication figure rather than burying it — up to 25 % in giant ICA (2026 meta-analysis, 1 893 patients) |
| Durabilidad | the AR/recanalisation odds above, framed as «plan the follow-up», not as a contraindication |
| Domo irregular | stated as a caution and explicitly labelled a **rupture-risk** index with no validation for treatment outcome — reasonable is not the same as measured |

The profile is computed **even when clipping wins**: a multidisciplinary session
compares both options, and describing only the winner leaves half the conversation
out of the report.

The three indices are still shown on the panel and in the PDF, tagged «no puntúa»
with their reason — the same pattern as the closing force and the blade opening in
the clip selector. Deleting a measurement because it cannot vote hides it; showing
it with its provenance leaves it arguable.

A missing aspect ratio no longer costs confidence in the decision, because it no
longer decides anything; it costs detail in the profile, which the profile says
for itself.

### The detector was looking for the wrong thing

Measured on `case 3`, the only study this project has a clinical annotation for
— the doctors place its aneurysm on the **basilar trunk**. Against that, the
detector returned **five candidates and all five were wrong**: they sat on the
jagged sheet under the tree, where torn edges give high curvature. The real
lesion was in none of them.

It does not stand out by curvature. It is **the thickest point of the whole
tree** — 2.33 mm radius against a 0.57 mm median. No amount of tuning the
curvature gates was going to find it.

Two biases were fixed first, and both still hold:

- **The radius was measured on the patch, not the dome.** `sqrt(area / 4π)`
  treats the convex cap as a full sphere; a least-squares sphere fitted to the
  same points gives **1.75×** more (p10 1.53 · p90 2.35). So `min_radius_mm =
  1.5` was really demanding a ~5 mm aneurysm, and discarded **124 of 144
  regions**.
- **The positive-Gaussian fraction penalises whoever crops well.** A large
  region reaches the neck, and a neck is a saddle: negative curvature. Across
  case 3's regions the correlation between size and Gauss⁺ is **−0.29**, and
  the highest fraction (0.75) belongs to a twenty-point speck.

Then two geometric channels were added (`aneurysm_consensus.py`): **local
calibre**, and **calibre against the 6–14 mm ring around it** — the second is
what tells a sac from an artery that is simply wide, since a uniform tube
scores ~1.

**The ordering is by declared rules, not fitted weights**: best rank in any
channel, then how many channels agree, then the sum of ranks. With one
annotated point, any formula would be overfitting with a nicer name. Ordering
by *best rank* rather than by agreement is deliberate — case 3's lesion is
found by a single channel, and rewarding agreement would have buried it.

**What is not promised is the order.** Between two meshes of the same study
differing by 17 vertices out of 12 776, the top curvature candidate moved from
rank 1 to rank 4, with a deterministic pipeline. That is why the panel stopped
badging the first one as «Principal», and why `test_detector_case3.py` only
asserts presence.

### The blue patch is not the sac, and the sac already existed

For a geometric hit the highlighted mesh is a **ball around the point**, so it
includes vessel wall: it says *where to look*, not *what the lesion is*. It is
labelled `patch_kind: "locator"` rather than left to look like a segmentation.

Delimiting the body automatically was tried and does not work:

| stopping rule | extent |
|---|---|
| calibre > 1.25× the neighbouring vessel | 31.3 mm — leaks down the trunk |
| ratio > 1.3 / 1.6 / 2.0 | 19.2 / 16.6 / 11.0 mm — no natural cut |
| positive Gaussian, raw | 3.4 mm — drowns in mesh noise |
| positive Gaussian, smoothed | 11.5 mm, *stable* across 8/15/25 passes |

The last one looked convincing. Validated against synthetic sacs of known size
glued to a tube, it returned **27.5 mm for a 4, 6 and 8 mm sac alike** — it was
not finding the dome, it was flooding the tube. A cylinder has **zero** Gaussian
curvature, so "positive Gaussian" never stops at a vessel; and the stable
11.5 mm was the distance cap, not convergence.

What does delimit the sac is the neck. That was already implemented: marking it
re-isolates the sac **from the volume** into `aneurysm_sac.vtp` — which was
being written to disk and never displayed. It now reaches the viewer through
`sac_mesh_url` and replaces the locator once it exists.

### Bone is removed by connectivity, because brightness cannot

The mesh arrives with the tree plus a handful of large blocks — measured on
case 3: eleven pieces, the smallest **228 mm³**, sitting 37–92 mm away. The
size filter cuts below 5 mm³, so it never reached them. They are bone.

And no threshold separates them. Sampling the volume inside each piece:

    TREE   median 3049   p5–p95 [-318, 6896]
    BONE   median 1590   p5–p95 [  531, 2192]

**99 % of the bone falls inside the tree's own range.** The best possible global
threshold (2199) would keep 61 % of the tree and still leave 4.9 % of the bone —
raising it to kill bone kills the distal vessels, which is where "the mesh comes
out broken" came from.

What does separate them is that they do not touch. «Solo el árbol principal»
keeps the largest connected component: case 3 → 60.3 %, case 9 → 63.7 %, and in
both that component **is** the tree. It refuses on CTA, where contrast touches
bone and the largest piece is the whole head (795 000–1 220 000 mm³) — there the
ROI crop and the region eraser are the answer, and the refusal says so instead of
doing nothing.

### The band's ceiling decides whether the lesion is on the list at all

The XA band is `[p99, p99.9]`, and the mask is `>= lower AND <= upper`, so the
ceiling drops the brightest voxels — in a contrast 3DRA, the cores of the
fullest vessels. That is not a detail: it decides whether the aneurysm is
detected.

    case 3              with the ceiling: the lesion ranks 3
                        without it:       rank 9, off the five-candidate list
    the 3DRA 384³ exam  with the ceiling: it does not appear at all
                        without it:       rank 1, 2.11 mm from the annotation

Opposite answers, so the checkbox cannot have a default. And it cannot be
decided automatically either: the obvious rule — drop the ceiling when it is
cutting the tree — was measured and does not separate the two. What the ceiling
removes is almost entirely bridges between pieces in **both** cases (88 % in one,
89 % in the other); the tree gets more connected either way. What actually
decides is *what makes each lesion stand out*: case 3's is the thickest point of
its vessel, and without the ceiling every dense vessel fattens and it stops
standing out. That depends on where the lesion is, which is the one thing nobody
knows beforehand.

So the app stops asking. «¿Cuál uso? Probar con y sin techo» segments and
detects both ways and shows the two lists merged, marking which configuration
each site comes from — the sites that appear in only one are the ones a wrong
choice would lose. It costs two segmentations and two detections (115 s on the
real exam), it runs at the same resolution the segment button will use, and it
writes nothing: choosing is still a separate, explicit step.

### The validated model itself, instead of a copy of it

A literature review of the clip-vs-endovascular decision turned up a gap that was
about variables, not weights: the two published models that actually choose a
modality — the Japan Stroke Data Bank score and SHARP — are built on age, WFNS
grade, Fisher grade, prior stroke, size and location. This engine had six
morphological factors and none of the clinical ones, so age, WFNS and Fisher were
added to the balance with hand-picked weights.

That was a **copy of a fitted model, made by hand**. The 72 and 80 year cut-offs
were literally the Japan model's. So the copy was replaced with the original, in
`services/jsdb.py`: a logistic regression over **3 547 aneurysmal subarachnoid
haemorrhages** (2 666 clipped, 881 coiled, 1998–2013), points assigned from the
odds ratios, validated on an independent series of 269. Neurol Med Chir (Tokyo)
2021;61(2).

**It does not vote, and cannot.** Its variables were already in the engine, so
summing both would count them twice — the same defect as the neck and the DNR
below. The split is: the JSDB owns the clinical side of a *ruptured* case, the
engine owns the geometry (which the model has none of) and the clinical side of
an *unruptured* one, where the JSDB does not apply at all — its whole cohort is
haemorrhage, so it returns nothing rather than two flattering zeros.

| | clipping | endovascular |
|---|---|---|
| Age | ≥ 72 → 1 | ≥ 80 → 1 |
| Prior stroke | > 1 → 1 | ≥ 1 → 1 |
| WFNS | II–III 1 · IV 2 · V 3 | III 1 · IV 2 · V 3 |
| Fisher 4 | — | 1 |
| Size > 15 mm | 1 | — |
| Location | vertebrobasilar → 1 | MCA or ACA → 1 |
| **max** | **7** | **7** |

Two scores, not one, and that is the point. The engine returns a *difference*: a
balance of 0 means "tie" and never "both routes look bad". Two separate scores can
say it, and that is the signal that actually sends a case to a multidisciplinary
session. The panel and the PDF flag it when both pass 3 points — a threshold this
application chose and declares as its own, because the authors publish no bands
and no AUC, only that the poor-outcome rate correlates with the points (p < 0.001).

`prior_stroke` is new to the whole application. The nearest thing that existed was
PHASES' `earlier_sah`, which is narrower — a previous haemorrhage from *another*
aneurysm.

**What the split changed, measured.** Rupture still weighs 30 — it rests on AHA/ASA
2023 Class I LOE A, and the rule that a Class I recommendation must not sit below
any other single factor (the largest of the others is 25) still holds:

    ACM no roto                     saldo +20  →  CLIPPING QUIRÚRGICO
    ACM ROTO                        saldo −10  →  DISCUSIÓN MULTIDISCIPLINARIA
    ACM roto + WFNS 5               saldo −10  →  DISCUSIÓN MULTIDISCIPLINARIA
                                               JSDB: clipping 3 · endovascular 4
    ACM roto + WFNS 5 + Fisher 4    saldo −10  →  DISCUSIÓN MULTIDISCIPLINARIA
                                               JSDB: clipping 3 · endovascular 5
    Basilar ROTO                    saldo −55  →  TRATAMIENTO ENDOVASCULAR

The grades no longer move the balance — the three ruptured MCA rows are identical
there — and they move the fitted model instead. Fisher 4 shifts only the
endovascular arm, which is the asymmetry a single 10-point weight could not carry.

**And when the two disagree, the decision says so.** The engine decides on geometry
and guideline; the JSDB on this patient's clinical profile. Neither sees what the
other sees, so a disagreement is not a fault in either — but hiding it would be
one, and a single number hid it by construction. It now prints as a DISCREPANCIA
note.

### One measurement was being charged twice

The neck scored for its diameter (25) and again inside the DNR (15), which *is*
dome ÷ neck: a narrow neck made the first small and the second large, so a single
measurement collected **40 of the engine's points — more than rupture**. That is
what made geometry dominate every clinical input.

And they were never two criteria. Brinjikji defines a wide neck as "neck ≥ 4 mm
**or** DNR < 2" — two halves of one published definition. They are now evaluated
together and score once, worth 25:

| condition | direction | points |
|---|---|---|
| neither criterion met (neck < 4 mm and DNR ≥ 2) | endovascular | 25 |
| neck > 5 mm **or** DNR < 1.5 | clipping | 25 |
| meets it narrowly (neck 4–5 mm, or DNR 1.5–2) | — | 0 |

The borderline band used to push *toward* endovascular (+5 for a 4–5 mm neck, +8
for a DNR of 1.5–2), which is an odd direction for something just classified as
wide. Neutral says what is actually happening: the criterion does not separate the
routes there.

The DNR is still displayed, tagged «no puntúa», saying where it was counted.

### "Which route?" is not "should we treat?"

The under-3 mm branch was the only place anyone asked whether to treat at all. At
8 mm the engine jumped straight to picking a route, and a verdict reading
"TRATAMIENTO ENDOVASCULAR" is read as though treatment were settled when nobody
settled it.

Every unruptured case now carries a note saying the engine answered *which route*,
not *whether*, and giving the PHASES figure when one exists. **It deliberately does
not change the verdict**: ESO 2022 frames the decision as rupture risk against
procedural risk, and this application does not compute procedural risk. Inventing a
diameter threshold to recommend surveillance would repeat exactly what the 3 mm
shortcut already got wrong. What can be done is to stop leaving the question
unasked.

### «What if the fields are empty?» — nothing is mandatory, and three cannot be

WFNS grades a subarachnoid haemorrhage, Fisher grades the blood on a CT, and the
JSDB itself only exists for a ruptured aneurysm. For an incidental one none of
them exists, so none can be required, and the panel only asks when the case is
marked as ruptured.

Nothing else is required either — a missing input has always just skipped its
factor. What was wrong was the reporting. Confidence came from |balance|, and the
balance grows by *adding factors*, so it measured how much data existed rather
than how much was known:

| data available | before | now |
|---|---|---|
| everything | Alta | 100 % |
| neck + AR + location | **Alta** | 71 % · Moderada |
| neck only | **Moderada** | 49 % · **Baja** |

(WFNS and Fisher no longer appear in this figure at all. They belong to the JSDB,
which declares its own `known_pct`; counting them here would drop two different
coverage bars for one missing input.)

A verdict from one measurement was being presented as moderately reliable. The
result now carries `coverage_pct` — the share of the *available weight* the engine
could evaluate — and `missing_inputs`, naming what it did not see. Confidence is
capped by coverage, because agreement among the factors that were seen cannot make
up for the ones that were not.

One distinction the coverage keeps: a **neutral** factor is not a **missing** one.
An 8 mm diameter falls in the 5–12 mm band and scores nothing, but it was known —
the engine looked and decided it does not tilt. Only genuinely absent inputs cost
confidence.

### The rupture risk the app had already computed did not reach the decision

PHASES lives in the morphometry step and estimates a 5-year rupture risk. The
clip-vs-endovascular engine lives two steps later and takes its inputs from the
morphometry, none of which is PHASES. The only thing connecting them was a button
that clears both.

That was tolerable while they answered different questions — PHASES asks whether
to treat, the engine asks how — except the engine also answers the first one: an
aneurysm under 3 mm short-circuits to «VIGILANCIA ACTIVA», confidence **Alta**,
before evaluating a single factor. On diameter alone. So:

| same 2.8 mm aneurysm | PHASES | 5-year risk | engine said |
|---|---|---|---|
| Finnish, hypertensive, prior SAH, ACoA | 14 | **17.0 %** | vigilancia activa, confianza Alta |
| no risk factors, ICA, general population | 0 | **0.4 %** | vigilancia activa, confianza Alta |

Forty-two times the risk, same verdict, same stated confidence — two screens of
one application contradicting each other about one patient.

The shortcut now reads the stored score. A low or moderate risk still gets
surveillance and cites the figure; **a high one returns «discusión
multidisciplinaria»** and prints both numbers, because the two disagree and
saying so is more useful than picking one. With no PHASES computed the verdict
stands but confidence drops to Baja and the note says the recommendation rests on
diameter alone. A ruptured aneurysm never reaches the branch at all: PHASES is
validated on incidental aneurysms and says nothing about one that has bled.

No new threshold was invented for this. The bands are the ones `phases.py`
already applied, and where the app cannot resolve the comparison ESO 2022 frames
— rupture risk against procedural risk, and the procedural risk is not in this
application — it stops pretending the comparison is resolved.

### Every weight now says where it comes from

Two different things were being called evidence-based. The **thresholds** mostly
are published: a 4 mm neck and a dome-to-neck ratio of 2.0 are the standard
wide-neck definition (Brinjikji, AJNR 2009). The **weights** are not — no
published model assigns 25 points to a wide neck and 20 to an MCA location, and
nothing in this repository attributed them.

Every factor now carries a `source` naming both, and it travels to the panel and
into the PDF under the factor name. Three things it makes visible:

- the heuristic weights say `heurístico, sin fuente` rather than looking derived;
- the Aspect Ratio, Bottleneck Factor and Undulation Index say they come from
  **rupture-risk** literature (Dhar 2008, Raghavan 2005) and are not validated
  for choosing a modality — they are 42 of the available points;
- the rupture factor cites AHA/ASA 2023 Class I LOE A, and notes that its weight
  (15) is below the neck's (25) and the location's (25) despite resting on the
  strongest evidence of the eight.

Sitting in the same file is what a full literature review turned up and this
engine does not do: the two validated modality-selection models — the Japan
Stroke Data Bank score and SHARP — are built on age, WFNS grade, Fisher grade,
prior stroke, size and location. Six of these eight factors are morphological
instead. Age and comorbidities are collected here and deliberately not scored;
WFNS and Fisher are not collected at all.

### The bar was reading as a probability, so the bar is gone

«CLIP 72 % · ENDO 28 %» is the ratio of two heuristic sums normalised to 100. It
is not a probability, not a proportion of patients, and not a confidence
interval. The first attempt kept the bar proportional and put the raw points on
it instead of the percentage, with a line saying what they were.

That was not enough, and the clinical direction said so: **no score at all
leaves the engine now.** What goes out is the recommendation, its confidence,
how much of the case could be evaluated, and the factors with the side each one
pushes to and where its threshold comes from. What stays inside is the weighted
sum — the recommendation is still derived from it, and the invariants around it
are still tested — but it reaches no screen, no PDF and no session state.

    removed from the API   clip_points · endo_points · clip_pct · endo_pct · balance
    removed per factor     points  (the side it pushes to stays)
    removed from the PDF   the proportional bar and the «Pts» column
    removed from state     treatment.clip_pct and friends — still in the CLEAR
                           list, because sessions saved earlier have them

**The JSDB lost its counters too, and for a different reason.** It is a fitted
model, not a heuristic, so the instinct is to keep its numbers. But its authors
publish neither bands nor an AUC — they validate that the poor-outcome rate
correlates with the score, and nothing more. On screen «4 vs 2» reads as twice
the risk, which is exactly what the model does not say. What it does support is
the comparison, so the verdict («clipping is the less penalised route», «BOTH
routes look bad») and the variables penalising each route stay, without figures.

**PHASES is untouched**: it is a published instrument whose output is a rupture
probability, it lives in the morphometry section, and it is not what the
treatment engine adds up.

One thing had to be fixed to make any of this visible: the engine computed
`notes` and threw them away. `_to_dict` never emitted them, the model had no
field, and the report's notes loop had always printed an empty list. The whole
reasoning of the small-aneurysm branch — the part that now carries the PHASES
comparison — had never left the engine.

### Every placement collided, because the neck counted as an obstacle

Reported from the application: «I have tried several clips and there is always a
clip–vessel collision». There was. `POST /clips/plan` tested the clip against the
whole vessel mesh — sac and neck included — so it was asking «is the clip where it
should be?» and reporting «yes» as a collision. Closing on the neck is the
manoeuvre.

Measured on one geometry across the six rolls the verification uses:

| | whole tree | neck carved out |
|---|---|---|
| clean rolls | **0 of 6** | **4 of 6** |
| contacts at 0° | 1331 | 539 |
| contacts at 90° | 677 | 0 |

Every placement looked fouled, and the two rolls where the clip's body really did
sweep the parent vessel — 0° and 150° — were buried in the noise, which is the
part of the check worth having.

`clip_fit` had carved the neck since it was written; `test_clip_selection` even
says why, in a comment: «Without this every clip "collides", because the neck IS
vessel.» Only the placement path never learnt it, so the panel that judges a
candidate and the panel that places it disagreed about the same clip on the same
mesh. They now use the same obstacles, and there is a test that asserts they
agree roll by roll.

Two things came with it. `collision_detected` now means «touches anatomy outside
the neck», which is what a surgeon can act on, and the panel's label says which
question was answered rather than showing a bare Yes/No. And when no neck has
been measured the region cannot be carved: rather than report a number that
cannot separate the two cases, the result carries `neck_region_excluded: false`
and says the check needs morphometry to mean anything. The contact count is still
shown — what is withheld is the interpretation, not the data.

**The clips are not oversized.** A 7.5 mm jaw is the minimum a 5 mm neck takes
(see «The jaw is sized against the flattened neck»); the 18–25 mm behind it is the
spring and the grip, which the applier holds outside the field. That body can foul the vessel at a bad roll, and
now that the noise is gone, the check says so.

### The jaw is sized against the flattened neck, not against its diameter

A neck is not clipped at the width it has in the image. When the blades close,
the round section is squashed into a flat slit and what is conserved is the
**perimeter**, so a circular neck of diameter D closes along

    πD / 2  ≈  1.571 · D

That is the geometry behind the clinical rule. «Aneurysm clips: What every
resident should know» (Neurology India) puts it as: the neck diameter increases
by about 50 % when squeezed shut, so the blades should be 1.5 times the neck —
and the numerical study «Pre-selection blade size choice for the microsurgical
clipping of cerebral artery aneurysms» (2024) measures a deformation of at least
1.4×. Both are the same π/2 with more or less flattening. The same review says
what it is for: **incomplete closure at the distal side of the neck is the most
common cause of a dome that keeps filling.**

The selector used to aim at ×1.35 as the centre of a Gaussian, which had two
consequences: a blade that could not close the flattened neck merely scored
low instead of failing, and a blade *longer* than 1.35× scored worse than one
that fell short. Now the requirement is a **floor**:

- below it the clip fails outright — it does not close the neck;
- at it the clip is correct, because the deformation is already counted;
- above it, ranking prefers the shortest jaw that clears the requirement, and
  the ×3 cap plus the collision check still catch a blade whose tip lands on
  healthy tissue.

**The factor assumes a circular neck, and we can do better than assume.** When
the neck plane is marked, the contour is measured on the mesh and half its
perimeter is that patient's exact closing line. It matters because the stored
`neck_mm` is the *equivalent-circle* diameter derived from the contour AREA, and
for an oval neck that underestimates:

    neck 6.0 × 2.7 mm   →  equivalent circle 4.0 mm  →  rule says 6.0 mm of jaw
                           perimeter 14.2 mm          →  real closing line 7.1 mm

A measured perimeter is only trusted between ×1.5 and ×3 of the diameter: by the
isoperimetric inequality the circle is the *shortest* perimeter for a given area,
so reading less than πD means the plane caught two loops or an open contour, and
the rule takes over.

**What it broke, and that was worth breaking.** A 20 mm neck no longer has a
single-clip answer in the family — its closing line is 31 mm and the longest jaw
drawn is 22 — so it now returns a manufacturing specification instead of a piece
that would not close it. And the made-to-order offer used to be withheld whenever
a drawn size sat within half a step of the target; that had to learn the
asymmetry, because a drawn size *below* the requirement is not close enough, it
is short. A 5 mm neck wants 7.5 mm and the nearest drawn jaw is 7.

### The approach corridor stopped being two points and a line

Asked by the clinical direction: the software should assess the approach
trajectory, the viability of the procedure should depend on it, and it should
say what tissue is crossed and what could be compromised — or that nothing is.

What existed was a straight line. Entry and target were picked, depth and
incidence angle came back, a cylinder was drawn and that reached the report.
Nothing looked at what is *inside* the corridor, so it could not say whether the
approach is workable and it fed nothing downstream.

**What is measured now.** The corridor is a cylinder of radius `radius_mm`
(5 mm by default, and that is this software's assumption, published with the
result). Seventeen parallel rays are cast through its cross-section and
intersected with the patient's mesh:

| | |
|---|---|
| Vessels crossed | position, distance from entry, and calibre |
| Calibre source | the frozen branch scan when an origin is within 3 mm, else the longest chord a ray makes inside that piece, which approximates the diameter |
| Near misses | distance to the closest branch origin the corridor does *not* cross, with its calibre |
| Target exclusion | a ball around the aneurysm that grows with the sac — without it the dome itself counted as an obstacle and no approach was ever viable |

**The verdict is three states from explicit rules**, not a weighted sum — the
same reason the treatment engine stopped showing figures. A vessel of ⌀ ≥ 1.5 mm
in the way is `no_viable` («that does not move aside»); something thinner, or
passing within 2 mm of a branch origin, is `revisar` — it may be a vein or a
mobilisable branch, and that is the surgeon's call; anything else is `viable`.

**Two things it refuses to claim.**

*It does not measure bone.* Bone is not separable from contrast by intensity —
99 % of it falls inside the tree's own range, measured on case 3 — so the only
defensible statement is that there is **dense material where the vascular mesh
does not reach**. It is labelled that way, and it stays out of the verdict:
nothing here can tell the craniotomy from a deep bony obstacle. On a
**subtracted** study not even that: the image contains no bone and no
parenchyma, so the corridor can only speak about vessels, and it says so instead
of reporting «0 mm of bone», which would read as a clear path.

*Without a mesh there is no verdict.* The corridor comes back `null`, not
«viable». A verdict issued without having looked at anything is worse than no
verdict.

And the caveat that travels with every corridor: a 0.1–0.5 mm perforator never
reaches the mesh, so a clear corridor here is **not** a corridor without
perforators.

The verdict is persisted, printed in the PDF beside the depth and the angle, and
cleared with the trajectory — leaving it behind would describe a path nobody has
marked any more.

Still to come on this feature: having the software **propose** a corridor
(sweeping directions and keeping the clear ones), and letting it **feed the clip
recommendation**.

### Proposing a corridor: only vessels block, and never through the face

Second stage of the approach work. The software now sweeps 300 directions
around the aneurysm and returns the clear ones, best first.

**Only vascular tissue blocks.** That was the instruction, and it happens to be
the only thing the image separates reliably: bone shares its intensity range
with contrast. Nothing else vetoes a corridor.

**Two sectors are refused outright**, because an approach through them is not a
worse approach, it is one that does not exist:

    from below      more than 15° under the axial plane — the neck, the base
    the face        clearly anterior AND under 20° of elevation — orbit, nose

A frontal craniotomy is also anterior, which is why the face filter needs *both*
conditions: it comes in above the orbital rim and survives.

**Which way is the face?** That needs the patient's orientation, and it was in
the DICOM all along — just not where the loader looked. `ImageOrientationPatient`
sits at the root of a classic series, but in a multiframe 3DRA (what this project
has) it lives inside `PerFrameFunctionalGroupsSequence[i].PlaneOrientationSequence`.
Asking for the root attribute returned `None`, so nothing downstream knew where
anterior was. On case 3 the axes come out as: rows toward patient **left**,
columns toward **superior**, slices advancing **anteriorly** — so the mesh's +z is
the patient's front, which no one would have guessed. **Without those axes
nothing is proposed**: a corridor through the orbit could not be ruled out, and
proposing blind is worse than not proposing. A placeholder orientation (exact
identity plus a position at the origin, what a default exporter writes) is used
but flagged as unverified.

**What is proposed is a direction, not a craniotomy.** Naming an approach needs
the skull and the scalp, and a 3DRA reconstructs a cylinder around the vessels
that does not reach the scalp at all. So each proposal reads «posterior left,
28° above the axial plane», and says whether its entry point is real skin or
just the edge of what the study images.

**Two measurements that had to be fixed against real data**, both found by
running it on case 3 rather than on synthetic tubes:

- *The head threshold.* A 3DRA is not in Hounsfield units — case 3 ranges from
  −15 000 to 33 000 — so «air» cannot be a constant. Calibrating «inside» from
  the central block put the cut at −553, which is **above** the parenchyma
  (−400): the ray left the head 13 mm from the aneurysm and called it skin. An
  entry on the skin 13 mm from an intracranial lesion does not exist, and the
  software was reporting it confidently. The global median fails the other way
  (it collapses when the head is under half the field, normal in CT), and Otsu,
  tried, separates *contrast* from everything else — on case 3 it cuts at −33
  and leaves 82 % of the head outside. The p75 is tissue in both regimes.
- *Speed.* 100 s for 300 directions. The locator was rebuilt per direction, but
  that was only 10 % of it: the real cost was recomputing the head threshold —
  a percentile over 56 million voxels — once per direction. Hoisted, plus a
  cheap single-ray first pass before the 17-ray beam, it is **0.9 s**.

### The corridor picks the piece, and the rehearsal shows the corridor

Third stage. The direction asked that the approach drive the clip
recommendation, and that the placement video include the established
trajectory.

**The bend a corridor demands is geometry, not a table.** The blades have to sit
*across* the neck — lying in the neck plane — and the shaft comes out along the
corridor. The angle between those two directions **is** the bend the piece
needs:

    bend = 90° − angle(corridor, neck→dome axis)

A corridor lying in the neck plane (90°) is served by a **straight** clip,
because in a straight clip the shaft and the blades are the same line. One
coming down the dome axis (0°) would need 90° of bend for the blades to lie
across. The trajectory endpoint already returned that angle; it now reaches the
selector.

**This criterion votes**, unlike the blade opening and the closing force, which
are shown and do not. The difference is where the number comes from: how much
clearance a surgeon wants over the neck is a judgement nobody has signed, while
the angle between the corridor and the neck plane is fixed by the two
directions. A straight clip does not go down a corridor arriving at 60° to the
neck plane, and that is not an opinion. It degrades rather than disqualifies —
a few degrees can be recovered by opening the field, and a corridor is an
intention, not a rail. Without a marked trajectory the criterion **does not
exist**, rather than assuming the most convenient corridor for each clip.

Priority is unchanged where it should be: a wide neck still argues for a curved
piece, because blade curvature and shaft bend are different axes. The corridor
still reaches the ranking through the criterion.

**The rehearsal.** The animation already used the marked trajectory — but a
**resumed** session came back without it. The points were on disk and in the
PDF, the store was empty, so the viewer drew no corridor and the rehearsal
silently fell back to its default approach: the video showed a manoeuvre nobody
had planned. There is now a `GET /api/trajectory/{sid}`, and resuming restores
it. And the corridor is no longer drawn as a ruler line but as the **volume it
is** — a translucent 5 mm tube — because what the video has to show is the clip
and its applier coming down a space they have to fit through.

**«Alinear con el abordaje» (optional).** The pose of a clip is position, normal
and roll, and nothing in it read the trajectory: the starting roll leaves the
blades along the parent artery, so with a corridor marked the shaft could point
anywhere, and in the rehearsal the clip came down «sideways». With Entrada and
Diana both marked, the selected clip's row in Clips › Colocar now carries
«Alinear con el abordaje». It asks `POST /api/clips/align` for the roll that
turns the shaft towards the corridor entry and writes it the same way typing
«Rot°» does, so the usual re-placement follows. Under the button it says what
the roll could not close — «Mango a 12° del corredor», the angle left between
the shaft and the entry, which a different bend or opening the field would have
to absorb — or, when no roll helps (the corridor arrives along the neck normal,
the shaft of that piece leaves along it, the entry sits on the clip, or the
piece has no shaft to measure), the reason, and the clip stays as it was. The server **measures** the shaft on the piece's
mesh, because it does not leave on the same side in every family.

What it does not do: it only changes the roll (the blades stay across the neck;
no tilt, no other piece); it never runs on its own — marking or moving the
trajectory does not move a placed clip; and **it does not check that the applier
fits down the corridor**. Without a trajectory the button is not there and
placing a clip works exactly as before: the trajectory is never a prerequisite.
The figure is for that pose and that entry, so it disappears when either moves.
A roll typed outside ±180° is sent wrapped (200° is −160°), since the route
rejects anything else.

**The rehearsal follows the marked corridor.** It used to run in a straight line
from the entry to the clip, which for a clip off the corridor axis — the usual
case: the target is marked on the aneurysm, the clip sits on the neck — cut
diagonally through the drawn tube. With Entrada and Diana marked it is now two
legs (`recorridoEnsayo.ts`): down the corridor axis to the foot of the clip —
the point of the entry→target segment closest to it, clamped to the segment —
and from there across to the neck, with the final orientation all the way. The
card names the leg («Entrando por el corredor», «Del corredor al cuello»,
«Cerrando sobre el cuello»). The travel lasts 2.4 s up to 24 mm and then grows
with the path at 10 mm/s, capped at 5 s, plus 1 s for the close: a 60 mm
corridor in the old fixed 2.4 s went by too fast to see. With the default
corridor (no trajectory, or only one of the two points) nothing changes:
straight line, 2.4 s, and the card says «corredor por defecto».

A prepared rehearsal no longer outlives the trajectory it was prepared with:
marking, moving or clearing Entrada or Diana drops it back to «Preparar ensayo»
and says why. Aligning with a rehearsal prepared drops it too, since the three
rehearsal parts are shown *instead of* the placed clip and would keep the old
roll. With no clip placed, the rehearsal now uses the roll a new clip is born
with (blades along the parent artery) rather than 0.

**To get the video of the run:** mark Entrada and Diana, place the clip, align it
if wanted, «Preparar ensayo», then «● Grabar» in the top bar, «Reproducir», and
stop the recording when the jaw has closed. The recording is what the viewer
shows, so the corridor tube is in it as long as it is drawn. It is a picture of
the planned manoeuvre, not a simulation: nothing in it says the path is free.

### «Can you simulate how the aneurysm deforms?» — half of it, honestly

The clinical direction asked for a simulation of the sac deforming as the jaw
constricts it. That can be programmed and it cannot be defended, so what got
built is the half that can.

**Why the deformation itself is out of reach.** A wall deformation needs the
wall's **thickness**, its **mechanical properties** and the **intraluminal
pressure**. None is measurable here: an aneurysm wall is 0.05–0.5 mm and this
project's voxel is 0.32 mm. And there is nothing to validate the result
against. It is the same dead end as the Alvarado-style score that was already
turned down — a convincing video comes out and nobody can say it is true.

**What is answerable is the clinical question behind it: how much aneurysm is
left.** When the blades close, what lies on the dome side leaves the
circulation and what lies on the artery side stays in. That is geometry over two
objects that already exist — the isolated sac and the placed clip — so
`GET /api/clips/occlusion/{sid}` splits the sac at the clip's closing level and
measures both sides:

| | |
|---|---|
| excluded | what the clip takes out of circulation |
| remnant | what stays connected to the parent artery — the number that matters |
| remnant width | across the neck plane |
| outcome | complete occlusion · neck remnant · residual aneurysm |

Both halves are capped before measuring, because an open surface has no volume
worth reporting; the test asserts that they add back up to the sac. With several
clips the most **proximal** closing line rules — anything above it is already
excluded by it — and for a picket-fence construct that is an approximation, said
out loud.

**The one deformation this project does assert** lives elsewhere and comes from
conserving the perimeter: the round neck is flattened, and its closing line
measures half the perimeter (see «The jaw is sized against the flattened neck»).
That is not a model, it is a length.

The result carries what it is not: geometry rather than mechanics, why the wall
cannot be deformed with this data, and that the 15 % cut between «neck remnant»
and «residual» is a presentation convention of this software rather than a
validated clinical threshold.

**And the illustration, asked for explicitly as one.** «Show the sac being
constricted, from geometry only, leaving the clip's physical and material
properties out for now.» So the rehearsal plays it: four frames of the sac
narrowing between the blades, from 25 % to 100 % of the closure, swapped in as
the closing phase advances.

It is a displacement field, and it says so. Points inside the grip are drawn
toward the blades' mid-plane; the influence fades with distance from the closing
line — a **compact** falloff, not a bell, because with a Gaussian the dome 6 mm
away still narrowed by 12 % and the drawing implied the clip squeezes what it
does not touch. Nothing outside the jaw length moves either, so a sac wider than
the blade is not crushed whole. **No wall yields, no volume is conserved** — real
tissue displaces somewhere and here it goes nowhere — **and no property of the
clip or its material takes part.** It is a drawing that moves.

What *is* true of the drawing is **where** it flattens and **in which
direction**: both are read off the placed clip's own geometry (the axis the
blades close along and the axis of their length, taken to the clip's pose),
not set as parameters. And the frames are computed in the backend rather than
in the viewer, because a deformation is a different geometry per moment — not
something a matrix can do on the GPU.

### Two clips, when no single blade closes the neck

Asked by the clinical direction: *can multi-clip treatments be supported, or is
this single-clip only?* Half of it already worked and half of it did not, and
the half that did not was the half that matters for a large neck.

**Placement was never single-clip.** `POST /api/clips/plan` takes a *list* of
placements, builds each clip at its pose, combines them, and measures neck
coverage and collisions **on the combination**; the panel lists the clips placed,
the report prints them all, and a catalogue clip and a custom one can sit in the
same plan. What was single-clip was the **recommendation**: for a neck no blade
closes, the only answer it had was «have a longer one made».

That left out what is actually done in theatre, and it is described technique:

- **tandem / stacked** — one clip parallel to the parent vessel, others stacked
  under or over it reinforcing the closure;
- **picket fence** — several clips in a row, **overlapping** and staggered along
  the neck, rebuilding it in sections. The published series does a giant MCA
  with seven fenestrated clips and an AComA with four.

So the selector now also computes a construct: the fewest jaws **that exist**
whose combined closing line covers the requirement. With `n` equal jaws of
length `j` overlapping by `s`,

    coverage = n·j − (n−1)·s

The overlap is the point. Blades are laid overlapping, not end to end: letting
them meet at the tips leaves the join unclosed, which is the same way of failing
that the flattened-neck rule exists to prevent. **The 2 mm is this software's
assumption** — the sources describe the overlap without giving a distance — so it
is named, shown on screen and listed as a question for the surgeons.

It is offered **beside** the manufacturing specification, never instead of it:
for a 20 mm neck (30 mm of closing line, longest drawn jaw 22 mm) the two real
answers are «have a 30 mm jaw made» and «put two 16 mm clips overlapping 2 mm»,
and choosing between them is the surgeon's call. Three things the construct says
about itself: which technique to use is not its decision, the overlap is an
assumption, and the accumulated weight of several clips can kink the parent
vessel — reported after tandem clipping (J Neurosurg 2015;123:472).

Capped at four clips. The picket-fence series reaches seven, but proposing a
long row from geometry alone is further than this software can see.

### The blades never opened as far as the mechanism does

Noticed from the application, watching the rehearsal: the jaw did not look wide
enough for the neck it was going onto. Two separate things behind that, and only
one of them was a bug.

**The angle was solved with a tangent.** `blade_swing_deg` set the swing so that
`lever · tan θ` equalled the half-gap. But a blade tip does not slide along a
line at the end of the lever — it rides an arc, so turning by θ carries it
`lever · sin θ` sideways, and sin θ < tan θ. Every clip in the rehearsal opened
short of its own applier: measured, 2.0 % on the 22 mm jaw up to 6.7 % on the
10 mm one, always in the same direction, never wide. Arcsine now, and the tips
part by exactly the specified opening on all six drawn sizes.

**And a whole dimension was going unjudged.** The jaw LENGTH has to span the
neck; the OPENING is perpendicular to it and is capped by the applier rather
than the blade — a 22 mm jaw parts no further than a 10 mm one. The criteria
were `coverage`, `reach` and `force`, none of which looks at that axis, so a
15 mm neck was handed a 19 mm jaw, correct on everything it was asked, whose
tips never part beyond 10 mm. Nothing said so.

There is an `opening` criterion now, and it **warns without voting** — weight
0.0, like the closing force, but for the opposite reason. The force is a
constant and cannot rank anything; the opening discriminates perfectly well, and
the problem is that how much clearance over a neck is enough is a clinical
judgement nobody here has signed. Weighting an unvalidated threshold would
reorder the list on an opinion. The arithmetic is not an opinion: the tips part
this much, the neck measures that much, and when the first does not exceed the
second it says so — along with whether the figure is the designer's or inferred
from commercial clips.

### The custom jaw was a picture, not a piece

`CustomJawOut` carried a preview mesh and an STL and no id. So a made-to-order
length could be dialled, looked at and downloaded — and not placed. It never went
through the collision check, never reached `placed_navarro_id`, and the order
form went back to the length derived from morphometry instead of the one that
had just been chosen. The same number typed twice in two screens, with nothing
holding them together: the shape of the bug the Sugita report was about.

The id was already expressible — `navarro:t1:0:8.5` parses and `mesh_for_id`
rebuilds that exact mesh, verified identical across straight, angled and
fenestrated — it simply was not being emitted. Now it is, the sheet offers
«Elegir esta medida» through the same `onPick` the candidate cards use, and the
length chosen on Dispositivos is the length Fabricación prefills.

One thing that had to move with it: the rehearsal read the jaw off the catalogue
index, which holds only the drawn sizes, and fell through to the lever arm for
anything else. For a custom 8.5 mm jaw that is 11.4 mm — past the 10 mm ceiling
— so the application would have shown a wider opening than the piece has and
labelled the figure specified when it is still inferred. It reads the jaw off
the id instead.

### The report did not know the device was still being made

Fabricación went in between Dispositivos and Informe, and the Informe was never
told. `report_generator` reads placed devices out of `device_state` and nothing
else, so the PDF printed «NAVARRO™ T4 Fenestrado ventana 5 mm, mordaza 8.5 mm»
and stopped — identically whether that piece was in the surgeon's hand or still a
drawing at a workshop three weeks out. A name says nothing about whether anyone
has made one.

The report now carries the order: number, piece, state, workshop, and what was
measured on the piece that came back. Three things it insists on.

**A piece outside specification is not a footnote.** Reception is the only place
the closing force stops being a design target, so a piece outside the band gets
its own sentence, in bold, saying not to implant it without the responsible
surgeon accepting the deviation in writing.

**The standing condition is stated on every made-to-order piece**, not only the
ones that go wrong: it is not a device with market approval, and its closing
force is a design target until it is measured.

**Nothing is said when there is nothing to say.** Most cases take a drawn size,
and a «no manufacturing order» heading on every report is noise that trains
people to skip the section on the reports where it matters. The one exception is
the case worth catching: a custom jaw placed with no order on file for the
session — a report describing a device that does not exist and that nobody has
asked anyone to make.

### The one shape the case can ask for and the family cannot draw

Filed as a housekeeping item — «BAYONET is still admitted in a couple of enums»
— and it was not housekeeping. `_preferred_shape` reads a region table, and the
paraclinoid carotid table rates BAYONET **first**, at 1.0. That is one of the
commonest locations there is, and the reason is real: a deep field under the
clinoid needs the shaft carried out of the line of sight.

The family draws four series and none of them is a bayonet, so
`navarro_shape_for` fell through its final `return STRAIGHT`. A paraclinoid case
was offered a custom jaw in the *straight* series — the worst of the four for
that field, because a straight clip is precisely the one whose shaft stays in the
way. Silently, with the reason text talking only about millimetres.

It now falls to ANGLED, which is what the family has that does the bayonet's job,
and the offer says it substituted:

> La familia no dibuja bayoneta: se ofrece angulada, que es lo que aparta el
> mango de la línea de visión en un campo profundo.

**What was already right and stayed untouched.** `resolve_perfect_clip` refuses a
bayonet outright — «Sin pieza ni sustituto: replantear el abordaje, o esperar a la
serie bayoneta» — and that is the correct answer for MANUFACTURE, as opposed to
for an offer. And `clip_library.VALID_SHAPES` keeps BAYONET on purpose: a hospital
can physically hold a bayonet clip, and the library records what is on the shelf,
not what this family makes. There is a test for each half, so the two do not get
levelled into one another later.

Two smaller things in the same pass: `services/__init__` still described `clips`
as a «Surgical clip library (42 models)», which stopped being what that module is
for; and `routers/clip_orders._shape_for_angle` was dead code that could only
ever return straight or angled — a sixth copy of the naming rule, waiting to be
called.

### The landing page was advertising the catalogue that was withdrawn

The one page a stranger reads before deciding whether any of this is worth their
time, and the last one anybody updated. It offered «42 modelos» from Aesculap,
Sugita and Codman months after those clips stopped being served — a catalogue the
application does not return and this institution cannot obtain — and promised a
«siete pasos» workflow directly above the eight step chips it draws from `STEPS`
itself.

Both are the same mistake: a hand-written claim sitting next to the data that
contradicts it. The step count is now spelled from the list. The clips card names
the family that is actually offered, with the four series and what is adjustable
about them. And «Fabricación» — a whole pipeline step, with an order, a workshop
and a dossier — was missing from the feature list and from what the page says you
receive; omitting the new is the other half of advertising the withdrawn.

`Landing.test.tsx` ties the copy to the data: the spelled number has to match
`STEPS.length`, every step label has to appear, and no withdrawn maker's name may
appear anywhere in the rendered page.

The animated walkthrough the page plays, `public/media/pipeline-hf.mp4`, was the
last copy of the seven-step claim: rendered in July, before the manufacturing
step existed, with «PASO 0N / 07» burnt into the pixels. Its source is a
HyperFrames composition in `frontend/hyperframes/pipeline-hf/`, so fixing it
meant editing the composition and re-rendering, not editing text.

Fabricación now has its own card between Dispositivos and Informe, labelled as
the optional step it is. The devices card was carrying the same withdrawn
catalogue the page did — «42 clips» were the Yasargil, Sugita, Aesculap and
Codman ones — and now reads «66 clips NAVARRO™ · 39 coils · stents».

Two things the extra 2.33 s forced. The video is 23.4 s → 25.7333 s (772 frames
at 30 fps), so the outro and the timeline loop moved with it. And the background
is one 12.200 s plate repeated, which no longer covered the running time in two
passes: there is a third now, and all three cuts were moved onto scene changes
— 11.5333 s is where Morfometría starts, 23.2 s the outro — so the jump in the
plate lands inside a cross-fade that was already there. Re-encoded at the same
1.55 Mbps the original used: like for like, 2.33 s longer.

Rendering it needs FFmpeg on PATH, which this machine did not have. Playwright
ships one built `--disable-everything` (VP8/WebM only — it cannot even decode the
h264 plate), and `imageio-ffmpeg` in the backend venv has a full build but no
`ffprobe`, which the renderer probes media with.

### A piece named by its bend alone

Five copies of one rule: how a piece of this family is named. `navarro`, the
order dossier, the order form, the orders register and the custom-jaw offer each
had their own. Three of them derived the name from the BEND — and a bend of zero
is the only thing a straight clip, a curved clip and a fenestrated clip have in
common.

So a curved order and a fenestrated order both read «recto» on screen, while the
delivery note the workshop received said «Curvo» or «Fenestrado ventana 5 mm».
The surgeon and the workshop were naming different pieces and believed they were
naming the same one. The custom-jaw offer did it to itself in a single object:
`shape` said `fenestrated` two fields above a `label` that said «T4 Recto».

The `shape` field was already there in every one of them. One function now, per
side: `navarro.shape_label` and its mirror in `components/planning/clipShape.ts`,
tested against the same pieces.

### Verification measured a different clip from the one being placed

Placement has always used the drawn mesh. `clip_fit.build_candidate_mesh` swept
boxes from the catalogue dimensions instead, so the collision test and the
coverage figure described a different object from the one that appears on the
neck — and the panel presents those numbers as a check on the clip you chose.

Worse, it read the bend off `shape`, the selector's COARSE class, which the
family outgrew when it started bending in 15° steps. Six drawn bends collapsed
onto two: 15° and 30° were verified as a 45°, 60° and 75° as a 90°. Four of the
six angled variants were checked against a bend they do not have, on the one
criterion — clearance around the parent artery — where the bend is the entire
point.

It now loads the drawn geometry by id, the same mesh placement uses, and falls
back to the approximation (with the real `bend_angle_deg`) only for a library
entry that has no mesh on disk. The end-to-end span of the six angled variants
now differs six ways and shrinks as the bend grows, which is the shape of the
truth: a clip that bends more reaches less far.

### The picker was still serving the catalogue that was withdrawn

Found by auditing what the recent changes left behind, not by a report. Dropping
the commercial clips turned off `OFFER_COMMERCIAL_CLIPS`, and `select_clips`,
`catalogue_with_library` and the placement index all honoured it. Two endpoints
did not: `GET /clips` and `GET /clips/recommendations/{sid}` still read
`CLIP_CATALOGUE` directly.

That is what fed the model picker on the devices step. So the panel above it
argued for a NAVARRO™ clip while the dropdown below offered eight from Yasargil,
Sugita, Aesculap and Codman — and preselected the first. Worse, the ids did not
match anything: the listing slugged clip NAMES while the placement index keys on
`identifier`, so every option was an orphan. `POST /clips/plan` does not reject
an unknown id — it logs and places a default 9 mm box. Choosing a clip and
getting a generic block, silently, is the same failure the Sugita report was
about, alive through a second door.

Three causes, three fixes. `spec_to_api` emits `identifier` instead of a slug of
the name. `catalogue_to_api` defaults to what is offered rather than to the
reference table. And the recommendations endpoint delegates to `select_clips`,
so there is **one ranker in the application** instead of two that could disagree
about which clips, in what order, under what ids.

One thing survived the merge deliberately: a session whose neck cannot be
measured — an open mesh — still gets a ranking against a typical 4 mm neck,
because answering with an empty picker blocked clip placement outright while the
coil catalogue stayed available. There is a regression test for that from the
first time it happened. What changed is that every line now says «orden general,
no específico de este caso». The version this replaces returned a generic
ordering that read exactly like a case-specific one.

### Resuming a session landed one step before where it was saved

`current_step` is stored as a NUMBER, and the resume path clamped it to `6` —
written by hand when the pipeline had seven steps. Inserting «Fabricación»
between Dispositivos and Informe made it eight, and the backend migrated saved
sessions from 6 to 7 on purpose, with a named migration. The clamp undid that
migration from the other side: a session saved on **Informe** reopened on
**Fabricación**, a step that user had never opened.

The number is gone. `clampStep` lives in `pipeline/steps.ts` next to the list
that defines it, which is the whole point of that module — its own docstring
warned that four hand-written copies of the step list would drift, and this was
the fifth copy, hiding as a magic number.

### A jaw made to size, in every series that can take one

The geometry always did this correctly — straight, angled and fenestrated all
come out the exact length asked for, measured on the mesh. The two paths that
EXPOSE it did not. `suggest_custom_jaw` derived only a BEND from the winning
candidate and never a shape, so a bifurcation case was offered a custom straight
jaw: the wrong piece at the right size, the same silent substitution the
commercial fallback used to make. And the endpoint that builds the preview had no
shape or window parameter at all, so a fenestrated custom jaw was unreachable.

Both now carry the shape and the window. The curved series still has no custom
size — its jaw is an arc — but that is a fact about the curved series, not an
answer to «can I have this exact length», which is yes in the three that stretch.
Returning nothing told the surgeon that, and hid the offer from most cases the
moment curved clips started winning ties.

### «Elegir» and «colocar» are two tabs

The clips tab held the reasoning, the rehearsal, the model picker, the placed
list with its coordinates, and the verification in one column past a thousand
pixels: moving a clip a millimetre meant scrolling past the whole recommendation
again. They are two tasks — which clip, and where it goes — and they now read
separately. The state is shared, so choosing in one places in the other, and the
sub-tabs sit at `size="sm"` because two bars at the same weight read as two
choices of equal rank.

### The recommendation, after the catalogue became one family

Measured across nine cases once the family was the whole catalogue: the top two
candidates scored **identically in eight of them**, the whole top five sat within
0–7 points, and a deep dome and a plain neck came back with the same five clips.
The selector was built to choose among 42 clips from four makers; pointed at 66
variants of one family — same body, same alloy, same uncharacterised force band —
it had stopped separating anything. Three causes:

**A criterion that is constant cannot rank, only dilute.** The closing force
scored 0.60 on all 66, and took a third of the weight doing it. It now carries
weight 0 while the band is provisional. It is not hidden — the caveat stays on
screen, and a band that could not hold the neck still fails the clip outright.

**The list did not answer the question being asked.** Six T3 angled 7 mm
differing only in bend, while the straight, curved and fenestrated never
appeared. «Straight, curved, angled or fenestrated» is the decision; «60° or 75°»
is a detail inside it. Each shape now contributes its best candidate, and no
shape takes more than two of the six slots. Scoring 90° above 60° above 45° also
went: what a bend buys is a shaft clear of the sac, which any bend gives, and how
much bend is best is not something the measurements answer.

**A warning that scored zero was indistinguishable from a failure.** The coverage
Gaussian bottoms out well before the ratio becomes disqualifying, so a 3 mm neck
came back with six clips at 0.00 points labelled usable. A `warn` means usable
with a caveat, so it keeps a floor; zero goes back to meaning what `fail` means.

Result: the top-five spread went from 0–7 points to 15, and the number of case
pairs returning near-identical lists fell from eight to three. **Ties at the top
are still common, and are now said out loud** rather than resolved by an
arbitrary tie-break — with most of what used to separate clips now identical,
a tie means the measurements do not choose, and the shape is the surgeon's call.

### Where a bent clip actually sits

`pose_transform` puts the device's origin on the neck and aligns its +Z with the
neck normal, so «on the neck» means two things: the jaw's middle at that origin,
and the jaw square to that normal. A bent clip failed both, and each failure had
its own cause.

**The rotation turned the shaft into the plane, not the jaw.** A flat −90° put
the file's long axis in the neck plane — and the long axis is the shaft, so the
blades came out lifted by exactly the bend: `sin(60°)` of the jaw off-plane at
60°, two thirds at 90°. On screen the blades hovered beside the aneurysm. An
angled clip IS blades at an angle to the shaft: the blades go on the neck, the
shaft is what comes in angled. The turn now follows the JAW direction, which
lands all four series on the device's X, inside the plane.

**The centring assumed the jaw ran through the file's origin.** It does for a
straight clip and not for a bent one — the knee lifts the jaw sideways, 2.69 mm
for a 90° design — so the blades ended up in a plane *parallel* to the neck.
Right attitude, wrong height: a 13 mm jaw covered 64 % of a 6 mm neck. The middle
along the jaw axis is still `root + jaw/2` by definition (the measured centroid
is biased toward the root, because the jaw is tapered), but the offset ACROSS the
axis is now measured off the mesh, where it was being assumed to be zero.

All nine drawn configurations now span 100 % of a 6 mm neck, and
`test_the_blade_actually_closes_on_the_neck` keeps them there with the same
`plane_span` figure the plan reports as coverage.

### The clip you chose is the clip that gets made

Reported from the application: a Sugita curved stayed as the chosen device after
a NAVARRO was picked, fabricación then refused to personalise it, and the
workshop dossier printed the Sugita. Three faults met in that one symptom.

**A race in the devices panel.** The effect that preselects a default clip closed
over `sel` as it was when it ran — empty, on mount — so a pick made while
`/clips/recommendations` was still in flight was overwritten the moment it
landed. A functional update reads the current value instead, and the
preselection is what it was meant to be: a default for an empty box, never a
correction.

**The placement recorded a name, not an id.** So nothing downstream could tell a
T1 from a T4, and the manufacturing step re-derived a piece from the
measurements. Recommendation and decision could disagree in silence. The plan now
stores the `clip_id`, and both the dossier and the order form start from the clip
that was PLACED — advice loses to a decision.

**The fenestrated path had no family answer**, so a bifurcation case fell through
to a commercial clip by construction. With T4 drawn, it no longer can.

### Requesting a clip

`POST /api/clip-orders/{sid}` turns a recommendation into a real order. Most of
the form is already answered: the system knows the series, the bend, the jaw, the
tolerances and the force band, so the user is asked only what it cannot know —
who answers for the piece, how many, by when, and where it goes.

**Nothing measured is retyped.** The dangerous version of this screen is a blank
form where the surgeon re-enters the jaw length: the moment the typed number and
the STL can disagree, a workshop receives a dimension nobody derived. Changing a
computed figure is allowed — it is the surgeon's call — but it needs a reason,
and the reason is printed in our copy of the dossier next to what the system had
advised.

**A signed order is frozen.** The dimensions are copied into it, not looked up
when it is read. Re-running morphometry afterwards changes what the system would
advise today; it must not change what was ordered and sent.

**Two defects the register exposed and fixed.** The part number used to be
derived from the session and the jaw (`PR-{session}-{jaw×10}`), so two clips
ordered from one session with the same jaw and different bends got the *same*
number — on the only thread between our copy and the workshop's. And the files
had fixed names per session, so a second order overwrote the first one's STL and
dossiers. Orders now take a correlative `PR-YYYY-NNNN` and own a directory.

**Who signs.** `medico` and `admin` sign; a `residente` prepares the draft.
Signing needs a responsible surgeon, a workshop, and three declarations that the
UI may not pre-tick: the measurements are accepted, the closing force is a target
to be measured on the finished part, and the STL is geometry rather than an
approved device. When the intended use is *implant in a patient* the order also
records an authorisation reference — it does not block, it records.

**What leaves the building** is a ZIP with the STL and the workshop's dossier,
and nothing else: no patient name, no case, no session. A person downloads it and
sends it; the application mails nothing on its own.

**The order is not done until the piece is measured.** Reception demands the
measured jaw and the measured closing force — the only point at which the force
stops being a target — and a piece outside the jaw tolerance or the 120–200 g
band cannot be accepted in silence: either it is rejected, or someone states in
writing why the deviation is acceptable and that stays with the order.

**The register is a screen of its own** (`/app/pedidos`), outside the pipeline:
the pipeline walks ONE case, this crosses all of them and answers a management
question — what is ordered, and what is going stale. Reached from the top menu,
or from a patient's sheet, which opens it already filtered by that patient, so
one view serves both questions.

Two things separate it from a plain table. It **sorts by what is rotting**, not
by creation date: an order sent forty days ago with no news matters more than one
signed yesterday, and the thresholds follow the state — three weeks for a
workshop, one for a piece already in the building that nobody has accepted or
rejected. And it **surfaces pieces received out of specification**, which is
exactly what must not be buried in a list.

**Workshops are typed once**, and have a screen of their own (`/app/talleres`).
A workshop entered in an order form is saved and picked from a list next time,
but that was the ONLY way in — and the order form does not render at all when the
NAVARRO™ family cannot build the shape the case asks for, so a fenestrated case
had no door to the workshop directory, and registering the workshops of an
agreement up front meant opening an order and deleting it. Registering who
manufactures has nothing to do with whether THIS case is buildable.

Anyone may add and correct one — a surgeon placing an order needs to. Deleting is
admin-only, because a deleted workshop leaves everyone's list. Neither rewrites
history: orders copy the workshop's details at signing, so a past order still
says where it was actually sent. The screen also carries the two fields the order
form never asked for, `tax_id` and `notes`, which a real agreement needs.

**Sterilisation and marking are stated assumptions, not policy.** Nobody has yet
confirmed how this institution handles either, so the order assumes the hospital
sterilises (a machine shop rarely delivers sterile, and titanium takes steam) and
that the part number is engraved on the **body** — never on the jaw, which is the
dimension measured against the neck, and never on the spring, where a mark
concentrates stress exactly where the closing force comes from. Both assumptions
are written into the two dossiers so the workshop can contradict them before
cutting metal.

### The clip library

`clip_library/` is a global, persistent store outside `data/`, holding two kinds
of entry: `stock` clips the institution actually owns (these join the built-in
catalogue when a case is scored) and `template` manufacturing designs (which
never compete as stock — a design nobody has made is not something to reach for
in theatre).

From an uploaded mesh the store measures the **oriented** bounding box and the
volume. Everything else is declared on import, and the reason is worth knowing
because it looks automatable:

- **Closing force** is a property of the spring and the alloy. No geometry
  carries it, so a `stock` clip without one is refused rather than stored with a
  zero that would silently sink it in every ranking.
- **Shape and fenestration** could in principle be inferred, but a CAD export is
  rarely a clean closed manifold and the inference fails quietly on exactly the
  irregular meshes where it would matter. `POST /api/clip-library/measure`
  offers a hint to pre-fill the form; it is labelled a suggestion.
- **Blade width and height** cannot be separated from the jaw opening by a
  bounding box — across that axis the envelope is two blades plus the gap — so
  the stored figures are named `envelope_*`.

### The clip heat map: what the blades actually close

Placing a clip («Colocar … y verificar») now also asks `POST /api/clips/field/{sid}`
for a field over the closed sac and a ring of parent vessel around the neck, and
moving or rotating a placed clip asks again 250 ms after the last edit. The
viewer swaps the plain sac for that field, one colour per vertex:

| Category | Colour | Meaning |
|---|---|---|
| Cuello cubierto | green, amber, red or blue | Between the blades; coloured by the force verdict of the clip that grips it (óptima · aceptable · exceso · insuficiente) |
| Cubierto sin veredicto | slate grey | Between the blades, but no force to judge: «sin contacto» or «sin fuerza» (imported clip without a datasheet) |
| Cuello residual | magenta | Neck inside the blades' band that they do not close: behind the hinge or beside the jaws. What stays open to flow |
| Cuello no alcanzado | grey | Neck past the blade tip |
| No evaluado | dark mauve grey | Outside the blades' band: most of the dome and of the vessel ring. Shown for context, not scored |

The three percentages are shares of the **neck disc** (the neck's own outline
plus 0.6 mm) inside the blades' band. Vessel wall the blades press outside that
disc is still painted as covered, because that is what they squeeze, but it is
not neck and never enters the percentages. A clip slid sideways across its jaws
leaves the neck beside the blades, and that reads as residual (magenta), not as
«no evaluado». When no neck lies in the band at all, the card and the legend
show «—» instead of 0 %.

Each clip is judged on its own: its catalogue minimum closing force in grams
against the force window for this neck in grams. With several clips the worst
verdict wins, and each covered zone takes the colour of the clip that grips it.
Forces are not added: a tandem pair judged as one double-force clip read
«exceso» every time. The card shows «Fuerza de cierre 120 g · Óptima» with the
window («óptima 80–120 g · aceptable 70–150 g»), the force of each clip when
there are several, and «Área pinzada estimada» as a separate figure (it includes
vessel wall in the band, so it is a generous bound). The legend reads, for
example, «FUERZA 120 g · ÓPTIMA (80–120 g)». The pressure in g/mm² stays in the
API (`pressure_g_mm2`, `window_g_mm2`) and in the `.vtp` for the mechanical
phase, but is not displayed: force and window were divided by the same area, so
it only restated the force while jumping with the pose. The API also returns
the window in grams (`force_window_g`), the per-clip list (`clips`) and
`neck_evaluated`. A clip imported without a datasheet has no force: coverage
still paints, the force reads «Sin fuerza de catálogo» next to the window in
grams, and the verdict is `warn`. Without an isolated sac nothing paints and
the panel says to mark the neck plane in Morfometría.

The «Mapa de calor del clip» card under the placement repeats the neck
percentages («Cuello cubierto», «Cuello residual», «Cuello no alcanzado»), the
force against its window, the clamped area and the selection criteria (longitud
de hoja, alcance, apertura de las hojas, fuerza de cierre). The placement card
above it keeps a different figure, «Extensión de las hojas sobre el cuello»
(Alcanza / No alcanza): blade span in the neck plane against the neck diameter,
which says nothing about how much of the neck is closed. The card's «Mostrar en
el visor» box and the viewer header's «CALOR» toggle switch the layer off and
bring the plain sac back; «Limpiar clips colocados» removes layer, legend and
card. Re-placing after an edit and toggling «CALOR» keep the camera where the
user left it. During the placement rehearsal the animation frames take the
viewer and «CALOR» shows ○; the field returns on leaving it.

The card carries the full fixed note, «Estimación geométrica: fuerza de catálogo
repartida sobre el área de contacto; no modela pared, deformación ni
deslizamiento.», and the legend its short form, «ESTIMACIÓN GEOMÉTRICA». It is
geometry, not mechanics: no wall thickness or stiffness, no deformation of the
neck under the blades, no slip, and the force is the low end of a design band
that has not been measured on a real spring.

### Moving the clip in the 3D view

In Dispositivos, with the Clips tab open, the 3D scene mounted and no rehearsal
loaded, a clip carries three handles drawn on top of the meshes (they come
back on «Salir del ensayo»); the Coils and Stents tabs hide them, since only the
Clips tab re-places the set after a move. **The handles are off until asked
for:** «Mover en 3D» on a row of «Clips colocados» puts them on that clip, a
second press takes them off, and choosing another row takes them off too. They
used to sit on the last clip by default, and since they are drawn on top and
the ring surrounds the clip, a click-and-drag meant to bring the camera closer
grabbed a handle and moved or turned the clip. The green sphere moves it in the neck
plane, or along its normal with Shift; either way a single drag moves it at most
50 mm. When the neck plane is seen almost edge-on (the view ray within about 6°
of the plane) the in-plane move holds the pose instead of throwing the clip;
orbit a little or use Shift. The amber ring turns it about its normal. The
lavender sphere at the tip of the arm tilts it, clamped to 60° by the client
(the server sets no limit). Escape during a drag restores the pose it started
from; a double click on the green sphere puts it back on the neck centre,
untilted, keeping its roll; it never reaches the grid, so it does not promote
the cell. The camera keeps orbiting when the press lands off the handles. Each
row of «Clips colocados» shows X, Y, Z, Rot°, Azimut° and Elevación°: the fields
follow a drag live, typing in them re-places and tilts the clip the same way
(Elevación is clamped to 60°), and a click on the row's title selects that clip
for editing.

While the clip moves, the baked clip mesh follows it through a delta matrix
(planned pose to current pose), the heat map dims and its card reads
«DESFASADO»; the usual 250 ms debounce re-places the set, and the new mesh and
field replace both. The old mesh keeps its delta until the new one has loaded,
and the dim and «DESFASADO» last until the new heat map arrives, not just the
plan. The handles act on the clip selected in the «Clips colocados» list, or on
the last one placed, and the rehearsal («Preparar ensayo») ends on that clip's
pose as it was left by hand (position, tilt and roll); with no clip placed it
uses the neck centre, untilted, with the roll a new clip starts with. With
Entrada and Diana marked, that same row offers «Alinear con el abordaje», which
turns the clip about its normal so the shaft faces the corridor entry (see «The
corridor picks the piece, and the rehearsal shows the corridor»); it changes
«Rot°» and nothing else. There is no click-to-select on the clip body: the 3D view
only picks surfaces while a pick mode is active. With several clips baked into
one mesh, the delta matrix moves the whole mesh until the new plan arrives.

### The coil catalogue, checked against the makers' size charts

Packing density is coil volume over sac volume, and coil volume is a cylinder:
the **primary coil diameter** (the outer diameter of the primary wind, which
makers publish in inches) times the implant length. The catalogue carried that
figure under the name «wire diameter», as 254 µm or 127 µm for every brand. In
28 of 39 entries the volume came out 1.3 to 4 times too small, so packing was
under-read and the suggested construct asked for more coils than needed.

Every entry was compared with its maker's size chart in December 2026
(`backend/services/coils.py` names the source beside each brand):

| Line | Primary diameter | What changed |
|---|---|---|
| Stryker Target 360 / Helical Ultra / Helical Nano | 0.010" | Nano was listed at half that; six sizes that are not sold in that line were replaced or dropped |
| Penumbra Coil 400 | 0.020" | Was 0.010"; 5×10 is 5×9; «Curve» is the helical shape, up to 4 mm |
| MicroVention MicroPlex Complex 18 / Helical Soft 10 | 0.0135–0.0140" / 0.0095" | Both were off; Complex 18 of 4 mm is 4×10 |
| Medtronic Axium 3D / Axium Prime Soft | 0.0125–0.0135" / 0.0115" | Was 0.010"; Prime Soft 6×15 exists only in 3D |

Two lines left the catalogue. **Penumbra Ruby** is cleared for the peripheral
vasculature only. **HydroCoil** swells inside the sac (0.022" to 0.034"
expanded, by system): its packing uses the expanded diameter and can exceed the
platinum ceiling the module applies, and it is absent from the maker's 2018–2019
catalogues. The catalogue has **28 entries**. The two microcatheter fields went
too: no maker publishes an inner diameter in French, and nothing read them.

Saved plans store each coil's name and sizes, not a catalogue reference, so
they open as before. Packing is not stored with the plan: it is computed from
the catalogue each time a construct is previewed or placed.
`test_coils_catalogo.py` pins the diameters, the size limits of each line and
the entries that must not come back.

### Arterial control (which arteries to close if it bleeds)

In Devices → Clips, «Control de las arterias» lets the team mark the arteries that
bring blood to the aneurysm («+ Entrada») and the branches that leave it («+ Rama»),
one click each, 1–2 cm from the neck. The server traces a centreline from each click
to the neck (`services/control_arterias.py`, with the measured sac kept out of the
mask) and, when a line runs into one already traced, cuts it there and records where
it joins, so closing an artery before or after a branch's origin makes a difference.
Each artery gets a number, a colour and a proposed temporary-clip site (6 mm from the
neck, movable). In the 3D view the marked arteries are drawn as tubes with pulses
running along them; closing one lowers a gold clip that flattens the tube, and the
loss of blood spreads from the clip to whatever no longer receives it
(`vtk/flujoArterias.ts` decides, `vtk/escenaControl.ts` draws). «Ver la secuencia»
closes them in order until the aneurysm goes dark. With «la sangre puede volver por
las ramas» a branch cut off from its supply still fills from its far end, so the
branches have to be closed too.

Why by hand: on CTA meshes veins, sinuses and bone come out joined to the arteries
(the two test cases are a single piece with dozens of loops), so asking the whole
tree what goes dark would always answer «nothing». Limits: it is connectivity, not
haemodynamics — no pressures, flows, perforators, collaterals that are not marked,
or tolerated occlusion time. Saved with the session (`meshes/control_arterias.json`)
and dropped when the mesh changes. API: `PUT/GET /api/control-arterias/{id}`.

### Own devices (outside git)

A company's own endovascular devices can be shown without putting them in this
public repository: each is a `.json` description plus its `.stl`, in a folder git
ignores (`DISPOSITIVOS_PROPIOS_ROOT`, by default `dispositivos_propios/` at the
repository root). With no folder there is no catalogue and nothing appears. The
description gives the nominal diameter and length, the dense zone, the number and
diameter of the wires and, per stretch, how far a wire advances in one turn; from
that the server derives the metal coverage of each stretch and how long the device
would become if compressed to a smaller diameter with wires of constant length
(`services/dispositivos_propios.py`). In Devices → «Stent sobre la línea central»,
«Colocar frente al cuello» bends the real mesh (decimated to 150 000 triangles)
along the centreline with the centre of the dense zone at the point nearest the
neck; when the line is a few millimetres short on one side the device is shifted
as long as the dense zone still covers the neck, and the panel says by how much.
It reports the artery diameter under each part and warns when the artery is
narrower (with the compressed length) or wider than the device. It is drawn at
nominal size, uncompressed, and is not part of the plan or the report. API:
`GET /api/dispositivos-propios`, `POST/GET/DELETE /api/dispositivos-propios/{id}`.

### Tubular port (prototype)

A research prototype for planning a straight tubular port (a retractor tube
with a dock at the skull) on a CT angiogram. You mark three points on one axis:
the **entrance A**, where the tube enters the brain and the depth starts, the
**mouth B**, the centre of the opening it points at, and the **dock C**, the
part that rests on the skull, on the axis outside A at a set distance.
The tool reports the **depth** (A to B) and the **dock-to-mouth length** (C to
B, depth plus the A-to-C distance), draws a generic straight cylinder in the 3D
view and in the three slice views, and, when a vessel mesh exists, reports the
**minimum clearance** between the port wall and the vessels, where it happens
(depth along the axis from A) and the vessels the cylinder crosses, each with
its calibre. The port has a colour of its own (lime), in the slices and in the
3D view, so it is not mistaken for the surgical corridor or a deployed stent,
which are translucent tubes too. In the 3D view A, B and C carry their letter,
the tube has a ring at the dock and another at the mouth, and the point of
minimum clearance has a white marker of its own, apart from A, B and C, and only
while the measurement belongs to the plan on screen. «Look along the axis» sets
an oblique cut perpendicular to the axis, with a depth slider from C to 10 mm
past B and the inner and outer circles drawn over it. A **PDF dimension sheet**
carries the numbers, a drawn diagram and no patient data (code, series UID,
modality and spacing only); it is one page, plus the full list of crossed
vessels on the next one when there are more than four.

«Vista por el tubo» (view down the tube), next to «Look along the axis», puts
the 3D camera on the axis, looking from the entrance to the mouth, as through
the tube. The camera has a 60° field of view and its near plane sits at the
depth of the slider, so nothing before that depth is drawn and the inner
circle of the tube at that depth spans the shorter side of the cell; outside
that circle the cell is darkened. A line at the top centre of the cell reads
«POR EL TUBO · 23 mm de 73 mm · Ø int. 13,5 mm» (below the marking prompt when
there is one; at the bottom the step bar covered it), and the column of 3D
toggles on the left is hidden while the view lasts. There is a single depth,
kept in the store (`profundidadPuerto`) and shared with «Look along the axis»:
the same slider moves whichever of the two views is on, since both take the
scene cell, here from A to B only (no dock stretch, no margin past the mouth);
each view clamps it to its own range, and leaving one for the other, or
folding the panel, keeps it. Inside the view the tube is drawn without end caps
and without the A, B and C markers and letters, which would sit on what is
being looked at, and its wall is almost opaque (85 %, against 30 % in the
normal scene): with a translucent wall everything outside the tube showed
through it, tinted lime, and nothing said what was inside the lumen. What is
seen is what lies inside the tube and beyond the mouth; the point of minimum
clearance keeps its marker. The skin and skull layers and the real port model
are not drawn inside it. The mouse does not turn or zoom the scene while it
lasts, and the shared focus point of the slices does not move the camera. A
marking on the 3D mesh and this view do not coexist, because the click would
not reach the mesh: arming one (neck, centreline, an annotation on the mesh)
leaves the view, and entering with one armed disarms it. A and B of the port,
which are marked on a slice, do not leave it. Esc or the same button leave it
and the camera flies back to where it was (with a marking armed, the first Esc
cancels the marking). Removing the port, losing A or B, changing step, session
or main view and switching the scene to the oblique cut leave it too. Asking
for any other camera view (fit, standard views, the lesion, the approach, the
walk inside the vessel) ends it and the camera goes there instead. The scene
photo of the report is never taken from inside: the view is left first, at
once and without the flight. It needs the vessel mesh, because it is a view of
the 3D scene; without one the button is disabled and says so. It is a view,
not part of the plan: nothing is saved and nothing is measured.

It is a panel on the right, next to Annotations, available in every step once a
study is loaded; it does not need an aneurysm. A and B are marked with a click
on a slice (a click in a slice arms the next point; it does not create an
annotation). Every change saves the plan and recalculates on the server; two
saves of the same port that overlap there are taken one at a time, and the one
that arrived last is the one kept. A save that was still measuring when the
series changed, or when the plan was removed, writes nothing; one that was
measuring when the mesh changed keeps its plan and drops its measurement, which
may belong to the old mesh, and the panel measures it once more. Sending a plan the server does not have yet, and
removing it, mark the session as having unsaved changes, as the trajectory
does (measuring the same plan again does not): the port is stored at once in
the live session, but a saved session is a snapshot that only takes it with
«Guardar progreso». The «Ficha PDF» button is enabled only while the figures on
screen belong to the plan as written and that plan, model and roll included,
is the one the server has.

| Value | Default | Range |
|---|---|---|
| Inner diameter | 13.5 mm | 5 to 30 mm |
| Wall | 1.0 mm | 0.3 to 3 mm |
| Distance A to C | proposed from the bone (CT only) | 0 to 80 mm |

These are generic placeholders, not the dimensions of any real device, and the
panel labels them «genérico · provisional» (with a port model chosen, see
below, that label carries the name of the model instead). The outer diameter
is the inner one
plus two walls; A and B must be at least 1 mm apart. On CT the dock is proposed
where the axis leaves the skull: walking outwards from A in 0.5 mm steps, up to
80 mm, the last voxel at or above 300 HU before 3 mm in a row of air. There is
no proposal on other modalities, if the axis leaves the image first, if it does
not leave the head within 80 mm or if it meets no bone; then the distance is
typed by hand. Until it has a value the port is the cylinder from A to B. A
proposed distance is labelled «estimado sobre el hueso de la TC» (estimated on
the CT bone) beside the field and in the sheet; a typed one is not.

**Port models.** Besides the generic cylinder, the server can hand out the mesh
of a real port to draw in its place. The models are STL files read from a
folder that is not in git (`PUERTO_MODELOS_ROOT`, by default `modelos_puerto/`
at the repository root); with no folder, or an empty one, there is no catalogue
and nothing else changes. The files follow one convention: millimetres, the
tube along Y with the tip at the lowest y, centred on x = z = 0, and the major
axis of the oval on X. Each mesh is served in a canonical frame, with the origin
at the centre of the tip section, +Z along the tube from the tip towards the
head and +X on the major axis of the oval (right-handed, a rotation of the
file and not a mirror image), and comes with what was measured on it: the outer
section of the tip (taken 2 mm in, past its rounded edge), the length from the
tip to the top of the head and the length of the tube, up to the first abrupt
step in width. A file that does not follow the convention is listed with the
reason and its mesh is not served. The chosen model and its roll about the axis
are saved with the plan, and the PDF sheet names them while the model is still
in the catalogue. **The model sets the width of the measurement, nothing
else**: clearance and crossed vessels are those of a round cylinder as wide as
the major axis of the model's measured tip (the server reads it from the model,
not from the «Ø interior» and «Pared» fields), and the model widens towards the
head, which is not measured. Until 14-12-2026 the cylinder was the typed one
(15,5 mm outside by default) whatever the model: right for the 13 × 8 tips
(15,7 × 10,3 mm), 3,8 mm too narrow for the 15 × 10 ones (19,1–19,6 × 14,0–14,3
mm), whose clearance came out up to 1,9 mm optimistic. A model whose tip could
not be measured falls back to the typed cylinder. Changing the roll, or the
model for one with the same tip width, keeps the measurement already made and
counts as a new revision; a model with another tip width is measured again. The
PDF sheet then reads «Ø de la medida … ancho mayor de la punta del modelo»
instead of the typed interior, wall and exterior.

**Choosing the model and its roll.** When the catalogue is not empty the panel
shows «Modelo»: «Genérico» plus the models, with a file that does not follow
the convention listed but disabled and its reason as the tooltip. With a model
chosen it also shows «Giro», a slider from 0 to 359° about the axis, because
the lumen is oval and the connectors face one side. Roll 0 has no anatomical
meaning (it is where the shortest rotation that takes the mesh's +Z onto the
axis leaves the piece); it is set by eye. With a model chosen and A and B
marked, the 3D view draws the real piece instead of the translucent cylinder:
the tip on the mouth (B) and the tube towards the entrance (A), in the port's
lime and almost opaque (90 %), so it reads as a solid object and the vessels
inside still show through. A, B and C keep their letters and the dock and
mouth rings stay; the mouth ring is the section of the cylinder that is
measured. The piece is a scene layer placed with a matrix
(`vtk/puertoModelo.ts`): moving A or B or turning the roll moves it without
downloading the mesh again or rebuilding the scene, a marking click goes
through it to the vessels it wraps, and it does not drive the framing. The
slices keep drawing the section of the cylinder, and inside «Vista por el
tubo» the piece is not drawn (it would cover the view); the tunnel of the
cylinder is. The scene photo of the report does not carry the piece either:
almost opaque, it would cover the lesion next to the mouth, so for the photo
the port is the translucent cylinder (30 %, with its letters and rings), with
or without a rehearsal under way, and the piece comes back afterwards where it
was, also if the capture fails. It is the same photo mode that turns the
«Cabeza» layers off; captures and recordings from the top bar are not
affected and show the piece as it is seen. Under the selector the panel says
whether the tube reaches, by
comparing the marked depth (A to B) with the tube length of the model:
«Profundidad 73,3 mm: este tubo mide 70 mm, se queda 3,3 mm corto», or
«alcanza, sobran 6,7 mm». It is a subtraction, not a check that the port fits.
A fixed note under it says what the paragraph above says: the measurement uses
a cylinder as wide as the major axis of the model's tip, and the model widens
towards the head, which is not measured; next to the fields, «→ se mide con la
punta del modelo: Ø …» replaces «→ Ø exterior …». Changing only the roll saves
the plan after the same pause as any other change and leaves the figures on
screen. A saved model that the
catalogue does not serve (removed, no longer valid, or a server without the
models folder) is drawn as the generic cylinder and the panel says so in one
line; the plan keeps naming it until another model is chosen, so opening the
session on a server without the folder does not lose it.

**«Ensayar colocación» (placement rehearsal).** With a model chosen, A and B
marked and the piece in the 3D scene, the panel offers a rehearsal with the
controls of the clip rehearsal («Momento de la maniobra», «Reproducir» /
«Pausar» / «Repetir», «Al inicio», «Salir del ensayo»). The piece travels along
the axis from outside the head to its place: it starts with the tip 80 mm
before A and ends with the tip on B, with its final orientation all the way
and the ease-out of the clip rehearsal. The run lasts its length at 20 mm/s,
between 4 and 8 s (5.5, 6.5 and 7.5 s for a depth of 30, 50 and 70 mm). Like
the clip rehearsal it writes the actor's matrix directly, not React state, and
it refits the camera clipping range as it goes, so a piece that starts outside
everything that was in the scene is not cut off. The «Cabeza» layers stay as
the user has them: with the skin or the bone on, the piece is seen going in
through the skull (it passes through the surface; no hole is cut). The
rehearsal is dropped, back to «Ensayar colocación» with the piece in its
place, when A, B, the model or the roll change (and the block says so), on
removing the port, on entering «Vista por el tubo», on changing session, on
folding the panel and when the 3D scene is rebuilt or hidden. With the generic
cylinder there is no rehearsal: the cylinder is a line drawn in the scene, not
a layer that a matrix can move. **To get the video:** choose the model, mark A
and B, lower «Cabeza» in the layers control if wanted, «Ensayar colocación»,
then «● Grabar» in the top bar, «Reproducir», and stop the recording when the
piece is in place. There is no recording button in the panel; the block says
where it is. The recording is what the viewer shows. It is a picture of the
planned placement, not a simulation: nothing in it deforms tissue or says the
path is free, and nothing of it is saved.

The tool gives **no verdict and no traffic light**, only measured figures. The
clearance is reported as intersection, contact or separation against the mesh
resolution (95th percentile of the edge length), which is shown beside the
number. A change of mesh (segmenting again, cropping, the scissors, erasing,
undoing, redoing the neck with full detail) drops the measurement and keeps the plan, on the server and in the
browser, so the panel stops showing a figure measured on the old mesh. Whenever the panel
holds a plan without a measurement that matches it — straight away if it is
open, otherwise when it is opened — it shows «calculando…» and saves the plan
once more to measure it on the new mesh; a save still in flight from before the
change is discarded. Preprocessing the volume or restoring the original does
the same, and that save proposes a bone-derived dock again. Loading another
series drops both, since A and B meant nothing on the other image.

Limits. It is **not a device and not a drawing to manufacture from**, and it is
not clinically validated. The port that is measured is a round cylinder: the
typed one, or one as wide as the model's tip when a model is drawn in its
place; the oval of the tip and the wider head are not measured. Crossings are
detected from the mesh vertices, so a vessel thinner than the mesh triangles
can go undetected, which is why the mesh resolution is shown with the figure.
A crossing whose calibre comes out below half that resolution is a mesh fragment,
not a measured vessel: it counts in the total, and the panel lists it apart
(«sin calibre medible», with its depth) instead of giving it a calibre figure.
Distances come from the pre-operative image and the brain shifts when the skull
is opened. There is no tumour MRI, no CT–MRI overlay and no oval section.
The view down the tube is a pinhole camera on a straight axis, not an
endoscope or a microscope model: no optics, no light cone, no instruments in
the tube, and «up» is the cranial axis of the volume projected on the view
(the +y axis when the tube is within 10° of vertical), not the surgeon's
position at the table.
The cylinder in the 3D view, and the model drawn in its place, need the vessel
mesh: without a segmentation the port is seen only in the slices, and the panel
says so. The placement rehearsal moves a rigid piece along a straight line: it
does not deform tissue, cut the skull or check that anything is in the way. An air sinus or
mastoid cell of 3 mm or more on the axis stops the bone
search early, so the proposed dock can fall short of the outer face of the
skull. The clearance is measured from the dock to the mouth, so if the vessel
mesh drags some bone along, the state can read «intersección» at a negative
depth (between C and A).

Pinned by `test_puerto.py`, `test_puerto_acople.py`, `test_puerto_vasos.py`,
`test_puerto_api.py`, `test_puerto_ficha.py`, `test_puerto_invalidacion.py`,
`test_puerto_modelos.py`,
`puerto.test.ts`, `puertoEscena.test.ts`, `puertoModo.test.ts`,
`puertoVista.test.ts`, `puertoModelo.test.ts`, `useModelosPuerto.test.tsx`,
`HudPuerto.test.tsx`, `HudTubo.test.tsx`, `MeshView.tubo.test.tsx`,
`MeshView.entorno.test.tsx` and `PortPanel.test.tsx`.

### Tumour-sized port for gliomas

For a glioma on MRI the port is sized for the patient (decided 15-12-2026):

- **Marked tumour.** «Cargar tumor marcado (DICOM SEG)» in the port panel uploads
  a segmentation; `POST /api/tumor/{sid}` resamples it onto the loaded series
  (nearest neighbour, in patient coordinates, so a SEG cropped and slightly
  rotated relative to the series still lands in place), meshes it in the
  session's mesh frame and estimates the part that **enhances on contrast T1**:
  voxels inside the tumour or within 2 mm of it brighter than 1.5 × the median of
  the tissue 8–15 mm away. Checked on public ReMIND cases (TCIA, CC BY 4.0): the
  tumour volumes match their clinical table to the decimal. A tumour alone is
  enough for a 3D scene (no vessel segmentation needed), and it goes with the
  volume: another series or a preprocessed volume drops it.
- **The rule.** «Ajustar al tumor» (`POST /api/port/{sid}/a-medida`) puts the mouth
  B on the tumour surface facing the tube, on the axis from A to the marked B
  (or, without one, to the tumour centre); picks the smallest drawn section whose
  lumen covers the tumour's shadow on the plane across the axis, or the largest
  one with a warning that the port will have to be moved; and rolls the oval
  along the shadow's long side, to the whole degree.
- **Custom piece.** The drawn model's tube is stretched or shortened to the A→B
  depth, tube only (head and section untouched, like the NAVARRO jaw):
  `GET /api/port/{sid}/pieza.stl` (workshop, designer's axes) and `pieza.vtp`
  (what the viewer draws once the plan is saved). The panel reads «Pieza a
  medida: tubo de … mm (el del modelo de … mm, recortado/alargado … mm)» and the
  sheet names it on the model row. A geometric preview, not the manufacturing
  master.
- **Context without vessels.** With a tumour loaded and no vessel segmentation the
  coarse vessel-threshold preview is not drawn (on T1 the brightest tissue is the
  scalp, so it came out as the whole head in blocks hiding the tumour). On MRI
  `GET /api/head/{sid}` gives the **skin only** (threshold 0.12 × the 99.5th
  percentile; bone is dark like air and is not invented), shown on its own when
  the tumour loads and at half the CT skin opacity. «Cargar cerebro (DICOM SEG)»
  (`POST /api/tumor/{sid}/cerebro`) adds the brain as a translucent surface
  around the tumour; it is hidden inside the tube view, dims under blue light,
  counts for ENCUADRAR and goes away with the tumour.
- **White and blue light.** «LUZ AZUL» in the viewer header recolours the scene as
  under the blue light of fluorescence-guided surgery: everything dark blue, the
  enhancing part glowing pink (`brillo`, self-lit). It is illustrative and the
  tooltip says so: contrast enhancement on MRI is not 5-ALA fluorescence, which
  often extends beyond it in high-grade gliomas and is weak in low-grade ones.
  The light is a quantity, not a switch (`vtk/luzAnimada.ts`): over 2.5 s the
  tissue dims to blue first and the enhancing part lights up last; the port
  piece, whose material carries the light, glows light blue instead of dimming.
  With a tumour, «Simular con luz azul» in the placement rehearsal chains it:
  white → blue with the piece waiting outside, the piece goes in along the axis,
  and the camera ends looking down the tube. Record it with «● Grabar».

### What this is not

The geometric criteria are arithmetic on measured quantities. The clinical
preferences (shape per region, closing-force windows) are heuristics from Lawton
2011, Molyneux and Pierot & Wakhloo, **not validated against annotated cases** —
there is no ground truth in this project to validate a ranking against. The panel
is assistive and always shows its reasons; it does not choose a clip.

Whether a branch actually runs through the neck is not visible in the isolated
sac mesh, so "consider a fenestrated clip" is raised once as a case-level
caveat, never as a defect on each non-fenestrated clip. A warning that fires on
almost the whole catalogue stops carrying information.

---

## Navegación y orientación del visor

**VOLUMEN gira alrededor del punto compartido.** Antes giraba alrededor de
(0,0,0), que es una esquina del volumen: en Case 3, tras un arrastre de 90° el
centro del volumen quedaba a 124 mm del foco y fuera de la celda. Ahora el
centro de giro es el punto del crosshair, en MIP y en COMPUESTO, recortando por
EJE o LIBRE: al girar, ese punto se queda en el mismo píxel. Pasar cortes no
mueve la cámara; el punto avanza con el corte. ENCUADRAR encuadra **lo que se ve**,
no la caja entera: en acumulado, desde el principio (o el final) hasta el corte;
en lámina, el corte ± el grosor; en LIBRE, la mitad que conserva el plano. Lo
visible queda centrado y su lado mayor ocupa la celda; el giro posterior sigue
siendo alrededor del punto. La escena 3D ya giraba alrededor de su foco, y
«Centrar en la lesión» lleva ese foco a la lesión.

**CUATRO** es una rejilla 2×2 de celdas iguales y siempre en el mismo orden:
axial y coronal arriba, sagital y 3D abajo, sea cual sea la principal.
VOLUMEN queda fuera; si era la principal, al entrar en CUATRO una pista lo
dice («VOLUMEN queda fuera en CUATRO») y la 3D hace de principal hasta salir.
Atajo Alt+4; bajo 800 px el rótulo es «4». El reparto del separador no aplica
aquí y se conserva para volver a DERECHA o ABAJO.

**Cortes 3D** es el tercer modo de la escena («3D · Cortes 3D · Oblicuo»). Pone
los tres cortes (axial, coronal y sagital) como imágenes en su sitio dentro de
la escena, con la ventana del MPR, cruzándose en el punto compartido. No se
pueden seleccionar: el clic sigue siendo de la malla y de las asas. La malla
pasa al 35 % para no tapar los cortes, y «MALLA ●/○» la quita del todo. Las asas
cuadradas de cada plano mueven su corte (el 2D lo sigue) y la rueda en un corte
2D mueve su imagen en el 3D. Los tres cortes salen del volumen que ya está en
memoria: en Case 3 un fotograma cuesta menos de un milisegundo.

**Recorrer cortes.** La escalera del borde derecho de cada celda se pulsa
(salta a ese corte) o se arrastra (recorre los cortes bajo el puntero); se ve
con el HUD en completo y en esencial, no en limpio. Con la celda enfocada, las flechas avanzan uno, Re Pág y
Av Pág diez, Inicio y Fin van a los extremos. En VOLUMEN mueven el eje activo,
o el plano libre en LIBRE; en Oblicuo, que no tiene escalera, desplazan el
plano. Pinchar una celda le da el foco, así que las teclas funcionan tras un
clic.

**Cine por celda.** Espacio reproduce los cortes de la celda enfocada a 8 fps,
con ida y vuelta al llegar a un extremo. Se para con espacio, ⏸, Esc, al
arrastrar en esa celda, al enfocar otra o al cambiar de paso. La barra mínima
de la esquina inferior (◀ ▶ ▶, el índice, − fps +) hace lo mismo con el ratón.
+ y − cambian la velocidad de uno en uno entre 1 y 30 fps, y la última se
recuerda en este navegador (`viewer.cineFps`). Es un cine por celda: no hay un
cine global sincronizado.

**Atajos.** S enciende o apaga VINCULAR y C reencuadra la celda enfocada (en el
3D, ENCUADRAR). La lista completa está en [Atajos de teclado](#atajos-de-teclado)
y en la hoja que abre «?». Los presets (Alt+1…4) actúan con el foco dentro del
visor, y ningún atajo actúa con el cursor en un campo de texto.

**Lo que guarda una captura.** El estado que acompaña a una captura o a una
grabación añade `scene_mode` (`mesh`, `slices3d` u `oblique`),
`slices3d_mesh_visible` y `cine` (`{pane, fps}` mientras reproduce, si no
`null`); el preset `cuatro` va en `layout.preset`. La captura compuesta recorre
las cuatro celdas del 2×2 en su sitio, como en los demás presets.

---

## Anotaciones del visor

**Cuatro herramientas.** Regla (**R**, dos puntos, distancia en mm), Ángulo
(**A**, tres puntos con el vértice en el segundo, grados entre 0 y 180), Región
(**G**, un polígono de tres o más puntos, área en mm² y perímetro) y Marcador
(**T**, un punto con una nota). La tecla o el botón del panel arma la
herramienta y la misma tecla la desarma; armar una desarma los demás modos de
pinchado (cuello, tijeras…). Ninguna tecla actúa con el cursor en un campo.

**Dónde se crean.** Regla, ángulo y marcador se ponen en un corte (axial,
coronal o sagital) o sobre la malla en el 3D; la región solo en un corte, porque
su área necesita un plano. En los cortes el clic es subvóxel y no mueve el
crosshair. La región se cierra pinchando de nuevo el primer punto, con doble
clic o con Intro. Esc cancela el borrador, Retroceso quita su último punto y
Supr borra la anotación seleccionada. Al cerrarse, la anotación recibe un nombre
(R1, A1, G1, M1…), queda seleccionada y la herramienta se desarma. Oblicuo y
VOLUMEN no crean ni muestran anotaciones.

**Dónde se ven.** En el 3D, todas las visibles, con tubos y bolas del color de
su tipo (regla ámbar, ángulo cian, región verde, marcador magenta) y su rótulo.
En un corte 2D se dibuja la que tenga algún punto a medio vóxel o menos de ese
corte: una regla hecha en el 3D aparece en los cortes que pasan por sus
extremos, y dos cortes más allá ya no está. La región solo se ve en su plano y
su índice exactos. El rótulo lleva el valor («R1 · 12,4 mm», «A1 · 63°»,
«G1 · 48 mm²»); en celdas pequeñas solo el nombre. Ningún nivel del HUD las
oculta, tampoco limpio.

**El panel «Anotaciones»** está en la columna derecha, plegado, con el número en
el título y el estado del guardado («guardando…» o «sin guardar» si falla).
Cada fila tiene el nombre (editable al pinchar), el valor con su unidad, el
corte de origen («AX 153» o «3D»), el ojo de visibilidad, «Ir» (lleva el punto
compartido al centro de la anotación y el corte a su índice) y borrar. Las notas
de los marcadores se escriben en su fila. Hay «Ocultar todas / Mostrar todas» y
«Exportar CSV» con los puntos en mm. Sustituye a «Mediciones 3D» de
Morfometría.

**Números de corte.** El panel, el CSV y el informe numeran los cortes desde 1,
como la escalera y la lectura de la celda; en el fichero se guarda el índice
desde 0.

**Guardado.** Cada cambio (crear, renombrar, ocultar, borrar, escribir una
nota) se guarda solo a los 600 ms en `data/sessions/<id>/annotations.json`
(`GET`/`PUT /api/annotations/{session_id}`, con los permisos del paciente).
«Guardar progreso» espera a que termine y se las lleva; «Reanudar» las trae con
sus nombres. Resegmentar (cambiar de malla) las vacía. Solo el borrado queda en
la auditoría (`ACT_ANNOTATIONS_DELETE`, con los ids borrados). Las medidas no se
guardan: se recalculan, y el servidor usa las mismas fórmulas que el visor.

**Capturas e informe.** Una captura pinta en cada celda las anotaciones que se
ven en ella, recortadas a su panel, y el estado que la acompaña añade
`annotations_visible`. El informe PDF tiene una sección «Anotaciones» con la
tabla Nombre · Tipo · Valor · Corte · Nota, o «Sin anotaciones.».

**Fuera de alcance.** Mover puntos arrastrando (una anotación mal puesta se
borra y se rehace), coordenadas LPS del paciente, compartir anotaciones entre
sesiones o usuarios, dibujarlas en la escena 3D que renderiza el servidor para
el informe y medir sobre el volumen (densidad, perfiles).

---

## Pantalla limpia y controles

**Tres niveles de textos.** La tecla **H** (o el grupo «TEXTOS ▸ COMPLETO · ESENCIAL ·
LIMPIO» de la cabecera, «C · E · L» en pantallas estrechas) recorre completo →
esencial → limpio. Al cambiar, una pista de poco más de un segundo arriba dice
«TEXTOS esencial». El nivel se guarda en el navegador (`viewer.hudLevel`); quien ya
había ocultado las esquinas parte de esencial.

| Elemento | Completo | Esencial | Limpio |
|---|---|---|---|
| Esquinas, retícula, líneas de referencia, rumbo, traza del recorte | sí | no | no |
| Grupos de botones del HUD y pista de gestos | sí | no | no |
| Rótulo y lecturas | sí | sí | no |
| Letras de borde (lateralidad) y barra de escala | sí | sí | sí |
| Escalera de cortes, maniquí 3D, recuadro de orientación | sí | sí | no |
| Barra de cine | enfocada o reproduciendo | igual | solo reproduciendo |
| Anotaciones y asas de los planos | sí | sí | sí |

Los botones ocultos siguen funcionando por teclado (S, C, espacio, R/A/G/T…).
PLANOS es independiente: ya no depende de REGLAS, que desaparece de la cabecera.
Las capturas y grabaciones siguen el nivel: en limpio salen sin rótulo, lecturas
ni banda superior, pero con las anotaciones pintadas.

**Panel del paso plegable.** **P**, o el botón «◧ Panel» de la barra superior
(a la izquierda de «Guardar progreso»), pliega la columna derecha a una tira de
28 px que dice «PANEL ▸ Morfometría» (el paso vigente) con la insignia de
anotaciones; un clic en la tira, P o el botón la despliegan. El visor ocupa el
ancho liberado. Plegar solo oculta: un formulario a medias o una nota de
anotación sin terminar siguen escritos al desplegar. El estado se guarda en el
navegador (`ws.panelCollapsed`).

**Nombres y grupos.** Cada grupo de botones lleva su prefijo: «EJE ▸ AX · COR ·
SAG» y «DESDE ▸ INICIO · FINAL» en VOLUMEN, «DESDE ▸ ENCUADRAR · ARRIBA · DELANTE ·
LADO · LESIÓN» en el 3D. «CENTRAR» y «AJUSTAR» pasan a **ENCUADRAR** (lo que hace C), y
en Oblicuo el desplazamiento a cero se llama **AL PUNTO**.

**Pista de gestos.** Ahora va arriba, bajo el rótulo, sin fondo, y se enseña una
vez por tipo de celda (corte, 3D, VOLUMEN…) y sesión del navegador, no cada vez
que cambia la principal. Todos los gestos siguen en la hoja «?». En limpio no
hay pista.

**Ventana y nivel.** La lectura «W n · L n» es un botón: el doble clic
restablece la ventana. El menú de preajustes está en toda celda de corte, no
solo en la principal, con «Auto» en TC y «Restablecer» al final. Las lecturas
llevan «HU» en TC, CTA y CTPA, y nada en el resto (la intensidad de una angio
rotacional no es una unidad física).

**UMBRAL con unidad.** El HUD dice «UMBRAL 220 HU» en TC y «UMBRAL 220» en el
resto; lo mismo la vista previa de la captura. En el panel de segmentación los
deslizadores muestran HU en TC y, en el resto, la ayuda «Intensidad del volumen,
sin unidad física».

**Lo que se quitó.** El botón «⤢» de cada celda: la principal se elige desde la
cabecera o con doble clic en la celda. Y el aviso de nivel reducido repetido en
cada corte y en el 3D: ahora es una sola lectura en la banda de cabecera, a la
derecha de los grupos (la captura lo sigue llevando arriba).

**Fuera de alcance.** Plegar el carril izquierdo (ya responde al ancho),
herramientas nuevas, cambios de servidor y ocultar el HUD por celda.

---

## Navigation & Unsaved Work

The frontend uses a **data router** (`createBrowserRouter`), and the URL is the
source of truth for which screen is showing — Back/Forward, a refresh and a
shared link all land where the user expects, instead of resetting to the patient
list.

That matters because saving is manual. Leaving the pipeline throws the working
session away, so an accidental click on the logo — or a press of the browser's
Back button — used to cost an entire analysis without a word. The workspace now
marks itself dirty as soon as a step produces a result worth keeping, and:

- `useBlocker` intercepts **every** router navigation, including Back/Forward,
  and raises a confirmation dialog. A hand-rolled guard around the app's own
  click handlers could never see the browser's buttons.
- `beforeunload` covers closing the tab or reloading.
- Resuming a saved session marks it clean again. Rehydration replays the saved
  results through the same setters a real edit uses, so without this a resumed
  session asked to confirm before the user had touched anything.

The dirty flag is set inside the store's setters rather than at each call site,
so a panel added later cannot forget to do it.

---

## Roles y permisos

Cada cuenta tiene uno de cuatro roles. Las frases que ven la barra superior y
«Usuarios» salen de `frontend/src/lib/roles.ts` (`ROLE_PERMITE`); lo que de
verdad decide es el servidor, y la tabla dice dónde.

| Rol | Qué ve | Qué puede hacer |
|---|---|---|
| **Administrador** (`admin`) | Todos los pacientes, sus casos, sesiones, capturas y pedidos; «Usuarios», «Cuentas pendientes» y «Auditoría». | Todo lo de un Médico, y además: aprobar o rechazar cuentas pendientes, crear, editar y borrar usuarios, restablecer contraseñas, añadir o quitar clips del catálogo de la institución, quitar talleres y verificar la cadena de auditoría. |
| **Médico** (`medico`) | Solo los pacientes que ha creado, y los casos, sesiones, capturas, decisiones y pedidos de esos pacientes. | Crear y editar sus pacientes y casos, planificar y guardar sesiones, pedir clips y **firmar** pedidos. |
| **Residente** (`residente`) | Lo mismo que un Médico: solo sus pacientes. | Lo mismo que un Médico salvo firmar: prepara el pedido, pero «Firmar» le sale apagado con el motivo y el servidor lo rechaza. |
| **Observador** (`viewer`) | Lo mismo que un Médico: solo sus pacientes. | Lo mismo que un Residente: no firma pedidos. |

Dónde lo comprueba el servidor:

- **Pacientes propios.** `routers/patients.py` filtra la lista por `created_by`
  salvo para el administrador, y abrir, editar o borrar un paciente ajeno da
  403 «No autorizado sobre este paciente.». El mismo control
  (`services/access.py`, `require_patient`) protege casos, sesiones, capturas,
  ficheros de sesión, la decisión y los pedidos. Pedir los pedidos de un
  paciente ajeno devuelve la lista vacía: nunca enseña los de otro profesional.
- **Firma de pedidos.** `services/clip_orders.py` (`SIGNING_ROLES`): solo
  `medico` y `admin` firman.
- **Solo administrador.** `routers/audit.py` (toda la auditoría),
  `routers/clip_library.py` (añadir, medir y quitar clips del catálogo; leerlo
  puede cualquiera), `routers/auth.py` (cuentas pendientes, usuarios,
  restablecer contraseña), quitar un taller en `routers/clip_orders.py` y
  exportar las confirmaciones de lesión (`GET /api/ground-truth/export`, en
  `routers/ground_truth.py`) dependen de `require_admin`. En la pantalla,
  `/app/usuarios` y `/app/auditoria` escritas a mano por quien no es
  administrador muestran solo la tarjeta «Solo para administradores» y no
  piden nada al servidor.

En «Pacientes», quien no es administrador lee «Ves los pacientes que
creaste», el contador «Tus pacientes · creados por ti» y, con la lista vacía,
«Solo ves los pacientes que has creado tú. Crea el primero para comenzar.»;
sin eso, cero pacientes propios parecía una base de datos vacía.

**Contraseñas.** Una cuenta creada por un administrador, y una a la que un
administrador restablece la contraseña, queda marcada para cambiarla: hasta
hacerlo, el servidor responde 403 a todo salvo cambiar la contraseña, leer la
propia cuenta y cerrar sesión. Quien se registra por su cuenta ya eligió la suya y entra con rol
Médico cuando un administrador la aprueba.

Para problemas con la cuenta (aprobación, rol, contraseña olvidada) el
contacto es **ingprospective@skullapp.tech** (`frontend/src/lib/contacto.ts`).

### Compartir un paciente

Un paciente lo ve quien lo creó, las cuentas con las que se compartió y
cualquier administrador (`services/access.py`). Compartir y dejar de compartir
(`PUT /api/patients/{id}/shares`, la lista completa de cuentas) es solo de quien
creó al paciente o de un administrador: si el compartido pudiera volver a
compartir, el creador perdería el control de quién ve a su paciente. La hoja
«Compartir» elige entre las cuentas activas (`GET /api/auth/users/brief`, para
cualquier sesión).

Una cuenta con la que se comparte **puede**: ver el paciente, crear y editar
casos, y trabajar en sesiones (cargar, planificar, guardar, reanudar, capturar,
anotar). **No puede**: editar ni borrar al paciente, borrar casos, compartirlo,
renombrar ni borrar sesiones guardadas, ni borrar un estudio archivado.

---

## Saved sessions

A saved session is a resumable snapshot of a planning run, linked to its case
and patient. From the patient sheet and the sessions list:

- **Rename** (`PATCH /api/sessions/saved/{id}`) changes only the label.
- **Delete** (`DELETE /api/sessions/saved/{id}`) removes the snapshot, its
  database row and its repoint marker. Both actions belong to whoever created
  the patient or an administrator; an account the patient is shared with can see
  and resume the session but not rename or delete it. It answers 200 with
  `vivas_cerradas`: for an urgency without a patient whose open copies all
  belong to the requester, those live copies are closed together with the
  discard, and the field lists which ones (empty otherwise; the 409 rule below
  still applies to any other case).
- **Size.** Each row reports the space it takes on disk (`size_bytes`), so it is
  clear what deleting frees.
- **The 409 rule.** A saved session that an open session was resumed from cannot
  be deleted: the open one still leans on its row and lineage. The answer is 409
  with "ciérrala antes de borrarla"; close the open session and delete again.

Both actions are written to the audit chain.

---

## Audit

The SkullChain audit trail is admin-only (`/audit` in the app).

- **Per-patient filter.** `GET /api/audit/blocks?patient_id=…` returns only the
  blocks of that patient; the server derives the patient hash itself, so the
  client never sends one.
- **Spanish export.** `GET /api/audit/export` produces the text export in Spanish
  (headings, "Exportado el … por …", the integrity verdict) with times in the
  server's local zone, so it can be compared with a clock on paper.
- **Account events.** Signup requests, approvals, rejections, creation, role
  changes, deactivation and reactivation, and deletion of accounts are chained
  like clinical events. Verifying the chain is itself recorded.

---

## Deleting an account

`DELETE /api/auth/users/{id}?reassign_to={user_id}` (admin). Deleting an account
never leaves patients without a creator, because without one only an
administrator would see them: its patients pass to the account named in
`reassign_to` (the administrator who deletes, by default). What it had shared
stays shared, now "by" the destination. The destination must be active and not
the deleted account. You cannot delete yourself or the last active
administrator. The event records the destination and how many patients moved.

---

## Deleting an archived study

`DELETE /api/studies/{id}` removes an archived imaging study: its stored objects
first and its row after, so a storage failure can be retried. It belongs to
whoever created the patient or an administrator. If the study has viewer
captures attached the answer is **409** ("Bórralas antes de borrar el
estudio"): captures are the professional's work and are never deleted behind
their back. Delete the captures from the gallery, then the study.

---

## API Reference

184 operations under `/api`. Full spec in `frontend/openapi.json` or at `/docs` (requires a session).

**Everything except `POST /api/auth/login`, `/signup` and `/logout` requires a
token.** It travels as `Authorization: Bearer …` or as the `prospective_token`
cookie that login also sets — the browser cannot attach a header to an `<img
src>` or to the requests vtk.js makes for `.vtp` meshes, and those URLs serve
patient imaging.

A `POST`/`PUT`/`PATCH`/`DELETE` under `/api/` that is authenticated **by cookie
alone** (no `Authorization` header) must also carry `X-CSRF-Token` equal to the
`prospective_csrf` cookie, which login sets readable by the page's JavaScript
(double submit, `services/csrf.py`); otherwise 403. Bearer requests are exempt:
no other page can set that header without passing CORS. So are login, signup
and logout, which a stale cookie must never block.

**Session ids are validated.** A session id arrives from outside and becomes a
path. Unvalidated, `..` WAS a valid session (`data/sessions/..` is `data/`), and
`POST /api/sessions/save` with it ran `rmtree` on `data/session_saves/..` — the
whole `data/` folder, database and audit chain included, for any signed-in
user. `services/sessions.py` now accepts only the canonical UUID that
`create_session` generates; anything else is a 404.

**Who sees which patient.** A non-admin sees the patients they created; the
rule lived only in the patients router. It is now one module
(`services/access.py`) applied to the study gallery, captures, saved sessions,
the longitudinal and follow-up endpoints, lesion confirmations and the files
under `/data`. A session not yet attached to a patient has no owner to check:
its random UUID is the key.

**`/data` serves session files only.** It used to serve the whole `data/`
folder, so `/data/prospective.db` was the entire database for any account. Only
`/data/sessions/<uuid>/…` is served now, and only when that session does not
belong to someone else's patient; everything else is a 404, for admins too.

**First login and failed logins.** The seeded `admin` account (random initial
password, see Installation) must change its password before doing anything else (403 on every other endpoint;
the app shows a single screen for it), and an existing installation still on
`admin123` is flagged at startup. `PROSPECTIVE_ALLOW_DEFAULT_ADMIN_PASSWORD=1`
turns this off for tests and local development — never with patient data.
Five failed logins for the same user from the same address within 15 minutes
answer 429 until the oldest expires (`services/login_throttle.py`).

### Authentication & users

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/auth/login` | Obtain JWT (username + password) |
| `GET` | `/api/auth/me` · `/api/auth/me/photo` | Current user + avatar |
| `POST` | `/api/auth/logout` | Clear the session cookie |
| `POST` | `/api/auth/change-password` | Change your own (current password required) |
| `POST` | `/api/auth/users/{id}/reset-password` | Reset someone else's (admin) |
| `POST` | `/api/auth/signup` | Public signup (multipart: photo + CV) → *pending* |
| `GET` | `/api/auth/pending` | Pending signup requests (admin) |
| `POST` | `/api/auth/pending/{id}/approve` · `/reject` | Approve or reject (admin) |
| `GET` | `/api/auth/pending/{id}/photo` · `/cv` | Download applicant documents (admin) |
| `GET` `POST` | `/api/auth/users` | List (`?status=` pending · approved · rejected) / create users (admin) |
| `GET` | `/api/auth/users/brief` | Active accounts in brief (id, username, name, role), for the sharing sheet (any session) |
| `PUT` `DELETE` | `/api/auth/users/{id}` | Edit / delete, with anti-lockout guards (admin); `DELETE` takes `?reassign_to=` for the account's patients |
| `POST` | `/api/auth/users/{id}/photo` | Replace a user's profile photo (admin) |

### Patients, cases & imaging studies

| Method | Endpoint | Description |
|---|---|---|
| `GET` `POST` | `/api/patients` | List / create patients |
| `GET` `PUT` `DELETE` | `/api/patients/{id}` | Full record, edit, delete (cascades) |
| `POST` | `/api/patients/case` | Create patient + clinical case in one step |
| `GET` `POST` | `/api/patients/{id}/studies` | List / add clinical cases |
| `PUT` `DELETE` | `/api/patients/{id}/studies/{sid}` | Edit / delete a case |
| `GET` `PUT` | `/api/patients/{id}/shares` | Accounts a patient is shared with · replace the list (creator or admin) |
| `GET` | `/api/patients/{id}/sessions` | Saved planning sessions of a patient |
| `GET` | `/api/studies` | Gallery: archived imaging studies (`q`, `patient_id`, `case_id`) |
| `GET` | `/api/studies/{id}/thumbnail` | Rendered preview PNG |
| `POST` | `/api/studies/cases/{case_id}/archive` | Archive a session's DICOM under a case |
| `POST` | `/api/studies/{id}/open` | Restore an archived study into a new session |
| `DELETE` | `/api/studies/{id}` | Delete an archived study (creator or admin); 409 while it has captures |

### DICOM, viewers & sessions

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/upload` | Upload DICOM files/folder → session + series list |
| `POST` | `/api/upload/{sid}/series/{series_id}` | Switch the active series |
| `GET` | `/api/volume/{sid}/meta` | Volume metadata |
| `GET` | `/api/slice/{sid}/{plane}/{index}` | MPR slice PNG (`wc`, `ww`, optional `lower`/`upper` tint) |
| `GET` | `/api/slice-oblique/{sid}` | Oblique reslice PNG |
| `POST` | `/api/sessions/save` · `/{sid}/restore` | Durable snapshot · rehydrate |
| `GET` | `/api/sessions` | List saved sessions |
| `GET` | `/api/sessions/urgencias` | Urgencias sin asignar (solo quien las abrió y administradores) |
| `PATCH` `DELETE` | `/api/sessions/saved/{id}` | Rename · delete a saved session (creator or admin); delete is 409 while an open session came from it |

### Processing pipeline

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/segment/suggested-band/{sid}` | Auto HU band + strategy used |
| `POST` | `/api/segment/preview/{sid}` | Coarse live preview mesh while tuning sliders |
| `POST` | `/api/segment` | Full Marching Cubes segmentation (`?background=true` → 202) |
| `GET` | `/api/segment/result/{sid}` | Result of a background segmentation (409 while running) |
| `POST` | `/api/segment/compare-ceiling/{sid}` | Detect with and without the band's ceiling, and contrast both lists |
| `POST` | `/api/mesh-crop/{sid}` | Box / sphere ROI crop of the mesh |
| `GET` | `/api/mesh-bounds/{sid}` | Bounding box, so the plane-cut slider has a real range |
| `POST` | `/api/mesh-plane-cut/{sid}` | Cut with a plane and keep one side — no centre to pick |
| `GET` | `/api/mesh-components/{sid}` | The mesh's connected pieces, largest first |
| `POST` | `/api/mesh-component-delete/{sid}` | Delete the piece under the picked point |
| `GET` `POST` `DELETE` | `/api/preprocess/{sid}` | Status · resample/smooth/bone subtraction · revert to the DICOM |
| `GET` `POST` | `/api/mesh-restore/{sid}` | Mesh edit history · undo / redo / restore the segmented mesh |
| `POST` `DELETE` | `/api/detect/{sid}` | Candidate detection · clear candidates, morphometry and everything derived |
| `GET` | `/api/morphometry/{sid}` | Morphometric indices with reliability flags |
| `POST` | `/api/morphometry/{sid}/neck-plane` | Neck plane from two clicks, or fitted to points marked around the rim |
| `GET` | `/api/perforators/{sid}` | Perforator risk candidates, with the risk-zone radii used |
| `POST` `DELETE` | `/api/centerline/{sid}` | Medial axis · discard it and any stent deployed along it |
| `POST` `GET` | `/api/centerline/{sid}/bifurcacion` | Bifurcation angles from three clicks (parent, two daughters): two centrelines kept out of the deep sac, angle between daughters and of each against the parent · read the saved one |
| `POST` | `/api/mesh/{sid}/smooth` | Smoothed copy of a mesh, for display only (`<name>.suave.vtp`) |
| `POST` | `/api/mesh/{sid}/red` | Vessel network: centreline of every vessel of the tree and its bifurcations, in seconds (`<name>.red.vtp`, thin tubes with direct RGB field `colores`) and its summary; the viewer's RED toggle |
| `POST` | `/api/mesh/{sid}/calibre` | Calibre map: local vessel diameter at every vertex (`<name>.calibre.vtp`, field `calibre_mm`) and its summary; the viewer's CALIBRE toggle |
| `POST` | `/api/cross-section/{sid}` | Diameter profile · stenosis |
| `GET` | `/api/longitudinal/{sid}` | Growth history + alert if Δ > 1 mm/year |

### Treatment planning

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/treatment-decision` | Heuristic CLIP vs ENDOVASCULAR scoring + the JSDB per-route risk on ruptured cases |
| `DELETE` | `/api/treatment-decision/{sid}` | Drop the recommendation, its context and the PHASES score |
| `POST` | `/api/phases` | PHASES 5-year rupture risk |
| `POST` | `/api/elapss` | ELAPSS 3- and 5-year GROWTH risk (follow-up planning) |
| `POST` | `/api/uiats` | UIATS: points for repair vs conservative management |
| `GET` `DELETE` | `/api/devices/{sid}` | What the plan has placed · remove one family (`kind=clips\|coils\|stent`) |
| `GET` | `/api/clips` · `/api/coils` · `/api/stents` | Device catalogues |
| `GET` | `/api/clips/recommendations/{sid}` | Ranked clip recommendations (legacy score) |
| `GET` | `/api/clips/selection/{sid}` | Criteria-based selection + manufacturing spec |
| `POST` | `/api/clips/manufacture/{sid}` | STL of the clip this case would need |
| `POST` | `/api/clips/navarro/{sid}` | Build a NAVARRO™ clip at any jaw length (drawn or stretched) |
| `POST` | `/api/clips/animation/{sid}` | Body + blades, hinge and approach run, to rehearse the placement |
| `POST` | `/api/clips/align` | Roll that turns a placed clip's shaft towards the corridor entry, and the angle it cannot close; places and saves nothing |
| `POST` | `/api/clips/plan` | Places the geometry that was recommended, by structured clip id |
| `GET` `POST` | `/api/clip-library` | Institutional clip store · import (admin) |
| `POST` | `/api/clip-library/measure` | Measure a mesh to pre-fill the import form (admin) |
| `GET` `DELETE` | `/api/clip-library/{id}/mesh` · `/api/clip-library/{id}` | Geometry · remove (admin) |
| `GET` | `/api/clip-orders/prefill/{sid}` | What the request form starts with for this case |
| `GET` `POST` | `/api/clip-orders/workshops` | Workshops on file · register one for reuse |
| `PUT` `DELETE` | `/api/clip-orders/workshops/{id}` | Correct one · remove (admin) |
| `GET` `POST` | `/api/clip-orders` · `/api/clip-orders/{sid}` | The register · place a request (draft or signed) |
| `POST` | `/api/clip-orders/{part}/status` · `/reception` · `/verify` · `/reject` | Move an order · record the measured piece · accept · reject |
| `GET` | `/api/clip-orders/{part}/packet` · `/files/{what}` | ZIP for the workshop · STL and dossiers |
| `GET` | `/api/clip-orders/summary` | How many orders sit in each state |
| `POST` | `/api/clips/plan` | Placement + real VTK collision |
| `POST` | `/api/clips/field/{sid}` | Heat map of the placed clips over the closed sac: coverage, estimated pressure, verdict |
| `GET` `POST` `DELETE` | `/api/clips/custom/{sid}` | Imported clip library: list · upload · remove one |
| `POST` | `/api/coils/plan` · `/api/plan` | Coil packing · stent deployment |
| `POST` | `/api/cl-stent/{sid}` | Centerline-guided stent along vessel curvature |
| `POST` | `/api/centerline/{sid}/fd-sizing` | Flow-diverter sizing: landing-zone calibres, catalogue diameter and labelled length |
| `POST` | `/api/stent-tres-clics/{sid}` | P10: flow diverter in three clicks (proximal, distal, sac) — extracts the centreline (replacing the current one), locates the neck, sizes and deploys the first option that fits |
| `POST` | `/api/web-sizing/{sid}` | WEB sizing: sac width and height on the neck plane, catalogue SL/SLS sizes by the +1/−1 rule |
| `POST` `DELETE` | `/api/trajectory/{sid}` | Surgical trajectory |
| `GET` `POST` `DELETE` | `/api/port/{sid}` | Tubular port: the plan, its last measurement and revision · save and measure · remove |
| `POST` | `/api/port/{sid}/proponer-acople` | Tubular port: A-to-C distance where the axis leaves the bone (CT only) |
| `GET` | `/api/port/{sid}/ficha` | Tubular port: PDF dimension sheet (one page, plus the full list of crossed vessels when there are more than four), no patient data |
| `GET` | `/api/port/models` | Tubular port: the models in the models folder, with the figures measured on each mesh (an empty list without the folder) |
| `GET` | `/api/port/models/{model_id}/mesh` | Tubular port: the mesh of one model in the canonical frame (VTP with normals); `404` for an unknown id, `409` for a file that does not follow the convention |
| `GET` | `/api/head/{sid}` | Skin and skull surfaces of a CT for the 3D view («Cabeza» slider): computed on first request, reused until the volume changes; `available: false` with the reason outside CT. Context only, never measured |

**WEB sizing** («WEB» tab). From the isolated sac and the neck plane it
measures the average width (mean of the widest and narrowest caliper in the
plane of the neck) and the height (neck plane to the top of the sac). It
proposes the WEB SL and SLS sizes that actually exist (MicroVention WEB 17
selection tables) by the +1/−1 rule: device width = aneurysm width + 1–2 mm,
device height no more than the aneurysm height minus the same amount (Ansari,
Brain Sci 2021). It says whether the aneurysm is inside the FDA indication (dome
3–10 mm; neck ≥ 4 mm or dome/neck between 1 and 2) and warns when a device is
not wider than the neck. The device/aneurysm volume ratio (DAV) is shown as a
figure, not a criterion: the published ranges disagree (0.6–0.8, 0.90–1.16,
0.76–1.24) and a 133-case multicentre study found none better than the classic
rule. When the sac encloses less than half the volume of a half-ellipsoid with
the same measurements it is not a filled dome — Hernández's closed sac measures
9.5 × 6.2 × 4.8 mm and encloses 56 mm³ against ~150 — so the panel says the width
may include space the device cannot occupy and gives no DAV. Without a marked
neck there is no isolated sac and the figures come from the morphometry, flagged
as approximate. Whether the artery is a bifurcation is for the reader to say.

**Flow-diverter sizing** («Stent CL» tab → «Dimensionar»). On the extracted
centreline it finds the stretch of vessel the neck occupies (from the marked
rim when there is one, else the neck width), then measures the vessel with
perpendicular cuts in a 5 mm landing zone on each side, leaving 1 mm clear of
the neck. A cut only counts if it is round and the centreline runs through its
centre: on a real case the nearest contour at one point was a 1.7 mm branch
touching a 4–5 mm vessel, and without that check the landing zone of a
synthetic test came out at 1.59 mm instead of 4. For each flow diverter in the
catalogue it proposes the marketed diameter closest to the LARGER landing zone
(never more than 0.25 mm below it) and the shortest labelled length that covers
neck plus landing zones, with what that diameter does to metal coverage at the
neck and at the narrow end. A proximal–distal difference above 1 mm is flagged
as calling for several devices, each sized to its segment. The length is the
LABELLED one: deployed Pipelines measured 32.6 % longer on average (26–109 %,
101 patients, JNIS 2023), so the panel says how far that could reach. It does
not simulate the braid (Sim&Size, AneuGuide do, per device design). Proximal is
the centreline's ORIGIN. «Usar en el despliegue» fills the centreline stent
with that diameter and span. When `morpho.parent_artery_mm` disagrees with
these calibres by more than 1 mm it says so: the «Stents» tab sizes with that
figure.

**Parent artery: 25th percentile, not median.** A spoiled cut almost always
WIDENS: a slightly oblique plane gives an ellipse longer than the vessel, and
next to the neck the contour drags part of the sac in. Against the calibre
measured on a centreline of the same vessel (≈ 4.2 mm), the median gave
4.94/4.78 (Cerón) and 5.00 (Hernández); the 25th percentile gives 4.48/4.49 and
4.32. Values stored before this change are marked as such
(`morpho.parent_artery_method`) and the sizing panels ask to re-run the
morphometry; a re-run that cannot measure it now clears the old figure instead
of leaving it in the state.

### Report, export & audit

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/report` | PDF surgical planning report |
| `POST` | `/api/report/short` | Informe corto de una página para la vía de urgencia (etiqueta y motivos, sin cifras de riesgo) |
| `POST` | `/api/report/patient-sheet` | Hoja de una página para el paciente, en palabras de la calle (qué es, dónde está, cuánto mide a tamaño real, qué se va a hacer) |
| `POST` | `/api/report/dicom-sr` | DICOM Structured Report (TID 1500) |
| `POST` | `/api/export/stl` | Binary STL export |
| `POST` | `/api/export/glb/{sid}` | Scene as glTF 2.0 binary: one coloured object per mesh, metres, centred |
| `POST` | `/api/export/dicom-seg/{sid}` | Vessel and aneurysm as DICOM SEG on the original series, for the PACS |
| `GET` `POST` | `/api/followup/{sid}/studies` · `/api/followup/{sid}` | Other studies of the patient · overlay one and map where the aneurysm changed |
| `GET` `POST` | `/api/print-prep/beds` · `/api/print-prep/{sid}` | 3D-print preparation |
| `POST` `GET` | `/api/audit` · `/blocks` · `/verify` · `/export` | SkullChain audit trail (admin); `/blocks?patient_id=` filters to one patient |
| `POST` `GET` | `/api/captures` · `/api/captures/{id}/image` | Viewer capture (PNG) attached to the imaging study · list · serve |
| `POST` `GET` | `/api/captures/video` · `/api/captures/{id}/video` | Viewer recording (MP4/WebM, ≤ 80 MB, checked by its bytes) · serve |
| `PATCH` `DELETE` | `/api/captures/{id}` | Rename · delete (row and file) |
| `POST` `GET` `DELETE` | `/api/ground-truth` · `/current` · `/{id}` | Confirm where the lesion is (or that there is none) · current one · retract |
| `GET` | `/api/ground-truth/summary` · `/export` | How the detector ranks against what was confirmed · full export (admin) |

**Follow-up overlay** (Morfometría → Seguimiento). The longitudinal chart says
how much the aneurysm changed; this says where. Each mesh is in mm from the
first voxel of its own volume, so both are first taken to patient space with
their own DICOM geometry (anatomical axes match between studies, the table
origin does not), the lesion centres are overlaid, and a rigid ICP of the
vessels around the lesion — the lesion itself excluded, so the growth being
measured is not «corrected» away — refines it. The current vessels near the
lesion are then coloured by their distance to the previous study (red grew,
blue shrank, grey within the noise). The noise is the 90th percentile of the
residual on those surrounding vessels, or the larger voxel; nothing below it is
called growth. The sign does not come from face normals: a synthetic surface
with inward faces read growth as shrinkage, and VTK's `InsideOrOutside` also
reads the first face's normal, so inside/outside is decided by counting ray
crossings (three rays, majority). Validated on the real case 3 tree moved by a
6° head turn and 12 mm of table: the turn is recovered exactly and bumps of 1.5,
0.8 and 0.3 mm read 1.37, 0.71 and 0.27 mm — a narrow peak comes out at ~90 %,
and the 0.3 mm one stays under the noise. Different modalities draw the wall
differently and that shows as a uniform offset, which the panel warns about.

**Stent apposition map** (Dispositivos → stent sobre la línea central). The
single figure Ø stent / mean Ø vessel does not say where the fit fails. Each
point of the deployed tube now carries its signed distance to the wall
(`aposicion_mm` in `cl_stent.vtp`): positive, inside the lumen and short of the
wall at nominal diameter (red); negative, the nominal is larger than the vessel
there, so the real device would sit compressed (blue); grey within one voxel.
Points over the neck have no wall to touch and do not count. The panel gives
the separated and compressed share of the surface, the largest gap and the gap
at each 3 mm end, where the device has to anchor. It is the nominal tube
against the mesh, not a braid simulation: a real device narrows and lengthens
when compressed. On a real case, Ø 3.5 / 4.25 / 5.0 mm read 37 / 16 / 8 %
separated and 12 / 30 / 58 % compressed.

**Metal coverage map** (same tab, with the braid option on). What diverts flow
is how much metal sits across the neck, and that is not the catalogue figure:
it depends on the diameter the braid is held at. The model is the geometry of a
braid and nothing is fitted: wires do not stretch, so sin α = sin α₀ · D / D₀;
where the vessel is narrower than the device the wires lie down, the device
lengthens by cos α / cos α₀ and coverage, proportional to 1 / (D · cos α),
drops until the cells are square at 45°. On a curve the same metal spreads over
more surface on the outside. It needs two facts about the device: nominal
coverage (30–35 % for the Pipeline family) and the nominal wire angle, taken
from the device being about 2.5 times longer inside the microcatheter. With
those it reproduces the two independent measurements the project already cited
— 25.5 % coverage at 1.0 mm oversizing (24–26 % here) and about a third longer
once deployed. The local diameter comes from the apposition map. The panel
gives the estimated coverage across the neck, the range along the vessel and
the labelled length that, once lengthened, covers the drawn segment; a switch
paints the stent by apposition or by coverage (red, pores more open than the
catalogue). Not modelled: pushing the braid to pack it over the neck, which is
what operators do to raise coverage; and only Pipeline is calibrated.

**ELAPSS.** Next to PHASES in Morfometría: the 3- and 5-year risk of GROWTH
(not rupture) of an unruptured aneurysm, for deciding how often to repeat the
imaging (Backes et al., Neurology 2017). Points as reproduced by the external
validation (J Stroke 2019) and the Stroke Manual, which agree item by item —
including the counter-intuitive earlier-SAH item (yes 0, no 1). Size fills from
the morphometry; irregular shape is never set automatically, the panel only
hints when the undulation index is high. Recorded in the session it reaches the
PDF report with each input next to its points, and the same caveat as PHASES:
it discriminates poorly outside its derivation cohorts, and populations outside
them (Latin America, for instance) were not studied.

**UIATS** (Morfometría → UIATS). Two independent sums, in favour of repair and
in favour of conservative management, transcribed item by item from figure 2
of Etminan et al., Neurology 2015 (each value has its test). A difference of 3
or more suggests the larger column; 2 or less is «not definitive». Age fills
from the date of birth and the diameter from the morphometry; SR/AR and a neck
wider than the parent artery are shown as hints, never ticked. The figure skips
age 40 in the conservative column («< 40», «41-60»): it is counted with 41-60
and the result says so. A Delphi consensus, not a model fitted to outcomes, and
it did not discriminate reliably in external series; it reaches the PDF with
both columns item by item.

**DICOM SEG.** The SR carries the measurements; the SEG carries the regions, so
the hospital PACS, 3D Slicer or OsiriX/Horos paint them over the original series.
Two segments: «Vaso» (the working mesh, with its crops and erasures) and
«Aneurisma» (the sac isolated in Morfometría; the detection candidate is an open
surface patch and is not exported). The meshes are in mm from the first voxel
of the loaded volume; isotropic resampling and half resolution both keep that
voxel at the origin, so mesh mm / ORIGINAL spacing is the index in the original
grid whatever resolution the segmentation ran at. Slice order is the loader's
(`_series_file_names`); in a single-file multi-frame, frame i is slice i.
Written with highdicom. Checked on case 3 by reading the SEG back with pydicom
alone and placing each voxel in patient space from the positions the SEG itself
declares, against the mesh taken to patient space through the original frames:
aneurysm centroid 0.28 mm apart (voxel 0.32 mm) and every mesh point within
0.17 mm of a SEG voxel; the test does the same on an oblique, offset classic
series. Two things the source must have: the orientation shared by its frames
(case 3 repeats it per frame, so it is moved to the shared group in an in-memory
copy) and a Frame of Reference UID, which is never invented — a new one would not
match the images. Empty type-2 patient/study attributes are added when an
anonymised source lacks them. The SEG carries the series' patient module, like
any SEG, and is served only through the authenticated `/data` route.

**3D scene export (GLB).** The STL is for printing: one merged mesh, no colour.
«Exportar escena 3D (GLB)» writes glTF 2.0 for showing the case — any 3D
viewer, PowerPoint, phone AR — with the vessel (semi-transparent), the isolated
sac (or the chosen candidate when there is none) and every placed device as
separate named objects in the viewer's colours. glTF's unit is the metre, so the
scene is exported at real size in metres and centred; in millimetres an AR
viewer would place a six-metre aneurysm. It is not reoriented to Y-up: the
anatomical frame is not always known and a blind rotation would be worse. Node
names say what each object is and nothing about the patient; the download is
named `prospective-escena.glb`. Written without a new dependency
(`services/glb_export.py`); a real scene (vessel, sac, clip; 1.3 MB) passes the
Khronos glTF validator with no errors or warnings.

**Attach to a case later («Adjuntar a un caso»).** A session can start with no
patient: upload the DICOM and use the pipeline. While it has no archived study
the top bar offers «Adjuntar a un caso», one sheet that picks an existing
patient or creates one, then an existing case of that patient or a new one
(just the reason). `POST /api/sessions/{sid}/attach` then archives the DICOM
already in the session as an imaging study of that case (no re-upload), links
the session, moves any lesion confirmation made before attaching onto the study,
and logs `SESSION_ATTACHED` with the patient as a hash. If anything fails no
half-created patient or case is left behind. The DICOM header only PROPOSES the
patient (`GET /api/sessions/{sid}/identity`): nothing is written until the
professional presses «Rellenar con la cabecera DICOM» and confirms, and a patient
whose record number matches the header is selected instead of creating a
duplicate (the server refuses a duplicate record number with 409). Captures
already downloaded are not recovered; from then on they go to the case. Leaving
an unattached session with unsaved work says so.

**Captures and recordings.** «Captura» and «● Grabar», in the top bar, save what
the *viewer* shows — every visible pane in place plus the HUD readouts
(orientation, slice, measurements) — and never the screen: the top bar carries
the patient's name and an image or a video gets forwarded without thinking.
Both are composed by the same `paintFrame`, so a capture and a video of the same
viewer cannot differ. A recording is video only (no audio), MP4 where the browser
can encode it and WebM otherwise, stops by itself at 3 minutes, downloads
immediately and is also stored in the imaging study next to the captures; with
no archived study it only downloads, and says so. They live in the durable
archive, never under `data/`, and are served only by the authenticated
endpoints above. The PDF report offers and embeds captures only, not videos.

**Viewer layout.** The five views (3D, axial, coronal, sagittal and VOLUMEN) share
one grid in four presets, chosen in the header band above the grid or with
**Alt+1 · Alt+2 · Alt+3 · Alt+4**: «SOLA» (the main view alone), «DERECHA» (main view
plus a column of four, the default), «ABAJO» (main view plus a strip of
four) and «CUATRO» (a 2×2 grid of equal cells, always axial and coronal on top,
sagittal and 3D below; VOLUMEN is left out, and if it was the main view a hint
says «VOLUMEN queda fuera en CUATRO» and the 3D acts as the main view until
CUATRO is left). When the header band is narrower than 800 px the presets read
«DER · ABA · 4 · SOLA» and «PRINCIPAL» shrinks to «▸». Plain digits keep jumping between pipeline steps, and no shortcut fires
while typing in a field. The header selector «PRINCIPAL ▸ 3D · AX · COR · SAG · VOLUMEN»
chooses the main view directly, and a double click on a secondary view promotes
it (the «⤢» button each secondary view used to carry is gone). After a new main
view is chosen the small views always read 3D · AX · COR · SAG · VOLUMEN, minus
the main one. Dragging the thin handle along the top edge of a view
onto another swaps them. The views are
never remounted, so the 3D camera, slice positions and window/level survive
every swap. The splitter between the main view and the others sets the share
of the main view (50–85 %); a double click restores the preset's default. In a
portrait window «DERECHA» is laid out as «ABAJO», and cells too small for the
full HUD (narrower than 420 px or shorter than 260 px) show a compact one. Steps that pick on the model
(neck, dome, centreline, crop centre) bring the 3D to main by themselves. The
layout is remembered per browser; the older «CORTES» setting is migrated once.

**MIP.** The MIP is built from the shared slice: the wheel moves that slice (the
slice views follow it), Ctrl+wheel zooms, dragging rotates, Shift+drag or the
middle button pans. «AX · COR · SAG» chooses the voxel axis it accumulates
along, the same axes the slice views use, and an outline in that plane's colour
traces the current plane. «ENCUADRAR» recentres pan and zoom without undoing the rotation.
With «RECORTE ▸ LIBRE» (below) the wheel moves the free plane instead of the
slice.

**VOLUMEN.** The MIP cell is labelled «VOLUMEN» and has two render modes,
switched with «MIP · COMPUESTO» next to the axis selector. MIP is the view
described above. COMPUESTO is shaded compositing with the six tissue presets of
the retired 3D «Volumen» mode (CTA, Vasos CTA, Cerebro, Hemorragia, Hueso,
Tejido blando), mapped onto the volume's robust intensity range
(p0.5–p99.9, close to the p1–p99 the old server used) of the copy already in
the browser; clipping and plane trace are the same in both. In COMPUESTO a
right-button drag sets the preset's level (vertical) and window (horizontal),
as in the slices; the readout adds `NIV 1485 · VENT 6562`. Each preset keeps
its own window, and «RESTABLECER» returns the current one to the default that
spans the robust range. In MIP the right button does nothing. The 3D scene no
longer has a «Volumen» mode, and `GET /api/volume/{sid}/raw` was retired in D2
(it answers 404): the client loads the volume in chunks through
`/api/volume/{sid}/chunk/...`.

**«RECORTE ▸ EJE · LIBRE».** «EJE» clips along the chosen axis as described
above. «LIBRE» clips by the shared free plane of the «Oblicuo» view instead
(the axis selector dims): the wheel in VOLUMEN moves that plane and the
«Oblicuo» view follows, and the other way round. «ACUMULADO» keeps one side of
the plane, «DESDE ▸ INICIO · FINAL» keeps the other, and «LÁMINA» keeps a slab of ±N mm
around it (2–40 mm). The cut face is painted in grey with the slices'
window/level, so changing the window in a slice changes the face; vessels in
front of it still cover it. «CARA ● / ○» shows or hides the face. «ENCUADRAR» in
LIBRE also puts the plane back through the crosshair. Going back to «EJE»
restores the axis clip and removes the face. The trace is lavender in LIBRE.

**Plane colours and «PLANOS».** Each slice plane has one colour everywhere:
axial cyan, coronal green, sagittal orange. It colours the slice label, the
reference lines that other slices draw for it (the axial view shows a sagittal
line and a coronal line) and the MIP trace. The 3D scene draws the three planes
as rectangles in the same colours, plus a point where they meet; scrolling a
slice moves its rectangle. The rectangles do not count for framing or for the
scale of markers, so «ENCUADRAR» still frames the vessel tree. «PLANOS» in the
header hides them without moving the camera (no HUD level hides them), and the
choice is remembered per browser. The scene toggle offers «3D · Oblicuo».
The shared free plane has its own colour, lavender: a polygon (the plane cut by
the volume box) in the 3D scene and a segment on each slice. Both appear only
while the scene shows «Oblicuo» or VOLUMEN clips by «LIBRE», where the plane
means something, and «PLANOS» hides them with the rest. The VOLUMEN trace is
not governed by «PLANOS», in either clip mode.

**Plane handles.** While «PLANOS» shows the rectangles, a small square at the
centre of each outline in the 3D scene drags that plane along its normal: the
axial, coronal and sagittal squares move their slice one voxel step at a time
and the slice views follow, and the free plane's square (only while the free
plane is drawn) changes its offset. Escape during the drag puts the plane back.
The squares are drawn on top like the clip handles, «PLANOS ○» removes them,
and off the squares the camera behaves as usual.

**The «Oblicuo» view.** The oblique slice is the shared free plane: the same
plane that clips the volume and is drawn in the 3D scene and on the slices, so
orienting it here orients it everywhere. It is set by azimuth, elevation and an
offset along its normal from the crosshair. «AZIMUT» (−180° to 180°) and
«ELEVACIÓN» (−89° to 89°) sliders set the angles, and a right-button drag on the
slice does the same: half a degree per pixel, right turns the azimuth, up
raises the elevation. The wheel moves the plane one step of the finest voxel
spacing per notch and stops where the plane would leave the volume box.
Ctrl+wheel zooms, and a left-button drag still sets window/level. «AL PUNTO»
puts the plane back through the crosshair and reframes, «ENCUADRAR» only reframes.
The readout reads like `AZ 20° · EL −10° · +3,3 mm`. Without WebGL2, or before
the client copy of the volume is in, the scene falls back to the server-side
oblique (a PNG with its own tilt, position and axis); that degraded mode does not read or
move the shared plane.

The header group «TEXTOS ▸ COMPLETO · ESENCIAL · LIMPIO» (or the H key) sets how
much text is drawn over the image. Completo shows everything. Esencial drops the decoration
(corners, heading tape, reticle), the button groups and the gesture hint; the
view label, readouts, edge letters, scale bar and slice ladder stay. Limpio
leaves the image, the annotations, the edge letters (laterality) and the scale
bar, plus the cine bar while it plays, safety notices and the prompt of an
armed tool. Hidden buttons still work from
the keyboard. Layout, HUD level, «PLANOS» and the folded step panel (P) are
per-browser view preferences, and captures and recordings follow what is on
screen; their saved state includes `hud_level`, `panel_collapsed`,
`planes_hidden`, `volume_mode`, `volume_preset`, `free_plane` (azimuth,
elevation and offset), `clip_mode`, `cut_face_visible` and `volume_window` (the
current preset's window, or null while it is the default).

**Confirming the lesion («¿Cuál es la lesión?»).** The detector was tuned on
two diagnosed cases and its ranking is unstable, so without more cases with a
known answer nobody can tell whether a change improves it. In the detection step
the professional can say *this candidate is the lesion*, mark it by hand on the
mesh when no candidate is, or record that the study has no aneurysm. It does not
change the plan. Each answer is stored against the **archived imaging study**
(the session is purged after 24 h; the study keeps the DICOM) with the list of
candidates as it came out and the parameters that made the mesh (`seg.params`,
preprocessing, number of mesh edits), so a new detector can be re-run on the
same study and compared. A hand-marked point counts as a candidate when it falls
within that candidate's diameter of its centre, never less than 5 mm. A new
answer for the same study retracts the previous one, which stays in the table
and in the audit chain. `GET /api/ground-truth/summary` gives how often the
lesion came first, in the top 3 and top 5, or was missed; the panel shows it.
No free text is stored; the export carries internal ids only.

**What the audit chain records.** Login, password changes and resets, PDF and
DICOM-SR generation, clip workshops and every order transition, the treatment
recommendation, saving or deleting a capture or recording, deleting a
patient or a case, every segmentation (method, vertices, resolution) and every
device placed in the plan (clips, coils, stent, centreline stent — family,
models and the session), and every lesion confirmation or retraction. The signer is the logged-in user — not the surgeon name
typed into the report form. Patients enter as a hash of their record number
and date of birth; no name and no free text written by the professional (a
capture's label, for instance) goes into the chain.

**Where the clip sits.** `pose_transform` puts a device's LOCAL ORIGIN on the
neck, and the synthetic catalogue clips are drawn with the jaw straddling that
origin. The NAVARRO origin is not in the jaw at all — for the drawn 7 mm straight
the jaw runs −9.50..−2.50 mm while the 14.30 mm body runs to +11.80 mm — so the
neck landed at the HINGE, with the whole jaw hanging off to one side and the body
crossing the aneurysm. `to_device_frame` now also shifts each design by
`jaw_root + jaw/2`, putting the middle of the useful grip on the origin, which is
where the neck belongs. The shift is measured off the mesh rather than assumed,
so it follows the bend: the knee at 15° pushes the root from 2.50 mm to 3.95 mm.

**The report shows the plan in 3D, from fixed viewpoints.** Four server-rendered
views — anterior, left, superior and oblique — of the segmented vasculature
(translucent grey), the sac (blue) and whatever devices are placed (gold clip,
violet coils, light-blue stent), so the clip is visible sitting on the neck.

They replace a single browser screenshot taken from wherever the camera happened
to be: two reports of the same case are now comparable against each other and
against a follow-up, and a report generated from a resumed session or a script
has pictures at all. The camera frames the sac **and** the devices together — the
first version framed the sac alone and cropped the clip, which is several times
larger than the aneurysm it closes. Rendering is best effort: a viewpoint that
fails is dropped and the report still goes out.

They are rendered at twice the requested size and averaged down. The offscreen
window runs with MSAA off — some drivers fail outright with it on — so without
that every edge was a hard staircase, which a PDF viewer smears into a blur.

A report generated BEFORE a device is placed shows four pictures of bare anatomy
and reads as a plan with no device in it. It now says so under the images, with
the remedy: place the device and generate the report again.

They are diagrams of the segmentation, not radiological images, and the caption
under them says so.

---

## Candidatos descartados y puesto

Tras el consenso de los tres canales, `backend/services/candidate_vetoes.py`
mira cada sitio y, si una causa geométrica conocida lo explica, lo aparta con
un motivo en vez de borrarlo. Se prueban en este orden y gana el primero que
aplique:

| Motivo | Etiqueta en pantalla | Cuándo se veta |
|---|---|---|
| `borde` | «Recorte de la malla» | El parche toca una cara de la caja de la malla (a menos de 1 mm) y lleva más de 3 mm de aristas abiertas del árbol: es la tapa de un vaso cortado por el borde del volumen. |
| `isla` | «Resto de segmentación» | El sitio está en un trozo suelto que no es el mayor y tiene menos del 2 % de los vértices. |
| `bifurcacion` | «Unión de ramas» | La malla sale por 3 o más sitios de una esfera de 1,5 radios (mínimo 3 mm) y no hay cuello: la sección mín./máx. no baja de 0,85. En un localizador decide solo el número de salidas. |
| `forma` | «No es sacular» | Región de curvatura cuya sección apenas cambia (mín./máx. ≥ 0,85) a lo largo de al menos 1 mm: pared de tubo, no un saco. |

`POST /api/detect/{sid}` devuelve los aceptados en `candidates` y los vetados
en `rejected`, cada uno con `veto: {reason, label, detail}`. Ningún veto toca
la lesión de Case 3: es una región de curvatura con una sola salida y cuello
0,12, en el tronco basilar, lejos de la caja de la malla.

El panel de detección enseña:

- **«Puesto #n»** en cada aceptado, en lugar de un porcentaje: el orden es una
  lista para recorrer, no una probabilidad. La nota «azul = dónde, no el saco»
  sigue en los candidatos que son un localizador (una bola alrededor del punto
  que marcaron calibre o cociente, no una región de curvatura).
- **«Descartados (n)»**, plegado debajo de la lista, con la etiqueta del motivo
  en cada uno. Se pueden elegir: el elegido se pinta en el 3D, la cabecera lo
  nombra y el panel avisa «Descartado por «<motivo>»: compruébalo en el 3D
  antes de medir.». «Analizar morfometría» funciona sobre él igual que sobre un
  aceptado, también cuando todos los sitios se descartaron: el paso de
  Morfometría sigue abierto y el panel lo dice en vez de explicar un vacío. Sin
  ningún sitio no hay desplegable: el panel explica el vacío.

**La morfometría se invalida si el elegido cambió.** Al re-detectar, el
servidor busca el sitio medido por su posición, no por su id: los ids son
puestos en la lista y un veto nuevo delante del medido los renumera. Si algún
sitio nuevo (aceptado o descartado) cae a menos de 2 mm (`REDETECT_MOVE_MM`)
del centro medido, la elección pasa a ese id y la medida se conserva. Si
ninguno cae ahí o no se sabe dónde estaba, borra la morfometría y responde
`morphometry_invalidated: true`; el panel avisa «La morfometría se ha limpiado:
el candidato elegido cambió al re-detectar.» y el cliente olvida también las
cifras, el tratamiento y las marcas del cuello. Al reanudar, ese aviso sale como
mensaje, no se pide otra morfometría y la sesión abre en Detección para elegir.
Re-detectar sobre la misma malla es determinista y conserva la medida.
Re-segmentar ya limpia la detección y la morfometría por su cuenta, así que
tras re-segmentar el aviso no aparece: no queda medida que limpiar.

---

## Banco de detección

`backend/eval/detection_bench.py` mide la detección con métricas fijas sobre
Case 3 (el único estudio anotado: lesión en el tronco basilar,
`[62.1, 63.7, 62.9]` mm) y seis vasos sintéticos (`backend/eval/synthetic.py`).
Existe para que ningún ajuste del detector se mida solo contra Case 3. Un
candidato cuenta como la lesión si su centro queda a menos de 8 mm.

```bash
cd backend
.venv\Scripts\python -m eval.detection_bench --no-vetoes --json eval/results/baseline.json
.venv\Scripts\python -m eval.detection_bench --only case3_native   # un solo caso
```

La sesión de Case 3 se localiza por contenido, no por id: `state.txt` con
`dicom.modality=XA` y `seg.downsample_factor=1` (nativa) o `=2` (media), y un
`meshes/vessel_tree.vtp` de más de 1 MB. Si no hay ninguna, la fila no se
mide y su test `slow` se salta. Hoy solo existe la nativa.

**Sin vetos y con vetos** (2026-10-02, `backend/eval/results/baseline.json` y
`with_vetoes.json`, regenerados con los generadores sintéticos actuales):

| Caso | Puesto (sin vetos) | FP (sin vetos) | Puesto (con vetos) | FP (con vetos) | Descartados (motivos) |
|---|---|---|---|---|---|
| tubo_con_saco | 1 | 2 | 1 | 1 | 1 (forma) |
| saco_en_borde | 1 | 2 | 1 | 0 | 2 (borde, forma) |
| bifurcacion_con_saco_apical | 1 | 1 | 1 | 0 | 1 (forma) |
| bifurcacion_sin_saco | sin lesión | 2 | sin lesión | 0 | 2 (bifurcacion, forma) |
| tubo_curvo_sin_saco | sin lesión | 0 | sin lesión | 0 | 0 (—) |
| tubo_mas_isla | sin lesión | 5 | sin lesión | 4 | 1 (isla) |
| case3_native | 1 | 4 | 1 | 4 | 1 (bifurcacion) |

Umbrales que fija `backend/test_detection_bench.py`: ningún veto descarta la
lesión; los sintéticos con saco la sacan 1.ª; `bifurcacion_sin_saco` y
`tubo_curvo_sin_saco` dejan como mucho un falso positivo; Case 3 nativa en
puesto ≤ 2 y media ≤ 3. Un test compara ambos JSON: con vetos ningún puesto
empeora, ningún falso positivo sube y nada verdadero se descarta. Los vetos
cumplieron todo a la primera, así que no se ha tocado ninguna constante de
`services/candidate_vetoes.py`.

La fila `tubo_mas_isla` mide el veto de isla, no el ruido de calibre del tubo:
exige que la isla salga descartada con motivo `isla` y como mucho los falsos
positivos de sin vetos. Los picos de calibre en la pared de un tubo desnudo
quedan para fuera de D4: un valor mínimo de pico en `_peaks`.

---

## Running Tests

```bash
cd backend
.venv\Scripts\python -m pytest -q --ignore=eval           # about 2 900 tests
.venv\Scripts\python -m pytest test_session_abc.py -v    # one suite
```

Expected: **0 failed** (about 2 900 tests in 20–25 min on Windows; VTK and SimpleITK do real work). The tests against real studies run only where `Archivos DICOM/` exists (it is gitignored); point `PROSPECTIVE_ARCHIVOS_DICOM` at it from another copy, e.g. a worktree finds the main copy's by itself.

Frontend checks:

```bash
cd frontend
npx vitest run          # about 3 400 unit tests (vitest + Testing Library, jsdom), 7–10 min
npm run lint            # ESLint: React hooks rules, no warnings allowed (also in CI)
npx tsc -b --noEmit     # type check
npm run build           # production build
```

Test isolation notes:

- Suites that touch the database point `PROSPECTIVE_DB_URL` at a temp SQLite file.
- Suites that touch the study archive **must** set `STUDY_FILES_ROOT` to a temp
  directory. The archive root is resolved per call precisely so this works; a
  frozen module constant once let the suite overwrite a real patient's DICOM.
  `test_study_gallery.py` asserts the isolation holds for the live app too.

### Estudio de prueba

`frontend/Estudios/Case 3/Unknown Study/XA/XA000000.dcm` (no versionado): 3DRA
XA 384³ a 0,32 mm, con etiquetas de orientación por fotograma
(`PlaneOrientationSequence`, IOP `[1,0,0,0,0,1]`): el plano «axial» de índices es
anatómicamente coronal. Al cargarlo, el visor lee esa orientación y rotula los
paneles en consecuencia; «Fijar orientación» solo aparece en estudios sin
etiquetas, donde la orientación se marca como asumida hasta que se fija.

---

## Development Scripts

```bash
make install:backend     # create .venv + pip install
make install:frontend    # npm install
make dev:backend         # uvicorn --reload on :8000
make dev:frontend        # vite on :5173
make openapi:export      # export frontend/openapi.json + regenerate schema.gen.ts (no server needed)
```

**Database migrations.** The schema is versioned with Alembic
(`backend/migrations`, applied by `init_db()` at startup; no `alembic.ini`). A
new table needs nothing; a change to an existing one is a revision:
`python -m services.database revision "message"`. See
`backend/migrations/README.md`.

**API ↔ UI contract.** `frontend/openapi.json` is the API schema as exported
without a running server, and `src/api/schema.gen.ts` the types generated from
it. `src/api/contract.check.ts` makes `tsc` fail when what the server sends no
longer fits the hand-written `types.ts`. After changing a response model:

```bash
cd backend && .venv/Scripts/python scripts/export_openapi.py ../frontend/openapi.json
cd ../frontend && npm run gen:api
```

A backend test fails if the saved schema is stale, and CI fails if the
generated types are.

**Feeding the detector with a public dataset.** `backend/scripts/ingest_zenodo.py`
pushes the Zenodo 15697196 head-CTA dataset (CC-BY: `Studies/<id>/*.dcm` plus
`Annotations/an_<id>[_n].stl` for the aneurysm cases) through the API exactly as
a user would: upload → attach to a new patient `ZENODO <id>` (hospital id
`ZENODO-15697196-<id>`) → auto thresholds → tubular segmentation in the
background → detection → ground truth (`marked` at the centroid of the largest
STL, converted from patient to mesh coordinates, or `no_lesion` for controls) →
save the session at the detection step. One JSON record per study lands in
`backend/data/ingest_zenodo.json` (gitignored) and the run resumes where it
stopped; an existing hospital id is skipped, not duplicated. Measured on a
621-slice CTA: upload 12 s, segmentation 55 s (downsampled ×3 by the memory
budget), detection 25 s.

```bash
cd backend && .venv/Scripts/python scripts/ingest_zenodo.py            # all studies, local server
.venv/Scripts/python scripts/ingest_zenodo.py --studies 002,008 --redo  # just these, again
```

Without `--user`/`--token` it signs an admin token with the server's own secret,
so it only works on the machine that runs the backend.

**Measuring the detector against those lesions.** `backend/scripts/bench_detector.py`
reads the ingest report, loads each saved mesh and runs the same path as
`POST /detect` with the detector's optional per-region trace switched on
(`AneurysmDetector.trace_regions`, which does not change the result). Per lesion
it reports the rank in the consensus list, the rank in each channel and, when
the lesion is missing, the gate that rejected the nearest curvature region
(`size`, `mean_curv`, `pgf`, `compactness`, `sphericity`, `merged`, `cap`) or
`sin_region` when no high-curvature region came within the lesion's diameter.
`--set key=value` overrides a detector parameter for the run, `--roi-mm R` crops
an oracle sphere around each lesion to measure the ceiling of a region-of-interest
approach, and `--top` lengthens the list. Output goes to
`backend/data/bench_detector.json` (gitignored).

```bash
cd backend && .venv/Scripts/python scripts/bench_detector.py                     # the 46 lesions, current preset
.venv/Scripts/python scripts/bench_detector.py --set min_positive_gauss_frac=0.3  # try a gate
.venv/Scripts/python scripts/bench_detector.py --roi-mm 40                        # ROI ceiling
```

**Evaluating the whole dataset without the server.** `backend/scripts/eval_zenodo.py`
covers all 172 studies (82 with aneurysm, 122 STL; 90 controls) where the
ingest cannot: a study ingested through the API leaves 1.8 GB on disk (live
session, saved snapshot with `_volume.npy`, DICOM archive) and the full set
does not fit. The evaluator walks the same path as `_run_segmentation_sync`
(tubular method, auto thresholds, the same downsampling rule: a volume over
90 M voxels is subsampled so its longest axis fits in 256, which for a
1 171-slice CTA means a factor of 5 on every axis) and `_detect_hits`, with
the same functions and defaults, but keeps only the mesh and a reduced int16
volume per study under `backend/data/zenodo_eval/` (gitignored). Meshes the
server already produced during the ingest are reused as they are. Per study it
records the segmentation (factor, vertices, pieces, volume of the largest
piece, which is what switches the calibre channels off), per lesion the rank
in the official list and in a list of 40, the channel, the rejecting gate and
the fraction of the STL surface the mesh recovers, and per candidate the mean
and maximum HU around it (bone / vessel / other) and the distance to the
nearest lesion. `Metadata.csv` (size class, type, artery, neck, thrombus,
calcification, slice thickness) is joined to every lesion. A second pass with
`--set key=value --meshes-from data/zenodo_eval --out data/zenodo_eval_v1`
reuses the meshes and volumes, so trying a detector setting costs detection
only (about a minute per study).

```bash
cd backend && .venv/Scripts/python -u scripts/eval_zenodo.py --shard 0/2   # half the studies (run two)
.venv/Scripts/python scripts/eval_zenodo.py --summary                      # tables from what is done
.venv/Scripts/python scripts/eval_zenodo.py --set min_mean_curv_radius=0.7 --meshes-from data/zenodo_eval --out data/zenodo_eval_v1
```

**One recipe for the API, the bench and the regression.** The tubular path of
`POST /segment` lives in `routers.segment.segment_tubular(dcm, …)`; `eval_zenodo.py`
and `scripts/regresion_xa.py` call the same function, so a change in the recipe is
measured exactly as the user will get it. Two things in that recipe are routed by
modality or by volume size, after the Zenodo evaluation showed that the pipeline had
been calibrated on one 3DRA (Case 3) and measured on 172 CTAs:

- Bone out, on CT only. `MaskParams.bone_hu` (700 HU via `CT_BONE_HU`, 0 on XA)
  removes from the mask the components above that value of at least 500 mm³ (the
  skull, never a calcified sac wall), dilated 1.5 mm to take their partial-volume
  shell with them. The HU ceiling (`tubular_ceiling`: none on XA/3DRA, where a
  ceiling hollowed Case 3's vessels; `CT_TUBULAR_CEILING_HU` = 700 on CT) stays, and
  `GET /segment/suggested-band` returns it as `tubular_upper` so the panel says which
  band the preview and the mesh use. Why both and in that order, measured on Zenodo 027
  with `scripts/exp_hueso_ct.py`: the post-fill ceiling alone leaves 200 cm³ of mask
  (cortical bone is wrapped in its own 150–700 HU shell and is kept as if it were a
  vessel core), 4 of 5 candidates on bone and the lesion out; the bone mask leaves
  20.7 cm³, a 16 cm³ tree with calibre and ratio back on, no candidate on bone and the
  lesion 2nd. A 1.0 mm margin brings the bone back (4 of 5), the ceiling on top changes
  nothing. Known cost: a calcified sac wall that touches the skull goes with it (096,
  a 21 mm thrombosed sac whose only bright part is that wall: recall 1.0 → 0). Eroding
  the bone mask 1 mm before dilating keeps that wall but also keeps every thin bone as
  "no core" (027 native: mask 25 → 101 cm³, 3 of 5 on bone), so `MaskParams.bone_erode_mm`
  exists but ships at 0.
- `services/band_refine.py`: when the volume is above `_TUBULAR_MAX_VOXELS` and is
  segmented reduced (factor 2–6 on 157 of 172 Zenodo studies), the reduced mask only
  locates the tree; `refine_in_band` re-segments a 5 mm band around it at native
  resolution, tile by tile (128³ + 12 halo, ~140 MB peak per tile whatever the volume
  size), seeding each tile with the coarse tube (`build_vascular_mask(seed_mask=)`).
  The mesh comes from that native mask, in whole-volume coordinates. At factor 1
  (every 3DRA so far) nothing changes. `eval_zenodo.py --no-band` turns it off.
  The coarse pass uses its own bone rule (`CT_BONE_HU_COARSE` = 1200 HU, no margin, and
  no HU ceiling, because once the bone core is gone the hole's edge counts as "outside"
  and the 700 HU ceiling took the mixed vessel voxels touching it):
  at 1.4–2.3 mm per voxel the carotid in the petrous canal mixes with bone and exceeds
  700 HU, so the native rule cut it and left the anterior circulation without seeds
  (Zenodo 016: both MCA lesions out of the coarse mask and therefore out of the band;
  with 1200 HU they are back and the skull still goes, 136 cm³ instead of 582).
- `consensus(..., tree_poly=)`: whether the mesh is a vascular tree (which switches
  the calibre and ratio channels on) is decided on the full mesh, not on the 40 000
  vertex copy, which fragments on a whole head (Zenodo 026 turned the channels on
  over skull).

The XA safety net is `scripts/regresion_xa.py` (Case 3 and IM_0055 through that
recipe, baseline in `backend/data/regresion_xa/base.json`: lesion 1st in both) and
`test_regresion_xa.py` (slow; lesion among the 5 and in the top 3). Run
`regresion_xa.py --label <name> --compare base` after touching the recipe; it exits 1
if a lesion drops rank. `--set key=value` overrides a detector parameter for that run,
to measure a detector variant against the baseline without touching the code.

**The detector on the clean mesh (step 3).** On that bone-free tree the CT preset
(`routers.detect._detector_for_modality`) changes two things, both measured on the same
16 studies with `scripts/exp_p3_detector.py` (`dump` decimates each mesh once and dumps
every curvature region with its metrics; `eval` replays gates, order and consensus as
pure rules in seconds, and its `v1` variant reproduces the bench's ranks):

- `min_mean_curv_radius=0.7`, the absolute mean-curvature gate XA already used. The
  percentile-75 gate moved with the mesh: once the skull was out it rose and rejected 8
  of 13 lesions with H·r between 0.81 and 1.22.
- `order_by="area"`: the curvature channel ranks its regions by surface area (largest
  convex patch first) instead of the composite score, whose size term peaks at a 4 mm
  radius and buried 5 mm sacs with perfect regions (106: H·r 1.0, compactness 0.6,
  sphericity 0.98, 14th). On a vascular tree the other convex patches are bifurcation
  bumps and bends, small. Lesions in the top 5 went 2 → 4, top 10 6 → 8, in the list of
  40 9 → 10, bone in controls unchanged (8/30). Rejected after measuring: compactness
  0.10/0.15 (worse order), Gauss percentile 75 (large sacs appear whole but the 5 mm
  ones merge with the neighbouring vessel and fail the Gauss+ gate), dropping
  calibre-only sites (the only channel that sees sacs ≥ 10 mm), ratio ring scaled by
  radius (neutral). Known limit: the Gauss percentile gate is blind to large sacs (p85 on
  027 is K ≥ 0.58 mm⁻², a radius ≤ 1.3 mm; a 12–21 mm sac is flat for it), which calibre
  and ratio place 2nd–5th behind the carotid. XA keeps `order_by="score"`: with "area"
  the lesion stays 1st in Case 3 and IM_0055 but the other four places move.

**The full pass (172 studies, 2026-10-18;
internal report, kept outside this repository).** Steps 1–3 on the whole dataset
(`backend/data/run_full_p3.ps1` → `zenodo_eval_full_p3`): lesions in the top 5 went from
4 to 23 of 122 (first place 0 → 4), in the list of 40 from 17 to 43, studies with a lesion
in the top 5 from 3 to 22 of 82, candidates on bone from 560 to 206 of 860 (no control
with all five on bone any more), lesions missing from the mesh from 31 to 16. Two
populations remain: the 40 studies whose mesh passes the tree test (49 lesions, 18 in the
top 5) and the 132 that do not (126 of them head-and-neck CTA, 73 lesions, 5 in the top
5), where only curvature runs. Large sacs now appear, always through calibre or ratio;
blister and miliary lesions still do not (1 of 39 and 0 of 30 in the top 5). The next
measurement, `scripts/exp_tree_gate.py` on the saved meshes, turns calibre and ratio on
in those 132 studies to tell whether the tree cap or the whole-neck mesh is the cause.

**Tree gate experiment (2026-10-19; §4.1 of the same report).** The 132 studies whose
largest piece fails the tree test (≤ 100 cm³, ≤ 3 mm) were re-detected on the saved meshes
with calibre and ratio switched on (`backend/scripts/exp_tree_gate.py` →
`zenodo_eval_full_p3_tree`, 7.6 h): lesions in the top 5 went from 5 to 13 of 73, in the
list from 15 to 24, bone candidates in controls from 112 to 79 of 415, detection ~35 %
slower on controls. The gains are large and fusiform sacs the curvature never saw (025,
088, 095, 099, 116, 154 enter 2nd–3rd); the losses are small curvature-only lesions that now
share the five places (089 leaves the top 5). Applied: `_geometric_channels_apply` in
`services/aneurysm_consensus.py` no longer switches the geometric channels off by volume or
thickness of the largest piece, only by vertex count (40 000 on the decimated copy) and a
largest piece under 20 mm; the tree test still governs "keep main tree" in the mesh editor.
With the 40 tree studies unchanged the whole pass sums to 31 of 122 in the top 5, 52 in the
list and 163 bone candidates of 860. XA regression unchanged.

**Intracranial crop (2026-10-20; §4.4 of the same report).** Measured on the saved results,
all 122 lesions sit 9–121 mm below the top of the mesh while the control candidates sit
284 mm below it (neck and arch). `backend/services/head_crop.py` now keeps the top 140 mm
of the mesh (measured from the 99.5th percentile of z) before detection, in the API and in
the bench alike; a mesh shorter than that (3DRA, head-only) is returned untouched. The
measured pass of the 172 (`zenodo_eval_full_p3_crop`, detection 44 s median instead of
132) gives **44 of 122 lesions in the top 5** (from 31), 53 in the top 10, 70 in the list,
36 of 82 aneurysm studies with the lesion in the top 5; 17 lesions gain, 4 lose (the
curvature copy is decimated from a smaller mesh, so its percentiles move). Controls still
get 5 candidates each, now filled with head bone (126 of 450): the crop improves rank, not
the "nothing here" verdict.

**HU floor (2026-10-20; §4.5 of the same report).** Of the 860 candidates of that pass, no
hit has a mean HU under −74 or a max HU under 251 in a 2 mm ball of the segmentation
volume, while 50 false candidates sit under −100 mean (sinus air, orbital fat) and 15 more
under 200 max (soft tissue without contrast). `backend/services/hu_floor.py` drops those
from the consensus list before the top 5 are taken (`_detect_hits` asks for twice as many
sites and refills), using the session's cached volume in the API and the segmentation
volume in the bench; CT only. Measured on the full pass over the saved meshes and volumes
(`backend/data/zenodo_eval_full_p3_hu`, 172/172): 44 → 45 lesions in the top 5, 6 → 8 in
first place, 70 → 71 in the list of 40, 36 → 37 of 82 studies, and no lesion moves down;
the floor checked 7 647 sites and dropped 1 148 (median −212 HU). Controls still get 5
candidates, so this is a cleaner list, not a per-study verdict. XA regression unchanged.

**Head band before segmenting (2026-10-20; §4.8 of the same report).** 145 of the 172
studies are head-and-neck CTAs 350 mm tall, 157 exceed the 90 M voxel cap and are
segmented downsampled by 2–6 (the factor is the tallest axis / 256), and 16 lesions never
reach the mesh. All 122 lesions lie 54–120 mm below the skull top. `backend/services/head_band.py`
keeps the 150 mm below the first slice (from the top) with ≥ 2 cm² of bone (> 200 HU), CT
only; `segment_tubular` segments that band and translates the mesh back to the full
volume frame, so the viewer, morphometry and HU floor see what they always did
(`info["head_band"]` records it). Measured on the saved records: 48 % of the voxels, the
factor distribution goes from {1: 15, 2: 28, 3: 29, 4: 16, 5: 68, 6: 16} to {1: 54, 2: 97,
3: 21}, and 13 of the 16 missing lesions are in studies that gain resolution.

**Measured (2026-10-22, `backend/data/zenodo_eval_full_p4_band`, 172/172):** the factor
distribution is {1: 54, 2: 103, 3: 15}, segmentation drops from 661 to 320 s per study,
and lesions out of the mesh go from 16 to 8 (11 recovered; 024, 093_1 and 093_2 newly
lost, 5 unchanged). Against the HU-floor pass: 45 → **52** lesions in the top 5, 53 → 61 in
the top 10, 71 → 75 in the list, 8 → **12** in first place, 37 → **45** of 82 studies; 30
lesions move up, 22 down. Thrombus explains the mesh (a thick thrombus hides the annotated
wall; the coarse passes only "recovered" it through blur) but not the rank: the 12
thrombosed lesions in the top 5 are the same in both passes. The lesions that drop
(004, 019, 028, 030, 035, 083, 087, 098, 013) keep their surface recall; their curvature
region shrinks because the head mesh now has 133 k–650 k vertices against the 80 k cap of
the curvature copy (`_CURVATURE_MAX_VERTS`), which was then measured on the saved
meshes (next paragraph). Controls still get 5 candidates (88 of 450 on bone, from 131). Study 093 loses two
11–15 mm sacs at the tubularity gate (9–11 % of their points pass V ≥ p40, none reach
the tube, so the 3 mm reclaim never starts; `scratchpad diag_mask.py`); the coarse pass
only had them because its 373 cm³ mask wrapped the skull base. A sac-reclaim rule for core
components attached to the tube by the neck is step 2 of the plan.

**Measured (2026-10-22/23, `zenodo_eval_curv_160000` and `_240000`, 172/172 each, same meshes):** raising `_CURVATURE_MAX_VERTS` to 160 k / 240 k (and `_CHAIN_DECIMATION_FROM` with it) gives **44 / 46** lesions in the top 5 against 52, 67 / 69 in the list, 9 / 12 in first place, 40 / 41 studies; 16 up / 28 down and 21 up / 30 down; detection 44 → 104 / 146 s per study. Segmentation and controls are identical by construction. The gains are the big thrombosed sacs (004, 020, 086, 116_1) and they come through the calibre/ratio channels, because the calibre copy stops being chained from the curvature copy for meshes under 2 × cap; the losses (< 10 mm: 5 → 1 / 4 under 5 mm, 12 → 9 / 8 at 5–10 mm) come from both channels, and a lesion's curvature region does not grow with the cap (018: 79 → 8 → 23 points; 089: 16 → 123 merged → 72). The cap stays at 80 k; next experiment on the saved meshes is the calibre copy from the full mesh with the curvature cap untouched (report §4.9).

**Measured (2026-10-23, `zenodo_eval_calibre_full`, 172/172, same meshes):** the calibre copy taken from the full mesh with the curvature cap at 80 k (`_CHAIN_DECIMATION_FROM` out of reach) gives **51** lesions in the top 5 against 52, the same list (75) and top 10 (61), 12 in first place, 46 studies against 45; 9 up / 17 down, 3 enter / 4 leave; detection 49 → 65 s per study. It confirms §4.9: the big thrombosed sacs enter through the calibre channel (004 out → 4th, 086 7 → 5, 116_1 out → 8, 161 5 → 4; thrombosed 12 → 14, ≥ 25 mm 10 → 12), but the new calibre regions also move lesions that were fine (116_2 and 144 leave the list, 018/109/185 drop out of the top 5; < 5 mm 5 → 3). A redistribution, not an improvement: not adopted on its own; kept as a candidate for the gate bench (merge the candidates of both calibre copies). Report §4.10 (a).

**Sac rule in the vascular mask (2026-10-23, phase 7 of `build_vascular_mask`):** blobs of M0 left outside the mask are opened 1.5 mm per axis, cores with an equivalent diameter ≥ 5 mm are rebuilt inside the rest and glued when they lie within 5 mm of the mask and less than half of their voxels score as plate (`MaskParams.sac_*`, 0 switches it off; stats `sac_blobs`, `sac_vox`; phase «sacos»). Measured at native resolution on the saved masks: 026 (50 mm giant, 3.1 mm from the mask) 0 → 49 % of its points, 024 (20 mm, thrombosed) 4 → 35 %, 093 and 121 unchanged (partial shells; 121 already has 46 % at native, its loss is the bench's factor 2), controls 001/003/045 admit no blob. With the head band (factor > 1) the coarse pass decides the blobs on the whole volume and the native tiles only look at cores touching their seeds (`_sac_blobs(..., within=seed_mask)`): running the full phase per tile cost 286 → 802 s on Zenodo 010 (41 tiles) for an identical mask. The opening is a 1.5 mm half-side box, which takes about 2.6 mm of radius off a sphere, so the rule sees sacs from about 11 mm up. Tests in `backend/test_sacos_mascara.py`. **Measured on the full 172 (2026-10-24, `zenodo_eval_full_p5_sacos`, segmentation from DICOM, 20.9 h):** lesions outside the mesh **8 → 5** (026 giant 0.02 → 0.91, 121 thrombosed 0.01 → 1.00, 024 thrombosed 0.33 → 0.74; no lesion loses coverage; 093 unchanged, partial shells), top 5 **52 → 52**, top 10 61 → 64, list 75 → 78, first place 12 → 13, studies 45 → 46 of 82; controls 90/90 with 5 candidates; bone candidates 167 → 159 of 860. Enter the top 5: 026 (out → 1st), 121 (out → 2nd), 019 (37 → 4); leave: 027 (5 → 10), 033_2 (2 → 8), 088_2 (1 → 4), 109_2 (5 → 8), where the mask grows 0.6–3 cm³ and new 8–10 mm calibre regions win. The mask is identical in 79 studies, grows a median 0.12 cm³, > 5 cm³ in 6. Cost +6 % segmentation (320 → 339 s), +8 s detection. **Adopted**: first measure since the band that moves segmentation, no aggregate figure drops. Report §4.10 (b).

**Absolute Gauss floor in the CT preset (2026-10-25, `min_gauss_curvature=0.028`):** the detector grew its curvature regions from the 85th percentile of Gaussian curvature of each mesh, a relative threshold that on a whole-head CT full of thin vessels left a 10–40 point, 7 mm² patch on 10–30 mm sacs instead of the sac. The gate bench (`backend/scripts/gate_bench.py`: one dump of every region of the 172 saved meshes at two Gauss scales with all gates open, then any gate/order/merge/cap/consensus variant evaluated in about a minute; the `actual` variant reproduces the 122 ranks of the sac pass) measured 20 variants: none of the step-3 gates moves more than one lesion, whereas an absolute floor K ≥ 0.028 mm⁻² (the Gaussian curvature of a 6 mm sphere) gives 61 in the top 5. **Confirmed with a real detection pass on the same meshes (`zenodo_eval_k6`, 172/172, 3.2 h, 121 of 122 ranks equal to the bench):** top 5 **52 → 61**, top 10 64 → 68, first place 13 → 28, list 78 → 81, studies 46 → 54 of 82; controls 90/90 with 5 candidates; bone candidates 159 → 156 of 860 (controls 86 → 94 of 450, lesion studies 73 → 62 of 410); detection 57 → 52 s per study. With the floor the region on a large sac is the whole sac (100–500 points, 50–200 mm², 0.3 mm from the lesion) and the three channels agree on it: 004 (28 mm, thrombosed) enters 5th, 020 (25 mm, thrombosed) 3rd, 086_1 (30 mm, thrombosed) 7 → 1, 027 10 → 1, and 14 lesions already in the top 5 move to first place. Sixteen 3–7 mm lesions drop (four leave the top 5: 163, 126_1, 017_2, 099_3), because their small region now merges with the neighbouring vessel region within 10 mm or stops being compact; ten k6 combinations (merge 5/7 mm, cap 60, H·r 0.6, compactness 0.15, 4 points, radius ring, p85 as a second channel, score order) recover some of them only at the cost of first place and studies, so the floor goes in alone. The XA preset keeps the percentile. Sweep on the same bench, 172 studies: 7 mm sphere (K ≥ 0.020) 58 in the top 5, 66 in the top 10, 32 first, 80 listed, 50 studies; 5 mm (K ≥ 0.040) 58 / 66 / 22 / 82 / 50; both drop the big thrombosed 004 and 019 that 6 mm keeps, so **0.028 stays** and is now the CT preset in `routers/detect.py::_detector_for_modality` (test in `test_paso3_detector.py`). Report §4.12. Size-proportional duplicate merge measured on the same bench (2026-10-25 evening, `gate_bench.py` field `merge`): of the 16 small lesions that drop with the floor only 4 drop through the fixed 10 mm merge (3 pass but rank late, 4 have 4–5-point regions, 2 fail compactness because sac and vessel form one region at the threshold, 3 fail mean curvature). Merging when the two regions' bounding-box half-extents overlap (floor 3 mm) keeps 61 in the top 5, moves 2 lesions to first place (28 → 30), adds 2 at the end of the list (81 → 83) and loses nothing (controls 90/90 with 5); summing fitted radii loses 185, the largest-extent rule loses 019 (21 mm, thrombosed). Measured, **not adopted**: it does not move the main figure and would need the step-7 dedup in `aneurysm_detector.py` changed plus a 3 h confirmation pass; to be bundled with the next measure if taken. Output `backend/data/exp_gates_eval_merge.out`. **Curvature-mesh resolution re-measured with the absolute floor (2026-10-26, bench only, report §4.13):** `gate_bench.py dump --curv-cap 160000 --reuse data/exp_gates --only-ia` dumps the 82 lesion studies with the curvature mesh at 160 000 vertices reusing geometry, tree and calibre (2 min/study). 160 000 alone loses (61 → 57: big thrombosed 004/019/086_1 lose region or rank); the two resolutions as separate channels gain top 5 (63) but split one site's evidence between two candidates (first place 28 → 23); the union of both resolutions in one curvature channel (same gates, area order, dedup by bounding-box half-extents) gives 62 / 70 / first 34 / list 81 / studies 54 but drops 019 (21 mm, thrombosed) from 3rd to 8th and three small lesions from the list, raises bone among lesion-study candidates (62 → 67 of 410) and would double detection time. **Not adopted** (a +1 trade-off, not a lever); it confirms that small lesions want 160 000 and big thrombosed ones 80 000, i.e. a piece-size-dependent cap (§4.9). That cap was then simulated from the two dumps' per-lesion rows (choose 80 000 or 160 000 per study by cropped-mesh vertex count, 100 000–800 000, both directions): no threshold beats 61, and even the per-study oracle tops at 64 — the resolution that helps depends on the lesion, not on the piece, so the rule is discarded without a dump. **HU ceiling on candidates (report §4.14):** HU mean/max of all 6 450 long-list candidates of k6 measured in 2 and 4 mm balls; dropping everything labelled bone (max ≥ 700 HU) leaves the top 5 bone-free but raises no lesion into the top 5 (the lesions that are missing have no candidate at all, 41 of 61) and drops 020 (thrombosed, calcified wall, 3rd), 033_2 and 163; the only free ceiling (max ≥ 1 200) removes 9 + 9 bone candidates, cosmetic. **Not adopted.** Lever remains the threshold that forms the regions, not the list. **Second, finer Gauss floor on the same mesh (report §4.15):** regions at K ≥ 0.045 (4.7 mm sphere) and K ≥ 0.06 (4.1 mm) dumped for the 172 and merged with the 6 mm regions in one curvature channel (`Variant.gauss_union`); 6 mm ∪ 4.1 mm + bounding-box merge is the first bench variant that loses no lesion: top 5 and studies unchanged (61 / 54), first place 28 → 30, list 81 → 89, bone in controls 94 → 89; the fine cores of the sac-plus-vessel regions enter the list from rank 13 on, not the top 5, because order is by area. 4.7 mm raises them further but drops 004 from the top 5. Costs seconds (a second threshold on the same mesh). **Measured, not adopted as a lever**; a free, non-losing candidate to bundle with the bounding-box merge if the curvature channel is ever changed. **Curvature-channel order area × pgf (2026-10-26, report §4.16):** lesion regions differ from the vessel regions ranked above them mainly in positive-Gauss fraction (median 0.70 vs 0.62) and sphericity (0.77 vs 0.65); of twelve order keys, area × pgf is the first that gains without losing on the bench: top 5 61 → 63, first 28 → 30, studies 54 → 56, no lesion drops, controls unchanged; with the bounding-box merge and the 4.1 mm union on top, 63 / first 31 / list 88. `order_by="area_pgf"` added to `AneurysmDetector._order_key` and **confirmed with a real detection pass on the 172 (`zenodo_eval_apgf`, 2026-10-26 evening, order change only): 63 / 69 / first 30 / list 82 / studies 56, no lesion drops, controls 90/90 with 5 and bone unchanged, 121 of 122 ranks equal to the bench prediction.** It is now the CT preset (`routers/detect.py::_detector_for_modality`, test in `test_paso3_detector.py`, 83 green; XA keeps `score`, regression green). Official figure: **63 of 122 in the top 5, 30 first, 56 of 82 studies, 5 outside the mesh.** Report §4.16; executive report of 2026-10-26 (internal, outside this repository).

**Bounding-box merge and second Gauss floor in the CT preset (2026-10-26/27, report §4.17):** adopted together on the user's decision after the bench showed neither loses a lesion (§4.12, §4.15). Duplicate candidates now merge when they lie closer than the mean of their two bounding boxes' largest side (`merge_by="extent"`, floor `merge_min_mm=3.0`; XA keeps the fixed 10 mm), and a second absolute floor `gauss_floor_2=0.06` (4.1 mm sphere) grows its regions behind the 6 mm ones in the same pool, through the same gates, order (`area_pgf`) and dedup (`AneurysmCandidate.extent_mm`; `n_regions_total` counts both floors; ignored with the percentile). Tests `TestFusionPorCajasYSegundaEscala` in `test_paso3_detector.py` (86 green, 1 skipped). **Confirmed with a real detection pass on the 172 (`zenodo_eval_fusion`, 2026-10-27, same meshes, 5.5 h):** top 5 **63 → 63**, top 10 69 → 69, first place 30 → 31, list **82 → 88**, studies 56 → 56; 5 outside the mesh; controls 90/90 with 5 (bone 94 → 92 of 450; lesion studies 64 → 68 of 410); 121 of 122 ranks equal to the bench. Seven lesions of 3–8 mm enter the list through the fine regions (017_2 to 10th), 012_2 and 107 move to first place; ten drop, eight by one rank inside their bracket (163 1st → 2nd) and two at the edge (111 10 → 11; 082_2 40 → out while 082_1 and 082_3 enter). Detection 65 → 97 s per study (median 55 → 94: a second threshold pass on the curvature copy and more regions through the gates). Official figure: **63 of 122 in the top 5, 31 first, 69 in the top 10, 88 listed, 56 of 82 studies, 5 outside the mesh.** XA regression: green, no differences against the 26-10 baseline (XA keeps the fixed merge and no second floor). Executive report of 2026-10-27 (internal, outside this repository). Next front is segmentation, not detection: the saved meshes are not clean trees (median 66 pieces; the scanner's head holder is the largest piece in 016 and 017), so a contact sheet of the 172 meshes and a head-mask rule come next.

**Head hull in the segmentation recipe (2026-10-27, `services/head_mask.py`, report §4.18):** the contact sheet of the 172 saved meshes (`render_meshes.py`, off-screen VTK, 3 views per study) shows the scanner's head holder (a curved cradle or two lateral plates, 2–5 mm thick, above the 150 HU threshold) inside most meshes and as the LARGEST piece in about one study in four (004, 005, 011, 015, 016, 017, 025, 039, 041…), connected to the vessel tree itself in 016 and 017; median 66 pieces per mesh, largest piece under half the vertices in 57 studies, 46 flagged «not a tree». The detector's pre-filter (pieces < 5 % of the largest) then drops real branches. Rule, no weights: head = everything that is not air (> −300 HU) → 4 mm opening (detaches a sheet from a block) → largest component → per-slice CONVEX hull (sinuses, mastoid cells and orbits are air open to the outside, which hole filling does not close; thin bony septa inside them were also polluting the largest piece, 10 % of it in 036). Computed at ~3 mm voxel in tenths of a second in `segment_tubular` right after the head band; the vascular mask is RESTRICTED to it (`build_vascular_mask(within=…)`: M0 ∧ inside, also in every native tile through `refine_in_band(inside=…)`) **after** the tubularity percentiles are taken over the whole M0; CT only, skipped if the «head» is under 400 cm³; `info["head_mask"]` records head and outside tissue in cm³, `stats["outside_vox"]` what M0 loses. Two ways of applying it do NOT work and were measured on 004: setting −1 024 HU outside in the volume, and restricting M0 before the percentiles; both leave 004 at 2.9 cm³ with 4 seeds (146 cm³ and 52 before) and the lesion outside the mesh, because the seed (p90) and growth (p40) thresholds are percentiles of tubularity inside M0 and the holder (112 of 146 cm³, low tubularity) was holding them down: the recipe was partly calibrated by the contamination. With the usual percentiles and the restriction afterwards, 004 gives 30.7 cm³, 47 seeds, a 17.6 cm³ tree as largest piece and the lesion in the mesh (4th; it was out of the list). Tests `test_head_mask.py` (5) and the 8 suites of the recipe (97 green, XA regression included). Measured on the saved meshes with the hull computed from the saved volumes (7 studies): all 12 lesion surfaces 100 % inside. Segmented from DICOM with the rule: 016 mask 112.8 → 18.3 cm³, largest piece 57.7 cm³ (not a tree) → 6.4 cm³ (tree), vertices 422 k → 150 k, lesion recall 0.99 / 0.98; 017 mask 150.2 → 31.1 cm³, pieces 32 → 15, largest 114.4 → 27.4 cm³ (tree), recall 1.00 / 0.98; ranks reshuffle (1/2 → 2/3 and 1/3 → 4/1), which only the full pass can judge. **Full segmentation pass measured (2026-10-27 14:37 → 28 13:36, `zenodo_eval_full_p6_head`, 172/172; per-study table kept with the internal reports).** Segmentation, sacs → hull: mask median 111 → 34 cm³ (80 studies in 20–40 cm³, were 16; 15 above 60, were 128; none rises), largest piece median 39 → 22 cm³ (> 60 cm³: 51 → 8), «looks like a tree» 126 → 169, vertices median 387 k → 167 k, no lesion surface recall drops by more than 5 %, 5 lesions outside the mesh (same), segmentation 339 → 211 s. The 4 masks that collapse (078, 141, 181, 188) are low-contrast controls whose old «tree» was holder plus skull-base septa (reproduced on 181: 16 of 18 seeds were in the holder); the 15 still above 60 cm³ are skull inside the head (084, 123, 180: a 129–152 cm³ block = the whole skull the bone mask does not remove), the next front. Detection on these meshes, against the fusion pass: **67 of 122 in the top 5** (were 63), 73 in the top 10, **21 first** (were 31), 94 listed, 56 of 82 studies, controls 90/90 with 5 (bone in controls 92 → 115 of 450), detection 94 → 60 s. The first-place loss is the detector, not the mesh: in 10 of the 12 lesions that lose it the new first is a curvature region on a vessel 31–86 mm away, and in 6 (14–30 mm lesions) the dome is split into 2–3 candidates; the curvature copy is decimated to 80 000 vertices and the meshes now have half the vertices, so the decimation is half as strong (the §4.9 cap experiment in reverse). Measured on the hull meshes without re-segmenting, on the 28 studies that move (`data/run_head_cap.ps1` → `zenodo_eval_head_cap_40000` / `_60000`): cap 40 000 gives the 13 first places back and detection in 37 s, but the small and thrombosed lesions the clean model had brought lose their region (3 fewer in the top 5, 4 fewer listed); 60 000 loses on both sides and ranks jump without order between caps. The cap stays at 80 000. **The hull ENTERS; new detection reference 67 / 73 / 21 / 94 / 56, 5 outside the mesh**, the first place (31 → 21) being the declared cost; XA regression unchanged.

**Two conditional gates in the curvature channel (2026-10-29, report §4.19):** with the hull adopted, 55 lesions were still outside the top 5 and the first place had dropped from 31 to 21. The gate bench (§4.12) was dumped over the hull meshes (`data/run_gates.ps1`, three Gauss scales, 172 studies) so that a rule is measured in minutes; its «real» variant reproduces 89 of the 122 ranks of the pass (the rest is the non-deterministic decimation of the two copies), so every rule is measured against the bench's own reference and then with a real pass. The morning hypothesis (the consensus agreement radius, split domes) was measured and moves nothing. What actually drops the big domes is seen region by region: the dome of a 14–25 mm sac comes out with compactness 0.10–0.19 (038: 124 points, pgf 0.81, H·r 1.00, compactness 0.18) and the fixed gate of 0.2 removes it; in the thrombosed 037 the region is the inner lumen, a CONCAVE dome (H·r −1.34, 30 % of the normals pointing inwards). Relaxing compactness unconditionally spreads (vessel regions of 100–230 mm² with pgf 0.58–0.69 overtake lesions; with pgf ≥ 0.8 alone, thick vessel stretches with H·r 2.0–2.2 still enter in 085), so the rules are conditional: **compactness ≥ 0.10 is enough when pgf ≥ 0.75 and H·r ≤ 1.5** (`compactness_lax`, `compactness_lax_pgf`, `compactness_lax_hr_max`), and **the mean-curvature gate uses |H·r| when pgf ≥ 0.75** (`mean_curv_abs_pgf`; without the pgf condition concave bifurcation saddles enter and a 3 mm lesion leaves the list). CT preset only; XA and the default detector unchanged; 3 tests in `test_paso3_detector.py`. Bench on the 172 against its reference 62 / 69 / 17 / 91: both gates 63 / 70 / 25 / 93, no band drops (pgf 0.70 in compactness gives 27 first places but pushes a 3 mm lesion out of the list: rejected). **Real pass (`data/run_puertas.ps1` → `zenodo_eval_puertas`, detection on the saved hull meshes; per-lesion table kept with the internal reports): 68 of 122 in the top 5 (were 67), 74 in the top 10, 24 first (were 21), 96 listed, 57 of 82 studies, 5 outside the mesh, controls 90/90 with 5, bone in controls 115 → 117 of 450, no band drops, no time cost.** Up: 008_2 (out of list → 1st), 037 (3rd → 1st), 038 (2nd → 1st), 091 (3rd → 1st), 086_1 (9th → 2nd). Down, neither through the gates: 025 (1st → 2nd: the three first sites are all on the 25 mm sac and the matching picks the second) and 115_1 (3rd → 10th: its CALIBRE rank goes from 2 to 6, a channel the gates do not touch — the geometric copy is re-decimated in this mode). New detection reference **68 / 74 / 24 / 96 / 57**; XA regression unchanged. Next, from the same bench: the consensus merges a calibre peak with the FIRST site within 8 mm instead of the nearest one, and small sacs that form their own region at the 4 mm scale are cut by the channel cap of 40 (029_1, 098, 101, 154_2) — a channel of their own rather than another gate.

**Small-sac channel with a 5th-place quota (2026-10-30, report §4.20):** the §4.19 breakdown left 23 lesions listed at ranks 11–40 (almost all < 10 mm, curvature channel) and 4 small sacs with a region of their own at the 4 mm scale cut by the channel cap of 40. Same cause: the curvature channel orders by area × pgf and a 3–5 mm dome has 10–30 mm² against 100–200 mm² of a convex vessel region; changing the channel order spreads (§4.16), so it is a channel of its own. Among the regions that already pass the gates, «small sac» = fitted radius ≤ 3.5 mm, sphere curvature (0.7 ≤ H·r ≤ 1.3), sphericity ≥ 0.6, compactness ≥ 0.3, pgf ≥ 0.7, ordered by sphericity × pgf, merged with the box rule, top 10 (`small_sac_*` parameters, `DetectionResult.small_sacs`). **The channel does not vote**: it is left out of the order, is not a family unless it is the only channel of the site, and only applies a quota — if none of the first 5 sites carries the label, the best one moves to 5th (`_apply_small_sac_quota`, CT preset only). Measured in the bench against the two-gates reference 63 / 70 / 25 / 93: with ranks and a family of its own 68 / 77 / 22 / 94 (105, 107, 108, 126 lose the first place: spread), quota at 5th voting 65 / 74 / 23 (126 loses the first), **quota at 5th without vote 65 / 74 / 25 / 93, no band drops**; quota at 4th and sphericity 0.7 rejected (one rank lost each). **Real pass (`zenodo_eval_saco`, detection on the saved hull meshes; per-lesion table kept with the internal reports): 71 of 122 in the top 5 (were 68), 80 in the top 10 (were 74), 24 first, 96 listed, 59 of 82 studies, 5 outside the mesh, controls 90/90 with 5, bone in controls 117 → 111 of 450, no size band drops, no time cost.** By clinical group the cost is one place: 121 (23 mm, thrombosed, untyped) and the untyped 017_1 and 051 go from 5th to 6th (large 19 → 18, thrombosed 17 → 16, kind «other» 14 → 11 in the top 5; all three stay in the top 10). Up, all through the quota: 011_1 (11th → 4th), 022 (17th → 5th), 034 (10th → 5th), 083 (34th → 4th), 106_1/2 (22nd → 5th), 113 (17th → 5th), 115_1 (10th → 4th). Down one place: 004 (4th → 5th) and 017_1, 051, 118, 121, 185 (5th → 6th), none out of the top 10. The 5th site carries the label in 113 of the 172 studies; only 8 of the 168 labelled sites in the top 5 are channel-only sites (the rest were curvature sites further back), tissue vessel 113 / bone 40 / other 15, which is why bone in controls drops. New detection reference **71 / 80 / 24 / 96 / 59**; XA regression unchanged; 5 tests in `test_saco_pequeno.py`. In the UI the 5th candidate may be the quota site and must be labelled «small sac». Merging consensus peaks with the nearest site instead of the first was measured here and spreads: rejected. What remains is segmentation, not order: the 15 pieces > 60 cm³ with skull inside the model and the 5 lesions outside the mesh.

**Two curvature scales and single-pass regions (2026-11-04/05, report §4.21):** the curvature copy was capped in vertices, so its equivalent edge ran from 0.50 to 0.99 mm across the 172 studies (median 0.71) and every mesh cleanup moved detection. A fixed 0.71 mm copy alone loses (`zenodo_eval_edge071`: 68 / 74 / first 32 / 93 / 59: large sacs up, small ones out). Both lists together win: the usual fine list, with the first 2 sites of the coarse list that measure at least 12 mm moved to the front (`promote_coarse`; CT preset only, `coarse_edge_mm=0.71`, `coarse_max_vertices=120000`, `coarse_promote_min_mm=12`, `coarse_promote_top=2`; `--set coarse_edge_mm=0` turns it off). Calibre and ratio peaks are computed once (`geometric_cache`). The first version took detection from 68 to 166 s; profiling put all of it in `AneurysmDetector.detect`, where `vtkPolyDataConnectivityFilter` in specified-regions mode recomputed every region about 2,300 times per detection. Regions are now labelled once and the triangles split in order (`_split_regions`): `detect()` 45 → 4 s, bit-identical on 6 copies and on 120 studies; cells that are not triangles (Zenodo 011: lines left by decimation) fall back to the exact filter. **Real pass (`zenodo_eval_dos_escalas_rapido`, 172/172): 71 of 122 in the top 5, 80 in the top 10, 36 first (were 24), 96 listed, 59 of 82 studies, 5 outside the mesh, controls 90/90 with 5, bone in controls 111 → 110 of 450; lesions ≥ 10 mm first 16 → 29, no size band drops in the top 5; detection median 73 → 42 s (p90 113 → 75, maximum 172 → 207, study 072).** Down without leaving their bracket: 008_2 and 107 (1st → 2nd), 024, 030_2 and 161 (4th → 5th). 088_2 counts as first only because the neighbouring sac's candidate covers it. It improves the order, not detection, and the 12 mm threshold was chosen on these same 172 studies. New detection reference **71 / 80 / 36 / 96 / 59**; XA regression unchanged; tests in `test_dos_escalas.py` and `test_split_regions.py`.

**Skull-shell rule (2026-10-30 to 11-05, report §4.22, not adopted):** removing everything above 300 HU in the outer 12 mm of the head takes weak skulls (< 700 HU) out of the model (tree 169 → 172, mask median 34.3 → 29.0 cm³) but costs detection: 61 in the top 5 and 69 in the top 10, also with the two-scale detector of §4.21 (`zenodo_eval_shell_dos_escalas`: 61 / 69 / first 29 / 94 / 53 against 71 / 80 / 36 / 96 / 59; bone in controls 110 → 88 of 450). The two scales only return first places: the fine copy keeps its 80,000-vertex cap, so §4.21 does not decouple mesh cleaning from the fine list. Reverted on 2026-11-01. Limited to the 9 weak-skull studies the 3 lesions do not move and the mesh loses 34 % of its vertices, an option for how the model looks, not for detection.

**How much the figure moves without touching the mesh (2026-11-06, report §4.22):** same meshes and detector, only the cap of the curvature copy changes. Top 5 / top 10 / first / listed / studies: 76,000 → 62 / 74 / 32 / 90 / 53; 78,000 → 65 / 74 / 37 / 91 / 57; 79,000 → 72 / 81 / 37 / 96 / 59; 80,000 (reference) → 71 / 80 / 36 / 96 / 59; 82,000 → 65 / 74 / 33 / 98 / 56. 53 lesions are in the top 5 at all five caps, 78 at some cap; bone in controls stays at 108–112 of 450 and no lesion loses coverage. **Read the reference as 71 of 122 with the current settings, 62 to 72 depending on the cap, 53 always in.** The cap stays at 80,000: all measures were tuned there, so 71 may be high, and moving to the best cap would repeat that bias. Differences of a few lesions between measures sit inside this range.

**Skull shell only for weak skulls (2026-11-08/09, report §4.23, adopted):** the §4.22 shell rule is back, but segmentation decides per study whether to apply it (`services/craneo_flojo.py`). The indicator is the fraction of voxels above 150 HU in the 1.5–3 mm ring around dense bone (> 700 HU), inside the head envelope and in the vault (top 60 mm), measured on the coarse-mask volume; at ≥ 0.2 (the October threshold, not tuned on detection) the shell is applied in the coarse mask and the native tiles, otherwise segmentation is exactly as before. Each record keeps `segment.craneo_flojo`. On the 172 studies it fires in 8 (072, 084, 090, 119, 123, 127, 174, 180; the exact pipeline indicator was measured for the 52 studies whose saved volume is downsampled, none reaches 0.2). **Pass `zenodo_eval_craneo_flojo` (the 8 plus 5 checks that come out identical): every model is cleaner (mask −10 to −40 %; 084, 123 and 180 turn from a block with the vault inside into a tree, largest piece 130–150 → 67–85 cm³), no lesion loses coverage, 090 gains three ranks (12th → 5th, 37th → 14th, 30th → 23rd) and its 2.7 mm lesion leaves the list. Over the 172: 72 of 122 in the top 5, 81 in the top 10, 36 first, 95 listed, 60 of 82 studies; bone in controls 111 of 450** — one lesion either way, inside the cap range above. New detection reference **72 / 81 / 36 / 95 / 60**, with the same cap caveat. Demo case 130 does not trigger it. Tests in `test_craneo_flojo.py` and `test_corteza_craneo.py`.

---

## Relationship to the Desktop App

The **Prospective** desktop application (PyQt5/VTK) and this web app share the
same algorithms: every module under `prospective/processing`, `prospective/io`,
`prospective/dicom`, `prospective/audit` and `prospective/auth` has a Qt-free
counterpart under `backend/services`, and every desktop panel has a web panel.

| | Desktop (Prospective) | Web (ProspectiveWeb) |
|---|---|---|
| UI | PyQt5 widgets | React 19 + vtk.js in the browser |
| Processing | `processing/` (Qt-coupled) | `services/` (Qt-free, same algorithms) |
| Auth | local SQLite + signup approval | JWT + SQLite, same approval flow |
| Password change / reset | yes | yes (self-service + admin reset, audited) |
| Session persistence | `.prospective` file on disk | DB record + durable server-side snapshot |
| Undo a mesh edit | no | labelled undo/redo history, survives save + resume |
| Revert the preprocessing | no | rebuilt from the session's DICOM, no re-upload |
| Clear a step's result | no | detection, morphometry, centreline, decision and devices |
| Unsaved-work guard | n/a (autosaves to file) | confirmation on navigation, Back and tab close |
| Study archive & gallery | no | local or S3, with preview thumbnails |
| Case ↔ imaging separation | one study per case | several acquisitions per clinical case |
| Live HU threshold preview | no | tinted MPR overlay while dragging sliders |
| Series selector | no | picks among all series in a study |
| Standard 3D viewpoints | no | axial/coronal/sagittal ± opposite, plus refit |
| Clip recommendation | score from neck + AR | per-criterion, verified against the patient's mesh |
| No clip fits the case | empty list | specification to manufacture, with STL |
| Institutional clip inventory | no | global library, scored alongside the built-in catalogue |
| Multiple devices on screen | last one placed | every placed device at once, colour-coded with a legend |
| Public landing page | no | yes |
| Access | local machine | browser / any HTTP client |

---

## Known Limitations

An honest list of what is *not* done, so nobody discovers it in front of a
clinician.

**Functional**

- **`GET /api/thresholds/{sid}` is not used by the bundled frontend.** It returns
  the strategy key and a clinical hint; the UI reads the slider range from
  `GET /api/segment/suggested-band/{sid}` instead. Both share the same
  `compute_auto_thresholds` core, so they cannot drift apart.
- **Progress is reported for segmentation and detection only.**
  `/ws/progress/{sid}` (cookie auth) and its `GET /api/progress/{sid}` fallback
  carry the real phase and percentage of a segmentation and of a detection
  (lectura, curvatura, calibre y cociente, regiones); morphometry and the rest
  still show an indeterminate bar. Detection's phases are coarse: inside
  «curvatura» the bar does not move.
- **Recordings run at up to 30 fps only while the tab is visible.** In a
  background tab the browser throttles timers to about once a second, so the
  video keeps going but with few frames.

**Clinical accuracy** (needs annotated ground truth, not a patch)

- Fully automatic aneurysm isolation is not viable on dense vascular trees; the
  reliable path is the two-click neck plane, which the UI guides you through.
- Bone and contrast overlap in HU, so no global threshold separates them on some
  studies. That is why the live threshold preview, the ROI crop and the region
  eraser exist — and why the app can run the detection with and without the
  band's ceiling and show you both lists.
- The detector is unstable on sparse meshes and CT can saturate the candidate list
  with bone false positives; candidates are ranked and labelled with confidence so
  a low-confidence pick is visible.

---

## Privacy & Security Notes

This software handles identifiable patient data.

**How access control works**

- Every route requires a valid token except `POST /api/auth/login`, `/signup` and
  `/logout`. This is enforced at `include_router` time in `main.py` rather than
  per endpoint, so a router added without a guard is closed by default.
  `test_auth_coverage.py` walks the real route table and fails if anything
  outside an explicit allowlist answers anonymously.
- Beware `get_current_user`: it is an alias of `get_optional_user` and returns
  `None` instead of raising. Only `require_user` / `require_admin` authenticate.
- Login issues the token twice: as a bearer token for the API client and as an
  HttpOnly `SameSite=Lax` cookie, because `<img src>` (MPR slices) and vtk.js
  mesh requests cannot carry a header. Logging out clears the cookie server-side.
- `backend/data/` is a StaticFiles mount, so router dependencies do not apply to
  it. A middleware guards `/data/` with the same token check — session DICOM used
  to be downloadable by anyone who knew a session UUID.

**Before deploying**

- **Set `JWT_SECRET` from the environment.** Otherwise it is generated into
  `backend/secrets/jwt_secret.txt`. Never place it under `data/`: it lived there
  once and `GET /data/jwt_secret.txt` returned the signing key, which is enough to
  mint an admin token.
- **Change the seeded `admin` password** from the user menu ("Cambiar contraseña").
- Serve over HTTPS and set `COOKIE_SECURE=1` so the auth cookie is marked secure.
- Private material belongs in `study_files/` (archived DICOM), `user_files/`
  (signup photos and CVs), `clip_library/` (institutional clip geometry) and
  `secrets/` — all outside `data/` and gitignored.
- **Never run `git add -A` in this repository.** Real DICOM files have no extension
  (`IM_0001`, bare UIDs); the ignore rules cover the known folders, but stage
  explicit paths and check `git diff --cached --name-only` first.
- **S3 archive (unfinished)**: `boto3` is not in the dependencies, there are no
  tests against a real bucket, and files are streamed through the backend
  (presigned URLs are not used). The bucket must be private and encrypted at
  rest. Get legal sign-off before uploading identifiable patient imaging to a
  cloud provider.

---

## License

Proprietary — SkullApp, TCT MedTech.
