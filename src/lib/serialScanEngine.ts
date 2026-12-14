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
import { detectBarcodes, getOcrPhase, loadOcr, ocrRegion, onOcrProgress } from "@/lib/vision";
import {
  ocrRegionFor,
  structuredSerial,
  matchSerialLines,
  pickSerialBarcodes,
  type DetectedBarcode,
  type PickReason,
} from "@/utils/serialLabel";

export type OverlayState = "serial" | "other" | "pending";

export interface OverlayItem {
  id: string;
  text: string;
  format: string;
  state: OverlayState;
  box: { x0: number; y0: number; x1: number; y1: number };
}

export type EngineStatus =
  | { kind: "idle" }
  | { kind: "loading-ocr"; detail?: string }
  | { kind: "searching" }
  | { kind: "analyzing" }
  | { kind: "ocr-unavailable"; message: string };

export interface SerialHit {
  text: string;
  format: string;
  /** "token" / "position": validado por rótulo S/N. "unfiltered": modo sin filtro. "manual": tocado por el usuario. */
  reason: PickReason | "unfiltered" | "manual" | "ocr-text";
  label: string | null;
}

export interface EngineStats {
  /** Duración de la última detección de códigos en un cuadro (ms). */
  decodeMs: number | null;
  /** Duración del último OCR de etiqueta (ms). */
  ocrMs: number | null;
  /** Último error del análisis (se muestra en pantalla para poder diagnosticar). */
  error: string | null;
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
/** Lecturas del mismo código necesarias antes de gastar un OCR en él (rápido: 2, lento: 1). */
const MIN_SIGHTINGS = 2;
/** Si un cuadro tarda más que esto (teléfono lento), basta 1 lectura: el OCR ya valida. */
const SLOW_FRAME_MS = 700;
/** Tiempo mínimo sin verse para que un código "se re-arme" (se amplía según la velocidad). */
const REARM_MS = 2000;
/** Máximo que se espera a un OCR antes de darlo por fallido. */
const OCR_TIMEOUT_MS = 45_000;
/** Máximo que se espera a que el OCR termine de cargar antes de pasar a modo sin filtro. */
const OCR_LOAD_TIMEOUT_MS = 120_000;
/** Fallos de OCR seguidos tras los cuales se pasa a modo sin filtro. */
const OCR_MAX_FAILS = 2;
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

function withTimeout<T>(
  p: Promise<T>,
  ms: number,
  message = "el OCR no respondió a tiempo"
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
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

  private textCandidate: string | null = null;
  private textEmitted: string | null = null;
  private lastTextOcr = 0;
  private ocrReady = false;
  private ocrFailed: string | null = null;
  private stats: EngineStats = { decodeMs: null, ocrMs: null, error: null };
  /** Duración típica (promedio móvil) de capturar + detectar un cuadro, en ms. */
  private cycleMs = 0;
  private lastStatsAt = 0;
  private ocrFails = 0;
  private ocrPhase = "";

  constructor(video: HTMLVideoElement, cb: EngineCallbacks, opts: EngineOptions) {
    this.video = video;
    this.cb = cb;
    this.opts = opts;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.seen.clear();
    this.textCandidate = null;
    this.textEmitted = null;
    this.lastTextOcr = 0;
    this.cb.onStatus({ kind: "loading-ocr" });

    // Carga del OCR en segundo plano mientras ya se detectan códigos.
    this.ocrPhase = getOcrPhase();
    const off = onOcrProgress((phase) => {
      this.ocrPhase = phase;
      if (!this.ocrReady && !this.ocrFailed && this.running) {
        this.cb.onStatus({ kind: "loading-ocr", detail: phase });
      }
    });
    withTimeout(loadOcr(), OCR_LOAD_TIMEOUT_MS, "el OCR no terminó de cargar")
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
        if (this.running) this.cb.onStatus({ kind: "ocr-unavailable", message: detail });
      })
      .finally(off);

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
    this.textCandidate = null;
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
    if (this.paused || document.hidden) return this.schedule(500);

    try {
      const tStart = performance.now();
      const frame = this.grabFrame();
      if (!frame) return this.schedule(200);

      const t0 = performance.now();
      const codes = await detectBarcodes(frame.image);
      const detectDone = performance.now();
      this.stats.decodeMs = Math.round(detectDone - t0);
      this.cycleMs = this.cycleMs
        ? 0.5 * this.cycleMs + 0.5 * (detectDone - tStart + LOOP_DELAY_MS)
        : detectDone - tStart + LOOP_DELAY_MS;
      if (!this.running || this.paused || document.hidden) return this.schedule(LOOP_DELAY_MS);
      if (detectDone - this.lastStatsAt >= 500) {
        this.lastStatsAt = detectDone;
        this.cb.onStats?.({ ...this.stats });
      }

      const now = Date.now();
      this.updateSightings(codes, now);

      const filterOn = this.opts.serialOnly();
      if (filterOn) {
        await this.evaluateWithLabels(codes, frame.w, frame.h, now);
      } else {
        this.textCandidate = null;
        this.emitUnfiltered(codes);
      }

      if (!this.running || this.paused) return this.schedule(LOOP_DELAY_MS);
      this.publishOverlay(codes, frame.w, frame.h, filterOn);
      this.publishStatus(codes, filterOn);
      if (this.stats.error) {
        this.stats.error = null;
        this.cb.onStats?.({ ...this.stats });
      }
    } catch (e) {
      // Un cuadro fallido no debe detener el escaneo, pero sí se muestra el motivo.
      if (!this.running || this.paused) return this.schedule(LOOP_DELAY_MS);
      console.warn("[scan] ciclo fallido:", e);
      this.stats.error = e instanceof Error ? e.message : String(e);
      this.cb.onStats?.({ ...this.stats });
    }
    this.schedule(LOOP_DELAY_MS);
  }

  /** Cuenta cuántas veces seguidas se ve cada código; re-arma los que desaparecieron. */
  private minSightings(): number {
    return this.cycleMs > SLOW_FRAME_MS ? 1 : MIN_SIGHTINGS;
  }

  private updateSightings(codes: DetectedBarcode[], now: number) {
    // En teléfonos lentos pasan varios segundos entre cuadros: no confundirlo con "se fue".
    const rearm = Math.max(REARM_MS, 4 * this.cycleMs);
    for (const c of codes) {
      let rec = this.seen.get(c.text);
      if (!rec || now - rec.lastAt > rearm) {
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
      if (!rec || rec.emitted || rec.count < this.minSightings()) continue;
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
    for (const c of codes) {
      const value = structuredSerial(c.text);
      const rec = this.seen.get(c.text);
      if (!value || !rec || rec.emitted) continue;
      rec.verdict = "serial";
      rec.emitted = true;
      rec.verdictAt = now;
      this.cb.onSerial({ text: value, format: c.format, reason: "token", label: "GS1 (21)" });
    }
    if (!this.ocrReady || this.ocrFailed) return;
    if (!codes.length) {
      await this.evaluateTextOnly(w, h, now);
      return;
    }

    const needsEval = codes.filter((c) => {
      const rec = this.seen.get(c.text);
      if (!rec || rec.emitted || rec.count < this.minSightings()) return false;
      if (rec.verdict === null) return true;
      return rec.verdict === "other" && now - rec.verdictAt > RETRY_OTHER_MS;
    });
    if (!needsEval.length) return;

    this.publishOverlay(codes, w, h, true);
    this.cb.onStatus({ kind: "analyzing" });
    const region = ocrRegionFor(codes, w, h);
    const t1 = performance.now();
    let lines;
    try {
      lines = await withTimeout(ocrRegion(this.canvas, region), OCR_TIMEOUT_MS);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.stats.error = `OCR: ${msg}`;
      this.cb.onStats?.({ ...this.stats });
      this.ocrFails += 1;
      if (this.ocrFails >= OCR_MAX_FAILS) {
        this.ocrFailed = msg;
        this.cb.onStatus({ kind: "ocr-unavailable", message: msg });
      }
      return;
    }
    if (!this.running || this.paused || document.hidden || !this.opts.serialOnly()) return;
    this.ocrFails = 0;
    this.stats.ocrMs = Math.round(performance.now() - t1);
    this.cb.onStats?.({ ...this.stats });
    const picks = pickSerialBarcodes(codes, lines);
    if (!picks.length) this.confirmText(lines);
    else this.textCandidate = null;
    const pickedIds = new Map(picks.map((p) => [p.barcode.id, p]));

    for (const c of codes) {
      const rec = this.seen.get(c.text);
      if (!rec) continue;
      // Solo actualizamos los que se evaluaron (los demás aún no tienen suficientes lecturas).
      if (!needsEval.includes(c) && rec.verdict !== null) continue;
      if (rec.count < this.minSightings()) continue;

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
    // El OCR puede tardar segundos: lo que seguía en cuadro no debe contarse como ausente.
    const after = Date.now();
    for (const c of codes) {
      const rec = this.seen.get(c.text);
      if (rec) rec.lastAt = after;
    }
  }

  /** OCR directo cuando no hay códigos decodificados. */
  private async evaluateTextOnly(w: number, h: number, now: number) {
    if (now - this.lastTextOcr < 1800) return;
    this.lastTextOcr = now;
    this.cb.onStatus({ kind: "analyzing" });
    const start = performance.now();
    try {
      const lines = await withTimeout(ocrRegion(this.canvas, { x: 0, y: 0, w, h }), OCR_TIMEOUT_MS);
      if (!this.running || this.paused || document.hidden || !this.opts.serialOnly()) return;
      this.ocrFails = 0;
      this.stats.ocrMs = Math.round(performance.now() - start);
      this.cb.onStats?.({ ...this.stats });
      this.confirmText(lines);
    } catch (e) {
      this.textCandidate = null;
      this.stats.error = "OCR: " + (e instanceof Error ? e.message : String(e));
      this.cb.onStats?.({ ...this.stats });
      if (++this.ocrFails >= OCR_MAX_FAILS) this.ocrFailed = this.stats.error;
    }
  }

  private confirmText(lines: import("@/utils/serialLabel").OcrLine[]) {
      const candidates = new Map<string, string>();
      for (const line of lines) {
        const match = matchSerialLines(line, lines);
        if (match?.token && /[0-9]/.test(match.token) && match.token.length >= 5) {
          candidates.set(match.token, match.keyword);
        }
      }
      if (candidates.size !== 1) {
        this.textCandidate = null;
        return;
      }
      const [value, label] = [...candidates.entries()][0];
      if (this.textCandidate === value && this.textEmitted !== value) {
        this.textEmitted = value;
        this.cb.onSerial({ text: value, format: "OCR_TEXT", reason: "ocr-text", label });
      }
      this.textCandidate = value;
  }

  /** El usuario tocó un recuadro: se registra tal cual, sin esperar al OCR. */
  registerManually(text: string, format: string) {
    const rec = this.seen.get(text) ?? {
      count: 1,
      lastAt: Date.now(),
      verdict: null,
      verdictAt: 0,
      emitted: false,
    };
    rec.verdict = "serial";
    rec.verdictAt = Date.now();
    rec.lastAt = Date.now();
    rec.emitted = true;
    this.seen.set(text, rec);
    this.cb.onSerial({ text, format, reason: "manual", label: null });
  }

  private publishOverlay(codes: DetectedBarcode[], w: number, h: number, filterOn: boolean) {
    const items: OverlayItem[] = codes.map((c) => {
      const rec = this.seen.get(c.text);
      let state: OverlayState = "pending";
      if (rec?.verdict === "serial") state = "serial";
      else if (rec?.verdict === "other" && filterOn) state = "other";
      return { id: c.id, text: c.text, format: c.format, state, box: c.box };
    });
    this.cb.onOverlay(items, w, h);
  }

  private publishStatus(codes: DetectedBarcode[], filterOn: boolean) {
    if (filterOn && this.ocrFailed) {
      this.cb.onStatus({ kind: "ocr-unavailable", message: this.ocrFailed });
    } else if (filterOn && !this.ocrReady) {
      this.cb.onStatus({ kind: "loading-ocr", detail: this.ocrPhase || undefined });
    } else {
      this.cb.onStatus({ kind: "searching" });
    }
    void codes;
  }
}
