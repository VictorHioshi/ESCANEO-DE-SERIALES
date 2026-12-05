import * as XLSX from "xlsx";
import type {
  ExcelImportResult,
  ExpectedSerialEntry,
  NormalizationConfig,
  NormalizedScan,
} from "@/types/scanner";
import { normalizeCode, sanitizeRaw } from "@/utils/serialNormalizer";

/**
 * Manejador de Excel/CSV 100% en cliente con SheetJS (xlsx).
 * Soporta importación de listas del proveedor y exportación de conciliación
 * compatible con APK Android (descarga web estándar + guardado/compartido
 * nativo vía Capacitor Filesystem + Share).
 */

/**
 * Etiquetas que indican la columna de seriales en el Excel del proveedor.
 * La detección es tolerante: ignora mayúsculas, tildes, puntos y guiones.
 */
const SERIAL_COLUMN_LABELS: string[] = [
  "S/N",
  "SN",
  "S-N",
  "S.N.",
  "S.N",
  "SERIAL",
  "SERIAL NUMBER",
  "SERIAL NO",
  "SERIAL NO.",
  "SERIAL #",
  "SERIE",
  "SERIE",
  "N° SERIE",
  "NO. SERIE",
  "NO SERIE",
  "NUMERO SERIAL",
  "NUM SERIAL",
  "NRO SERIAL",
  "NUMERO DE SERIE",
  "NUMERO SERIE",
  "CODIGO",
  "CÓDIGO",
  "CODE",
  "ID",
  "TAG",
];

/**
 * Normaliza un header para comparación tolerante.
 * Quita tildes, mayúsculas, puntos, guiones, espacios y símbolos especiales.
 */
function normalizeHeader(h: string): string {
  if (!h) return "";
  return String(h)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // tildes
    .toUpperCase()
    .replace(/[.\-_\s#°/\\]+/g, "") // puntuación y separadores
    .trim();
}

const NORMALIZED_LABELS_SET = new Set(SERIAL_COLUMN_LABELS.map(normalizeHeader));

/**
 * Lee un archivo .xlsx, .xls o .csv y devuelve el resultado de importación
 * con detección automática de columna de seriales.
 */
export async function importExcelFile(
  file: File,
  config: NormalizationConfig
): Promise<ExcelImportResult> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: "array", cellDates: false });

  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    return {
      headers: [],
      rows: [],
      detectedColumn: null,
      columnCandidates: [],
      expected: [],
      fileName: file.name,
    };
  }

  const sheet = workbook.Sheets[firstSheetName];
  // header: 1 -> array of arrays, defval -> rellena vacíos, raw -> valores crudos.
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: "",
    raw: false,
    blankrows: false,
  });

  if (matrix.length === 0) {
    return {
      headers: [],
      rows: [],
      detectedColumn: null,
      columnCandidates: [],
      expected: [],
      fileName: file.name,
    };
  }

  const headers = (matrix[0] as unknown[]).map((h) => String(h ?? "").trim());
  const dataRows = matrix.slice(1).map((r) => (r as unknown[]).map((c) => String(c ?? "").trim()));

  // Detectar columna candidata.
  const columnCandidates: string[] = [];
  let detectedColumn: string | null = null;

  for (let i = 0; i < headers.length; i++) {
    const header = headers[i];
    const normalized = normalizeHeader(header);
    if (normalized && NORMALIZED_LABELS_SET.has(normalized)) {
      columnCandidates.push(header);
      if (!detectedColumn) detectedColumn = header;
    }
  }

  // Si no se detectó por cabecera, intentamos por contenido: columna con más coincidencias.
  if (!detectedColumn && headers.length > 0) {
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < headers.length; i++) {
      let score = 0;
      for (const row of dataRows) {
        const v = (row[i] ?? "").toString().trim();
        if (v.length >= 3) score++;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0 && bestScore > 0) {
      detectedColumn = headers[bestIdx] || `Columna ${bestIdx + 1}`;
      columnCandidates.push(detectedColumn);
    }
  }

  // Construir entradas esperadas a partir de la columna detectada.
  const expected: ExpectedSerialEntry[] = [];
  if (detectedColumn) {
    const colIdx = headers.indexOf(detectedColumn);
    if (colIdx >= 0) {
      dataRows.forEach((row, idx) => {
        const raw = (row[colIdx] ?? "").toString().trim();
        if (!raw) return;
        const normalized = normalizeCode(raw, config);
        if (!normalized) return;
        expected.push({
          normalized,
          raw: sanitizeRaw(raw),
          rowIndex: idx + 2, // +1 por header, +1 por base 1.
          column: detectedColumn,
        });
      });
    }
  }

  return {
    headers,
    rows: dataRows,
    detectedColumn,
    columnCandidates,
    expected,
    fileName: file.name,
  };
}

/**
 * Re-construye la lista esperada cuando el usuario cambia manualmente
 * la columna seleccionada en la UI.
 */
export function rebuildExpectedFromColumn(
  headers: string[],
  rows: string[][],
  column: string,
  config: NormalizationConfig
): ExpectedSerialEntry[] {
  const colIdx = headers.indexOf(column);
  if (colIdx < 0) return [];
  const out: ExpectedSerialEntry[] = [];
  rows.forEach((row, idx) => {
    const raw = (row[colIdx] ?? "").toString().trim();
    if (!raw) return;
    const normalized = normalizeCode(raw, config);
    if (!normalized) return;
    out.push({
      normalized,
      raw: sanitizeRaw(raw),
      rowIndex: idx + 2,
      column,
    });
  });
  return out;
}

/**
 * Genera el nombre del archivo de exportación con timestamp.
 * Formato: SerialData_Conciliacion_YYYY-MM-DD_HHmm.xlsx
 */
export function buildExportFileName(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const yyyy = now.getFullYear();
  const mm = pad(now.getMonth() + 1);
  const dd = pad(now.getDate());
  const hh = pad(now.getHours());
  const min = pad(now.getMinutes());
  return `SerialData_Conciliacion_${yyyy}-${mm}-${dd}_${hh}${min}.xlsx`;
}

/**
 * Construye el workbook de exportación con dos hojas:
 *   Hoja 1 "Resumen": totales de coincidencias, faltantes, sobrantes, duplicados.
 *   Hoja 2 "Detalle Completo": columnas N°, Serial Normalizado, Serial Crudo,
 *   Formato (Abrev.), Estado, Hora de Escaneo.
 */
export function buildReconciliationWorkbook(
  scans: NormalizedScan[],
  expected: ExpectedSerialEntry[],
  expectedFileName: string,
  expectedColumn: string
): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();

  // ---- Hoja 1: Resumen ----
  const verifiedSet = new Set(
    scans.filter((s) => s.status === "VERIFICADO").map((s) => s.normalizedCode)
  );
  const missing = expected.filter((e) => !verifiedSet.has(e.normalized));
  const surplus = scans.filter((s) => s.status === "SOBRANTE");
  const duplicates = scans.filter((s) => s.status === "DUPLICADO");

  const summaryAoA: (string | number)[][] = [
    ["Serial Data - Resumen de Conciliación"],
    [],
    ["Fecha de generación", new Date().toLocaleString()],
    ["Archivo esperado (proveedor)", expectedFileName || "—"],
    ["Columna seleccionada", expectedColumn || "—"],
    ["Total esperados en guía", expected.length],
    ["Total escaneados", scans.length],
    ["Coinciden (VERIFICADO)", verifiedSet.size],
    ["Faltantes", missing.length],
    ["Sobrantes / No listados", surplus.length],
    ["Duplicados (re-lecturas)", duplicates.length],
    [],
    ["Avance (%)", expected.length > 0 ? Math.round((verifiedSet.size / expected.length) * 100) : 0],
  ];
  const wsSummary = XLSX.utils.aoa_to_sheet(summaryAoA);
  // Ancho de columnas aproximado.
  wsSummary["!cols"] = [{ wch: 38 }, { wch: 24 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, "Resumen");

  // ---- Hoja 2: Detalle Completo ----
  const detailHeader = [
    "N°",
    "Serial Normalizado",
    "Serial Crudo",
    "Formato (Abrev.)",
    "Estado",
    "Hora de Escaneo",
  ];
  const detailAoA: (string | number)[][] = [detailHeader];

  scans.forEach((s, idx) => {
    detailAoA.push([
      idx + 1,
      s.normalizedCode,
      s.rawCode,
      s.formatAbbr,
      s.status,
      formatScanTime(s.scannedAt),
    ]);
  });

  const wsDetail = XLSX.utils.aoa_to_sheet(detailAoA);
  wsDetail["!cols"] = [
    { wch: 6 },
    { wch: 28 },
    { wch: 32 },
    { wch: 14 },
    { wch: 14 },
    { wch: 22 },
  ];
  XLSX.utils.book_append_sheet(wb, wsDetail, "Detalle Completo");

  return wb;
}

/** Formatea la hora del escaneo (ISO -> formato local legible). */
function formatScanTime(iso: string): string {
  try {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
      d.getHours()
    )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  } catch {
    return iso;
  }
}

/**
 * Escribe el workbook a un ArrayBuffer (para guardado nativo con Capacitor)
 * o dispara la descarga web estándar en navegadores.
 */
export function workbookToArrayBuffer(wb: XLSX.WorkBook): ArrayBuffer {
  const out = XLSX.write(wb, { type: "array", bookType: "xlsx" });
  // XLSX devuelve Uint8Array cuando se pide 'array'.
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
}

/**
 * Descarga web estándar del archivo .xlsx.
 * Funciona en cualquier navegador (Chrome/Firefox/Safari) y es el respaldo
 * cuando Capacitor no está disponible (modo escritorio / web).
 */
export function downloadWorkbookWeb(wb: XLSX.WorkBook, fileName: string): void {
  const arr = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as Uint8Array;
  // Cast a ArrayBufferView para satisfacer BlobPart bajo TS estricto
  // (lib DOM define BlobPart = ArrayBufferView | ArrayBuffer | string | Blob).
  const blob = new Blob([arr as unknown as BlobPart], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Liberar el objeto URL tras un breve delay (compatibilidad WebView).
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Detecta si estamos corriendo dentro de Capacitor (APK Android).
 */
export function isRunningInCapacitor(): boolean {
  if (typeof window === "undefined") return false;
  // Capacitor inyecta window.Capacitor cuando el plugin nativo está disponible.
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return !!(cap && typeof cap.isNativePlatform === "function" && cap.isNativePlatform());
}

/**
 * Guarda y comparte el .xlsx dentro del APK Android usando Capacitor.
 * Si no estamos en Capacitor, hace fallback a descarga web estándar.
 *
 * Esta función se carga dinámicamente (import()) para que el bundle estático
 * no rompa cuando los plugins nativos no estén instalados (modo web/escritorio).
 */
export async function exportWorkbookForApk(
  wb: XLSX.WorkBook,
  fileName: string
): Promise<{ method: "native" | "web"; path?: string }> {
  if (!isRunningInCapacitor()) {
    downloadWorkbookWeb(wb, fileName);
    return { method: "web" };
  }
  try {
    const arrayBuf = workbookToArrayBuffer(wb);
    const base64 = arrayBufferToBase64(arrayBuf);

    const { Filesystem, Directory } = await import("@capacitor/filesystem");
    const writeResult = await Filesystem.writeFile({
      path: fileName,
      data: base64,
      directory: Directory.Documents,
      recursive: true,
    });

    // Intentamos compartir; si falla (sin app de share), el archivo ya quedó guardado.
    try {
      const { Share } = await import("@capacitor/share");
      await Share.share({
        title: "Serial Data - Conciliación",
        text: `Conciliación exportada: ${fileName}`,
        url: writeResult.uri,
        dialogTitle: "Compartir conciliación",
      });
    } catch {
      // El share es opcional: el archivo ya quedó en Documents.
    }

    return { method: "native", path: writeResult.uri };
  } catch {
    // Fallback web si algo falla en runtime.
    downloadWorkbookWeb(wb, fileName);
    return { method: "web" };
  }
}

/** Convierte un ArrayBuffer a string base64 sin exceder el stack. */
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000; // 32k
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, slice as unknown as number[]);
  }
  return btoa(binary);
}
