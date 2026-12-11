"""La lista de dispositivos colocados de una sesión, con cuál es el plan.

La regla de «cuál es el plan» es la de `report_generator._chosen_devices`: solo
la familia igual a `devices.strategy` es el plan; el stent cuenta como
`stent_cl` si su tipo guardado es «centerline» y, si no, como `stent`; sin
estrategia marcada no hay plan que nombrar (`en_plan` es None).
"""
from __future__ import annotations

from models.plan import DeviceSummaryItem
from services.device_state import read_coils, read_stent
from services.numero import cifra_corta
from services.web_barril import etiqueta_web, leer_elegido


def _web(session_id: str) -> DeviceSummaryItem | None:
    """El WEB elegido (su talla del dimensionado), si lo hay.

    No es un dispositivo colocado en el 3D, pero sí puede ser el plan: la
    familia `web` de la estrategia.
    """
    elegido = leer_elegido(session_id)
    if elegido is None:
        return None
    from routers.devices import stored_strategy
    estrategia = stored_strategy(session_id)
    return DeviceSummaryItem(
        kind="web",
        label=etiqueta_web(elegido["shape"], elegido["width_mm"], elegido["height_mm"]),
        en_plan=None if estrategia is None else estrategia == "web")


def _etiqueta_stent(stent: dict) -> str:
    """«FD · 4,25 × 18,4 mm»; sin medidas, solo el nombre."""
    nombre = str(stent.get("name") or "Stent")
    d, largo = stent.get("diameter_mm"), stent.get("length_mm")
    if d and largo:
        return f"{nombre} · {cifra_corta(d)} × {cifra_corta(largo)} mm"
    return nombre


def resumen_dispositivos(session_id: str) -> list[DeviceSummaryItem]:
    """Los dispositivos colocados, en orden clips, coils, stent y WEB."""
    # Import tardío: `routers.devices` importa este módulo.
    from routers.devices import stored_placed_clips, stored_strategy

    estrategia = stored_strategy(session_id)

    def en_plan(familia: str) -> bool | None:
        return None if estrategia is None else estrategia == familia

    items: list[DeviceSummaryItem] = []
    placed = stored_placed_clips(session_id)
    for clip in (placed.clips if placed else []):
        items.append(DeviceSummaryItem(
            kind="clips", label=clip.name or clip.clip_id, en_plan=en_plan("clips")))
    for coil in read_coils(session_id):
        items.append(DeviceSummaryItem(
            kind="coils", label=str(coil.get("name") or "Coil"), en_plan=en_plan("coils")))
    stent = read_stent(session_id)
    if stent:
        familia = "stent_cl" if stent.get("kind") == "centerline" else "stent"
        d = stent.get("diameter_mm")
        largo = stent.get("length_mm")
        cob = stent.get("coverage_pct")
        items.append(DeviceSummaryItem(
            kind=familia, label=_etiqueta_stent(stent), en_plan=en_plan(familia),
            diameter_mm=float(d) if isinstance(d, (int, float)) and d > 0 else None,
            length_mm=float(largo) if isinstance(largo, (int, float)) and largo > 0 else None,
            coverage_pct=float(cob) if isinstance(cob, (int, float)) and cob >= 0 else None))
    web = _web(session_id)
    if web is not None:
        items.append(web)
    return items
