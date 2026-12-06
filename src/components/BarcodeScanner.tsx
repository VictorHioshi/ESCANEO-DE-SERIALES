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
import { getHtml5QrcodeSupportedFormats, normalizeFormat } from "@/constants/barcodeFormats";
import { reconcileScan } from "@/utils/serialNormalizer";

/** Lecturas idénticas consecutivas necesarias para aceptar un código (filtra falsos positivos). */
const CONFIRM_READS = 2;
/** Ventana máxima entre lecturas consecutivas del mismo código para contarlas juntas. */
const CONFIRM_WINDOW_MS = 1500;

/**
 * Constraints de video: más resolución (los códigos 1D finos lo necesitan) y
 * enfoque continuo. Se aplican siempre juntos porque applyConstraints reemplaza
 * las anteriores (si se aplicara solo la linterna, se perdería lo demás).
 */
function buildVideoConstraints(torch: boolean): MediaTrackConstraints {
  return {
    width: { ideal: 1920 },
    height: { ideal: 1080 },
    advanced: [
      { focusMode: "continuous" } as MediaTrackConstraintSet,
      { torch } as MediaTrackConstraintSet,
    ],
  };
}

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
  const containerId = "serial-data-scanner-region";
  const html5QrRef = useRef<unknown>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showManual, setShowManual] = useState(false);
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
  const pendingReadRef = useRef<{ code: string; count: number; last: number } | null>(null);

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
      const codeKey = decodedText.trim().toUpperCase();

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

  // --- Inicialización del escáner ---
  const startScanner = useCallback(async () => {
    setError(null);
    if (typeof window === "undefined") return;
    try {
      // Carga dinámica para no romper SSR/SSG.
      const mod = await import("html5-qrcode");
      const lib = mod as unknown as {
        Html5Qrcode: (new (
          id: string,
          cfg?: {
            formatsToSupport?: number[];
            verbose?: boolean;
            useBarCodeDetectorIfSupported?: boolean;
          }
        ) => unknown) & {
          getCameras: () => Promise<{ id: string; label: string }[]>;
        };
        Html5QrcodeSupportedFormats: Record<string, number>;
      };
      // formatsToSupport va en el CONSTRUCTOR y son números del enum de la librería.
      // Sin esto el motor intenta TODOS los formatos (EAN/UPC/ITF...) y da falsos positivos.
      const formatsToSupport = getHtml5QrcodeSupportedFormats()
        .map((name) => lib.Html5QrcodeSupportedFormats[name])
        .filter((v): v is number => typeof v === "number");
      const html5Qr = new lib.Html5Qrcode(containerId, {
        formatsToSupport,
        verbose: false,
        useBarCodeDetectorIfSupported: true,
      });
      html5QrRef.current = html5Qr;

      // TypeScript: el módulo no expone tipos oficiales; usamos cast.
      type StartConfig = {
        fps: number;
        qrbox?:
          | { width: number; height: number }
          | ((viewfinderWidth: number, viewfinderHeight: number) => { width: number; height: number });
        aspectRatio?: number;
        formatsToSupport?: number[];
      };
      type ScanEngineResult = { result?: { format?: { formatName?: string } } };
      type ScannerInstance = {
        start: (
          cameraIdOrConfig: string | MediaTrackConstraints,
          config: StartConfig,
          onSuccess: (text: string, result?: ScanEngineResult) => void,
          onError?: (err: unknown) => void
        ) => Promise<void>;
        applyVideoConstraints: (constraints: MediaTrackConstraints) => Promise<void>;
        stop: () => Promise<void>;
        pause: (shouldPause?: boolean) => void;
        resume: () => void;
      };

      const inst = html5Qr as ScannerInstance;
      const startConfig: StartConfig = {
        fps: 12,
        // Franja ancha: los códigos 1D (Code 128/39) son largos y bajos.
        qrbox: (vw, vh) => ({
          width: Math.max(50, Math.floor(vw * 0.9)),
          height: Math.max(50, Math.floor(vh * 0.5)),
        }),
        aspectRatio: 1.3333,
      };

      const onFrameError = () => {
        // Errores silenciosos por frame: html5-qrcode emite muchos.
      };
      const onOk = (text: string, res?: ScanEngineResult) => {
        // El formato real viene en result.result.format.formatName (antes se leía mal -> "UNK").
        const formatName = res?.result?.format?.formatName;
        const key = text.trim();
        if (!key) return;

        // Confirmación: el mismo código debe leerse CONFIRM_READS veces seguidas.
        // Una lectura espuria de ruido casi nunca se repite idéntica.
        const now = Date.now();
        const pend = pendingReadRef.current;
        if (pend && pend.code === key && now - pend.last <= CONFIRM_WINDOW_MS) {
          pend.count += 1;
          pend.last = now;
        } else {
          pendingReadRef.current = { code: key, count: 1, last: now };
        }
        if ((pendingReadRef.current?.count ?? 0) >= CONFIRM_READS) {
          pendingReadRef.current = null;
          handleDetected(text, { format: formatName });
        }
      };

      // Solo cámara TRASERA. Con { facingMode: "environment" } (ideal) algunos Android
      // abren la frontal; con "exact" se fuerza la trasera o falla (y entonces
      // caemos al plan B por deviceId). NO pasar un string: se toma como deviceId.
      pendingReadRef.current = null;
      try {
        await inst.start({ facingMode: { exact: "environment" } }, startConfig, onOk, onFrameError);
      } catch (firstErr) {
        const n =
          firstErr && typeof firstErr === "object" && "name" in firstErr
            ? String((firstErr as { name: unknown }).name)
            : "";
        if (n === "NotAllowedError") throw firstErr;

        // Plan B: elegir la cámara trasera por deviceId, descartando las frontales.
        const cams = await lib.Html5Qrcode.getCameras();
        if (!cams.length) throw firstErr;
        const notFront = cams.filter((c) => !/front|user|frontal|delantera|selfie/i.test(c.label));
        const pool = notFront.length ? notFront : cams;
        const back = pool.find((c) => /back|rear|trasera|environment/i.test(c.label)) ?? pool[0];
        await inst.start(back.id, { ...startConfig }, onOk, onFrameError);
      }

      // Resolución alta + enfoque continuo (+ linterna si estaba activa).
      try {
        await inst.applyVideoConstraints(buildVideoConstraints(configRef.current.torchOn));
      } catch {
        // ignore: no todos los dispositivos soportan estas constraints.
      }

      setCameraReady(true);
      setIsRunning(true);
      setIsPaused(false);
    } catch (e) {
      // html5-qrcode rechaza con strings u objetos DOMException, no siempre Error.
      const raw =
        typeof e === "string"
          ? e
          : e && typeof e === "object" && "message" in e
          ? String((e as { message: unknown }).message)
          : "";
      const name =
        e && typeof e === "object" && "name" in e
          ? String((e as { name: unknown }).name)
          : "";
      let msg = "No se pudo iniciar la cámara";
      if (name === "NotAllowedError" || /permission|denied|allowed/i.test(raw)) {
        msg = "Permiso de cámara denegado. Ve a Ajustes > Apps > Serial Data > Permisos y activa Cámara.";
      } else if (name === "NotFoundError" || /no camera|not found|requested device/i.test(raw)) {
        msg = "No se encontró ninguna cámara en el dispositivo.";
      } else if (name === "NotReadableError" || /could not start video|in use/i.test(raw)) {
        msg = "La cámara está en uso por otra app o no se pudo abrir. Ciérrala e intenta de nuevo.";
      } else if (name === "OverconstrainedError" || /overconstrained/i.test(raw)) {
        msg = "La cámara no admite la configuración pedida. Prueba el botón de cambiar cámara.";
      } else if (raw) {
        msg = `No se pudo iniciar la cámara: ${raw}`;
      }
      setError(msg);
      setCameraReady(false);
    }
  }, [handleDetected]);

  const stopScanner = useCallback(async () => {
    const inst = html5QrRef.current as {
      stop?: () => Promise<void>;
    } | null;
    if (inst && typeof inst.stop === "function") {
      try {
        await inst.stop();
      } catch {
        // ignore
      }
    }
    html5QrRef.current = null;
    setIsRunning(false);
    setCameraReady(false);
  }, []);

  const togglePause = useCallback(() => {
    const inst = html5QrRef.current as {
      pause?: (v?: boolean) => void;
      resume?: () => void;
    } | null;
    if (!inst) return;
    if (isPaused) {
      inst.resume?.();
      setIsPaused(false);
    } else {
      inst.pause?.(true);
      setIsPaused(true);
    }
  }, [isPaused]);

  const toggleTorch = useCallback(async () => {
    const next = !scannerConfig.torchOn;
    onScannerConfigChange({ torchOn: next });
    const inst = html5QrRef.current as {
      applyVideoConstraints?: (c: MediaTrackConstraints) => Promise<void>;
    } | null;
    if (inst && typeof inst.applyVideoConstraints === "function") {
      try {
        await inst.applyVideoConstraints(buildVideoConstraints(next));
      } catch {
        // ignore
      }
    }
  }, [onScannerConfigChange, scannerConfig.torchOn]);

  // --- Limpieza al desmontar ---
  useEffect(() => {
    return () => {
      void stopScanner();
    };
  }, [stopScanner]);

  // --- Ingreso manual ---
  const submitManual = useCallback(() => {
    const v = manualValue.trim();
    if (!v) return;
    handleDetected(v, { format: "QR_CODE" }); // asumimos QR para el ingreso manual.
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

      {/* Región del video del escáner */}
      <div
        className="relative mx-auto w-full max-w-md overflow-hidden rounded-lg border border-warehouse-border bg-black"
        style={{ aspectRatio: "4 / 3", minHeight: 240 }}
      >
        {/*
          IMPORTANTE: este div lo manipula html5-qrcode directamente (inyecta <video>,
          canvas, etc.). React NO debe renderizar hijos aquí, o al iniciar/detener la
          cámara falla con "removeChild ... not a child of this node".
        */}
        <div id={containerId} className="h-full w-full" />

        {/* Cartel de cámara apagada: hermano del contenedor, no hijo. */}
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

      {/* Formatos soportados (info colapsable) */}
      <details className="mt-3 text-xs text-warehouse-muted">
        <summary className="cursor-pointer">Formatos habilitados ({getHtml5QrcodeSupportedFormats().length})</summary>
        <p className="mt-1 font-mono">{getHtml5QrcodeSupportedFormats().join(", ")}</p>
      </details>

      {cameraReady && isRunning && (
        <p className="mt-2 text-xs text-warehouse-ok">
          Escáner activo: apunta a un código y se registrará automáticamente.
        </p>
      )}
    </section>
  );
}
