/**
 * Carga perezosa del detector de códigos (zxing-wasm) y del OCR (tesseract.js).
 *
 * Los archivos pesados (WASM y modelo de idioma) se sirven DESDE LA PROPIA APP
 * (carpeta public/vision, copiada por scripts/copy-vision-assets.mjs). Así funcionan
 * dentro del APK sin internet; por defecto ambas librerías los bajarían de un CDN.
 */
import type { Box, DetectedBarcode, OcrLine, Region } from "@/utils/serialLabel";

const VISION_BASE = "/vision";

type ZXingReader = typeof import("zxing-wasm/reader");

let readerPromise: Promise<ZXingReader> | null = null;

export function loadBarcodeReader(): Promise<ZXingReader> {
  if (!readerPromise) {
    readerPromise = (async () => {
      const mod = await import("zxing-wasm/reader");
      await mod.prepareZXingModule({
        overrides: {
          locateFile: (path: string, prefix: string) =>
            path.endsWith(".wasm") ? `${VISION_BASE}/zxing_reader.wasm` : prefix + path,
        },
        fireImmediately: true,
      });
      return mod;
    })();
    readerPromise.catch(() => {
      readerPromise = null; // permitir reintento
    });
  }
  return readerPromise;
}

/** Detecta TODOS los códigos de barras / 2D de la imagen, con su posición. */
export async function detectBarcodes(image: ImageData): Promise<DetectedBarcode[]> {
  const reader = await loadBarcodeReader();
  const results = await reader.readBarcodes(image, {
    // Sin filtro de formatos: lo que decide qué es un serial es el rótulo S/N (OCR),
    // no el tipo de código.
    tryHarder: true,
    tryRotate: false,
    tryInvert: false,
    tryDownscale: true,
    maxNumberOfSymbols: 8,
  });
  const out: DetectedBarcode[] = [];
  results.forEach((r, i) => {
    const text = (r.text ?? "").trim();
    if (!text) return;
    const p = r.position;
    const xs = [p.topLeft.x, p.topRight.x, p.bottomRight.x, p.bottomLeft.x];
    const ys = [p.topLeft.y, p.topRight.y, p.bottomRight.y, p.bottomLeft.y];
    const box: Box = {
      x0: Math.min(...xs),
      y0: Math.min(...ys),
      x1: Math.max(...xs),
      y1: Math.max(...ys),
    };
    out.push({ id: `${i}:${text}`, text, format: String(r.format), box });
  });
  return out;
}

// ---------------------------------------------------------------------------
// OCR
// ---------------------------------------------------------------------------

type TesseractWorker = import("tesseract.js").Worker;

let ocrPromise: Promise<TesseractWorker> | null = null;

// Progreso de la carga del OCR (para mostrar en pantalla en qué fase está o se cuelga).
const PHASE_LABELS: Record<string, string> = {
  "loading tesseract core": "cargando motor",
  "initializing tesseract": "iniciando motor",
  "loading language traineddata": "cargando idioma",
  "loading language traineddata (from cache)": "cargando idioma (caché)",
  "initializing api": "iniciando OCR",
};
type ProgressListener = (phase: string) => void;
const progressListeners = new Set<ProgressListener>();
let lastOcrPhase = "";
/** Última fase conocida de la carga del OCR ("" si no empezó o ya terminó). */
export function getOcrPhase(): string {
  return lastOcrPhase;
}
export function onOcrProgress(fn: ProgressListener): () => void {
  progressListeners.add(fn);
  return () => progressListeners.delete(fn);
}

export function loadOcr(): Promise<TesseractWorker> {
  if (!ocrPromise) {
    ocrPromise = (async () => {
      const { createWorker, OEM, PSM } = await import("tesseract.js");
      const worker = await createWorker("eng", OEM.LSTM_ONLY, {
        workerPath: `${VISION_BASE}/tesseract/worker.min.js`,
        corePath: `${VISION_BASE}/tesseract`,
        langPath: `${VISION_BASE}/tesseract/lang`,
        gzip: true,
        workerBlobURL: false,
        logger: (m: { status?: string; progress?: number }) => {
          if (!m.status || m.status === "recognizing text") return;
          const label = PHASE_LABELS[m.status] ?? m.status;
          const pct =
            typeof m.progress === "number" && m.progress > 0 && m.progress < 1
              ? ` ${Math.round(m.progress * 100)}%`
              : "";
          lastOcrPhase = `${label}${pct}`;
          progressListeners.forEach((f) => f(lastOcrPhase));
        },
      });
      // SPARSE_TEXT: texto suelto repartido por la etiqueta (no un párrafo continuo).
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SPARSE_TEXT,
        preserve_interword_spaces: "1",
      });
      lastOcrPhase = "";
      return worker;
    })();
    ocrPromise.catch(() => {
      ocrPromise = null; // permitir reintento
    });
  }
  return ocrPromise;
}

/** OCR de una región del cuadro. Devuelve líneas con coordenadas del cuadro completo. */
async function recognizeRegion(
  source: HTMLCanvasElement,
  region: Region
): Promise<OcrLine[]> {
  const worker = await loadOcr();

  // Recorte (el texto pequeño mejora al ampliarlo un poco).
  const upscale = region.h < 260 ? 2 : region.h < 500 ? 1.5 : 1;
  const crop = document.createElement("canvas");
  crop.width = Math.round(region.w * upscale);
  crop.height = Math.round(region.h * upscale);
  const ctx = crop.getContext("2d");
  if (!ctx) return [];
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, region.x, region.y, region.w, region.h, 0, 0, crop.width, crop.height);

  let timer:ReturnType<typeof setTimeout>|undefined;
  const activeWorker=ocrPromise;
  let result:Awaited<ReturnType<TesseractWorker["recognize"]>>;
  try {
    result=await Promise.race([
      worker.recognize(crop, {}, { blocks: true }),
      new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("OCR agotó el tiempo de análisis; vuelve a intentarlo con una foto más cercana.")),35000)})
    ]);
  } catch(e) {
    if(ocrPromise===activeWorker)ocrPromise=null;
    void worker.terminate().catch(()=>{});
    throw e;
  } finally { if(timer)clearTimeout(timer); }
  const { data }=result;
  const lines: OcrLine[] = [];
  for (const block of data.blocks ?? []) {
    for (const para of block.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        const text = (line.text ?? "").trim();
        if (!text) continue;
        lines.push({
          text,
          box: {
            x0: region.x + line.bbox.x0 / upscale,
            y0: region.y + line.bbox.y0 / upscale,
            x1: region.x + line.bbox.x1 / upscale,
            y1: region.y + line.bbox.y1 / upscale,
          },
        });
      }
    }
  }
  return lines;
}

/** Serialize live camera and photo recognition so the shared worker never runs two jobs simultaneously. */
let recognitionTail:Promise<unknown>=Promise.resolve();
export function ocrRegion(source:HTMLCanvasElement,region:Region):Promise<OcrLine[]>{
 const snapshot=document.createElement("canvas");
 snapshot.width=source.width;snapshot.height=source.height;
 const ctx=snapshot.getContext("2d");
 if(!ctx)return Promise.reject(new Error("No se pudo preparar la imagen."));
 ctx.drawImage(source,0,0);
 const task=recognitionTail.then(()=>recognizeRegion(snapshot,region));
 recognitionTail=task.catch(()=>{});
 return task.finally(()=>{snapshot.width=0;snapshot.height=0});
}
