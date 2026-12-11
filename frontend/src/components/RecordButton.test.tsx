/* El botón «Grabar» del topbar.

   Lo que se defiende: que al parar el vídeo SIEMPRE se descarga, que además
   se guarda en el caso cuando hay estudio archivado, que sin estudio lo dice
   en vez de callarse, y que sin visor no se puede empezar. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const saveRecording = vi.fn();
vi.mock("../api/client", () => ({ api: { saveRecording: (...a: unknown[]) => saveRecording(...a) } }));

let planning: Record<string, unknown> = {};
vi.mock("../store/planning", () => ({ usePlanning: () => planning }));

const stop = vi.fn();
const startRecording = vi.fn();
vi.mock("../vtk/viewerRecorder", async (orig) => ({
  ...(await orig<typeof import("../vtk/viewerRecorder")>()),
  startRecording: (...a: unknown[]) => startRecording(...a),
}));

import { RecordButton, formatElapsed } from "./RecordButton";

const resultado = (over = {}) => ({
  blob: new Blob(["v"], { type: "video/mp4" }), mimeType: "video/mp4",
  durationS: 12.3, width: 1280, height: 720, hitLimit: false, ...over,
});

beforeEach(() => {
  saveRecording.mockReset().mockResolvedValue({ id: 1 });
  stop.mockReset().mockResolvedValue(resultado());
  startRecording.mockReset().mockReturnValue({ stop, elapsedMs: () => 12_300, mimeType: "video/mp4" });
  planning = {
    viewerRecording: { read: () => null, state: () => ({ candidate_id: "cand-001" }) },
    imagingStudyId: 5, sessionId: "s1",
  };
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

describe("el botón de grabar", () => {
  it("solo con icono (≤ 1366 px): «Grabar» es su nombre y su tooltip explica; grabando, el contador sigue a la vista", async () => {
    render(<RecordButton step="morpho" onMessage={vi.fn()} soloIcono />);
    const b = screen.getByRole("button", { name: "Grabar" });
    expect(b.textContent).toBe("");
    expect(b.getAttribute("title")).toMatch(/^Graba el visor en video/);
    fireEvent.click(b);
    expect((await screen.findByRole("button", { name: /Detener/ })).textContent).toContain("● 00:");
  });

  it("sin visor no deja empezar", () => {
    planning.viewerRecording = null;
    render(<RecordButton step="morpho" onMessage={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Grabar/ })).toBeDisabled();
  });

  it("con la comparación abierta no deja empezar y dice que hay que salir", () => {
    planning.comparacion = { familia: "fd" };
    render(<RecordButton step="devices" onMessage={vi.fn()} />);
    const b = screen.getByRole("button", { name: /Grabar/ });
    expect(b).toBeDisabled();
    expect(b.getAttribute("title")).toBe("Sal de la comparación para grabar el visor");
  });

  it("al parar descarga y guarda en el caso, con el estado del visor", async () => {
    const onMessage = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<RecordButton step="morpho" onMessage={onMessage} />);
    fireEvent.click(screen.getByRole("button", { name: /Grabar/ }));
    expect(startRecording).toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: /Detener/ }));
    await waitFor(() => expect(saveRecording).toHaveBeenCalled());
    expect(click).toHaveBeenCalled();                        // descargado
    const [blob, meta] = saveRecording.mock.calls[0];
    expect(blob).toBeInstanceOf(Blob);
    expect(meta).toMatchObject({ imaging_study_id: 5, step: "morpho", duration_s: 12.3, state: { candidate_id: "cand-001" } });
    await waitFor(() => expect(onMessage).toHaveBeenLastCalledWith(expect.objectContaining({ tone: "ok" })));
  });

  it("sin estudio archivado descarga igual y dice que no quedó en el caso", async () => {
    planning.imagingStudyId = null;
    const onMessage = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<RecordButton step="morpho" onMessage={onMessage} />);
    fireEvent.click(screen.getByRole("button", { name: /Grabar/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Detener/ }));
    await waitFor(() => expect(onMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ tone: "info", text: expect.stringContaining("No queda en la ficha porque la sesión no tiene caso: «Archivar en un caso».") })));
    // El aviso nombra el archivo, para encontrarlo entre las descargas.
    expect(onMessage.mock.lastCall?.[0].text).toMatch(/como «prospective-\d{8}-\d{6}\.(webm|mp4)»/);
    expect(saveRecording).not.toHaveBeenCalled();
  });

  it("el tooltip de parar solo promete el caso cuando lo hay", async () => {
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    planning.imagingStudyId = null;
    const { unmount } = render(<RecordButton step="morpho" onMessage={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Grabar/ }));
    expect((await screen.findByRole("button", { name: /Detener/ })).getAttribute("title")).toBe("Parar y descargar");
    unmount();
    planning.imagingStudyId = 5;
    render(<RecordButton step="morpho" onMessage={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Grabar/ }));
    expect((await screen.findByRole("button", { name: /Detener/ })).getAttribute("title")).toBe("Parar y descargar; queda también en el caso");
  });

  it("si el navegador no sabe grabar, lo dice", () => {
    startRecording.mockImplementation(() => { throw new Error("Este navegador no puede grabar video."); });
    const onMessage = vi.fn();
    render(<RecordButton step="morpho" onMessage={onMessage} />);
    fireEvent.click(screen.getByRole("button", { name: /Grabar/ }));
    expect(onMessage).toHaveBeenLastCalledWith({ tone: "err", text: "Este navegador no puede grabar video." });
  });

  it("al desmontar grabando, cierra y entrega el vídeo", async () => {
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const { unmount } = render(<RecordButton step="morpho" onMessage={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Grabar/ }));
    await screen.findByRole("button", { name: /Detener/ });
    await act(async () => { unmount(); });
    expect(stop).toHaveBeenCalled();
  });

  it("el contador en minutos y segundos", () => {
    expect(formatElapsed(0)).toBe("00:00");
    expect(formatElapsed(65_400)).toBe("01:05");
  });
});
