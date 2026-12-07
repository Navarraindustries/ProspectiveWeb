/* La galería de capturas del caso.

   Lo que se defiende: que la imagen se pide con credenciales (nunca un `src`
   a pelo contra un endpoint autenticado), que el nombre del fichero que se
   descarga no lleva datos del paciente, y que las URL de objeto se sueltan
   al desmontar — son memoria del navegador y una lista abierta veinte veces
   las acumula. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

const listCaptures = vi.fn();
const captureObjectUrl = vi.fn();
const deleteCapture = vi.fn();
vi.mock("../api/client", () => ({
  api: {
    listCaptures: (...a: unknown[]) => listCaptures(...a),
    captureObjectUrl: (...a: unknown[]) => captureObjectUrl(...a),
    renameCapture: vi.fn(),
    deleteCapture: (...a: unknown[]) => deleteCapture(...a),
  },
}));

import { CaptureGallery, downloadName, etiquetaPaso, humanSize } from "./CaptureGallery";
import { simularPantalla } from "../test/pantalla";
import { ICON_NAMES, Icon } from "./Icon";

const fila = (over = {}) => ({
  id: 7, imaging_study_id: 2, case_id: 3, patient_id: 4, session_id: "s1",
  step: "morpho", label: "Morfometría · plano de cuello",
  width: 1600, height: 900, size_bytes: 512000,
  created_at: "2026-09-27T22:31:00", created_by: "juan.medico",
  image_url: "/api/captures/7/image", state: {}, ...over,
});

beforeEach(() => {
  listCaptures.mockReset().mockResolvedValue([fila()]);
  captureObjectUrl.mockReset().mockResolvedValue("blob:captura-7");
  deleteCapture.mockReset().mockResolvedValue(undefined);
});

describe("la galería", () => {
  it("pide las capturas del paciente y las enseña", async () => {
    render(<CaptureGallery patientId={4} />);
    expect(await screen.findByText("Morfometría · plano de cuello")).toBeInTheDocument();
    expect(listCaptures).toHaveBeenCalledWith({ imagingStudyId: undefined, caseId: undefined, patientId: 4 });
  });

  it("la imagen va por blob, no por src contra el endpoint", async () => {
    // Un `src="/api/captures/7/image"` no lleva la cabecera Authorization: se
    // vería un hueco roto, o peor, obligaría a abrir el endpoint.
    render(<CaptureGallery patientId={4} />);
    await waitFor(() => expect(captureObjectUrl).toHaveBeenCalledWith(7));
    const img = await screen.findByAltText<HTMLImageElement>("Morfometría · plano de cuello");
    expect(img.src).toBe("blob:captura-7");
  });

  it("sin capturas explica cómo se hacen, en vez de quedarse en blanco", async () => {
    listCaptures.mockResolvedValue([]);
    render(<CaptureGallery patientId={4} />);
    expect(await screen.findByText(
      "Todavía no hay capturas. El botón «Captura» del visor guarda aquí la vista cuando la sesión tiene un estudio archivado; si no, la descarga.",
    )).toBeInTheDocument();
  });

  it("suelta las URL de objeto al desmontar", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const { unmount } = render(<CaptureGallery patientId={4} />);
    await waitFor(() => expect(captureObjectUrl).toHaveBeenCalled());
    await screen.findByAltText("Morfometría · plano de cuello");
    unmount();
    expect(revoke).toHaveBeenCalledWith("blob:captura-7");
    revoke.mockRestore();
  });

  it("un fallo al listar se dice, no se traga", async () => {
    listCaptures.mockRejectedValue(new Error("sin conexión"));
    render(<CaptureGallery patientId={4} />);
    expect(await screen.findByText(/sin conexión/)).toBeInTheDocument();
  });
});

describe("el nombre del fichero descargado", () => {
  it("lleva fecha y rótulo, y ni un dato del paciente", () => {
    // El PNG se reenvía sin pensarlo; el nombre del fichero viaja con él.
    const n = downloadName({ id: 7, label: "Morfometría · plano de cuello", created_at: "2026-09-27T22:31:00" },
      { timeZone: "UTC" });
    expect(n).toBe("prospective-20260927-2231-morfometria-plano-de-cuello.png");
    expect(n).not.toMatch(/hernandez|tannia|3245/i);
  });

  it("el sello es la hora de quien mira, no la del servidor leída como local", () => {
    // El servidor manda UTC sin zona: las 03:31 del 28 en UTC son las 22:31 del
    // 27 en Bogotá, la misma hora que enseña la galería.
    expect(downloadName({ id: 7, label: "x", created_at: "2026-09-28T03:31:00" },
      { timeZone: "America/Bogota" })).toBe("prospective-20260927-2231-x.png");
  });

  it("aguanta un rótulo raro o vacío", () => {
    expect(downloadName({ id: 9, label: "", created_at: "2026-09-27T22:31:00" })).toMatch(/-captura\.png$/);
    expect(downloadName({ id: 9, label: "///", created_at: "fecha mala" })).toBe("prospective-9-captura.png");
  });
});

describe("el peso", () => {
  it("se lee de un vistazo", () => {
    expect(humanSize(512000)).toBe("500 KB");
    expect(humanSize(2_400_000)).toBe("2,4 MB");
    expect(humanSize(0)).toBe("");
  });
});

describe("grabaciones en la galería", () => {
  const video = () => fila({ id: 9, label: "Giro del domo", media_type: "video/mp4", duration_s: 65,
                             video_url: "/api/captures/9/video", image_url: "", size_bytes: 12_000_000 });

  it("no descarga el vídeo al abrir la galería: pesa megas", async () => {
    listCaptures.mockResolvedValue([video()]);
    render(<CaptureGallery patientId={4} />);
    expect(await screen.findByText("Giro del domo")).toBeInTheDocument();
    expect(screen.getByTitle("Reproducir la grabación")).toHaveTextContent("1:05");
    expect(captureObjectUrl).not.toHaveBeenCalled();
  });

  it("al darle a reproducir lo pide con credenciales y lo enseña", async () => {
    const { api } = await import("../api/client");
    (api as unknown as { recordingObjectUrl: (id: number) => Promise<string> }).recordingObjectUrl = vi.fn().mockResolvedValue("blob:video-9");
    listCaptures.mockResolvedValue([video()]);
    const { container } = render(<CaptureGallery patientId={4} />);
    (await screen.findByTitle("Reproducir la grabación")).click();
    await waitFor(() => expect(container.querySelector("video")?.getAttribute("src")).toBe("blob:video-9"));
  });

  it("el fichero sale con su extensión de vídeo", () => {
    expect(downloadName({ ...video(), media_type: "video/mp4" })).toMatch(/\.mp4$/);
    expect(downloadName({ ...video(), media_type: "video/webm" })).toMatch(/\.webm$/);
    expect(downloadName(fila())).toMatch(/\.png$/);
  });
});

/* F1-3: la ✕ borraba la captura al primer clic, sin aviso ni deshacer. */
describe("«Borrar esta captura»", () => {
  it("abre la confirmación y no borra hasta confirmar", async () => {
    render(<CaptureGallery patientId={4} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Eliminar la captura «/ }));
    expect(screen.getByRole("alertdialog", { name: "¿Eliminar la captura?" })).toBeInTheDocument();
    expect(deleteCapture).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Eliminar captura" }));
    await waitFor(() => expect(deleteCapture).toHaveBeenCalledWith(7));
    await waitFor(() => expect(screen.queryByText("Morfometría · plano de cuello")).toBeNull());
  });

  it("«Cancelar» la deja donde estaba", async () => {
    render(<CaptureGallery patientId={4} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Eliminar la captura «/ }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(deleteCapture).not.toHaveBeenCalled();
    expect(screen.getByText("Morfometría · plano de cuello")).toBeInTheDocument();
  });
});

const pathDe = (n: string) => render(<Icon name={n as never} />).container.querySelector("path")!.getAttribute("d");

describe("la ficha de capturas (A40)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("un solo título: la galería no repite «Capturas (N)»", async () => {
    render(<CaptureGallery patientId={4} />);
    await screen.findByText("Morfometría · plano de cuello");
    expect(screen.queryByText(/^Capturas \(/i)).toBeNull();
  });

  it("el paso en castellano, no el código", async () => {
    listCaptures.mockResolvedValue([fila({ step: "detect" })]);
    render(<CaptureGallery patientId={4} />);
    expect(await screen.findByText("Detección")).toBeInTheDocument();
    expect(screen.queryByText("detect")).toBeNull();
    expect(etiquetaPaso("detect")).toBe("Detección");
    expect(etiquetaPaso("xyz")).toBe("xyz");
    expect(etiquetaPaso("video")).toBe("Vídeo del caso");
  });

  it("Descargar con icono de descarga y borrar con nombre y confirmación", async () => {
    listCaptures.mockResolvedValue([fila({ label: "Vista 1" })]);
    render(<CaptureGallery patientId={4} />);
    const descargar = await screen.findByRole("button", { name: "Descargar" });
    expect(ICON_NAMES).toContain("EXPORT");
    expect(descargar.querySelector("path")!.getAttribute("d")).toBe(pathDe("EXPORT"));
    expect(descargar.querySelector("path")!.getAttribute("d")).not.toBe(pathDe("STEP_EXPORT"));
    const borrar = screen.getByRole("button", { name: "Eliminar la captura «Vista 1»" });
    expect(borrar).toHaveAttribute("data-variant", "destructive-ghost");
    expect(borrar.textContent).not.toContain("✕");
    fireEvent.click(borrar);
    expect(screen.getByRole("alertdialog", { name: "¿Eliminar la captura?" })).toBeInTheDocument();
  });

  it("la rejilla nunca desborda a 360 px", async () => {
    simularPantalla(360);
    const { container } = render(<CaptureGallery patientId={4} />);
    await screen.findByText("Morfometría · plano de cuello");
    const rejilla = Array.from(container.querySelectorAll<HTMLElement>("div"))
      .find((d) => d.style.gridTemplateColumns !== "");
    expect(rejilla!.style.gridTemplateColumns).toBe("repeat(auto-fill, minmax(min(190px, 100%), 1fr))");
  });
});
