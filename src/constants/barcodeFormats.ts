import type { BarcodeFormatId } from "@/types/scanner";

/**
 * Catálogo de abreviaturas de formatos de código de barras.
 * Sirve tanto para mostrar de forma compacta en el banner en vivo
 * como para la columna "Formato (Abrev.)" del Excel exportado.
 */
export const BARCODE_ABBREVIATIONS: Record<BarcodeFormatId, string> = {
  CODE_128: "C128",
  CODE_39: "C39",
  CODE_93: "C93",
  DATA_MATRIX: "DM",
  QR_CODE: "QR",
  PDF_417: "PDF417",
  AZTEC: "AZT",
  EAN_13: "EAN13",
  EAN_8: "EAN8",
  UPC_A: "UPCA",
  UPC_E: "UPCE",
  ITF: "ITF14",
  ITF_14: "ITF14",
  CODABAR: "CBAR",
};

/**
 * Formatos habilitados en el escáner.
 *
 * Orientado a SERIALES de producto: Code 128 / Code 39 / Code 93 y 2D (QR, DataMatrix,
 * PDF417, Aztec). Se dejan FUERA a propósito EAN-13, EAN-8, UPC-A, UPC-E, ITF y CODABAR:
 * son códigos de producto (no seriales) y, al estar activos, el motor los "detecta"
 * con frecuencia en ruido o en otros artículos del encuadre (falsos positivos).
 *
 * Si tus seriales SÍ vienen en EAN/UPC/ITF, agrégalos aquí de nuevo.
 * Los nombres deben coincidir con Html5QrcodeSupportedFormats de html5-qrcode.
 */
export const ENABLED_BARCODE_FORMATS: BarcodeFormatId[] = [
  "CODE_128",
  "CODE_39",
  "CODE_93",
  "QR_CODE",
  "DATA_MATRIX",
  "PDF_417",
  "AZTEC",
];

/**
 * Mapeo de los nombres de formatos que acepta html5-qrcode.
 * Algunas versiones del motor usan claves distintas; este catálogo
 * normaliza la salida a nuestro BarcodeFormatId interno.
 */
const FORMAT_ALIASES: Record<string, BarcodeFormatId> = {
  CODE_128: "CODE_128",
  CODE128: "CODE_128",
  CODE_39: "CODE_39",
  CODE39: "CODE_39",
  CODE_93: "CODE_93",
  CODE93: "CODE_93",
  EAN_13: "EAN_13",
  EAN13: "EAN_13",
  EAN_8: "EAN_8",
  EAN8: "EAN_8",
  UPC_A: "UPC_A",
  UPCA: "UPC_A",
  UPC_E: "UPC_E",
  UPCE: "UPC_E",
  ITF: "ITF",
  ITF_14: "ITF_14",
  ITF14: "ITF_14",
  CODABAR: "CODABAR",
  CODA_BAR: "CODABAR",
  QR_CODE: "QR_CODE",
  QRCODE: "QR_CODE",
  QR: "QR_CODE",
  DATA_MATRIX: "DATA_MATRIX",
  DATAMATRIX: "DATA_MATRIX",
  PDF_417: "PDF_417",
  PDF417: "PDF_417",
  AZTEC: "AZTEC",
  AZTEC_CODE: "AZTEC",
};

/**
 * Normaliza el formato devuelto por el motor a un BarcodeFormatId conocido.
 * Devuelve "UNKNOWN" si no se reconoce.
 */
export function normalizeFormat(input: string | undefined | null): BarcodeFormatId | "UNKNOWN" {
  if (!input) return "UNKNOWN";
  const upper = input.trim().toUpperCase();
  if (upper in FORMAT_ALIASES) {
    return FORMAT_ALIASES[upper];
  }
  // Búsqueda tolerante: si el texto contiene el nombre del formato.
  for (const alias of Object.keys(FORMAT_ALIASES)) {
    if (upper.includes(alias)) {
      return FORMAT_ALIASES[alias];
    }
  }
  return "UNKNOWN";
}

/** Devuelve la abreviatura de un formato, o "UNK" si es desconocido. */
export function abbreviateFormat(format: BarcodeFormatId | "UNKNOWN"): string {
  if (format === "UNKNOWN") return "UNK";
  return BARCODE_ABBREVIATIONS[format];
}

/**
 * Configura el conjunto de formatos para html5-qrcode.
 * El motor acepta un array de strings con los nombres canónicos.
 */
export function getHtml5QrcodeSupportedFormats(): string[] {
  return ENABLED_BARCODE_FORMATS;
}
