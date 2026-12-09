/**
 * Motor de escaneo de seriales.
 *
 * Ciclo (varias veces por segundo):
 *   1. Toma un cuadro COMPLETO del video (no una franja).
 *   2. Detecta todos los códigos que aparezcan (zxing-wasm), con su posición.
 *   3. Para códigos nuevos, hace OCR de la etiqueta y busca rótulos S/N, "Serial
 *      Number", "Número de serie"... (ver utils/serialLabel).
 *   4. Solo emite (onSerial) los códigos rotulados como serial. Los demás se
 *      ignoran, pero se dibujan en gris para que se vea que fueron analizados.
 */
import { detectBarcodes, loadOcr, ocrRegion } from "@/lib/vision";
import {
  ocrRegionFor,
  pickSerialBarcodes,
  type DetectedBarcode,
  type PickReason,
} from "@/utils/serialLabel";

export type OverlayState = "serial" | "other" | "pending";

export interface OverlayItem {
  id: string;
  text: string;
  state: OverlayState;
  box: { x0: number; y0: number; x1: number; y1: number };
}

export type EngineStatus =
  | { kind: "idle" }
  | { kind: "loading-ocr" }
  | { kind: "searching" }
  | { kind: "analyzing" }
  | { kind: "ocr-unavailable"; message: string };

export interface SerialHit {
  text: string;
  format: string;
  /** "token" / "position": validado por rótulo S/N. "unfiltered": modo sin filtro. */
  reason: PickReason | "unfiltered";
  label: string | null;
}

export interface EngineStats {
  /** Duración de la última detección de códigos en un cuadro (ms). */
  decodeMs: number | null;
  /** Duración del último OCR de etiqueta (ms). */
  ocrMs: number | null;
}

export interface EngineCallbacks {
  onSerial: (hit: SerialHit) => void;
  onStats?: (stats: EngineStats) => void;
  onOverlay: (items: OverlayItem[], frameW: number, frameH: number) => void;
  onStatus: (status: EngineStatus) => void;
}

export interface EngineOptions {
  /** Se consulta en cada ciclo, para poder activar/desactivar el filtro en caliente. */
  serialOnly: () => boolean;
}

/** Lado mayor máximo del cuadro analizado (compromiso velocidad / lectura de barras finas). */
const MAX_SIDE = 1600;
/** Lecturas del mismo código necesarias antes de gastar un OCR en él. */
const MIN_SIGHTINGS = 2;
/** Tras este tiempo sin verse, un código "se re-arma" y puede registrarse de nuevo. */
const REARM_MS = 2000;
/** Un código descartado se vuelve a evaluar pasado este tiempo (por si el OCR falló). */
const RETRY_OTHER_MS = 3500;
const LOOP_DELAY_MS = 120;

interface Seen {
  count: number;
  lastAt: number;
  verdict: "serial" | "other" | null;
  verdictAt: number;
  emitted: boolean;
}

export class SerialScanEngine {
  private video: HTMLVideoElement;
  private cb: EngineCallbacks;
  private opts: EngineOptions;

  private running = false;
  private paused = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  private canvas = document.createElement("canvas");
  private seen = new Map<string, Seen>();

  private ocrReady = false;
  private ocrFailed: string | null = null;
  private stats: EngineStats = { decodeMs: null, ocrMs: null };

  constructor(video: HTMLVideoElement, cb: EngineCallbacks, opts: EngineOptions) {
    this.video = video;
    this.cb = cb;
    this.opts = opts;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.seen.clear();
    this.cb.onStatus({ kind: "loading-ocr" });

    // Carga del OCR en segundo plano mientras ya se detectan códigos.
    loadOcr()
      .then(() => {
        this.ocrReady = true;
      })
      .catch((e: unknown) => {
        const detail =
          e instanceof Error && e.message
            ? e.message
            : typeof e === "string" && e
              ? e
              : "archivos del OCR no disponibles";
        this.ocrFailed = detail;
        this.cb.onStatus({ kind: "ocr-unavailable", message: detail });
      });

    this.schedule(0);
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.cb.onOverlay([], 0, 0);
    this.cb.onStatus({ kind: "idle" });
  }

  setPaused(p: boolean) {
    this.paused = p;
    if (p) this.cb.onOverlay([], 0, 0);
  }

  private schedule(ms: number) {
    if (!this.running) return;
    this.timer = setTimeout(() => void this.tick(), ms);
  }

  private grabFrame(): { w: number; h: number; image: ImageData } | null {
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh || this.video.readyState < 2) return null;
    const scale = Math.min(1, MAX_SIDE / Math.max(vw, vh));
    const w = Math.round(vw * scale);
    const h = Math.round(vh * scale);
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    const ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(this.video, 0, 0, w, h);
    return { w, h, image: ctx.getImageData(0, 0, w, h) };
  }

  private async tick() {
    if (!this.running) return;
    if (this.paused) return this.schedule(250);

    try {
      const frame = this.grabFrame();
      if (!frame) return this.schedule(200);

      const t0 = performance.now();
      const codes = await detectBarcodes(frame.image);
      this.stats.decodeMs = Math.round(performance.now() - t0);
      this.cb.onStats?.({ ...this.stats });
      if (!this.running || this.paused) return this.schedule(LOOP_DELAY_MS);

      const now = Date.now();
      this.updateSightings(codes, now);

      const filterOn = this.opts.serialOnly() && !this.ocrFailed;
      if (filterOn) {
        await this.evaluateWithLabels(codes, frame.w, frame.h, now);
      } else {
        this.emitUnfiltered(codes);
      }

      this.publishOverlay(codes, frame.w, frame.h, filterOn);
      this.publishStatus(codes, filterOn);
    } catch (e) {
      // Un cuadro fallido no debe detener el escaneo.
      console.warn("[scan] ciclo fallido:", e);
    }
    this.schedule(LOOP_DELAY_MS);
  }

  /** Cuenta cuántas veces seguidas se ve cada código; re-arma los que desaparecieron. */
  private updateSightings(codes: DetectedBarcode[], now: number) {
    for (const c of codes) {
      let rec = this.seen.get(c.text);
      if (!rec || now - rec.lastAt > REARM_MS) {
        rec = { count: 0, lastAt: now, verdict: null, verdictAt: 0, emitted: false };
        this.seen.set(c.text, rec);
      }
      rec.count += 1;
      rec.lastAt = now;
    }
    // Limpieza de memoria.
    if (this.seen.size > 200) {
      for (const [k, v] of this.seen) if (now - v.lastAt > 30_000) this.seen.delete(k);
    }
  }

  /** Modo sin filtro (OCR desactivado o no disponible): requiere lectura repetida. */
  private emitUnfiltered(codes: DetectedBarcode[]) {
    for (const c of codes) {
      const rec = this.seen.get(c.text);
      if (!rec || rec.emitted || rec.count < MIN_SIGHTINGS) continue;
      rec.emitted = true;
      rec.verdict = "serial";
      this.cb.onSerial({ text: c.text, format: c.format, reason: "unfiltered", label: null });
    }
  }

  /** Modo normal: solo se aceptan códigos rotulados como S/N. */
  private async evaluateWithLabels(
    codes: DetectedBarcode[],
    w: number,
    h: number,
    now: number
  ) {
    if (!this.ocrReady || !codes.length) return;

    const needsEval = codes.filter((c) => {
      const rec = this.seen.get(c.text);
      if (!rec || rec.count < MIN_SIGHTINGS) return false;
      if (rec.verdict === null) return true;
      return rec.verdict === "other" && now - rec.verdictAt > RETRY_OTHER_MS;
    });
    if (!needsEval.length) return;

    this.cb.onStatus({ kind: "analyzing" });
    const region = ocrRegionFor(codes, w, h);
    const t1 = performance.now();
    const lines = await ocrRegion(this.canvas, region);
    this.stats.ocrMs = Math.round(performance.now() - t1);
    this.cb.onStats?.({ ...this.stats });
    const picks = pickSerialBarcodes(codes, lines);
    const pickedIds = new Map(picks.map((p) => [p.barcode.id, p]));

    for (const c of codes) {
      const rec = this.seen.get(c.text);
      if (!rec) continue;
      // Solo actualizamos los que se evaluaron (los demás aún no tienen suficientes lecturas).
      if (!needsEval.includes(c) && rec.verdict !== null) continue;
      if (rec.count < MIN_SIGHTINGS) continue;

      const pick = pickedIds.get(c.id);
      rec.verdict = pick ? "serial" : "other";
      rec.verdictAt = Date.now();
      if (pick && !rec.emitted) {
        rec.emitted = true;
        this.cb.onSerial({
          text: c.text,
          format: c.format,
          reason: pick.reason,
          label: pick.label,
        });
      }
    }
  }

  private publishOverlay(codes: DetectedBarcode[], w: number, h: number, filterOn: boolean) {
    const items: OverlayItem[] = codes.map((c) => {
      const rec = this.seen.get(c.text);
      let state: OverlayState = "pending";
      if (rec?.verdict === "serial") state = "serial";
      else if (rec?.verdict === "other" && filterOn) state = "other";
      return { id: c.id, text: c.text, state, box: c.box };
    });
    this.cb.onOverlay(items, w, h);
  }

  private publishStatus(codes: DetectedBarcode[], filterOn: boolean) {
    if (this.ocrFailed) {
      this.cb.onStatus({ kind: "ocr-unavailable", message: this.ocrFailed });
    } else if (filterOn && !this.ocrReady) {
      this.cb.onStatus({ kind: "loading-ocr" });
    } else {
      this.cb.onStatus({ kind: "searching" });
    }
    void codes;
  }
}
