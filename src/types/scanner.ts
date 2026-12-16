/**
 * Tipos del dominio de escaneo y conciliación de seriales.
 */

/** Identificadores de formatos soportados por html5-qrcode. */
export type BarcodeFormatId =
  | "CODE_128"
  | "CODE_39"
  | "CODE_93"
  | "EAN_13"
  | "EAN_8"
  | "UPC_A"
  | "UPC_E"
  | "ITF"
  | "ITF_14"
  | "CODABAR"
  | "QR_CODE"
  | "DATA_MATRIX"
  | "PDF_417"
  | "AZTEC";

/** Estado de conciliación de un serial escaneado frente al lote esperado. */
export type ReconciliationStatus =
  | "VERIFICADO" // Coincide con un serial esperado y era nuevo.
  | "SOBRANTE" // No existe en la lista del proveedor.
  | "DUPLICADO"; // Ya había sido escaneado antes (sin importar su estado previo).

/** Lectura cruda entregada por el motor de cámara. */
export interface RawScan {
  /** Código crudo tal como lo entrega html5-qrcode. */
  rawCode: string;
  /** Formato detectado (puede ser UNKNOWN si el motor no lo reporta). */
  format: BarcodeFormatId | "UNKNOWN";
  /** Marca temporal ISO del instante de la lectura. */
  scannedAt: string;
}

/** Resultado normalizado tras aplicar las reglas de limpieza. */
export interface NormalizedScan {
  /** Código crudo original (preservado, en mayúsculas). */
  rawCode: string;
  /** Código normalizado tras limpieza y reglas (en mayúsculas). */
  normalizedCode: string;
  /** Formato detectado, abreviado para exportación. */
  formatAbbr: string;
  /** Formato original detectado. */
  format: BarcodeFormatId | "UNKNOWN";
  /** Estado de conciliación. */
  status: ReconciliationStatus;
  /** Marca temporal ISO. */
  scannedAt: string;
}

/** Entrada esperada proveniente del Excel del proveedor. */
export interface ExpectedSerialEntry {
  /** Serial normalizado esperado (ya limpiado y en mayúsculas). */
  normalized: string;
  /** Valor crudo leído del Excel (preservado tal cual). */
  raw: string;
  /** Índice (1-based) dentro del archivo original. */
  rowIndex: number;
  /** Nombre de la columna seleccionada. */
  column: string;
}

/** Configuración del panel de normalización, editable en runtime. */
export interface NormalizationConfig {
  /** Eliminar prefijos/etiquetas como SERIAL, SN, S/N, LOTE, etc. */
  stripPrefixes: boolean;
  /** Extraer el identificador de serie de códigos GS1 con AI (21). */
  extractGs1Serial: boolean;
  /** Recortar N caracteres iniciales (0 = desactivado). */
  trimLeadingChars: number;
  /** Conservar últimos N caracteres (0 = desactivado). */
  keepLastChars: number;
  /** Eliminar ceros a la izquierda. */
  stripLeadingZeros: boolean;
  /** Convertir todo a mayúsculas. */
  uppercase: boolean;
}

/** Configuración del comportamiento del escáner. */
export interface ScannerConfig {
  /** Tiempo de cooldown entre lecturas del mismo código, en milisegundos. */
  cooldownMs: number;
  /** Activar sonido en lectura nueva. */
  soundEnabled: boolean;
  /** Activar vibración en lectura nueva. */
  vibrateEnabled: boolean;
  /** Activar linterna al iniciar. */
  torchOn: boolean;
  /** Id de cámara seleccionada (facingMode user/environment). */
  facingMode: "environment" | "user";
  /**
   * Registrar SOLO los códigos rotulados como S/N / Serial / N° de serie (usa OCR).
   * Si falta (estado guardado de versiones anteriores) se considera activado.
   */
  serialOnly?: boolean;
}

/** Estructura persistida en localStorage. */
export interface DocumentDraft {
  physical:string; document:string; recognized:string; expected:string;
}

export interface PersistedState {
  documentDraft?:DocumentDraft;
  scans: NormalizedScan[];
  expected: ExpectedSerialEntry[];
  expectedFileName: string;
  expectedColumn: string;
  normalization: NormalizationConfig;
  scanner: ScannerConfig;
  createdAt: string;
  updatedAt: string;
}

/** Resumen de conciliación para el dashboard. */
export interface ReconciliationSummary {
  totalExpected: number;
  totalScanned: number;
  verified: number;
  surplus: number;
  duplicates: number;
  missing: number;
  progressPct: number;
}

/** Resultado de importar un Excel. */
export interface ExcelImportResult {
  headers: string[];
  rows: string[][];
  detectedColumn: string | null;
  columnCandidates: string[];
  expected: ExpectedSerialEntry[];
  fileName: string;
}
