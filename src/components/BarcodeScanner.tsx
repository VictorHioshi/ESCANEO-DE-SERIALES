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
      // Html5Qrcode es una clase (constructor) con métodos estáticos como getCameras().
      type Html5QrcodeCtorType = (new (id: string) => unknown) & {
        getCameras: () => Promise<Array<{ id: string; label?: string }>>;
      };
      const Html5QrcodeCtor = (
        mod as unknown as { Html5Qrcode: Html5QrcodeCtorType }
      ).Html5Qrcode;
      const html5Qr = new Html5QrcodeCtor(containerId);
      html5QrRef.current = html5Qr;

      // TypeScript: el módulo no expone tipos oficiales; usamos cast.
      type StartConfig = {
        fps: number;
        qrbox?: { width: number; height: number };
        aspectRatio?: number;
        formatsToSupport?: number[];
      };
      type ScannerInstance = {
        start: (
          cameraIdOrFacingMode: string,
          config: StartConfig,
          onSuccess: (text: string, result?: { format?: string }) => void,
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
        qrbox: { width: 280, height: 200 },
        aspectRatio: 1.3333,
      };

      const onStartSuccess = (text: string, result?: { format?: string }) =>
        handleDetected(text, result);
      const onStartError = () => {
        // Errores silenciosos por frame: html5-qrcode emite muchos.
      };

      // --- Enumeración de cámaras para evitar OverconstrainedError ---
      // html5-qrcode convierte facingMode "environment" en { exact: "environment" }
      // que falla en WebView de Honor/Huawei/MagicOS porque no exponen cameras
      // con label "environment". Solución: enumerar con getCameras() y elegir por ID.
      let cameras: Array<{ id: string; label?: string }> = [];
      try {
        cameras = await Html5QrcodeCtor.getCameras();
      } catch {
        // Si falla la enumeración, usamos facingMode como fallback.
      }

      // Heurística para detectar cámara trasera por label.
      const backKeywords = /back|rear|environment|trasera|posterior/i;
      let selectedCameraId: string | null = null;
      if (cameras.length > 0) {
        const preferred =
          cameras.find((c) => c.label && backKeywords.test(c.label)) ??
          cameras[cameras.length - 1]; // si no encuentra "back", usar la última.
        selectedCameraId = preferred.id;
      }

      // Intentar iniciar con cameraId (preferido) o facingMode (fallback).
      // Siempre envolvemos en try/catch para reintentar con fallback progresivo.
      const tryStart = async (attempt: "cameraId" | "facingEnv" | "facingUser" | "firstCamera"): Promise<void> => {
        if (attempt === "cameraId" && selectedCameraId) {
          await inst.start(selectedCameraId, startConfig, onStartSuccess, onStartError);
        } else if (attempt === "facingEnv") {
          await inst.start("environment", startConfig, onStartSuccess, onStartError);
        } else if (attempt === "facingUser") {
          await inst.start("user", startConfig, onStartSuccess, onStartError);
        } else if (attempt === "firstCamera" && cameras.length > 0) {
          await inst.start(cameras[0].id, startConfig, onStartSuccess, onStartError);
        } else {
          throw new Error("No hay cámaras disponibles para iniciar.");
        }
      };

      // Secuencia de intentos: cameraId -> facingEnv -> facingUser -> firstCamera.
      // Cada fallback solo se prueba si el anterior lanza OverconstrainedError.
      const attempts: Array<"cameraId" | "facingEnv" | "facingUser" | "firstCamera"> = [
        "cameraId",
        "facingEnv",
        "facingUser",
        "firstCamera",
      ];
      let started = false;
      let lastErr: unknown = null;
      for (const attempt of attempts) {
        try {
          await tryStart(attempt);
          started = true;
          break;
        } catch (err) {
          lastErr = err;
          const errName =
            err && typeof err === "object" && "name" in err
              ? String((err as { name: unknown }).name)
              : "";
          const errRaw =
            typeof err === "string"
              ? err
              : err && typeof err === "object" && "message" in err
                ? String((err as { message: unknown }).message)
                : "";
          // Solo reintentar si es OverconstrainedError o constraint-related.
          const isOverconstrained =
            errName === "OverconstrainedError" ||
            errName === "ConstraintNotSatisfiedError" ||
            /overconstrained|constraint|not\s*satisf/i.test(errRaw);
          if (!isOverconstrained) {
            // Otro tipo de error (NotAllowed, NotReadable, etc.): propagar.
            throw err;
          }
          // Continuar con el siguiente intento.
        }
      }
      if (!started) {
        throw lastErr ?? new Error("No se pudo iniciar ninguna cámara tras varios intentos.");
      }

      // Activar torch si estaba habilitado.
      if (scannerConfig.torchOn) {
        try {
          await inst.applyVideoConstraints({ advanced: [{ torch: true } as MediaTrackConstraintSet] });
        } catch {
          // ignore: algunos dispositivos no soportan torch.
        }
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
      } else if (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError" || /overconstrained|constraint/i.test(raw)) {
        msg = "La cámara no soporta las restricciones solicitadas (facingMode o resolución). Se intentaron varias cámaras sin éxito. Reinicia la app e intenta de nuevo.";
      } else if (raw) {
        msg = `No se pudo iniciar la cámara: ${raw}`;
      }
      setError(msg);
      setCameraReady(false);
    }
  }, [handleDetected, scannerConfig.facingMode, scannerConfig.torchOn]);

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
        await inst.applyVideoConstraints({
          advanced: [{ torch: next } as MediaTrackConstraintSet],
        });
      } catch {
        // ignore
      }
    }
  }, [onScannerConfigChange, scannerConfig.torchOn]);

  const switchCamera = useCallback(() => {
    const next: ScannerConfig["facingMode"] =
      scannerConfig.facingMode === "environment" ? "user" : "environment";
    onScannerConfigChange({ facingMode: next });
    // Re-iniciar con la nueva cámara.
    void stopScanner().then(() => {
      setTimeout(() => {
        void startScanner();
      }, 200);
    });
  }, [onScannerConfigChange, scannerConfig.facingMode, startScanner, stopScanner]);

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
            onClick={switchCamera}
            className="rounded-md border border-warehouse-border px-2 py-1 text-xs text-warehouse-muted"
            title="Cambiar cámara"
          >
            <Camera className="inline h-4 w-4" /> Cambiar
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
        id={containerId}
        className="relative mx-auto w-full max-w-md overflow-hidden rounded-lg border border-warehouse-border bg-black"
        style={{ aspectRatio: "4 / 3", minHeight: 240 }}
      >
        {!isRunning && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-warehouse-muted">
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
