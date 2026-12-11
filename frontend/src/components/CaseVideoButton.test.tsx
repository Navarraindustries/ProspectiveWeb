/* El botón «Vídeo del caso» del topbar.

   Lo que se defiende: que al terminar se descarga y se guarda en el caso, que
   si guardar falla la descarga se hace igual y se avisa, que sin estudio solo
   se descarga, que Esc no entrega nada, que sin grabación de vídeo en el
   navegador no se empieza a preparar, y que con avisos no se graba sin
   confirmarlo. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("../vtk/videoDirector", () => ({ duracionTotalMs: () => 10_000 }));

import { CaseVideoButton } from "./CaseVideoButton";
import { VERSION_NAVARRO } from "../vtk/versionVideo";

const resultado = (over = {}) => ({
  blob: new Blob(["v"], { type: "video/mp4" }), mimeType: "video/mp4",
  durationS: 10, width: 1920, height: 1080, hitLimit: false, ...over,
});

const preparar = vi.fn();
const cancelar = vi.fn();
const fuente = vi.fn();
const confirmar = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  saveRecording.mockReset().mockResolvedValue({ id: 1 });
  stop.mockReset().mockResolvedValue(resultado());
  startRecording.mockReset().mockReturnValue({ stop, elapsedMs: () => 3_000, mimeType: "video/mp4" });
  preparar.mockReset().mockResolvedValue({ guion: [], poses: {}, aplicar: vi.fn(), avisos: [] });
  cancelar.mockReset();
  fuente.mockReset().mockReturnValue({ read: () => null });
  confirmar.mockReset().mockResolvedValue(true);
  planning = { caseVideo: { preparar, fuente, cancelar, confirmar }, imagingStudyId: 5, sessionId: "s1", segmentation: { mesh_url: "/data/s1/meshes/vessel_tree.vtp" } };
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const pulsar = () => fireEvent.click(screen.getByRole("button", { name: /Vídeo del caso/ }));
const clic = () => vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

describe("el botón «Vídeo del caso»", () => {
  it("deshabilitado sin malla o sin caseVideo", () => {
    planning.caseVideo = null;
    render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => true} />);
    expect(screen.getByRole("button", { name: /Vídeo del caso/ })).toBeDisabled();
  });

  // Revisión final (menor 7): «activo con malla cargada».
  it("deshabilitado sin malla de vasos aunque el visor esté listo", () => {
    planning.segmentation = null;
    render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => true} />);
    const b = screen.getByRole("button", { name: /Vídeo del caso/ });
    expect(b).toBeDisabled();
    expect(b.getAttribute("title")).toMatch(/malla de vasos/);
    fireEvent.click(b);
    expect(preparar).not.toHaveBeenCalled();
  });

  it("los motivos del vídeo del caso siguen diciendo «el vídeo del caso»", () => {
    planning.caseVideo = null;
    const { unmount } = render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => true} />);
    expect(screen.getByRole("button", { name: /Vídeo del caso/ }).getAttribute("title"))
      .toBe("Abre un paso con el visor 3D para generar el vídeo del caso");
    unmount();
  });

  it("sin grabación de vídeo en el navegador queda deshabilitado con el motivo y no prepara", () => {
    render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => false} />);
    const b = screen.getByRole("button", { name: /Vídeo del caso/ });
    expect(b).toBeDisabled();
    expect(b.getAttribute("title")).toMatch(/no puede grabar video/);
    fireEvent.click(b);
    expect(preparar).not.toHaveBeenCalled();
  });

  it("al terminar descarga y guarda en el caso", async () => {
    const onMessage = vi.fn();
    const click = clic();
    render(<CaseVideoButton onMessage={onMessage} soportaGrabar={() => true} />);
    pulsar();
    expect(await screen.findByRole("button", { name: /Grabando 0:00 \/ 0:10/ })).toBeTruthy();
    expect(startRecording.mock.calls[0][1]).toMatchObject({ width: 1920, bitsPerSecond: 6_000_000, maxMs: 12_000 });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await waitFor(() => expect(saveRecording).toHaveBeenCalled());
    expect(click).toHaveBeenCalled();
    expect(cancelar).toHaveBeenCalled();
    const [, meta] = saveRecording.mock.calls[0];
    expect(meta).toMatchObject({ imaging_study_id: 5, session_id: "s1", width: 1920, height: 1080, duration_s: 10 });
    expect(meta.label).toMatch(/^Vídeo del caso · /);
    await waitFor(() => expect(onMessage).toHaveBeenLastCalledWith(expect.objectContaining({ tone: "ok" })));
  });

  it("el nombre descargado empieza por prospective-", async () => {
    const nombres: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { nombres.push(this.download); });
    render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => true} />);
    pulsar();
    await screen.findByRole("button", { name: /Grabando/ });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await waitFor(() => expect(nombres.length).toBe(1));
    expect(nombres[0]).toMatch(/^prospective-/);
  });

  it("si guardar falla, descarga igual y avisa", async () => {
    saveRecording.mockRejectedValue(new Error("413"));
    const onMessage = vi.fn();
    const click = clic();
    render(<CaseVideoButton onMessage={onMessage} soportaGrabar={() => true} />);
    pulsar();
    await screen.findByRole("button", { name: /Grabando/ });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await waitFor(() => expect(onMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ tone: "err", text: expect.stringContaining("No se pudo guardar en el caso") })));
    expect(click).toHaveBeenCalled();
  });

  it("Esc cancela sin descargar ni guardar", async () => {
    const click = clic();
    render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => true} />);
    pulsar();
    await screen.findByRole("button", { name: /Grabando/ });
    fireEvent.keyDown(window, { key: "Escape" });
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(cancelar).toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
    expect(saveRecording).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Vídeo del caso/ })).not.toBeDisabled();
  });

  it("Esc preparando cancela y, aunque preparar termine después, no graba", async () => {
    let fin!: (v: unknown) => void;
    preparar.mockReturnValue(new Promise((r) => { fin = r; }));
    render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => true} />);
    pulsar();
    expect(screen.getByRole("button", { name: /Preparando/ })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await act(async () => { fin({ guion: [], poses: {}, aplicar: vi.fn(), avisos: [] }); });
    expect(startRecording).not.toHaveBeenCalled();
    expect(cancelar).toHaveBeenCalled();
  });

  it("si el visor corta el vídeo (alCancelar), no se entrega nada", async () => {
    const click = clic();
    render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => true} />);
    pulsar();
    await screen.findByRole("button", { name: /Grabando/ });
    act(() => { preparar.mock.calls[0][0](); });
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(click).not.toHaveBeenCalled();
    expect(saveRecording).not.toHaveBeenCalled();
  });

  it("si preparar rechaza, muestra el mensaje", async () => {
    preparar.mockRejectedValue(new Error("Abre la vista 3D para grabar el vídeo del caso."));
    const onMessage = vi.fn();
    render(<CaseVideoButton onMessage={onMessage} soportaGrabar={() => true} />);
    pulsar();
    await waitFor(() => expect(onMessage).toHaveBeenLastCalledWith({ tone: "err", text: "Abre la vista 3D para grabar el vídeo del caso." }));
  });

  it("sin estudio de imagen solo descarga", async () => {
    planning.imagingStudyId = null;
    const onMessage = vi.fn();
    const click = clic();
    render(<CaseVideoButton onMessage={onMessage} soportaGrabar={() => true} />);
    pulsar();
    await screen.findByRole("button", { name: /Grabando/ });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await waitFor(() => expect(onMessage).toHaveBeenLastCalledWith(expect.objectContaining({ tone: "info" })));
    expect(click).toHaveBeenCalled();
    expect(saveRecording).not.toHaveBeenCalled();
  });

  it("desmontar preparando cancela: aunque preparar termine después, no graba", async () => {
    let fin!: (v: unknown) => void;
    preparar.mockReturnValue(new Promise((r) => { fin = r; }));
    const { unmount } = render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => true} />);
    pulsar();
    unmount();
    expect(cancelar).toHaveBeenCalled();
    await act(async () => { fin({ guion: [], poses: {}, aplicar: vi.fn(), avisos: [] }); });
    expect(startRecording).not.toHaveBeenCalled();
  });

  it("desmontar grabando no descarga ni guarda, y sale del modo vídeo", async () => {
    const click = clic();
    const { unmount } = render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => true} />);
    pulsar();
    await screen.findByRole("button", { name: /Grabando/ });
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(cancelar).toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
    expect(saveRecording).not.toHaveBeenCalled();
  });

  it("Esc con la parada ya pedida no entrega nada", async () => {
    let fin!: (v: unknown) => void;
    stop.mockReturnValue(new Promise((r) => { fin = r; }));
    const click = clic();
    render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => true} />);
    pulsar();
    await screen.findByRole("button", { name: /Grabando/ });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    fireEvent.keyDown(window, { key: "Escape" });
    await act(async () => { fin(resultado()); });
    expect(click).not.toHaveBeenCalled();
    expect(saveRecording).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Vídeo del caso/ })).not.toBeDisabled();
  });

  it("Esc con la descarga hecha y el guardado en curso no cancela: avisa del guardado y el botón sigue ocupado", async () => {
    let fin!: (v: unknown) => void;
    saveRecording.mockReturnValue(new Promise((r) => { fin = r; }));
    const onMessage = vi.fn();
    const click = clic();
    render(<CaseVideoButton onMessage={onMessage} soportaGrabar={() => true} />);
    pulsar();
    await screen.findByRole("button", { name: /Grabando/ });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await waitFor(() => expect(saveRecording).toHaveBeenCalled());
    expect(click).toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onMessage).not.toHaveBeenCalledWith(expect.objectContaining({ text: "Vídeo del caso cancelado." }));
    expect(screen.getByRole("button", { name: /Guardando/ })).toBeDisabled();
    await act(async () => { fin({ id: 1 }); });
    await waitFor(() => expect(onMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ tone: "ok", text: expect.stringContaining("guardado en el caso") })));
    expect(screen.getByRole("button", { name: /Vídeo del caso/ })).not.toBeDisabled();
  });

  it("si la descarga lanza, el botón vuelve a estar libre, avisa y aún guarda en el caso", async () => {
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => { throw new Error("sin memoria"); });
    const onMessage = vi.fn();
    render(<CaseVideoButton onMessage={onMessage} soportaGrabar={() => true} />);
    pulsar();
    await screen.findByRole("button", { name: /Grabando/ });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await waitFor(() => expect(onMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ tone: "err", text: expect.stringContaining("no se pudo descargar") })));
    expect(saveRecording).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Vídeo del caso/ })).not.toBeDisabled();
  });

  it("tras un error al guardar, el siguiente clic empieza una vuelta limpia", async () => {
    saveRecording.mockRejectedValueOnce(new Error("red"));
    clic();
    const onMessage = vi.fn();
    render(<CaseVideoButton onMessage={onMessage} soportaGrabar={() => true} />);
    pulsar();
    await screen.findByRole("button", { name: /Grabando/ });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await waitFor(() => expect(onMessage).toHaveBeenLastCalledWith(expect.objectContaining({ tone: "err" })));
    pulsar();
    expect(preparar).toHaveBeenCalledTimes(2);
    await screen.findByRole("button", { name: /Grabando/ });
    // Esc de la segunda vuelta SÍ cancela (la entrega anterior no la bloquea).
    fireEvent.keyDown(window, { key: "Escape" });
    expect(cancelar).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Vídeo del caso/ })).not.toBeDisabled();
  });

  // Petición de Santiago (06-12, S2): aviso antes de grabar.
  describe("con avisos antes de grabar", () => {
    const AVISOS = ["El clip «Clip T3» atraviesa un vaso. Alinéalo con el abordaje y vuelve a colocarlo para que el vídeo lo enseñe limpio."];
    /** `confirmar` queda abierta hasta que la prueba responde (como «Grabar igualmente» o «Volver y arreglarlo» en la capa del vídeo). */
    const confirmacionAbierta = () => {
      let responder!: (grabar: boolean) => void;
      confirmar.mockImplementation(() => new Promise<boolean>((r) => { responder = r; }));
      preparar.mockResolvedValue({ guion: [], poses: {}, aplicar: vi.fn(), avisos: AVISOS });
      return { responder: (g: boolean) => responder(g) };
    };

    it("no graba hasta «Grabar igualmente»", async () => {
      const c = confirmacionAbierta();
      render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => true} />);
      pulsar();
      await waitFor(() => expect(confirmar).toHaveBeenCalledWith(AVISOS));
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(startRecording).not.toHaveBeenCalled();
      expect(cancelar).not.toHaveBeenCalled();
      await act(async () => { c.responder(true); });
      expect(await screen.findByRole("button", { name: /Grabando/ })).toBeTruthy();
      expect(startRecording).toHaveBeenCalledTimes(1);
    });

    it("«Volver y arreglarlo» cancela sin grabar ni entregar", async () => {
      const c = confirmacionAbierta();
      const onMessage = vi.fn();
      const click = clic();
      render(<CaseVideoButton onMessage={onMessage} soportaGrabar={() => true} />);
      pulsar();
      await waitFor(() => expect(confirmar).toHaveBeenCalled());
      await act(async () => { c.responder(false); });
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(startRecording).not.toHaveBeenCalled();
      expect(cancelar).toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
      expect(saveRecording).not.toHaveBeenCalled();
      expect(onMessage).toHaveBeenLastCalledWith({ tone: "info", text: "Vídeo del caso cancelado." });
      expect(screen.getByRole("button", { name: /Vídeo del caso/ })).not.toBeDisabled();
    });

    it("Esc con la confirmación abierta cancela, y una respuesta tardía no graba", async () => {
      const c = confirmacionAbierta();
      const click = clic();
      render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => true} />);
      pulsar();
      await waitFor(() => expect(confirmar).toHaveBeenCalled());
      fireEvent.keyDown(window, { key: "Escape" });
      expect(cancelar).toHaveBeenCalled();
      await act(async () => { c.responder(true); });
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(startRecording).not.toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
      expect(saveRecording).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: /Vídeo del caso/ })).not.toBeDisabled();
    });

    it("desmontar con la confirmación abierta cancela y no graba", async () => {
      const c = confirmacionAbierta();
      const { unmount } = render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => true} />);
      pulsar();
      await waitFor(() => expect(confirmar).toHaveBeenCalled());
      unmount();
      expect(cancelar).toHaveBeenCalled();
      await act(async () => { c.responder(true); });
      expect(startRecording).not.toHaveBeenCalled();
    });

    it("sin avisos graba directo, sin preguntar", async () => {
      render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => true} />);
      pulsar();
      await screen.findByRole("button", { name: /Grabando/ });
      expect(confirmar).not.toHaveBeenCalled();
      expect(startRecording).toHaveBeenCalledTimes(1);
    });
  });
});

describe("el botón «Vídeo Navarro»", () => {
  const navarro = (extra = {}) => render(<CaseVideoButton version={VERSION_NAVARRO} onMessage={vi.fn()} soportaGrabar={() => true} {...extra} />);
  const pulsarN = () => fireEvent.click(screen.getByRole("button", { name: /Vídeo Navarro/ }));
  const conClip = () => { planning.placedClips = [{}]; planning.setVideoEnCurso = vi.fn(); planning.videoEnCurso = null; };

  it("sin malla de vasos o sin visor, el motivo nombra el vídeo Navarro", () => {
    planning.segmentation = null;
    const { unmount } = navarro();
    expect(screen.getByRole("button", { name: /Vídeo Navarro/ }).getAttribute("title"))
      .toBe("Segmenta o carga la malla de vasos para generar el vídeo Navarro");
    unmount();
  });

  it("sin visor 3D, el motivo nombra el vídeo Navarro", () => {
    planning.caseVideo = null;
    navarro();
    expect(screen.getByRole("button", { name: /Vídeo Navarro/ }).getAttribute("title"))
      .toBe("Abre un paso con el visor 3D para generar el vídeo Navarro");
  });

  it("navarro sin clips colocados: desactivado con su motivo", () => {
    planning.placedClips = [];
    navarro();
    const b = screen.getByRole("button", { name: /Vídeo Navarro/ });
    expect(b).toBeDisabled();
    expect(b.getAttribute("title")).toBe("Coloca un clip para grabar el vídeo Navarro");
  });

  it("navarro llama a preparar con VERSION_NAVARRO", async () => {
    conClip();
    navarro();
    pulsarN();
    await screen.findByRole("button", { name: /Grabando/ });
    expect(preparar).toHaveBeenCalledWith(expect.any(Function), VERSION_NAVARRO);
  });

  it("navarro descarga prospective-navarro-… y guarda con etiqueta «Vídeo Navarro · …»", async () => {
    conClip();
    const nombres: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { nombres.push(this.download); });
    const onMessage = vi.fn();
    navarro({ onMessage });
    pulsarN();
    await screen.findByRole("button", { name: /Grabando/ });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await waitFor(() => expect(saveRecording).toHaveBeenCalled());
    expect(nombres[0]).toMatch(/^prospective-navarro-\d{8}-\d{6}\.mp4$/);
    expect(saveRecording.mock.calls[0][1].label).toMatch(/^Vídeo Navarro · /);
    await waitFor(() => expect(onMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ tone: "ok", text: expect.stringContaining("Vídeo Navarro de ") })));
  });

  it("navarro usa listo.totalMs para maxMs y para la entrega", async () => {
    conClip();
    preparar.mockResolvedValue({ guion: [], poses: {}, aplicar: vi.fn(), avisos: [], totalMs: 20_000 });
    clic();
    navarro();
    pulsarN();
    expect(await screen.findByRole("button", { name: /Grabando 0:00 \/ 0:20/ })).toBeTruthy();
    expect(startRecording.mock.calls[0][1]).toMatchObject({ maxMs: 22_000 });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(saveRecording).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await waitFor(() => expect(saveRecording).toHaveBeenCalled());
  });

  it("con videoEnCurso del otro, desactivado con «Espera a que termine el otro vídeo»", () => {
    conClip();
    planning.videoEnCurso = "caso";
    navarro();
    const b = screen.getByRole("button", { name: /Vídeo Navarro/ });
    expect(b).toBeDisabled();
    expect(b.getAttribute("title")).toBe("Espera a que termine el otro vídeo");
  });

  it("el botón del caso también espera si graba Navarro", () => {
    planning.videoEnCurso = "navarro";
    render(<CaseVideoButton onMessage={vi.fn()} soportaGrabar={() => true} />);
    const b = screen.getByRole("button", { name: /Vídeo del caso/ });
    expect(b).toBeDisabled();
    expect(b.getAttribute("title")).toBe("Espera a que termine el otro vídeo");
  });

  it("al empezar pone videoEnCurso y al terminar o cancelar lo deja en null", async () => {
    conClip();
    const set = planning.setVideoEnCurso as ReturnType<typeof vi.fn>;
    clic();
    const { unmount } = navarro();
    pulsarN();
    await screen.findByRole("button", { name: /Grabando/ });
    expect(set).toHaveBeenCalledWith("navarro");
    planning.videoEnCurso = "navarro";
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await waitFor(() => expect(set).toHaveBeenLastCalledWith(null));
    unmount();

    set.mockClear();
    planning.videoEnCurso = null;
    navarro();
    pulsarN();
    await screen.findByRole("button", { name: /Grabando/ });
    planning.videoEnCurso = "navarro";
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(set).toHaveBeenLastCalledWith(null));
  });

  it("si preparar falla, el mensaje dice «vídeo Navarro» con su mayúscula", async () => {
    conClip();
    preparar.mockRejectedValue("fallo");
    const onMessage = vi.fn();
    navarro({ onMessage });
    pulsarN();
    await waitFor(() => expect(onMessage).toHaveBeenLastCalledWith({ tone: "err", text: "No se pudo preparar el vídeo Navarro." }));
  });
});
