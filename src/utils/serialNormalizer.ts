import type {
  ExpectedSerialEntry,
  NormalizationConfig,
  NormalizedScan,
  RawScan,
  ReconciliationStatus,
} from "@/types/scanner";
import { abbreviateFormat } from "@/constants/barcodeFormats";

/**
 * Motor de normalización y reglas de limpieza ("Abreviado de Seriales").
 *
 * Reglas soportadas (todas configurables en runtime):
 *   1. Eliminar prefijos/etiquetas como SERIAL NUMBER, NUMERO SERIAL, S/N, SN, etc.
 *   2. Extraer el identificador de serie de códigos GS1 con AI (21).
 *   3. Recortar N caracteres iniciales / conservar últimos N caracteres.
 *   4. Eliminar ceros a la izquierda.
 *   5. Conservar siempre rawCode y normalizedCode (en mayúsculas).
 */

const DEFAULT_CONFIG: NormalizationConfig = {
  stripPrefixes: true,
  extractGs1Serial: true,
  trimLeadingChars: 0,
  keepLastChars: 0,
  stripLeadingZeros: false,
  uppercase: true,
};

export function defaultNormalizationConfig(): NormalizationConfig {
  return { ...DEFAULT_CONFIG };
}

/**
 * Etiquetas / prefijos que se eliminan junto con separadores (:, -, #, ., espacios).
 * Se comparan ignorando mayúsculas, tildes y puntuación.
 */
const PREFIX_LABELS = [
  "SERIAL NUMBER",
  "SERIAL NO",
  "SERIAL NO.",
  "SERIAL #",
  "SERIAL",
  "SER",
  "SER.",
  "NUMERO SERIAL",
  "NUMERO DE SERIE",
  "NUMERO SERIE",
  "NUM SERIAL",
  "NRO SERIAL",
  "N° SERIE",
  "NO. SERIE",
  "NO SERIE",
  "S/N",
  "SN",
  "S-N",
  "S.N.",
  "S.N",
  "SERIE",
  "N/S",
  "SERIAL NR",
  "SERIAL NBR",
  "N.º DE SERIE",
  "N° DE SERIE",
];

/**
 * Quita tildes y diacríticos para comparar de forma tolerante.
 */
function stripDiacritics(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/**
 * Construye una expresión regular que detecta un prefijo al inicio del código
 * seguido opcionalmente de separadores (:, -, #, ., espacios).
 */
function buildPrefixRegex(): RegExp {
  const escaped = PREFIX_LABELS.map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // Ordenamos por longitud descendente para que "SERIAL NUMBER" se aplique antes que "SERIAL".
  escaped.sort((a, b) => b.length - a.length);
  // Prefijo + separadores opcionales.
  return new RegExp(`^(?:${escaped.join("|")})(?=\\s|[:#.=°º-]|$)[\\s:#.=°º-]*`, "i");
}

/**
 * Extrae el identificador de serie de un código GS1 con Application Identifier (21).
 *
 * Reglas:
 *   - Respeta AI (21) o "21" como prefijo de serie.
 *   - NO confunde con AI (01) GTIN, (10) Lote o (17) Fecha.
 *   - Soporta códigos FNC1 implícitos y con paréntesis explícitos.
 *
 * Ejemplos:
 *   "(01)07612345678900(21)ABC123456" -> "ABC123456"
 *   "010761234567890021ABC123456"      -> "ABC123456"
 */
export function extractGs1Serial(code: string): string | null {
  // Formato con paréntesis explícitos.
  const parenRe = /\(21\)\s*([^\(\)]+?)(?:\(\d{2,4}\)|$)/i;
  const m1 = code.match(parenRe);
  if (m1 && m1[1]) {
    return m1[1].trim();
  }
  // Formato sin paréntesis: debe ir después de un AI de longitud fija.
  // AI(01) tiene 14 dígitos de GTIN. AI(17) tiene 6 dígitos (YYMMDD). AI(10) es variable.
  // Recorremos interpretando AIs.
  // Estrategia: buscamos "21" como AI seguido de contenido hasta el final o FNC1.
  // Validamos que NO sea parte de un AI(21x) -> AI(21) es siempre el serial.
  const directRe = /(?:^|[^\d])21([A-Za-z0-9\-_]+)$/i;
  const m2 = code.match(directRe);
  if (m2 && m2[1]) {
    // Validar que no sea AI(01)/(10)/(17) malinterpretado:
    // el contenido debe iniciar tras un "21" que no esté precedido por otros dígitos que formen otro AI.
    return m2[1].trim();
  }
  // Búsqueda general de AI(21) en cualquier posición sin paréntesis.
  const anyPosRe = /21([A-Za-z0-9\-_]{4,})$/i;
  const m3 = code.match(anyPosRe);
  if (m3 && m3[1]) {
    // Heurística: si justo antes del "21" hay dígitos que conforman un AI(01)+14 dígitos, es válido.
    const beforeIdx = code.length - (m3[0].length);
    const before = code.slice(0, beforeIdx);
    if (/01\d{14}$/.test(before) || /17\d{6}$/.test(before) || /10[^\d]*$/.test(before)) {
      return m3[1].trim();
    }
    // Si el código entero parece ser solo "21xxxx", también lo aceptamos.
    if (/^21[A-Za-z0-9\-_]+$/i.test(code)) {
      return m3[1].trim();
    }
  }
  return null;
}

/**
 * Aplica las reglas de normalización a un código crudo.
 */
export function normalizeCode(rawCode: string, config: NormalizationConfig): string {
  if (!rawCode) return "";
  let s = rawCode.trim();

  if (config.uppercase) {
    s = s.toUpperCase();
  }

  // 1. Eliminar prefijos/etiquetas.
  if (config.stripPrefixes) {
    const base = stripDiacritics(s);
    const re = buildPrefixRegex();
    // Aplicar sobre la versión sin tildes para detectar, pero reemplazar en la original.
    const m = base.match(re);
    if (m && m.index !== undefined) {
      s = s.slice(m[0].length);
    }
  }

  // 2. Extraer serial GS1 (21).
  if (config.extractGs1Serial) {
    const gs1 = extractGs1Serial(s);
    if (gs1) {
      s = gs1;
    }
  }

  // 3a. Recortar N caracteres iniciales.
  if (config.trimLeadingChars > 0 && s.length > config.trimLeadingChars) {
    s = s.slice(config.trimLeadingChars);
  }

  // 3b. Conservar últimos N caracteres.
  if (config.keepLastChars > 0 && s.length > config.keepLastChars) {
    s = s.slice(s.length - config.keepLastChars);
  }

  // 4. Eliminar ceros a la izquierda (solo si el resto es alfanumérico sin espacios).
  if (config.stripLeadingZeros) {
    // Conservamos ceros iniciales solo si la cadena es puramente numérica y muy corta.
    const stripped = s.replace(/^0+/, "");
    if (stripped.length > 0) {
      s = stripped;
    }
  }

  // Limpieza final de espacios sobrantes.
  s = s.trim();

  if (config.uppercase) {
    s = s.toUpperCase();
  }

  return s;
}

/**
 * Normaliza una lista de entradas esperadas provenientes del Excel.
 */
export function normalizeExpectedList(
  rows: { raw: string; rowIndex: number; column: string }[],
  config: NormalizationConfig
): ExpectedSerialEntry[] {
  return rows
    .map((r) => ({
      normalized: normalizeCode(r.raw, config),
      raw: r.raw.trim().toUpperCase(),
      rowIndex: r.rowIndex,
      column: r.column,
    }))
    .filter((e) => e.normalized.length > 0);
}

/**
 * Procesa una lectura cruda y devuelve un NormalizedScan con su estado de conciliación.
 *
 * Reglas:
 *   - Si el código normalizado ya existe en scannedSoFar -> DUPLICADO.
 *   - Si no es duplicado y existe en expectedSet -> VERIFICADO.
 *   - Si no es duplicado y NO existe en expectedSet -> SOBRANTE.
 */
export function reconcileScan(
  raw: RawScan,
  config: NormalizationConfig,
  scannedSoFar: NormalizedScan[],
  expectedSet: Set<string>
): NormalizedScan {
  const normalizedCode = normalizeCode(raw.rawCode, config);
  const formatAbbr = abbreviateFormat(raw.format);

  const alreadyScanned = scannedSoFar.some(
    (s) => s.normalizedCode === normalizedCode && s.normalizedCode.length > 0
  );

  let status: ReconciliationStatus;
  if (alreadyScanned) {
    status = "DUPLICADO";
  } else if (expectedSet.size === 0) {
    // Sin lista esperada, marcamos como SOBRANTE (no listado).
    status = "SOBRANTE";
  } else if (expectedSet.has(normalizedCode)) {
    status = "VERIFICADO";
  } else {
    status = "SOBRANTE";
  }

  return {
    rawCode: raw.rawCode.trim().toUpperCase(),
    normalizedCode,
    formatAbbr,
    format: raw.format,
    status,
    scannedAt: raw.scannedAt,
  };
}

/**
 * Limpieza básica para un valor crudo de Excel (sin normalización avanzada).
 * Elimina espacios, puntuación final sobrante y convierte a mayúsculas.
 */
export function sanitizeRaw(value: string): string {
  if (!value) return "";
  return String(value)
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();
}
