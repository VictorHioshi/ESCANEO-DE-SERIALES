"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  CameraOff,
  FlashlightIcon,
  Pause,
  Play,
  Keyboard,
  Zap,
} from "lucide-react";
import type {
  BarcodeFormatId,
  NormalizationConfig,
  NormalizedScan,
  ScannerConfig,
} from "@/types/scanner";
import { normalizeFormat } from "@/constants/barcodeFormats";
import { loadBarcodeReader, loadOcr, ocrRegion } from "@/lib/vision";
import {extractLabelValues,validSerial} from "@/utils/exactSerial";
import {
  SerialScanEngine,
  type EngineStats,
  type EngineStatus,
  type OverlayItem,
  type SerialHit,
} from "@/lib/serialScanEngine";
import { reconcileScan } from "@/utils/serialNormalizer";

interface BarcodeScannerProps {
  scans: NormalizedScan[];
  expectedSet: Set<string>;
  normalization: NormalizationConfig;
  scannerConfig: ScannerConfig;
  onScan: (scan: NormalizedScan) => void;
  onScannerConfigChange: (cfg: Partial<ScannerConfig>) => void;
}

/**
 * Motor de feedback sensorial con Web Audio API.
 * - Lectura nueva: tono corto ascendente.
 * - Duplicado: tono doble grave.
 */
function useBeep() {
  const ctxRef = useRef<AudioContext | null>(null);

  const getCtx = useCallback((): AudioContext | null => {
    if (typeof window === "undefined") return null;
    if (!ctxRef.current) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      ctxRef.current = new AC();
    }
    if (ctxRef.current.state === "suspended") {
      void ctxRef.current.resume();
    }
    return ctxRef.current;
  }, []);

  const playTone = useCallback(
    (freqs: number[], durationMs: number, gapMs = 0) => {
      const ctx = getCtx();
      if (!ctx) return;
      let t = ctx.currentTime;
      for (const f of freqs) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = f;
        // Envelope corto para no saturar.
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.25, t + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + durationMs / 1000);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + durationMs / 1000 + 0.02);
        t += (durationMs + gapMs) / 1000;
      }
    },
    [getCtx]
  );

  return {
    beepNew: useCallback(() => playTone([880, 1320], 90, 30), [playTone]),
    beepDuplicate: useCallback(() => playTone([220, 180], 110, 60), [playTone]),
  };
}

/**
 * Componente BarcodeScanner
 *
 * Características:
 *   - Escaneo universal en ráfaga (CODE_128, QR, DataMatrix, PDF417, etc.).
 *   - Avance automático: al detectar un código válido registra y continúa
 *     sin que el usuario presione ningún botón.
 *   - Anti-rebote (cooldown configurable, por defecto 1.3s) sobre el MISMO
 *     código, pero permite capturar inmediatamente un código DIFERENTE.
 *   - Banner en vivo con último serial, abreviatura de formato y estado.
 *   - Linterna (torch), selector de cámara, pausa/reanudar, ingreso manual.
 *   - Botón de prueba en escritorio (sin cámara) que simula lecturas.
 *   - Feedback sensorial: Web Audio + navigator.vibrate.
 */
export default function BarcodeScanner({
  scans,
  expectedSet,
  normalization,
  scannerConfig,
  onScan,
  onScannerConfigChange,
}: BarcodeScannerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const engineRef = useRef<SerialScanEngine | null>(null);
  const cameraGeneration=useRef(0), startingRef=useRef(false);
  const [overlay, setOverlay] = useState<{ items: OverlayItem[]; w: number; h: number }>({
    items: [],
    w: 0,
    h: 0,
  });
  const [engineStatus, setEngineStatus] = useState<EngineStatus>({ kind: "idle" });
  const [engineStats, setEngineStats] = useState<EngineStats>({ decodeMs: null, ocrMs: null, error: null });
  const [videoAspect, setVideoAspect] = useState<string>("4 / 3");
  const [isRunning, setIsRunning] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showManual, setShowManual] = useState(false);
  const [photoBusy,setPhotoBusy]=useState(false),[photoValues,setPhotoValues]=useState<string[]>([]),[photoText,setPhotoText]=useState(""),[photoNotice,setPhotoNotice]=useState("");
  const photoLock=useRef(false);
  const [manualValue, setManualValue] = useState("");
  const [lastFlash, setLastFlash] = useState<"ok" | "err" | null>(null);

  // Banner en vivo: último serial + estado.
  const [banner, setBanner] = useState<{
    rawCode: string;
    normalized: string;
    formatAbbr: string;
    status: NormalizedScan["status"];
    at: string;
  } | null>(null);

  // Referencias vivas para usar dentro del callback del escáner.
  const scansRef = useRef<NormalizedScan[]>(scans);
  const expectedSetRef = useRef<Set<string>>(expectedSet);
  const normRef = useRef<NormalizationConfig>(normalization);
  const configRef = useRef<ScannerConfig>(scannerConfig);
  const lastCodeTimeRef = useRef<Map<string, number>>(new Map());
  const pausedRef = useRef<boolean>(false);

  useEffect(() => {
    scansRef.current = scans;
  }, [scans]);
  useEffect(() => {
    expectedSetRef.current = expectedSet;
  }, [expectedSet]);
  useEffect(() => {
    normRef.current = normalization;
  }, [normalization]);
  useEffect(() => {
    configRef.current = scannerConfig;
  }, [scannerConfig]);
  useEffect(() => {
    pausedRef.current = isPaused;
  }, [isPaused]);

  const { beepNew, beepDuplicate } = useBeep();

  // --- Procesamiento central de un código detectado ---
  const handleDetected = useCallback(
    (decodedText: string, decodedResult?: { format?: string }) => {
      if (pausedRef.current) return;

      const now = Date.now();
      const cooldown = configRef.current.cooldownMs;
      const codeKey = decodedText.trim();

      // Anti-rebote: si el MISMO código fue leído dentro del cooldown, ignoramos.
      const lastTs = lastCodeTimeRef.current.get(codeKey);
      if (lastTs && now - lastTs < cooldown) {
        return;
      }
      lastCodeTimeRef.current.set(codeKey, now);

      const format: BarcodeFormatId | "UNKNOWN" = normalizeFormat(
        decodedResult?.format ?? undefined
      );

      const raw = {
        rawCode: decodedText,
        format,
        scannedAt: new Date().toISOString(),
      };

      const result = reconcileScan(
        raw,
        normRef.current,
        scansRef.current,
        expectedSetRef.current
      );

      // Keep the current batch visible to callbacks in the same frame.
      scansRef.current=[...scansRef.current,result];
      // Feedback sensorial.
      if (configRef.current.soundEnabled) {
        if (result.status === "DUPLICADO") beepDuplicate();
        else beepNew();
      }
      if (configRef.current.vibrateEnabled && typeof navigator !== "undefined" && navigator.vibrate) {
        try {
          navigator.vibrate(result.status === "DUPLICADO" ? [60, 40, 60] : 100);
        } catch {
          // ignore
        }
      }

      // Banner en vivo.
      setBanner({
        rawCode: result.rawCode,
        normalized: result.normalizedCode,
        formatAbbr: result.formatAbbr,
        status: result.status,
        at: result.scannedAt,
      });

      // Flash visual.
      setLastFlash(result.status === "DUPLICADO" ? "err" : "ok");
      window.setTimeout(() => setLastFlash(null), 600);

      // Avance automático: registramos y dejamos el escáner corriendo
      // para que el siguiente código se capture sin interacción.
      onScan(result);
    },
    [beepDuplicate, beepNew, onScan]
  );

  // Precarga del lector de códigos y del OCR apenas se abre la app: en teléfonos lentos la
  // carga tarda decenas de segundos y así ya está lista cuando se toca "Iniciar cámara".
  useEffect(() => {
    const t = setTimeout(() => {
      void loadBarcodeReader().catch(() => {});
      void loadOcr().catch(() => {});
    }, 1200);
    return () => clearTimeout(t);
  }, []);

  // La callback del motor siempre usa la versión más reciente de handleDetected.
  const handleDetectedRef = useRef(handleDetected);
  useEffect(() => {
    handleDetectedRef.current = handleDetected;
  }, [handleDetected]);

  // --- Inicio de cámara + motor de análisis ---
  const startScanner = useCallback(async () => {
    if(startingRef.current||streamRef.current||photoLock.current)return;
    setError(null);
    const video = videoRef.current;
    if (!video) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setError("Este dispositivo o navegador no permite acceder a la cámara.");
      return;
    }
    startingRef.current=true;
    const generation=++cameraGeneration.current;
    try {
      const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
      let stream: MediaStream;
      try {
        // Solo cámara TRASERA: "exact" obliga a usarla (con "ideal" algunos Android abren la frontal).
        stream = await navigator.mediaDevices.getUserMedia({
          video: { ...size, facingMode: { exact: "environment" } },
          audio: false,
        });
      } catch (firstErr) {
        const n = firstErr instanceof DOMException ? firstErr.name : "";
        if (n === "NotAllowedError" || n === "SecurityError") throw firstErr;
        // Plan B: elegir una cámara por deviceId, descartando las frontales.
        const devices = (await navigator.mediaDevices.enumerateDevices()).filter(
          (d) => d.kind === "videoinput"
        );
        if (!devices.length) throw firstErr;
        const notFront = devices.filter((d) => !/front|user|frontal|delantera|selfie/i.test(d.label));
        const pool = notFront.length ? notFront : devices;
        const back = pool.find((d) => /back|rear|trasera|environment/i.test(d.label)) ?? pool[0];
        stream = await navigator.mediaDevices.getUserMedia({
          video: { ...size, deviceId: { exact: back.deviceId } },
          audio: false,
        });
      }

      if(generation!==cameraGeneration.current){stream.getTracks().forEach(t=>t.stop());return;}
      streamRef.current = stream;
      video.srcObject = stream;
      await video.play();
      if(generation!==cameraGeneration.current){stream.getTracks().forEach(t=>t.stop());return;}

      // El recuadro toma la proporción real del video (así el overlay coincide exacto).
      if (video.videoWidth && video.videoHeight) {
        setVideoAspect(`${video.videoWidth} / ${video.videoHeight}`);
      }

      // Enfoque continuo (+ linterna si estaba activa). Opcional: no todos lo soportan.
      try {
        await stream.getVideoTracks()[0].applyConstraints({
          advanced: [
            { focusMode: "continuous" } as MediaTrackConstraintSet,
            { torch: configRef.current.torchOn } as MediaTrackConstraintSet,
          ],
        });
      } catch {
        // ignore
      }

      if(generation!==cameraGeneration.current){stream.getTracks().forEach(t=>t.stop());return;}
      pausedRef.current=false;
      const engine = new SerialScanEngine(
        video,
        {
          onSerial: (hit: SerialHit) =>
            handleDetectedRef.current(hit.text, { format: hit.format }),
          onOverlay: (items, w, h) => setOverlay({ items, w, h }),
          onStatus: setEngineStatus,
          onStats: setEngineStats,
        },
        { serialOnly: () => configRef.current.serialOnly !== false }
      );
      engineRef.current = engine;
      engine.setPaused(pausedRef.current);
      engine.start();

      setCameraReady(true);
      setIsRunning(true);
      setIsPaused(false);
    } catch (e) {
      if(generation!==cameraGeneration.current)return;
      // getUserMedia rechaza con DOMException; mapeamos a mensajes entendibles.
      const name = e instanceof DOMException || (e && typeof e === "object" && "name" in e)
        ? String((e as { name: unknown }).name)
        : "";
      const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
      let msg = "No se pudo iniciar la cámara";
      if (name === "NotAllowedError" || name === "SecurityError") {
        msg = "Permiso de cámara denegado. Ve a Ajustes > Apps > Serial Data > Permisos y activa Cámara.";
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        msg = "No se encontró ninguna cámara en el dispositivo.";
      } else if (name === "NotReadableError" || name === "TrackStartError") {
        msg = "La cámara está en uso por otra app o no se pudo abrir. Ciérrala e intenta de nuevo.";
      } else if (name === "OverconstrainedError") {
        msg = "La cámara no admite la configuración pedida. Vuelve a intentarlo.";
      } else if (raw) {
        msg = `No se pudo iniciar la cámara: ${raw}`;
      }
      setError(msg);
      setCameraReady(false);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }finally{if(generation===cameraGeneration.current)startingRef.current=false;}
  }, []);

  const stopScanner = useCallback(async () => {
    cameraGeneration.current++;
    startingRef.current=false;
    engineRef.current?.stop();
    engineRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setOverlay({ items: [], w: 0, h: 0 });
    setEngineStatus({ kind: "idle" });
    setEngineStats({ decodeMs: null, ocrMs: null, error: null });
    setIsRunning(false);
    setCameraReady(false);
  }, []);

  const togglePause = useCallback(() => {
    const next = !isPaused;
    engineRef.current?.setPaused(next);
    setIsPaused(next);
  }, [isPaused]);

  const toggleTorch = useCallback(async () => {
    const next = !scannerConfig.torchOn;
    onScannerConfigChange({ torchOn: next });
    const track = streamRef.current?.getVideoTracks()[0];
    if (track) {
      try {
        await track.applyConstraints({
          advanced: [
            { focusMode: "continuous" } as MediaTrackConstraintSet,
            { torch: next } as MediaTrackConstraintSet,
          ],
        });
      } catch {
        // ignore: algunos dispositivos no soportan torch.
      }
    }
  }, [onScannerConfigChange, scannerConfig.torchOn]);

  // --- Limpieza al desmontar ---
  useEffect(() => {
    return () => {
      void stopScanner();
    };
  }, [stopScanner]);

  // Photo fallback is reviewed before inserting, not an automatic barcode guess.
  async function readLabelPhoto(file:File){
    if(photoLock.current||startingRef.current||streamRef.current)return;
    if(!file.type.startsWith("image/")||file.size>25*1024*1024){setPhotoNotice("Selecciona una fotografía de hasta 25 MB.");return;}
    photoLock.current=true;setPhotoBusy(true);setPhotoValues([]);setPhotoText("");setPhotoNotice("");
    try{
      const bitmap=await createImageBitmap(file);
      try{
        const canvas=document.createElement("canvas"),scale=Math.min(1,2400/Math.max(bitmap.width,bitmap.height));
        canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
        const ctx=canvas.getContext("2d");if(!ctx)throw Error("No se pudo abrir la imagen.");
        ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
        const lines=await ocrRegion(canvas,{x:0,y:0,w:canvas.width,h:canvas.height});
        const candidates=extractLabelValues(lines);
        setPhotoValues(candidates);setPhotoText(lines.map(l=>l.text).join("\n"));
        setPhotoNotice(candidates.length?"Confirma el número de serie contra la etiqueta original.":"No se identificó un S/N inequívoco. Acerca la foto o revisa el texto obtenido.");
      }finally{bitmap.close()}
    }catch(e){setPhotoNotice(e instanceof Error?e.message:"No se pudo leer la foto.")}
    finally{photoLock.current=false;setPhotoBusy(false)}
  }

  // --- Ingreso manual ---
  const submitManual = useCallback(() => {
    const v = manualValue.trim();
    if (!validSerial(v)) {setError("Serial inválido: revisa caracteres y longitud.");return;}
    handleDetected(v, { format: "UNKNOWN" }); // asumimos QR para el ingreso manual.
    setManualValue("");
    setShowManual(false);
  }, [handleDetected, manualValue]);

  // --- Botón de prueba en escritorio ---
  const simulateTestScan = useCallback(() => {
    const sample = `TEST-${Math.floor(Math.random() * 100000)}`;
    handleDetected(sample, { format: "CODE_128" });
  }, [handleDetected]);

  const flashClass = useMemo(() => {
    if (lastFlash === "ok") return "animate-flash";
    if (lastFlash === "err") return "animate-flashErr";
    return "";
  }, [lastFlash]);

  const bannerStatusColor =
    banner?.status === "VERIFICADO"
      ? "text-warehouse-ok"
      : banner?.status === "DUPLICADO"
        ? "text-warehouse-err"
        : "text-warehouse-warn";

  return (
    <section
      className={`rounded-xl border border-warehouse-border bg-warehouse-panel p-4 ${flashClass}`}
      aria-label="Panel de escaneo en ráfaga"
    >
      <header className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2 text-warehouse-text">
          <Camera className="h-5 w-5 text-warehouse-accent" />
          <h2 className="text-lg font-semibold">Escáner en ráfaga</h2>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleTorch}
            className={`rounded-md border px-2 py-1 text-xs ${
              scannerConfig.torchOn
                ? "border-warehouse-accent bg-warehouse-accent/15 text-warehouse-accent"
                : "border-warehouse-border text-warehouse-muted"
            }`}
            aria-pressed={scannerConfig.torchOn}
            title="Encender/apagar linterna"
          >
            <FlashlightIcon className="inline h-4 w-4" /> Torch
          </button>
          <button
            type="button"
            onClick={togglePause}
            className="rounded-md border border-warehouse-border px-2 py-1 text-xs text-warehouse-muted"
            disabled={!isRunning}
            title="Pausar/reanudar"
          >
            {isPaused ? <Play className="inline h-4 w-4" /> : <Pause className="inline h-4 w-4" />}
            {isPaused ? "Reanudar" : "Pausar"}
          </button>
        </div>
      </header>

      {/* Región del video del escáner.
          Sin esquinas redondeadas/overflow-hidden sobre el <video>: en algunos Android
          provoca franjas verdes o negras en la imagen. */}
      <div
        className="relative mx-auto w-full max-w-md border border-warehouse-border bg-black"
        style={{ aspectRatio: videoAspect, minHeight: 240 }}
      >
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className="absolute inset-0 h-full w-full object-cover"
        />

        {/* Recuadros sobre cada código detectado (coordenadas del cuadro analizado). */}
        {isRunning && overlay.w > 0 && (
          <svg
            className="pointer-events-none absolute inset-0 h-full w-full"
            viewBox={`0 0 ${overlay.w} ${overlay.h}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {overlay.items.map((it) => {
              const x = it.box.x0 - 4;
              const y = it.box.y0 - 4;
              const w = it.box.x1 - it.box.x0 + 8;
              const h = it.box.y1 - it.box.y0 + 8;
              return (
                <g key={it.id}>
                  <rect
                    x={x}
                    y={y}
                    width={w}
                    height={h}
                    fill={it.state === "serial" ? "rgba(34,197,94,0.18)" : "none"}
                    stroke={
                      it.state === "serial" ? "#22c55e" : it.state === "other" ? "#9ca3af" : "#facc15"
                    }
                    strokeWidth={3}
                    strokeDasharray={it.state === "other" ? "6 4" : undefined}
                    vectorEffect="non-scaling-stroke"
                  />
                  {/* Zona táctil ampliada: tocar el recuadro registra ese código a mano. */}
                  <rect
                    x={x - 50}
                    y={y - 50}
                    width={w + 100}
                    height={h + 100}
                    fill="transparent"
                    style={{ pointerEvents: "all", cursor: "pointer" }}
                    onClick={() => {if(window.confirm("¿Confirmas visualmente que "+it.text+" es el número de serie del equipo?"))engineRef.current?.registerManually(it.text,it.format)}}
                  />
                </g>
              );
            })}
          </svg>
        )}

        {/* Cartel de cámara apagada */}
        {!isRunning && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black text-warehouse-muted">
            <CameraOff className="h-8 w-8" />
            <p className="text-sm">Cámara apagada</p>
            <button
              type="button"
              onClick={startScanner}
              className="mt-2 rounded-md bg-warehouse-accent px-3 py-1.5 text-sm font-semibold text-black"
            >
              Iniciar cámara
            </button>
          </div>
        )}
      </div>

      {/* Estado del análisis + filtro S/N */}
      {isRunning && (
        <div className="mt-2 space-y-1 text-xs">
          <p
            className={
              engineStatus.kind === "ocr-unavailable" ? "text-warehouse-warn" : "text-warehouse-muted"
            }
          >
            {engineStatus.kind === "loading-ocr" &&
              `Cargando lector de etiquetas (OCR)${
                engineStatus.detail ? `: ${engineStatus.detail}` : ""
              }… puede tardar. Mientras tanto toca el recuadro del serial.`}
            {engineStatus.kind === "analyzing" && "Leyendo la etiqueta…"}
            {engineStatus.kind === "searching" &&
              (scannerConfig.serialOnly !== false
                ? "Apunta a la etiqueta: solo se registra el código rotulado S/N / Serial / N° de serie."
                : "Modo sin filtro: se registra cualquier código detectado.")}
            {engineStatus.kind === "ocr-unavailable" &&
              `OCR no disponible (${engineStatus.message}). El modo serial no registra códigos sin validar. Detén e inicia la cámara o verifica manualmente.`}
          </p>
          <p className="text-warehouse-text">
            Si no se registra solo, <strong>toca el recuadro</strong> del serial.
          </p>
          {engineStats.error && (
            <p className="text-warehouse-err" role="alert">
              Error: {engineStats.error}
            </p>
          )}
          {(engineStats.decodeMs !== null || engineStats.ocrMs !== null) && (
            <p className="text-[10px] text-warehouse-muted/70">
              Velocidad: detección {engineStats.decodeMs ?? "—"} ms · OCR{" "}
              {engineStats.ocrMs !== null ? `${engineStats.ocrMs} ms` : "—"}
            </p>
          )}
          <p className="text-warehouse-muted">
            <span className="text-[#22c55e]">■</span> serial &nbsp;
            <span className="text-[#9ca3af]">■</span> ignorado &nbsp;
            <span className="text-[#facc15]">■</span> analizando
          </p>
        </div>
      )}

      <label className="mt-2 flex items-center gap-2 text-xs text-warehouse-muted">
        <input
          type="checkbox"
          checked={scannerConfig.serialOnly !== false}
          onChange={(e) => onScannerConfigChange({ serialOnly: e.target.checked })}
        />
        Solo códigos con rótulo S/N / Serial (usa OCR)
      </label>
      {error && (
        <p className="mt-2 text-sm text-warehouse-err" role="alert">
          {error}
        </p>
      )}

      {/* Banner en vivo */}
      <div
        className="mt-3 rounded-lg border border-warehouse-border bg-warehouse-panel2 p-3"
        aria-live="polite"
      >
        {banner ? (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <span className="text-xs text-warehouse-muted">Última lectura</span>
              <span className="rounded bg-warehouse-bg px-2 py-0.5 font-mono text-[10px] text-warehouse-accent">
                {banner.formatAbbr}
              </span>
            </div>
            <div className="font-mono text-lg text-warehouse-text">{banner.normalized}</div>
            <div className="flex items-center justify-between">
              <span className="truncate text-xs text-warehouse-muted">Crudo: {banner.rawCode}</span>
              <span className={`text-sm font-semibold ${bannerStatusColor}`}>{banner.status}</span>
            </div>
          </div>
        ) : (
          <p className="text-sm text-warehouse-muted">
            Esperando lecturas… el escáner avanza automáticamente al detectar un código.
          </p>
        )}
      </div>

      <section className="mt-3 rounded border border-warehouse-border p-3 space-y-2">
        <h3 className="font-semibold text-sm">Etiqueta difícil: fotografiar equipo</h3>
        <p className="text-xs text-warehouse-muted">Detén la cámara continua y fotografía de cerca el rótulo S/N. Se procesa localmente; tú confirmas el candidato antes de registrarlo.</p>
        <label className="block text-xs">Tomar foto<input type="file" accept="image/*" capture="environment" disabled={photoBusy||isRunning} className="block w-full" onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void readLabelPhoto(f)}}/></label>
        <label className="block text-xs">Elegir foto guardada<input type="file" accept="image/*" disabled={photoBusy||isRunning} className="block w-full" onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void readLabelPhoto(f)}}/></label>
        {photoBusy&&<p className="text-xs">Leyendo etiqueta…</p>}
        {photoValues.map(value=><div key={value} className="flex items-center justify-between gap-2 border rounded p-2"><strong className="font-mono break-all">{value}</strong><button disabled={isRunning||photoBusy} className="border rounded p-2 text-xs" onClick={()=>{if(!window.confirm("¿Este es el serial real del equipo: "+value+"?"))return;pausedRef.current=false;handleDetected(value,{format:"OCR"});setPhotoValues(old=>old.filter(x=>x!==value));setPhotoNotice("Lectura enviada a la sesión actual. Revisa su estado.")}}>Registrar serial</button></div>)}
        {photoText&&<details><summary className="text-xs">Ver texto reconocido</summary><pre className="text-xs whitespace-pre-wrap break-all">{photoText}</pre></details>}
        {photoNotice&&<p role="status" className="text-xs">{photoNotice}</p>}
      </section>

      {/* Ingreso manual + botón de prueba escritorio */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setShowManual((v) => !v)}
          className="rounded-md border border-warehouse-border px-2 py-1 text-xs text-warehouse-muted"
        >
          <Keyboard className="inline h-4 w-4" /> Ingreso manual
        </button>
        <button
          type="button"
          onClick={simulateTestScan}
          className="rounded-md border border-warehouse-border px-2 py-1 text-xs text-warehouse-muted"
          title="Genera una lectura simulada para validar el flujo sin cámara"
        >
          <Zap className="inline h-4 w-4" /> Prueba escritorio
        </button>
        <span className="ml-auto text-xs text-warehouse-muted">
          Cooldown: {(scannerConfig.cooldownMs / 1000).toFixed(1)}s
        </span>
      </div>

      {showManual && (
        <div className="mt-2 flex gap-2">
          <input
            type="text"
            value={manualValue}
            onChange={(e) => setManualValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submitManual();
            }}
            placeholder="Serial o código dañado…"
            className="flex-1 rounded-md border border-warehouse-border bg-warehouse-bg px-3 py-1.5 text-sm text-warehouse-text"
          />
          <button
            type="button"
            onClick={submitManual}
            className="rounded-md bg-warehouse-accent px-3 py-1.5 text-sm font-semibold text-black"
          >
            Registrar
          </button>
        </div>
      )}

      {/* Cómo se detecta el serial (info colapsable) */}
      <details className="mt-3 text-xs text-warehouse-muted">
        <summary className="cursor-pointer">Cómo se detecta el serial</summary>
        <p className="mt-1">
          Se analizan todos los códigos del cuadro y se lee el texto de la etiqueta (OCR). Solo se
          registra el código rotulado como: S/N, SN, Serial, Serial Number, Serial No., Nº de serie,
          Número de serie o N/S. Los demás (código de producto, UPC, etc.) se ignoran.
        </p>
      </details>

      {cameraReady && isRunning && (
        <p className="mt-2 text-xs text-warehouse-ok">
          Escáner activo: apunta a un código y se registrará automáticamente.
        </p>
      )}
    </section>
  );
}
