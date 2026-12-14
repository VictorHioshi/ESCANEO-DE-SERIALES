"use client";

import { useMemo, useState } from "react";
import {
  CheckCircle2,
  AlertTriangle,
  XOctagon,
  Search,
  Download,
  Trash2,
} from "lucide-react";
import type {
  ExpectedSerialEntry,
  NormalizedScan,
  ReconciliationStatus,
} from "@/types/scanner";
import {
  buildExportFileName,
  buildReconciliationWorkbook,
  exportWorkbookForApk,
} from "@/utils/excelHandler";

interface ReconciliationDashboardProps {
  scans: NormalizedScan[];
  expected: ExpectedSerialEntry[];
  expectedFileName: string;
  expectedColumn: string;
  onClearScans: () => void;
}

type FilterTab = "ALL" | "VERIFICADO" | "FALTANTE" | "SOBRANTE" | "DUPLICADO";

/**
 * Dashboard de conciliación en tiempo real (cruce 3 vías):
 *   - Coinciden: seriales escaneados que estaban en la lista del proveedor.
 *   - Faltantes: seriales esperados que aún no se han escaneado.
 *   - Sobrantes / No listados: seriales escaneados que NO están en la lista.
 *   - Duplicados: re-lecturas del mismo serial.
 */
export default function ReconciliationDashboard({
  scans,
  expected,
  expectedFileName,
  expectedColumn,
  onClearScans,
}: ReconciliationDashboardProps) {
  const [tab, setTab] = useState<FilterTab>("ALL");
  const [query, setQuery] = useState("");
  const [exporting, setExporting] = useState(false);
  const [lastExportMsg, setLastExportMsg] = useState<string | null>(null);

  // --- Cómputo de resumen ---
  const summary = useMemo(() => {
    const expectedSet = new Set(expected.map((e) => e.normalized));
    const verifiedSet = new Set(
      scans.filter((s) => s.status === "VERIFICADO").map((s) => s.normalizedCode)
    );
    const surplus = scans.filter((s) => s.status === "SOBRANTE");
    const duplicates = scans.filter((s) => s.status === "DUPLICADO");
    const missing = expected.filter((e) => !verifiedSet.has(e.normalized));
    const totalExpected = expected.length;
    const totalScanned = scans.length;
    const progressPct =
      totalExpected > 0 ? Math.min(100, Math.round((verifiedSet.size / totalExpected) * 100)) : 0;

    return {
      totalExpected,
      totalScanned,
      verified: verifiedSet.size,
      surplus: surplus.length,
      duplicates: duplicates.length,
      missing: missing.length,
      progressPct,
      expectedSet,
      verifiedSet,
      missingEntries: missing,
    };
  }, [scans, expected]);

  // --- Faltantes como lista de ExpectedSerialEntry ---
  const missingEntries = summary.missingEntries;

  // --- Filtrado de filas para la tabla principal ---
  const filteredRows = useMemo(() => {
    const q = query.trim().toUpperCase();
    return scans
      .filter((s) => {
        if (tab === "ALL") return true;
        if (tab === "VERIFICADO") return s.status === "VERIFICADO";
        if (tab === "SOBRANTE") return s.status === "SOBRANTE";
        if (tab === "DUPLICADO") return s.status === "DUPLICADO";
        if (tab === "FALTANTE") {
          // En la tabla de FALTANTE mostramos los seriales esperados no verificados.
          return false;
        }
        return true;
      })
      .filter((s) => {
        if (!q) return true;
        return (
          s.normalizedCode.toUpperCase().includes(q) ||
          s.rawCode.toUpperCase().includes(q) ||
          s.formatAbbr.toUpperCase().includes(q)
        );
      });
  }, [scans, tab, query]);

  // --- Exportación ---
  const handleExport = async () => {
    setExporting(true);
    setLastExportMsg(null);
    try {
      const wb = buildReconciliationWorkbook(
        scans,
        expected,
        expectedFileName,
        expectedColumn
      );
      const fileName = buildExportFileName();
      const result = await exportWorkbookForApk(wb, fileName);
      setLastExportMsg(
        result.method === "native"
          ? `Guardado en Documents: ${result.path ?? fileName}`
          : `Descargado como ${fileName}`
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Error al exportar";
      setLastExportMsg(`Error: ${msg}`);
    } finally {
      setExporting(false);
    }
  };

  const tabs: { id: FilterTab; label: string; count: number; icon: JSX.Element; color: string }[] = [
    {
      id: "ALL",
      label: "Todos",
      count: scans.length,
      icon: <Search className="h-4 w-4" />,
      color: "text-warehouse-text",
    },
    {
      id: "VERIFICADO",
      label: "Coinciden",
      count: summary.verified,
      icon: <CheckCircle2 className="h-4 w-4" />,
      color: "text-warehouse-ok",
    },
    {
      id: "FALTANTE",
      label: "Faltantes",
      count: summary.missing,
      icon: <AlertTriangle className="h-4 w-4" />,
      color: "text-warehouse-warn",
    },
    {
      id: "SOBRANTE",
      label: "Sobrantes",
      count: summary.surplus,
      icon: <XOctagon className="h-4 w-4" />,
      color: "text-warehouse-err",
    },
    {
      id: "DUPLICADO",
      label: "Duplicados",
      count: summary.duplicates,
      icon: <AlertTriangle className="h-4 w-4" />,
      color: "text-warehouse-err",
    },
  ];

  return (
    <section
      className="rounded-xl border border-warehouse-border bg-warehouse-panel p-4"
      aria-label="Panel de conciliación"
    >
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-warehouse-text">Conciliación en tiempo real</h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExport}
            disabled={exporting || scans.length === 0}
            className="rounded-md bg-warehouse-accent px-3 py-1.5 text-sm font-semibold text-black disabled:opacity-50"
            title="Exportar Excel con Resumen + Detalle Completo"
          >
            <Download className="inline h-4 w-4" /> {exporting ? "Exportando…" : "Exportar Excel"}
          </button>
          <button
            type="button"
            onClick={() => {
              if (confirm("¿Limpiar todos los escaneos? La lista esperada se conserva.")) {
                onClearScans();
              }
            }}
            className="rounded-md border border-warehouse-border px-2 py-1.5 text-xs text-warehouse-muted"
            title="Borrar escaneos"
          >
            <Trash2 className="inline h-4 w-4" /> Limpiar
          </button>
        </div>
      </header>

      {lastExportMsg && (
        <p className="mb-2 text-xs text-warehouse-accent" role="status">
          {lastExportMsg}
        </p>
      )}

      {/* Contadores principales */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <StatCard
          label="Coinciden"
          value={summary.verified}
          total={summary.totalExpected}
          color="ok"
        />
        <StatCard
          label="Faltantes"
          value={summary.missing}
          total={summary.totalExpected}
          color="warn"
        />
        <StatCard
          label="Sobrantes"
          value={summary.surplus}
          total={summary.totalScanned}
          color="err"
        />
        <StatCard
          label="Duplicados"
          value={summary.duplicates}
          total={summary.totalScanned}
          color="err"
        />
      </div>

      {/* Barra de progreso */}
      <div className="mt-4 rounded-2xl border border-warehouse-border bg-warehouse-bg p-4">
        <div className="mb-2 flex items-center justify-between text-xs text-warehouse-muted">
          <span>
            Progreso: {summary.verified}/{summary.totalExpected}
          </span>
          <span className="text-xl font-bold tabular-nums text-warehouse-ok">{summary.progressPct}%</span>
        </div>
        <div className="h-3 w-full overflow-hidden rounded-full bg-warehouse-bg">
          <div
            className="h-full bg-warehouse-ok transition-all"
            style={{ width: `${summary.progressPct}%` }}
          />
        </div>
      </div>

      {/* Pestañas + buscador */}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            aria-pressed={tab === t.id}
            className={`flex items-center gap-1 rounded-md border px-2 py-1 text-xs ${
              tab === t.id
                ? "border-warehouse-accent bg-warehouse-accent/15"
                : "border-warehouse-border text-warehouse-muted"
            } ${t.color}`}
          >
            {t.icon}
            {t.label}
            <span className="ml-1 rounded bg-warehouse-bg px-1.5 py-0.5 font-mono text-[10px]">
              {t.count}
            </span>
          </button>
        ))}
        <div className="relative w-full">
          <Search className="absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-warehouse-muted" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar serial…"
            aria-label="Buscar serial en historial"
            className="min-h-12 w-full rounded-xl border border-warehouse-border bg-warehouse-bg py-2 pl-8 pr-3 text-sm text-warehouse-text"
          />
        </div>
      </div>

      {/* Tabla */}
      <div className="mt-3 max-h-[420px] overflow-auto rounded-xl border border-warehouse-border">
        {tab === "FALTANTE" ? (
          <MissingTable entries={missingEntries} query={query} />
        ) : (
          <ScanTable
            rows={filteredRows}
            emptyMsg={
              scans.length === 0
                ? "Aún no hay escaneos. Inicia el escáner para ver resultados aquí."
                : "No hay filas que coincidan con el filtro."
            }
          />
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Subcomponentes
// ---------------------------------------------------------------------------

function StatCard({
  label,
  value,
  total,
  color,
}: {
  label: string;
  value: number;
  total: number;
  color: "ok" | "warn" | "err";
}) {
  const colorClass =
    color === "ok"
      ? "text-warehouse-ok border-warehouse-ok/40"
      : color === "warn"
        ? "text-warehouse-warn border-warehouse-warn/40"
        : "text-warehouse-err border-warehouse-err/40";
  return (
    <div className={`rounded-xl border bg-warehouse-panel2 p-4 ${colorClass}`}>
      <div className="text-xs text-warehouse-muted">{label}</div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className="text-3xl font-bold tabular-nums">{value}</span>
        <span className="text-xs text-warehouse-muted">/ {total}</span>
      </div>
    </div>
  );
}

function ScanTable({ rows, emptyMsg }: { rows: NormalizedScan[]; emptyMsg: string }) {
  if (rows.length === 0) {
    return (
      <div className="p-6 text-center text-sm text-warehouse-muted">{emptyMsg}</div>
    );
  }
  return (
    <table className="w-full text-left text-xs">
      <thead className="sticky top-0 z-10 bg-warehouse-bg text-warehouse-muted">
        <tr>
          <th className="px-2 py-1.5 font-medium">#</th>
          <th className="px-2 py-1.5 font-medium">Serial Normalizado</th>
          <th className="px-2 py-1.5 font-medium">Crudo</th>
          <th className="px-2 py-1.5 font-medium">Formato</th>
          <th className="px-2 py-1.5 font-medium">Estado</th>
          <th className="px-2 py-1.5 font-medium">Hora</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((s, idx) => (
          <tr
            key={`${s.scannedAt}-${idx}`}
            className="border-t border-warehouse-border/60 even:bg-warehouse-panel2/40"
          >
            <td className="px-2 py-1 text-warehouse-muted">{idx + 1}</td>
            <td className="px-3 py-3 font-mono text-warehouse-text">{s.normalizedCode}</td>
            <td className="px-3 py-3 font-mono text-warehouse-muted">{s.rawCode}</td>
            <td className="px-2 py-1 text-warehouse-accent">{s.formatAbbr}</td>
            <td className="px-2 py-1">
              <StatusBadge status={s.status} />
            </td>
            <td className="px-2 py-1 text-warehouse-muted">{formatTime(s.scannedAt)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MissingTable({
  entries,
  query,
}: {
  entries: ExpectedSerialEntry[];
  query: string;
}) {
  const q = query.trim().toUpperCase();
  const filtered = entries.filter((e) => {
    if (!q) return true;
    return e.normalized.toUpperCase().includes(q) || e.raw.toUpperCase().includes(q);
  });
  if (filtered.length === 0) {
    return (
      <div className="p-6 text-center text-sm text-warehouse-muted">
        {q ? "No hay faltantes que coincidan con la búsqueda." : entries.length === 0 ? "No hay seriales pendientes en la lista actual." : "No hay resultados."}
      </div>
    );
  }
  return (
    <table className="w-full text-left text-xs">
      <thead className="sticky top-0 z-10 bg-warehouse-bg text-warehouse-muted">
        <tr>
          <th className="px-2 py-1.5 font-medium">Fila Excel</th>
          <th className="px-2 py-1.5 font-medium">Serial Esperado</th>
          <th className="px-2 py-1.5 font-medium">Crudo</th>
          <th className="px-2 py-1.5 font-medium">Columna</th>
        </tr>
      </thead>
      <tbody>
        {filtered.map((e, idx) => (
          <tr key={`${e.rowIndex}-${idx}`} className="border-t border-warehouse-border/60 even:bg-warehouse-panel2/40">
            <td className="px-2 py-1 text-warehouse-muted">{e.rowIndex}</td>
            <td className="px-3 py-3 font-mono text-warehouse-text">{e.normalized}</td>
            <td className="px-3 py-3 font-mono text-warehouse-muted">{e.raw}</td>
            <td className="px-2 py-1 text-warehouse-muted">{e.column}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function StatusBadge({ status }: { status: ReconciliationStatus }) {
  const map: Record<ReconciliationStatus, { cls: string; label: string }> = {
    VERIFICADO: { cls: "bg-warehouse-ok/15 text-warehouse-ok", label: "VERIFICADO" },
    SOBRANTE: { cls: "bg-warehouse-err/15 text-warehouse-err", label: "SOBRANTE" },
    DUPLICADO: { cls: "bg-warehouse-warn/15 text-warehouse-warn", label: "DUPLICADO" },
  };
  const m = map[status];
  return (
    <span className={`whitespace-nowrap rounded-full px-2 py-1 text-[10px] font-semibold ${m.cls}`}>{m.label}</span>
  );
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  } catch {
    return iso;
  }
}
