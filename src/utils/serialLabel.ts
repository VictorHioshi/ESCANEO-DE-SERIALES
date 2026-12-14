/**
 * Lógica pura (sin DOM) para decidir QUÉ código de barras es el serial.
 *
 * Una etiqueta de producto suele traer varios códigos (código de producto, UPC,
 * número de serie...). Solo nos interesa el que está rotulado como S/N, "Serial
 * Number", "Número de serie", etc. El rótulo se lee con OCR y se asocia al código
 * de barras por dos vías:
 *   1) TEXTO: el valor impreso junto al rótulo ("S/N M5046DU000593") coincide con
 *      lo que decodificó el código de barras.
 *   2) POSICIÓN: el rótulo está pegado al código (debajo, encima o al costado).
 */

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface DetectedBarcode {
  /** Identificador estable dentro de un análisis. */
  id: string;
  text: string;
  format: string;
  box: Box;
}

export interface OcrLine {
  text: string;
  box: Box;
}

export interface LabelMatch {
  /** Rótulo encontrado (normalizado), p. ej. "S/N". */
  keyword: string;
  /** Valor impreso a continuación del rótulo en la misma línea, si lo hay. */
  token: string | null;
}

export type PickReason = "token" | "position";

// ---------------------------------------------------------------------------
// Rótulos S/N
// ---------------------------------------------------------------------------

/** Quita acentos y pasa a mayúsculas. */
export function prepText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
}

/**
 * Rótulos aceptados (sobre texto ya preparado con prepText).
 * El orden importa: primero las variantes largas ("SERIAL NUMBER" antes que "SERIAL").
 * `strict` = exige que NO siga una letra/dígito pegado (evita "SN" dentro de "SNACK").
 */
const KEYWORDS: { re: string; strict: boolean; needsToken: boolean }[] = [
  { re: String.raw`S\s*[-–—.\/\\|]\s*N(?:[.°º]|O\.?)?`, strict: true, needsToken: false },
  { re: String.raw`(?:N(?:[.]\s*)?[°ºO]|NUMERO|NUM\.?|NRO\.?)\s*(?:DE\s*)?(?:SERIE|SERIAL)`, strict: true, needsToken: false },
  { re: String.raw`(?:SERIAL|SER\.?)\s*(?:N[°º]|NBR\.?|NUMERO|NR\.?)`, strict: true, needsToken: false },
  { re: String.raw`(?:SN|S\s+N|N\s*\/\s*S)`, strict: true, needsToken: false },

  { re: String.raw`S\s*[\/\\|]\s*N(?:O\.?)?`, strict: true, needsToken: false }, // S/N, S / N, S\N, S/NO
  { re: String.raw`S\.\s*N\.?`, strict: true, needsToken: false }, // S.N.
  { re: String.raw`SERIAL\s*NUMBER`, strict: true, needsToken: false },
  { re: String.raw`SERIAL\s*(?:NO\.?|NUM\.?|NR\.?|#)`, strict: true, needsToken: false },
  { re: String.raw`SER\.?\s*(?:NO\.?|NUM\.?|#)`, strict: true, needsToken: false },
  { re: String.raw`(?:NUMERO|NUM\.?|NRO\.?|NO\.?|N[ºO°])\s*(?:DE\s*)?SERIE`, strict: true, needsToken: false },
  { re: String.raw`N\s*\/\s*S`, strict: true, needsToken: true }, // N/S
  // Palabras sueltas: solo valen si traen el valor ("Serial: ABC123"), para no confundir
  // con "Serial ATA", "Serie 7", etc.
  { re: String.raw`SERIAL`, strict: true, needsToken: true },
  { re: String.raw`SN`, strict: true, needsToken: true },
  { re: String.raw`SERIE`, strict: true, needsToken: true },
];

/** Palabras que NO son un valor de serial aunque sigan al rótulo. */
const TOKEN_STOPWORDS = new Set([
  "NUMBER",
  "NUMERO",
  "NUM",
  "NO",
  "NR",
  "NRO",
  "DE",
  "SERIE",
  "SERIAL",
  "N",
]);

const KEYWORD_RE_LIST = KEYWORDS.map((k) => ({
  needsToken: k.needsToken,
  // Rótulo + separadores opcionales + valor opcional.
  re: new RegExp(
    String.raw`(?<![A-Z0-9])(${k.re})${k.strict ? String.raw`(?![A-Z0-9])` : ""}[\s:.#°º=*\-]*([A-Z0-9][A-Z0-9\-_/.]{3,})?`
  ),
}));

/**
 * Busca un rótulo de número de serie en una línea de texto.
 * Devuelve el rótulo y el valor que lo acompaña (si está en la misma línea).
 */
export function matchSerialLabel(lineText: string): LabelMatch | null {
  const text = prepText(lineText).replace(/\s+/g, " ").trim();
  const gs1 = text.match(/\b(?:SN|S\s*\/\s*N)\s*[:\]]?\s*\(21\)\s*([A-Z0-9_./-]{4,20})/);
  if (gs1) return { keyword: "SN(21)", token: gs1[1] };
  if (!text) return null;

  for (const { re, needsToken } of KEYWORD_RE_LIST) {
    const m = re.exec(text);
    if (!m) continue;
    const keyword = m[1].replace(/\s+/g, "");
    let token: string | null = m[2] ? m[2].replace(/[.\-_/]+$/g, "") : null;
    if (token && (TOKEN_STOPWORDS.has(token) || token.length < 4)) token = null;
    if (needsToken && !token) continue;
    return { keyword, token };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Comparación tolerante de seriales (el OCR confunde O/0, I/1, S/5...)
// ---------------------------------------------------------------------------

const CONFUSABLE: Record<string, string> = {
  O: "0",
  Q: "0",
  D: "0",
  I: "1",
  L: "1",
  "|": "1",
  S: "5",
  B: "8",
  Z: "2",
  G: "6",
};

export function normalizeSerial(s: string): string {
  return prepText(s).replace(/[^A-Z0-9]/g, "");
}

function foldConfusable(s: string): string {
  let out = "";
  for (const ch of s) out += CONFUSABLE[ch] ?? ch;
  return out;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = cur;
  }
  return prev[b.length];
}

/** ¿El valor leído por OCR corresponde al texto decodificado del código de barras? */
export function tokensMatch(ocrToken: string, barcodeText: string): boolean {
  const a = foldConfusable(normalizeSerial(ocrToken));
  const b = foldConfusable(normalizeSerial(barcodeText));
  if (a.length < 4 || b.length < 4) return false;
  if (a === b) return true;
  // Uno contiene al otro (el código puede traer prefijo/sufijo).
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 6 && long.includes(short)) return true;
  // Errores sueltos del OCR: hasta ~20 % de caracteres distintos.
  const tol = Math.max(1, Math.round(Math.max(a.length, b.length) * 0.2));
  return levenshtein(a, b) <= tol;
}

// ---------------------------------------------------------------------------
// Asociación rótulo <-> código de barras
// ---------------------------------------------------------------------------

function boxHeight(b: Box): number {
  return Math.max(1, b.y1 - b.y0);
}

/** Distancia entre bordes de dos cajas (0 si se tocan o se solapan). */
function edgeDistance(a: Box, b: Box): number {
  const dx = Math.max(0, a.x0 - b.x1, b.x0 - a.x1);
  const dy = Math.max(0, a.y0 - b.y1, b.y0 - a.y1);
  return Math.hypot(dx, dy);
}

export interface SerialPick {
  barcode: DetectedBarcode;
  reason: PickReason;
  label: string;
}

/**
 * Dado lo que se ve en el cuadro (códigos + líneas de texto OCR), devuelve SOLO los
 * códigos que están rotulados como número de serie.
 */
/** Resolve a standalone value immediately below an explicit serial label. */
export function matchSerialLines(line: OcrLine, lines: OcrLine[]): LabelMatch | null {
  const match = matchSerialLabel(line.text);
  if (!match || match.token) return match;
  const h = boxHeight(line.box);
  const candidates = lines.filter((other) => {
    if (other === line) return false;
    const gap = other.box.y0 - line.box.y1;
    const aligned = Math.abs(other.box.x0 - line.box.x0) <= 2 * h;
    const right = other.box.x0 >= line.box.x1 && other.box.x0 - line.box.x1 <= 12 * h &&
      Math.abs(other.box.y0 - line.box.y0) <= 2 * h &&
      (other.box.y0 <= line.box.y1 || /^\*.*\*$/.test(other.text.trim()));
    return ((gap >= -0.15 * h && gap <= 1.5 * h && aligned) || right) &&
      /^\*?[A-Z0-9][A-Z0-9_./-]{4,63}\*?$/i.test(other.text.trim()) &&
      /[0-9]/.test(other.text);
  });
  if (candidates.length !== 1) return match;
  return { ...match, token: candidates[0].text.trim().replace(/^\*|\*$/g, "") };
}

export function pickSerialBarcodes(
  barcodes: DetectedBarcode[],
  lines: OcrLine[]
): SerialPick[] {
  const picks = new Map<string, SerialPick>();

  // Códigos "reclamados" por una leyenda que NO es de serial: si una línea de texto
  // (que no es un rótulo S/N) trae el mismo valor que el código, ese código ya tiene su
  // propia identidad ("Product Code: BX80768265K") y no puede ser el serial por cercanía.
  const claimedByOther = new Set<string>();
  for (const line of lines) {
    if (matchSerialLabel(line.text)) continue;
    if (!/\b(?:MODEL(?:O)?|P\s*\/\s*N|PART(?: NUMBER)?|PRODUCT(?: CODE)?|UPC|EAN|IMEI|LOT(?:E)?|SKU|REF|GTIN|MAC)\b/i.test(line.text)) continue;
    const parts = line.text.split(/[\s:;,]+/).filter((t) => t.length >= 4);
    for (const b of barcodes) {
      if (parts.some((t) => tokensMatch(t, b.text))) claimedByOther.add(b.id);
    }
  }

  for (const line of lines) {
    const match = matchSerialLines(line, lines);
    if (!match) continue;

    // 1) Por TEXTO: el valor impreso junto al rótulo coincide con un código.
    if (match.token) {
      const exact = barcodes.filter((b) => normalizeSerial(match.token as string) === normalizeSerial(b.text));
      const byToken = exact.length ? exact : barcodes.filter((b) => !claimedByOther.has(b.id) && tokensMatch(match.token as string, b.text));
      if (byToken.length > 1) continue;
      if (byToken.length) {
        for (const b of byToken) {
          if (!picks.has(b.id)) {
            picks.set(b.id, { barcode: b, reason: "token", label: match.keyword });
          }
        }
        continue;
      }
      // Hay un valor impreso y NINGÚN código lo contiene: el código del serial no se
      // decodificó (aún). No adivinamos con otro código cercano: sería un falso positivo.
      continue;
    }

    // 2) Por POSICIÓN: rótulo sin valor -> el código más pegado al rótulo.
    //    Un pie de código suele estar a menos de ~0.4 de su altura; permitimos hasta 0.9.
    const ranked = barcodes
      .filter((b) => !claimedByOther.has(b.id))
      .map((b) => ({ b, d: edgeDistance(line.box, b.box), h: boxHeight(b.box) }))
      .filter((c) => c.d <= Math.max(0.9 * c.h, 30))
      .sort((p, q) => p.d - q.d);
    if (!ranked.length) continue;
    const [first, second] = ranked;
    // Ambiguo: el rótulo queda casi a medio camino entre dos códigos. No adivinamos.
    if (second && second.d - first.d <= Math.max(5, 0.2 * first.h)) continue;
    if (!picks.has(first.b.id)) {
      picks.set(first.b.id, { barcode: first.b, reason: "position", label: match.keyword });
    }
  }

  return [...picks.values()];
}

// ---------------------------------------------------------------------------
// Región a pasar por OCR
// ---------------------------------------------------------------------------

export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Zona del cuadro donde buscar los rótulos: la unión de todos los códigos más un
 * margen (el texto va debajo, encima o al costado del código). Evita hacer OCR de
 * todo el cuadro, que es lento en un teléfono.
 */
export function ocrRegionFor(
  barcodes: DetectedBarcode[],
  frameW: number,
  frameH: number
): Region {
  if (!barcodes.length) return { x: 0, y: 0, w: frameW, h: frameH };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let maxH = 0;
  for (const b of barcodes) {
    x0 = Math.min(x0, b.box.x0);
    y0 = Math.min(y0, b.box.y0);
    x1 = Math.max(x1, b.box.x1);
    y1 = Math.max(y1, b.box.y1);
    maxH = Math.max(maxH, boxHeight(b.box));
  }
  const padX = Math.max(0.3 * (x1 - x0), 1.5 * maxH, 40);
  const padTop = Math.max(0.8 * maxH, 30);
  const padBottom = Math.max(1.6 * maxH, 50);
  const rx0 = Math.max(0, Math.floor(x0 - padX));
  const ry0 = Math.max(0, Math.floor(y0 - padTop));
  const rx1 = Math.min(frameW, Math.ceil(x1 + padX));
  const ry1 = Math.min(frameH, Math.ceil(y1 + padBottom));
  return { x: rx0, y: ry0, w: Math.max(1, rx1 - rx0), h: Math.max(1, ry1 - ry0) };
}

/** Explicit GS1 element string; never infer a serial from an ordinary EAN. */
export function structuredSerial(text: string): string | null {
  if (!/^\(01\)\d{14}/.test(text)) return null;
  const m = text.match(/\(21\)([^()\x1d]{1,20})(?=\(\d{2,4}\)|\x1d|$)/);
  if (!m) return null;
  const value = m[1].trim();
  // Reject ambiguous flattened numeric payloads rather than invent a boundary.
  if (/^\d{18,20}$/.test(value)) return null;
  return value || null;
}
