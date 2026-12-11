"""Report generation and STL export router — Session E.

POST /api/report      — generate PDF surgical plan (reportlab)
POST /api/export/stl  — export merged VTP meshes as STL (VTK)
"""
from __future__ import annotations

import base64
import asyncio
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from models import (ExportRequest, PatientSheetRequest, ReportRequest, ReportResult,
                    ShortReportRequest)
from models.report import DicomSegResult, GlbExportResult
from models.detection import Position3D
from models.trajectory import (CorridorAssessmentOut, ProposedCorridorOut,
                               SuggestCorridorsRequest, SuggestCorridorsResult,
                               TrajectoryRequest, TrajectoryResult,
                               VesselCrossingOut)
from services.auth_service import get_current_user
from services.database import get_db
from services.db_models import User
from services.sessions import (
    session_exists, session_subdir, read_state, write_state,
)
from services.report_generator import (
    ReportGenerator, build_report_data_from_session, clip_type_label, read_trajectory_state,
    stent_geometry_label,
)
from services.dicom_sr import DicomSRGenerator
from services.mesh_exporter import export_stl, merge_poly_datas, apply_scale
from services.segmentation import read_vtp
from services.isolated import CalculoCaido, run_isolated
from services.errores import mensaje_error

logger  = logging.getLogger(__name__)
router  = APIRouter(prefix="/api", tags=["report"])


def _paciente_auditoria(db: Session, session_id: str, hospital_id: str) -> dict:
    """Los argumentos de paciente del bloque de un informe o un SR.

    Se escribían con la historia clínica del formulario y sin fecha de
    nacimiento, así que el filtro de auditoría por paciente (que hashea
    historia + fecha, `audit_patient`) nunca los encontraba. Con la sesión
    adjunta a un paciente se usa su fila; sin ella, lo único que hay es el
    formulario. Los bloques ya escritos no se pueden reparar: la cadena es
    inmutable."""
    from services.access import session_row
    from services.audit import audit_patient
    ps = session_row(db, session_id)
    if ps is not None and ps.patient is not None:
        return audit_patient(ps.patient)
    return {"patient_id": hospital_id or ""}


def _quien(user: "User | None", req: ReportRequest) -> str:
    """Quién firma en la auditoría: el usuario que ha iniciado sesión.

    Antes era `req.surgeon_name`, el texto libre del formulario: cualquiera
    podía generar un informe y dejar en la cadena el nombre de otro. El
    cirujano que figura en el PDF sigue siendo el del formulario; la cadena
    registra quién lo generó."""
    return user.username if user else (req.surgeon_name or "")


def _versioned(url: str) -> str:
    """Cache-bust a session output URL.

    Reports, the DICOM SR and the STL reuse a fixed filename per session, so
    regenerating one left the browser free to hand back the previous file from
    cache. The mesh URLs already carry a generation token for exactly this
    reason; these did not.
    """
    return f"{url}?v={int(time.time() * 1000)}"

#: Lo que el informe imprime vive bajo estos prefijos del estado.
_PLAN_PREFIXES = ("seg.", "morpho.", "detect.selected_candidate", "treatment.", "clinical.",
                  "devices.", "trajectory.", "phases.", "elapss.", "uiats.", "preprocess.")
#: …salvo las URLs (llevan el id de la sesión, que cambia al reanudar) y la
#: lista editable de clips (lo impreso es `devices.clips`).
_PLAN_SKIP = ("devices.placed_clips.json",)
#: Con qué plan se generó cada documento.
PDF_SIGNATURE_KEY = "report.pdf_signature"
SR_SIGNATURE_KEY = "report.sr_signature"


def plan_signature(session_id: str) -> str:
    """Huella de lo que el informe imprime, leída del estado de la sesión.

    Se apunta al generar el PDF y el SR. Al reanudar, el enlace a un documento
    solo se da por actual si el plan sigue siendo ese: un PDF generado y luego
    un clip cambiado antes de guardar se ofrecía como vigente.
    """
    import hashlib
    from services.sessions import _read_state_map, session_dir

    estado = _read_state_map(session_dir(session_id) / "state.txt")
    partes = sorted(
        f"{k}={v}" for k, v in estado.items()
        if v and k.startswith(_PLAN_PREFIXES) and k not in _PLAN_SKIP and "url" not in k
    )
    return hashlib.sha256("\n".join(partes).encode("utf-8")).hexdigest()


# All CPU-bound reportlab / VTK work runs off the event loop
_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="report-worker")


def _exigir_capturas_del_paciente(db: Session, session_id: str, capture_ids: list[int] | None) -> None:
    """Las capturas que van en el PDF son del paciente de la sesión.

    El informe incrustaba las capturas cuyos números se le pidieran, y los
    números son correlativos: se podían sacar las imágenes de otro paciente.
    Las que no existen se siguen saltando al montar el informe.
    """
    if not capture_ids:
        return
    from services.access import session_patient_id
    from services.db_models import CaseCapture, ImagingStudy

    paciente = session_patient_id(db, session_id)
    filas = (db.query(CaseCapture.id, CaseCapture.patient_id, ImagingStudy.patient_id)
               .outerjoin(ImagingStudy, ImagingStudy.id == CaseCapture.imaging_study_id)
               .filter(CaseCapture.id.in_(capture_ids)).all())
    ajenas = [cid for cid, propio, del_estudio in filas
              if paciente is None or (propio if propio is not None else del_estudio) != paciente]
    if ajenas:
        raise HTTPException(
            status_code=403,
            detail=f"Las capturas {', '.join(map(str, sorted(ajenas)))} no son del paciente de esta sesión.",
        )


# ── POST /report ───────────────────────────────────────────────────────────── #

@router.post(
    "/report",
    response_model=ReportResult,
    summary="Generate surgical PDF report",
    description=(
        "Assembles all session data (morphometry, treatment decision, patient info) "
        "and generates a structured PDF using ReportLab.\n\n"
        "**Prerequisite:** the session must have completed at least the morphometry step "
        "(Step 3) for the report to contain clinical data.\n\n"
        "An optional `screenshot_png_b64` field (base64-encoded PNG) can be sent "
        "to embed the 3D viewer capture in the report.\n\n"
        "Returns a `/data/…` download URL pointing to the generated PDF."
    ),
)
async def generate_report(
    req: ReportRequest,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> ReportResult:
    if not session_exists(req.session_id):
        raise HTTPException(
            status_code=404,
            detail=f"Sesión '{req.session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio",
        )
    _exigir_capturas_del_paciente(db, req.session_id, req.capture_ids)

    loop = asyncio.get_event_loop()

    def _generate_sync() -> Path:
        data = build_report_data_from_session(
            req.session_id,
            patient_name      = req.patient_name,
            patient_dob       = req.patient_dob,
            patient_sex       = req.patient_sex,
            hospital_id       = req.hospital_id,
            surgeon_name      = req.surgeon_name,
            institution       = req.institution,
            clinical_notes    = req.clinical_notes,
            screenshot_png_b64= req.screenshot_png_b64 if req.include_3d_screenshot else None,
            capture_ids       = req.capture_ids,
            db                = db,
        )
        out_dir = session_subdir(req.session_id, "reports")
        out_dir.mkdir(parents=True, exist_ok=True)
        out_path = out_dir / f"{req.session_id}_report.pdf"
        gen = ReportGenerator(data)
        return gen.generate(out_path)

    # Lo que el PDF va a imprimir, antes de imprimirlo.
    firma = plan_signature(req.session_id)
    try:
        pdf_path: Path = await loop.run_in_executor(_executor, _generate_sync)
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Report generation failed for session %s", req.session_id)
        raise HTTPException(status_code=500, detail=mensaje_error(f"No se pudo generar el informe", exc)) from exc

    # Build the page count from the file (reportlab writes it as part of the PDF)
    # We can get an approximate page count by reading the PDF trailer — simpler:
    page_count = _pdf_page_count(pdf_path)
    write_state(req.session_id, PDF_SIGNATURE_KEY, firma)

    pdf_url = _versioned(f"/data/sessions/{req.session_id}/reports/{req.session_id}_report.pdf")

    from services.audit import audit_append, ACT_REPORT_GENERATED
    audit_append(ACT_REPORT_GENERATED, {"session_id": req.session_id, "pages": page_count},
                 username=_quien(current_user, req),
                 **_paciente_auditoria(db, req.session_id, req.hospital_id))

    logger.info(
        "Report generated — session=%s  pages=%s  size=%.1f KB",
        req.session_id, page_count, pdf_path.stat().st_size / 1024,
    )

    return ReportResult(
        pdf_url      = pdf_url,
        dicom_sr_url = None,    # DICOM SR not yet implemented in web backend
        stl_url      = None,
        generated_at = datetime.now(timezone.utc).isoformat(),
        page_count   = page_count,
    )


# ── POST /report/short ───────────────────────────────────────────────────────── #

@router.post(
    "/report/short",
    response_model=ReportResult,
    summary="Informe corto de una página (vía rápida de urgencia)",
    description=(
        "Una página A4: paciente, estudio, lesión confirmada, cuatro medidas con "
        "su margen, datos clínicos y la recomendación con sus motivos. Sin cifras "
        "de riesgo. 409 si falta la lesión confirmada o la recomendación."
    ),
)
async def generate_short_report(
    req: ShortReportRequest,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> ReportResult:
    from services.informe_corto import datos_informe_corto, pdf_informe_corto

    if not session_exists(req.session_id):
        raise HTTPException(
            status_code=404,
            detail=f"Sesión '{req.session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio",
        )
    # Como en el informe completo: una captura ilegible se descarta sin tumbar nada.
    imagen: bytes | None = None
    if req.screenshot_png_b64:
        try:
            imagen = base64.b64decode(req.screenshot_png_b64)
        except Exception:  # noqa: BLE001
            logger.warning("Informe corto: screenshot_png_b64 ilegible, se genera sin imagen")
    try:
        datos = datos_informe_corto(req.session_id, db, imagen, req.hora_abierta, req.hora_generada)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    out_dir = session_subdir(req.session_id, "reports")
    out_path = out_dir / f"{req.session_id}_short.pdf"
    try:
        await asyncio.get_event_loop().run_in_executor(_executor, pdf_informe_corto, datos, out_path)
    except Exception as exc:
        logger.exception("Informe corto fallido en la sesión %s", req.session_id)
        raise HTTPException(status_code=500, detail=mensaje_error("No se pudo generar el informe corto", exc)) from exc

    from services.audit import audit_append, ACT_REPORT_GENERATED
    audit_append(ACT_REPORT_GENERATED, {"session_id": req.session_id, "pages": 1, "short": True},
                 username=current_user.username if current_user else "",
                 **_paciente_auditoria(db, req.session_id, ""))
    return ReportResult(
        pdf_url=_versioned(f"/data/sessions/{req.session_id}/reports/{req.session_id}_short.pdf"),
        generated_at=datetime.now(timezone.utc).isoformat(),
        page_count=1,
    )


# ── POST /report/patient-sheet ───────────────────────────────────────────────── #

@router.post(
    "/report/patient-sheet",
    response_model=ReportResult,
    summary="Hoja para el paciente (una página, en palabras de la calle)",
    description=(
        "Una página A4 para entregar al paciente: la imagen de su aneurisma, qué es, dónde "
        "está, cuánto mide (con un dibujo a tamaño real) y qué se va a hacer. Lo que la "
        "sesión no tiene no sale. Sin cifras de riesgo. 409 si falta la lesión confirmada."
    ),
)
async def generate_patient_sheet(
    req: PatientSheetRequest,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> ReportResult:
    from services.hoja_paciente import datos_hoja_paciente, pdf_hoja_paciente

    if not session_exists(req.session_id):
        raise HTTPException(
            status_code=404,
            detail=f"Sesión '{req.session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio",
        )
    # Como en el informe corto: una captura ilegible se descarta sin tumbar nada.
    imagen: bytes | None = None
    if req.screenshot_png_b64:
        try:
            imagen = base64.b64decode(req.screenshot_png_b64)
        except Exception:  # noqa: BLE001
            logger.warning("Hoja del paciente: screenshot_png_b64 ilegible, se genera sin foto")
    loop = asyncio.get_event_loop()
    try:
        # En el hilo de trabajo: revisar el saco aislado tarda.
        datos = await loop.run_in_executor(
            _executor, datos_hoja_paciente, req.session_id, db, imagen, req.fecha)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    out_path = session_subdir(req.session_id, "reports") / f"{req.session_id}_paciente.pdf"
    try:
        await loop.run_in_executor(_executor, pdf_hoja_paciente, datos, out_path)
    except Exception as exc:
        logger.exception("Hoja del paciente fallida en la sesión %s", req.session_id)
        raise HTTPException(status_code=500, detail=mensaje_error("No se pudo generar la hoja para el paciente", exc)) from exc

    from services.audit import audit_append, ACT_REPORT_GENERATED
    audit_append(ACT_REPORT_GENERATED, {"session_id": req.session_id, "pages": 1, "patient_sheet": True},
                 username=current_user.username if current_user else "",
                 **_paciente_auditoria(db, req.session_id, ""))
    return ReportResult(
        pdf_url=_versioned(f"/data/sessions/{req.session_id}/reports/{req.session_id}_paciente.pdf"),
        generated_at=datetime.now(timezone.utc).isoformat(),
        page_count=1,
    )


def _pdf_page_count(path: Path) -> int | None:
    """Best-effort page count from PDF trailer (/Count value)."""
    try:
        data = path.read_bytes()
        # Find last occurrence of /Count integer in the PDF
        import re
        matches = re.findall(rb"/Count\s+(\d+)", data)
        if matches:
            return int(matches[-1])
    except (OSError, ValueError) as exc:
        logger.warning("No se pudo contar las páginas de %s: %s", path.name, exc)
    return None


# ── POST /report/dicom-sr ────────────────────────────────────────────────────── #

@router.post(
    "/report/dicom-sr",
    response_model=ReportResult,
    summary="Generate a DICOM Structured Report (SR)",
    description=(
        "Builds a DICOM Comprehensive SR (TID 1500) from the session's morphometry "
        "and risk assessment — an interoperable, PACS-storable record of the "
        "measurements. **Prerequisite:** the morphometry step must be complete.\n\n"
        "Returns a `/data/…` download URL pointing to the generated `.dcm` file."
    ),
)
async def generate_dicom_sr(
    req: ReportRequest,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> ReportResult:
    if not session_exists(req.session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{req.session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    loop = asyncio.get_event_loop()

    def _generate_sync() -> Path:
        data = build_report_data_from_session(
            req.session_id,
            patient_name = req.patient_name,
            patient_dob  = req.patient_dob,
            patient_sex  = req.patient_sex,
            hospital_id  = req.hospital_id,
            surgeon_name = req.surgeon_name,
            institution  = req.institution,
            db           = db,
        )
        from services.report_generator import hay_morfometria
        if not hay_morfometria(data.morphometrics):
            raise ValueError(
                "No hay datos de morfometría en la sesión. Ejecuta la morfometría primero."
            )
        series_meta = {
            "patient_name":      data.patient.name,
            "patient_id":        data.patient.id,
            "study_date":        data.patient.study_date,
            "study_description": "PROSPECTIVE Surgical Plan",
        }
        from services.dicom_sr import referencias_de_la_serie
        from services.sessions import session_dir
        series_meta.update(referencias_de_la_serie(
            session_dir(req.session_id) / "dicom", read_state(req.session_id, "dicom.series_id", "")))
        # The SR builder already models clip/coil/stent containers, but nothing
        # was feeding them — the planned devices only existed in the PDF.
        stent = data.stent
        gen = DicomSRGenerator(
            series_meta   = series_meta,
            morphometrics = data.morphometrics,
            risk_label    = data.risk_label,
            trajectory    = data.trajectory or None,
            clips = [
                {"name": c.name, "is_custom": c.is_custom, "position_mm": c.position_mm,
                 # F1-238: el tipo real, el mismo que el PDF.
                 "clip_type": clip_type_label(c.clip_id, c.is_custom)}
                for c in data.clips
            ] or None,
            # F1-238: el PDF lo imprimía y el SR no lo llevaba.
            treatment   = data.treatment or None,
            annotations = list(data.annotations or []),
            elapss      = data.elapss or None,
            uiats       = data.uiats or None,
            coils = [
                {"name": c.name, "coil_type": c.coil_type, "diameter_mm": c.diameter_mm}
                for c in data.coils
            ] or None,
            phases = data.phases or None,
            stents = [{
                "name":        stent.name,
                # F1-206: la misma expresión que la pantalla y el PDF.
                "stent_type":  stent_geometry_label(stent.kind, stent.follows_centerline),
                "diameter_mm": stent.diameter_mm,
                "length_mm":   stent.length_mm,
            }] if stent is not None else None,
        )
        out_dir = session_subdir(req.session_id, "reports")
        return gen.generate(out_dir / f"{req.session_id}_sr.dcm")

    try:
        firma = plan_signature(req.session_id)
        sr_path: Path = await loop.run_in_executor(_executor, _generate_sync)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("DICOM SR generation failed for session %s", req.session_id)
        raise HTTPException(status_code=500, detail=mensaje_error(f"No se pudo generar el DICOM SR", exc)) from exc

    sr_url = _versioned(f"/data/sessions/{req.session_id}/reports/{req.session_id}_sr.dcm")
    write_state(req.session_id, SR_SIGNATURE_KEY, firma)

    from services.audit import audit_append, ACT_SR_GENERATED
    audit_append(ACT_SR_GENERATED, {"session_id": req.session_id},
                 username=_quien(current_user, req),
                 **_paciente_auditoria(db, req.session_id, req.hospital_id))

    logger.info("DICOM SR generated — session=%s  size=%.1f KB",
                req.session_id, sr_path.stat().st_size / 1024)

    return ReportResult(
        pdf_url      = None,
        dicom_sr_url = sr_url,
        stl_url      = None,
        generated_at = datetime.now(timezone.utc).isoformat(),
        page_count   = None,
    )


# ── POST /export/stl ───────────────────────────────────────────────────────── #

@router.post(
    "/export/stl",
    response_model=ReportResult,
    summary="Export mesh as STL for 3D printing",
    description=(
        "Merges the selected session meshes (vessel tree and/or aneurysm dome) "
        "into a single STL file suitable for 3D printing.\n\n"
        "**Prerequisite:** the session must have completed the segmentation step "
        "(Step 2) so that `vessel_tree.vtp` exists.\n\n"
        "Use `scale_factor` to adjust physical dimensions (1.0 = real size in mm).\n\n"
        "Returns a `/data/…` download URL pointing to the generated `.stl` file."
    ),
)
async def export_stl_endpoint(
    req: ExportRequest,
) -> ReportResult:
    if not session_exists(req.session_id):
        raise HTTPException(
            status_code=404,
            detail=f"Sesión '{req.session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio",
        )

    meshes_dir = session_subdir(req.session_id, "meshes")
    vessel_vtp  = meshes_dir / "vessel_tree.vtp"

    # At least one mesh must be available
    if not vessel_vtp.exists() and req.include_vessel_tree:
        raise HTTPException(
            status_code=422,
            detail=(
                "vessel_tree.vtp not found in session. "
                "Run the segmentation step (POST /api/segment) first."
            ),
        )

    loop = asyncio.get_event_loop()

    def _export_sync() -> Path:
        parts = []

        if req.include_vessel_tree and vessel_vtp.exists():
            pd = read_vtp(vessel_vtp)
            if pd is not None:
                parts.append(pd)

        if req.include_aneurysm_dome:
            # El candidato medido (el elegido en Detección), no siempre cand-001.
            from services.sessions import measured_candidate_vtp_name
            best_name = measured_candidate_vtp_name(req.session_id)
            if best_name:
                cand_vtp = meshes_dir / best_name
                if cand_vtp.exists():
                    pd = read_vtp(cand_vtp)
                    if pd is not None:
                        parts.append(pd)

        if not parts:
            raise ValueError(
                "No mesh data available to export. "
                "Complete segmentation (and optionally detection) first."
            )

        merged  = merge_poly_datas(parts)
        scaled  = apply_scale(merged, req.scale_factor)

        out_dir = session_subdir(req.session_id, "exports")
        out_dir.mkdir(parents=True, exist_ok=True)
        out_path = out_dir / f"{req.session_id}_export.stl"
        return export_stl(scaled, out_path, binary=True)

    try:
        stl_path: Path = await loop.run_in_executor(_executor, _export_sync)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("STL export failed for session %s", req.session_id)
        raise HTTPException(status_code=500, detail=mensaje_error(f"No se pudo exportar el STL", exc)) from exc

    stl_url = _versioned(f"/data/sessions/{req.session_id}/exports/{req.session_id}_export.stl")

    logger.info(
        "STL exported — session=%s  size=%.1f KB  scale=%.2f",
        req.session_id, stl_path.stat().st_size / 1024, req.scale_factor,
    )

    return ReportResult(
        pdf_url      = None,
        dicom_sr_url = None,
        stl_url      = stl_url,
        generated_at = datetime.now(timezone.utc).isoformat(),
        page_count   = None,
    )


# ── POST /export/glb/{session_id} ──────────────────────────────────────────── #

#: Lo que entra en la escena, en este orden, con el color del visor
#: (frontend/src/vtk/Viewer.tsx). El vaso semitransparente para que se vea lo
#: que hay dentro (coils, el stent).
_GLB_PARTS = (
    ("Vaso", "vessel_tree.vtp", (0.65, 0.70, 0.76), 0.55),
    ("Saco", "aneurysm_sac.vtp", (0.25, 0.80, 0.45), 1.0),
    ("Clip", "clips_placed.vtp", (0.92, 0.82, 0.45), 1.0),
    ("Coils", "coils_placed.vtp", (0.85, 0.55, 0.85), 1.0),
    ("Stent", "stent_deployed.vtp", (0.55, 0.80, 0.95), 1.0),
    ("Stent (línea central)", "cl_stent.vtp", (0.55, 0.80, 0.95), 1.0),
)
_DOME_COLOR = (0.32, 0.55, 0.75)


@router.post(
    "/export/glb/{session_id}",
    response_model=GlbExportResult,
    summary="Exportar la escena a GLB (glTF 2.0) para verla o compartirla",
    description=(
        "Un objeto por malla —vaso, saco (o el candidato elegido si no hay "
        "saco aislado) y cada dispositivo colocado— con los colores del visor, "
        "en metros a tamaño real y centrado. Sin datos del paciente en el "
        "fichero. Para imprimir, el STL."
    ),
)
async def export_glb_endpoint(session_id: str) -> GlbExportResult:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    meshes_dir = session_subdir(session_id, "meshes")

    def _sync():
        from services.glb_export import GlbPart, write_glb
        from services.sessions import measured_candidate_vtp_name
        parts: list[GlbPart] = []
        for name, fname, color, alpha in _GLB_PARTS:
            path = meshes_dir / fname
            if path.exists():
                parts.append(GlbPart(name, read_vtp(path), color, alpha))
        if not (meshes_dir / "aneurysm_sac.vtp").exists():
            cand = measured_candidate_vtp_name(session_id)
            if cand and (meshes_dir / cand).exists():
                parts.insert(1, GlbPart("Candidato", read_vtp(meshes_dir / cand), _DOME_COLOR, 1.0))
        if not parts:
            raise ValueError("No hay mallas que exportar: segmenta primero.")
        out = session_subdir(session_id, "exports") / "escena.glb"
        write_glb(parts, out)
        return out, [p.name for p in parts]

    try:
        out, names = await asyncio.to_thread(_sync)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return GlbExportResult(
        glb_url=_versioned(f"/data/sessions/{session_id}/exports/escena.glb"),
        parts=names,
        size_kb=round(out.stat().st_size / 1024, 1),
    )


# ── POST /export/dicom-seg/{session_id} ────────────────────────────────────── #

@router.post(
    "/export/dicom-seg/{session_id}",
    response_model=DicomSegResult,
    summary="Exportar la segmentación como DICOM SEG sobre la serie original",
    description=(
        "Segmentos «Vaso» (la malla de trabajo) y «Aneurisma» (el saco aislado, "
        "si existe), rasterizados en la rejilla ORIGINAL de la serie y con sus "
        "referencias, para que el PACS o 3D Slicer los superpongan a las "
        "imágenes. Lleva los datos del paciente de la serie, como cualquier SEG. "
        "Ver services/dicom_seg.py."
    ),
)
async def export_dicom_seg(
    session_id: str,
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> DicomSegResult:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    from services.dicom_seg import build_dicom_seg
    out = session_subdir(session_id, "exports") / "segmentacion.dcm"
    try:
        r = await asyncio.to_thread(build_dicom_seg, session_id, out)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        logger.exception("DICOM SEG failed for session %s", session_id)
        raise HTTPException(status_code=500, detail=mensaje_error(f"No se pudo generar el DICOM SEG", exc)) from exc

    from services.audit import ACT_SEG_GENERATED, audit_append
    audit_append(ACT_SEG_GENERATED, {
        "session_id": session_id, "segments": r.segments, "frames": r.n_frames,
    }, username=current_user.username if current_user else "")
    return DicomSegResult(
        seg_url=_versioned(f"/data/sessions/{session_id}/exports/segmentacion.dcm"),
        segments=r.segments, n_frames=r.n_frames,
        voxel_volumes_mm3=r.voxel_volumes_mm3, mesh_volumes_mm3=r.mesh_volumes_mm3,
        warnings=r.warnings,
    )


# ── Surgical approach trajectory ────────────────────────────────────────────── #

@router.post(
    "/trajectory/{session_id}",
    response_model=TrajectoryResult,
    summary="Save the surgical approach trajectory",
    description=(
        "Persists the entry → target approach corridor in session state so it is "
        "included in the PDF report and the DICOM SR. Returns the stored points, "
        "the approach depth and incidence angle, and — when a segmented mesh "
        "exists — what the corridor actually crosses: vessels in the way with "
        "their calibre, how close it passes to a branch origin, how much of the "
        "run goes through dense non-vascular material, and a three-state verdict "
        "on whether the approach is workable. "
        "The verdict comes from explicit rules over what was measured, not from "
        "a weighted sum. And it only sees what is in the mesh: a 0.1–0.5 mm "
        "perforator never reaches it, so a clear corridor here is not a corridor "
        "without perforators."
    ),
)
def set_trajectory(session_id: str, req: TrajectoryRequest) -> TrajectoryResult:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    write_state(session_id, "trajectory.entry_x", str(req.entry.x))
    write_state(session_id, "trajectory.entry_y", str(req.entry.y))
    write_state(session_id, "trajectory.entry_z", str(req.entry.z))
    write_state(session_id, "trajectory.target_x", str(req.target.x))
    write_state(session_id, "trajectory.target_y", str(req.target.y))
    write_state(session_id, "trajectory.target_z", str(req.target.z))
    tr = read_trajectory_state(session_id)
    corridor = _assess_corridor_for(session_id, tr["entry"], tr["target"])
    if corridor is not None:
        # El veredicto viaja al informe: si la viabilidad del abordaje depende
        # de esto, el documento que se lleva a sesión tiene que llevarlo.
        write_state(session_id, "trajectory.verdict", corridor.verdict)
        write_state(session_id, "trajectory.verdict_reason", corridor.verdict_reason)
        write_state(session_id, "trajectory.findings",
                    " | ".join(corridor.findings))
        # El análisis entero, para devolverlo al reanudar sin rehacerlo: volvían
        # los puntos pero no el corredor ni «Guardada ✓» (F1-247).
        write_state(session_id, CORRIDOR_KEY, corridor.model_dump_json())
    else:
        write_state(session_id, CORRIDOR_KEY, "")
    return TrajectoryResult(
        entry=tr["entry"], target=tr["target"],
        depth_mm=tr["depth_mm"], angle_deg=tr["angle_deg"],
        corridor=corridor,
    )


def _assess_corridor_for(session_id: str, entry, target) -> CorridorAssessmentOut | None:
    """Mide el corredor contra la malla y el volumen de esta sesión.

    Devuelve None cuando no hay malla: sin ella no hay contra qué cruzar la
    trayectoria, y un veredicto «viable» sin haber mirado nada sería peor que
    no dar ninguno.
    """
    from services.approach import assess_corridor

    meshes = session_subdir(session_id, "meshes")
    vtp = meshes / "vessel_tree.vtp"
    if not vtp.exists():
        return None

    try:
        poly = read_vtp(vtp)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Corridor assessment skipped, mesh unreadable: %s", exc)
        return None

    def _f(key: str, default: float = 0.0) -> float:
        raw = read_state(session_id, key, "")
        try:
            return float(raw) if raw != "" else default
        except ValueError:
            return default

    eje = (_f("morpho.axis_x"), _f("morpho.axis_y"), _f("morpho.axis_z", 1.0))
    if eje == (0.0, 0.0, 0.0):
        eje = (0.0, 0.0, 1.0)

    ramas = []
    try:
        from services.branch_origins import thaw_scan
        scan = thaw_scan(session_id)
        if scan is not None:
            ramas = list(scan.origins)
    except Exception as exc:  # noqa: BLE001 — el barrido es un extra, no un requisito
        logger.warning("Branch scan unavailable for the corridor: %s", exc)

    # La bola alrededor de la diana crece con el saco: en un aneurisma grande,
    # 6 mm fijos dejarían el propio domo contado como obstáculo.
    clearance = max(6.0, _f("morpho.max_diameter_mm") / 2.0 + 2.0)

    volume = spacing = None
    denso = _f("seg.threshold_lower")
    try:
        from services.mpr import _get_volume, ensure_volume_cached
        meta = ensure_volume_cached(session_id)
        volume = _get_volume(session_id)
        spacing = tuple(float(x) for x in meta["spacing"])
    except Exception as exc:  # noqa: BLE001
        logger.info("Volume not available for the corridor: %s", exc)

    a = assess_corridor(
        tuple(entry), tuple(target), poly,
        neck_axis=eje, branches=ramas, target_clearance_mm=clearance,
        volume=volume, spacing=spacing, dense_threshold=denso,
        is_subtracted=read_state(session_id, "seg.strategy", "") == "dsa",
    )
    return _corridor_out(a)


def _corridor_out(a) -> CorridorAssessmentOut:
    """La valoración del corredor, tal como sale por la API."""
    return CorridorAssessmentOut(
        radius_mm=a.radius_mm,
        vessels_crossed=[
            VesselCrossingOut(
                distance_from_entry_mm=v.distance_from_entry_mm,
                position=Position3D(x=v.position[0], y=v.position[1], z=v.position[2]),
                calibre_mm=v.calibre_mm, calibre_source=v.calibre_source,
            )
            for v in a.vessels_crossed
        ],
        nearest_branch_mm=a.nearest_branch_mm,
        nearest_branch_calibre_mm=a.nearest_branch_calibre_mm,
        dense_tissue_mm=a.dense_tissue_mm,
        dense_tissue_measurable=a.dense_tissue_measurable,
        verdict=a.verdict, verdict_reason=a.verdict_reason,
        findings=a.findings, assumptions=a.assumptions,
    )


@router.delete(
    "/trajectory/{session_id}",
    status_code=204,
    summary="Clear the surgical approach trajectory",
)
def clear_trajectory(session_id: str) -> None:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    # El veredicto se borra con los puntos. Dejarlo dejaría en el informe un
    # «corredor bloqueado» de una trayectoria que ya no existe.
    for k in ("entry_x", "entry_y", "entry_z", "target_x", "target_y", "target_z"):
        write_state(session_id, f"trajectory.{k}", "")
    clear_corridor_analysis(session_id)


#: El análisis del corredor tal como se guardó con la trayectoria.
CORRIDOR_KEY = "trajectory.corridor_json"
#: Todo lo que se midió contra la malla al guardar la trayectoria.
CORRIDOR_ANALYSIS_KEYS = (CORRIDOR_KEY, "trajectory.verdict",
                          "trajectory.verdict_reason", "trajectory.findings")


def clear_corridor_analysis(session_id: str) -> None:
    """Olvida lo medido sobre la malla; los puntos (del cirujano) se quedan.

    Lo llama quien cambia la malla (resegmentar, recortar, borrar): el
    veredicto guardado describía la malla de antes, y una sesión reanudada lo
    enseñaba como «Guardada ✓» —y el informe lo imprimía— aunque ahora un vaso
    cruzara el corredor.
    """
    for key in CORRIDOR_ANALYSIS_KEYS:
        write_state(session_id, key, "")


# ── Proponer corredores de abordaje ─────────────────────────────────────────── #

@router.post(
    "/trajectory/{session_id}/suggest",
    response_model=SuggestCorridorsResult,
    summary="Propose approach corridors that are clear and operable",
    description=(
        "Sweeps directions around the aneurysm and returns the ones that reach "
        "it without crossing a vessel AND could actually be operated.\n\n"
        "Only **vascular** tissue blocks: it is what the image separates "
        "reliably — bone shares its intensity range with contrast — and it is "
        "what was asked for.\n\n"
        "Two sectors are refused outright, because an approach through them "
        "does not exist: anything coming from below the axial plane (the neck "
        "or the skull base) and the face. Telling them apart needs the "
        "patient's orientation, which comes from the DICOM; without it nothing "
        "is proposed, because a corridor through the orbit cannot be ruled out.\n\n"
        "What is proposed is a DIRECTION, not a craniotomy: naming an approach "
        "would need the skull and the scalp segmented, and a 3DRA's "
        "reconstructed field does not even reach the scalp."
    ),
)
async def suggest_corridors(
    session_id: str, req: SuggestCorridorsRequest
) -> SuggestCorridorsResult:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    meshes = session_subdir(session_id, "meshes")
    vtp = meshes / "vessel_tree.vtp"
    if not vtp.exists():
        raise HTTPException(
            status_code=409,
            detail=("No hay malla segmentada. Sin ella no hay contra qué cruzar "
                    "un corredor, y proponer uno sería proponerlo a ciegas."))

    def _f(key: str, default: float = 0.0) -> float:
        raw = read_state(session_id, key, "")
        try:
            return float(raw) if raw != "" else default
        except ValueError:
            return default

    # La diana: lo que pida el cliente, el cuello marcado, o el candidato.
    if req.target is not None:
        objetivo = (req.target.x, req.target.y, req.target.z)
    else:
        objetivo = (_f("morpho.neck_origin_x"), _f("morpho.neck_origin_y"),
                    _f("morpho.neck_origin_z"))
        if objetivo == (0.0, 0.0, 0.0):
            from services.sessions import measured_candidate_centroid
            objetivo = measured_candidate_centroid(session_id) or (0.0, 0.0, 0.0)
        if objetivo == (0.0, 0.0, 0.0):
            raise HTTPException(
                status_code=409,
                detail=("No hay aneurisma al que apuntar: marca el cuello en "
                        "Morfometría, detecta un candidato, o pasa la diana."))

    # El cálculo corre en un proceso hijo: VTK abortó el worker de uvicorn dos
    # veces aquí, sin traza, sobre el Caso 3 a resolución completa, y con él se
    # caía la sesión de todo el que estuviera trabajando. En un hijo solo falla
    # esta petición, y la persona sabe que puede marcar el corredor a mano.
    try:
        return await asyncio.to_thread(
            run_isolated, _suggest_for_session, session_id, objetivo,
            req.radius_mm, req.top, timeout_s=SUGGEST_TIMEOUT_S,
        )
    except CalculoCaido as exc:
        logger.error("Sugerir corredor: el proceso hijo cayó (%s): %s", session_id, exc)
        raise HTTPException(status_code=500, detail=SUGGEST_FAILED_DETAIL) from exc


#: Lo que ve la persona si el cálculo del corredor muere o no acaba.
SUGGEST_FAILED_DETAIL = (
    "El cálculo del corredor falló en el servidor; la sesión no se ha perdido. "
    "Coloca la entrada y la diana a mano."
)
#: Un barrido sano tarda segundos; más de esto es un hijo colgado.
SUGGEST_TIMEOUT_S = 300.0


def _suggest_for_session(
    session_id: str, objetivo: tuple[float, float, float],
    radius_mm: float, top: int,
) -> SuggestCorridorsResult:
    """El barrido de corredores, tal como corre en el proceso hijo.

    Recibe solo datos sencillos y vuelve a leer del disco la malla, el volumen
    y la orientación: los objetos VTK no cruzan entre procesos.
    """
    from services.approach import (FACE_MAX_ELEVATION_DEG, MAX_INFERIOR_DEG,
                                   propose_corridors)
    from services.head_axes import axes_from_dicom

    vtp = session_subdir(session_id, "meshes") / "vessel_tree.vtp"

    def _f(key: str, default: float = 0.0) -> float:
        raw = read_state(session_id, key, "")
        try:
            return float(raw) if raw != "" else default
        except ValueError:
            return default

    ejes = axes_from_dicom(session_subdir(session_id, "dicom"),
                           read_state(session_id, "dicom.series_id", ""))

    ramas = []
    try:
        from services.branch_origins import thaw_scan
        scan = thaw_scan(session_id)
        if scan is not None:
            ramas = list(scan.origins)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Branch scan unavailable while proposing: %s", exc)

    volume = spacing = None
    try:
        from services.mpr import _get_volume, ensure_volume_cached
        meta = ensure_volume_cached(session_id)
        volume = _get_volume(session_id)
        spacing = tuple(float(x) for x in meta["spacing"])
    except Exception as exc:  # noqa: BLE001
        logger.info("Volume unavailable while proposing: %s", exc)

    eje_cuello = (_f("morpho.axis_x"), _f("morpho.axis_y"), _f("morpho.axis_z", 1.0))
    clearance = max(6.0, _f("morpho.max_diameter_mm") / 2.0 + 2.0)

    propuestas = propose_corridors(
        objetivo, read_vtp(vtp), ejes,
        radius_mm=radius_mm, target_clearance_mm=clearance,
        neck_axis=eje_cuello, branches=ramas, volume=volume, spacing=spacing,
        top=top,
    )

    return SuggestCorridorsResult(
        target=Position3D(x=objetivo[0], y=objetivo[1], z=objetivo[2]),
        axes_source=ejes.source, axes_note=ejes.note,
        rules=[
            f"Descartado todo lo que entra a más de {MAX_INFERIOR_DEG:.0f}° por "
            f"debajo del plano axial: eso es el cuello o la base.",
            f"Descartado el sector de la cara: dirección francamente anterior y "
            f"por debajo de {FACE_MAX_ELEVATION_DEG:.0f}° de elevación. Una "
            f"craneotomía frontal también es anterior, pero llega por encima del "
            f"reborde orbitario.",
            "Solo bloquea el tejido vascular. El hueso no se separa del contraste "
            "por intensidad, así que no se usa para descartar corredores.",
            "Se propone una dirección, no una craneotomía: confirma que esa "
            "entrada cae en una zona operable de este paciente.",
        ],
        proposals=[
            ProposedCorridorOut(
                entry=Position3D(x=p.entry[0], y=p.entry[1], z=p.entry[2]),
                direction=list(p.direction),
                depth_mm=p.depth_mm,
                description=p.description,
                entry_on_skin=p.entry_on_skin,
                corridor=_corridor_out(p.assessment),
            )
            for p in propuestas
        ],
    )


@router.get(
    "/trajectory/{session_id}",
    response_model=TrajectoryResult | None,
    summary="The approach trajectory stored in this session, if any",
    description=(
        "Returns the entry/target the surgeon established, its depth and "
        "incidence angle, and the corridor assessment stored when it was saved "
        "(the one the report prints; recomputed only for sessions saved before "
        "it was stored) — or null when none was marked.\n\n"
        "It exists because a resumed session used to come back WITHOUT it: the "
        "points were on disk and in the PDF, but the store was empty, so the "
        "viewer drew no corridor and the placement rehearsal silently fell back "
        "to its default approach. The established trajectory has to reach the "
        "rehearsal, or the video shows a manoeuvre nobody planned."
    ),
)
async def get_trajectory(session_id: str) -> "TrajectoryResult | None":
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    return stored_trajectory(session_id)


def stored_trajectory(session_id: str) -> "TrajectoryResult | None":
    """La trayectoria guardada con su ángulo, profundidad y corredor.

    El corredor es el que se guardó con «Guardar trayectoria» —el mismo cuyo
    veredicto imprime el informe—, sin volver a medirlo. Si hay malla y no hay
    análisis (la malla cambió después, o la sesión es de antes de guardarlo),
    vuelve sin corredor y con `stale`: medirlo aquí en silencio daría un
    veredicto que el informe no tiene.
    """
    tr = read_trajectory_state(session_id)
    if not tr:
        return None
    corridor = None
    raw = read_state(session_id, CORRIDOR_KEY, "")
    if raw:
        try:
            corridor = CorridorAssessmentOut.model_validate_json(raw)
        except ValueError:
            logger.warning("Corredor guardado ilegible en %s", session_id)
    hay_malla = (session_subdir(session_id, "meshes") / "vessel_tree.vtp").exists()
    return TrajectoryResult(
        entry=tr["entry"], target=tr["target"],
        depth_mm=tr["depth_mm"], angle_deg=tr["angle_deg"],
        corridor=corridor, stale=corridor is None and hay_malla,
    )
