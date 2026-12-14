"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
  Upload,
  FileSpreadsheet,
  Settings2,
  RotateCcw,
  Package,
  ScanLine,
  ListChecks,
} from "lucide-react";
import BarcodeScanner from "@/components/BarcodeScanner";
import ReconciliationDashboard from "@/components/ReconciliationDashboard";
import { useScannerStorage } from "@/hooks/useScannerStorage";
import {
  importExcelFile,
  rebuildExpectedFromColumn,
} from "@/utils/excelHandler";
import type {
  ExcelImportResult,
  NormalizationConfig,
  ScannerConfig,
} from "@/types/scanner";

export default function HomePage() {
  const {
    state,
    hydrated,
    setExpected,
    addScan,
    clearScans,
    setNormalization,
    setScannerConfig,
    resetAll,
  } = useScannerStorage();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importedHeaders, setImportedHeaders] = useState<string[]>([]);
  const [importedRows, setImportedRows] = useState<string[][]>([]);
  const [columnCandidates, setColumnCandidates] = useState<string[]>([]);
  const [selectedColumn, setSelectedColumn] = useState<string>("");
  const [showNormPanel, setShowNormPanel] = useState(false);

  // Set de seriales esperados (normalizados) para conciliación O(1).
  const expectedSet = useMemo(
    () => new Set(state.expected.map((e) => e.normalized)),
    [state.expected]
  );

  // --- Importar Excel / CSV ---
  const handleFile = useCallback(
    async (file: File) => {
      setImporting(true);
      setImportError(null);
      try {
        const result: ExcelImportResult = await importExcelFile(file, state.normalization);
        setImportedHeaders(result.headers);
        setImportedRows(result.rows);
        setColumnCandidates(result.columnCandidates);
        const col = result.detectedColumn ?? result.columnCandidates[0] ?? "";
        setSelectedColumn(col);
        setExpected(result.expected, result.fileName, col);
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Error al importar el archivo";
        setImportError(msg);
      } finally {
        setImporting(false);
      }
    },
    [setExpected, state.normalization]
  );

  const handleColumnChange = useCallback(
    (col: string) => {
      setSelectedColumn(col);
      const rebuilt = rebuildExpectedFromColumn(
        importedHeaders,
        importedRows,
        col,
        state.normalization
      );
      setExpected(rebuilt, state.expectedFileName, col);
    },
    [importedHeaders, importedRows, setExpected, state.expectedFileName, state.normalization]
  );

  const onInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) void handleFile(f);
  };

  // --- Panel de normalización (editable en runtime) ---
  const updateNorm = (patch: Partial<NormalizationConfig>) => {
    const next: NormalizationConfig = { ...state.normalization, ...patch };
    setNormalization(next);
    // Si ya hay un Excel cargado, reconstruir expected con la nueva config.
    if (importedHeaders.length > 0 && selectedColumn) {
      const rebuilt = rebuildExpectedFromColumn(
        importedHeaders,
        importedRows,
        selectedColumn,
        next
      );
      setExpected(rebuilt, state.expectedFileName, selectedColumn);
    }
  };

  // --- Scanner config ---
  const updateScanner = (patch: Partial<ScannerConfig>) => {
    setScannerConfig(patch);
  };

  if (!hydrated) {
    return (
      <main className="flex min-h-screen items-center justify-center">
        <p className="text-warehouse-muted">Cargando Serial Data…</p>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-6xl px-3 py-4 sm:px-5 sm:py-6">
      {/* Cabecera */}
      <header className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-sky-400/30 bg-sky-400/10"><ScanLine className="h-7 w-7 text-warehouse-accent" /></div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-warehouse-text sm:text-3xl">Serial Data</h1>
            <p className="text-xs text-warehouse-muted">
              Inventario inteligente · Escaneo y conciliación
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            if (confirm("¿Reiniciar todo? Se borrarán escaneos y lista esperada.")) {
              resetAll();
              setImportedHeaders([]);
              setImportedRows([]);
              setColumnCandidates([]);
              setSelectedColumn("");
            }
          }}
          className="rounded-md border border-warehouse-border px-2 py-1 text-xs text-warehouse-muted"
        >
          <RotateCcw className="inline h-4 w-4" /> Reiniciar
        </button>
      </header>

      <div className="mb-4 grid grid-cols-2 gap-3">
        <div className="rounded-2xl border border-sky-400/20 bg-warehouse-panel p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-warehouse-muted">Seriales esperados</p>
          <p className="mt-1 text-3xl font-bold tabular-nums text-warehouse-accent">{state.expected.length}</p>
        </div>
        <div className="rounded-2xl border border-emerald-400/20 bg-warehouse-panel p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-warehouse-muted">Lecturas registradas</p>
          <p className="mt-1 text-3xl font-bold tabular-nums text-warehouse-ok">{state.scans.length}</p>
        </div>
      </div>
      {/* Layout: columna izquierda = importador + escáner + norm; derecha = dashboard */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* --- Columna izquierda --- */}
        <div className="flex flex-col gap-4">
          {/* Importador de lista del proveedor */}
          <section
            className="rounded-xl border border-warehouse-border bg-warehouse-panel p-4"
            aria-label="Importador de lista del proveedor"
          >
            <header className="mb-3 flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-warehouse-accent" />
              <h2 className="text-lg font-semibold">Lista del proveedor (Excel / CSV)</h2>
            </header>

            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={onInputChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={importing}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-warehouse-accent/60 bg-warehouse-panel2 py-5 text-sm text-warehouse-accent"
            >
              <Upload className="h-5 w-5" />
              {importing ? "Importando…" : "Subir .xlsx / .xls / .csv"}
            </button>

            {importError && (
              <p className="mt-2 text-sm text-warehouse-err" role="alert">
                {importError}
              </p>
            )}

            {state.expectedFileName && (
              <div className="mt-3 space-y-2 text-sm">
                <p className="text-warehouse-muted">
                  Archivo: <span className="text-warehouse-text">{state.expectedFileName}</span>
                </p>
                <p className="text-warehouse-muted">
                  Total esperados en guía:{" "}
                  <span className="font-bold text-warehouse-text">{state.expected.length}</span>{" "}
                  seriales
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="column-select" className="text-xs text-warehouse-muted">
                    Columna de seriales:
                  </label>
                  <select
                    id="column-select"
                    value={selectedColumn}
                    onChange={(e) => handleColumnChange(e.target.value)}
                    className="rounded-md border border-warehouse-border bg-warehouse-bg px-2 py-1 text-sm text-warehouse-text"
                  >
                    {/* Si la columna detectada no estaba en candidates, la incluimos. */}
                    {Array.from(
                      new Set([...columnCandidates, selectedColumn, ...importedHeaders])
                    )
                      .filter(Boolean)
                      .map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                  </select>
                </div>
                {importedHeaders.length > 0 && (
                  <details className="text-xs text-warehouse-muted">
                    <summary className="cursor-pointer">
                      Cabeceras detectadas ({importedHeaders.length})
                    </summary>
                    <p className="mt-1 font-mono">{importedHeaders.join(" · ")}</p>
                  </details>
                )}
              </div>
            )}
          </section>

          {/* Escáner */}
          <BarcodeScanner
            scans={state.scans}
            expectedSet={expectedSet}
            normalization={state.normalization}
            scannerConfig={state.scanner}
            onScan={addScan}
            onScannerConfigChange={updateScanner}
          />

          {/* Panel de normalización colapsable */}
          <section
            className="rounded-xl border border-warehouse-border bg-warehouse-panel p-4"
            aria-label="Panel de normalización"
          >
            <button
              type="button"
              onClick={() => setShowNormPanel((v) => !v)}
              className="flex w-full items-center justify-between text-left"
            >
              <span className="flex items-center gap-2 text-warehouse-text">
                <Settings2 className="h-5 w-5 text-warehouse-accent" />
                <span className="text-lg font-semibold">Normalización de seriales</span>
              </span>
              <span className="text-xs text-warehouse-muted">{showNormPanel ? "Ocultar" : "Mostrar"}</span>
            </button>

            {showNormPanel && (
              <div className="mt-3 space-y-3 text-sm">
                <NormToggle
                  label="Eliminar prefijos (SERIAL, SN, S/N, LOTE, REF, ID…)"
                  value={state.normalization.stripPrefixes}
                  onChange={(v) => updateNorm({ stripPrefixes: v })}
                />
                <NormToggle
                  label="Extraer serial GS1 con AI (21)"
                  value={state.normalization.extractGs1Serial}
                  onChange={(v) => updateNorm({ extractGs1Serial: v })}
                />
                <NormToggle
                  label="Eliminar ceros a la izquierda"
                  value={state.normalization.stripLeadingZeros}
                  onChange={(v) => updateNorm({ stripLeadingZeros: v })}
                />
                <NormToggle
                  label="Convertir todo a mayúsculas"
                  value={state.normalization.uppercase}
                  onChange={(v) => updateNorm({ uppercase: v })}
                />
                <div className="grid grid-cols-2 gap-3">
                  <NormNumber
                    label="Recortar N caracteres iniciales"
                    value={state.normalization.trimLeadingChars}
                    min={0}
                    max={32}
                    onChange={(v) => updateNorm({ trimLeadingChars: v })}
                  />
                  <NormNumber
                    label="Conservar últimos N caracteres"
                    value={state.normalization.keepLastChars}
                    min={0}
                    max={64}
                    onChange={(v) => updateNorm({ keepLastChars: v })}
                  />
                </div>
                <div className="rounded-md border border-warehouse-border bg-warehouse-panel2 p-2 text-xs text-warehouse-muted">
                  Configuración del escáner:
                  <div className="mt-1 grid grid-cols-2 gap-2">
                    <label className="flex items-center gap-1">
                      Cooldown (s):
                      <input
                        type="number"
                        min={0.3}
                        max={5}
                        step={0.1}
                        value={(state.scanner.cooldownMs / 1000).toFixed(1)}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value);
                          if (!isNaN(v)) updateScanner({ cooldownMs: Math.round(v * 1000) });
                        }}
                        className="w-16 rounded border border-warehouse-border bg-warehouse-bg px-1 text-warehouse-text"
                      />
                    </label>
                    <label className="flex items-center gap-1 text-xs">
                      <input
                        type="checkbox"
                        checked={state.scanner.soundEnabled}
                        onChange={(e) => updateScanner({ soundEnabled: e.target.checked })}
                      />
                      Sonido
                    </label>
                    <label className="flex items-center gap-1 text-xs">
                      <input
                        type="checkbox"
                        checked={state.scanner.vibrateEnabled}
                        onChange={(e) => updateScanner({ vibrateEnabled: e.target.checked })}
                      />
                      Vibración
                    </label>
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>

        {/* --- Columna derecha --- */}
        <div className="flex flex-col gap-4">
          <ReconciliationDashboard
            scans={state.scans}
            expected={state.expected}
            expectedFileName={state.expectedFileName}
            expectedColumn={state.expectedColumn}
            onClearScans={clearScans}
          />

          {/* Indicadores rápidos */}
          <section className="rounded-xl border border-warehouse-border bg-warehouse-panel p-4 text-xs text-warehouse-muted">
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex items-center gap-1">
                <ScanLine className="h-4 w-4" /> Escaneos: {state.scans.length}
              </span>
              <span className="flex items-center gap-1">
                <ListChecks className="h-4 w-4" /> Esperados: {state.expected.length}
              </span>
              <span className="ml-auto">
                Auto-guardado: {hydrated ? "activo" : "pendiente"}
              </span>
            </div>
          </section>
        </div>
      </div>

      <footer className="mt-6 text-center text-xs text-warehouse-muted">
        Serial Data · Next.js + Capacitor · Build APK con GitHub Actions
      </footer>
    </main>
  );
}

// ---------------------------------------------------------------------------
// Subcomponentes UI para el panel de normalización
// ---------------------------------------------------------------------------

function NormToggle({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-warehouse-text">
      <input
        type="checkbox"
        checked={value}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 accent-warehouse-accent"
      />
      <span>{label}</span>
    </label>
  );
}

function NormNumber({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-warehouse-text">
      <span className="text-xs text-warehouse-muted">{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        value={value}
        onChange={(e) => {
          const v = parseInt(e.target.value, 10);
          if (!isNaN(v)) onChange(Math.max(min, Math.min(max, v)));
          else onChange(0);
        }}
        className="rounded border border-warehouse-border bg-warehouse-bg px-2 py-1 text-warehouse-text"
      />
    </label>
  );
}
