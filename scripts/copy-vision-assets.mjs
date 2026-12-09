/**
 * Copia a public/vision los archivos pesados que necesita el escáner para funcionar
 * SIN internet dentro del APK: WASM del lector de códigos, worker/núcleo de Tesseract
 * y el modelo de idioma inglés. Se ejecuta solo antes de `npm run build` / `npm run dev`
 * (hooks prebuild / predev), así no hay que subir binarios al repositorio.
 */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const nm = join(process.cwd(), "node_modules");
const out = join(process.cwd(), "public", "vision");
mkdirSync(join(out, "tesseract", "lang"), { recursive: true });

const files = [
  [join(nm, "zxing-wasm", "dist", "reader", "zxing_reader.wasm"), join(out, "zxing_reader.wasm")],
  [join(nm, "tesseract.js", "dist", "worker.min.js"), join(out, "tesseract", "worker.min.js")],
  [
    join(nm, "@tesseract.js-data", "eng", "4.0.0_best_int", "eng.traineddata.gz"),
    join(out, "tesseract", "lang", "eng.traineddata.gz"),
  ],
  // Núcleos LSTM: tesseract.js elige según el soporte SIMD del dispositivo.
  ...["tesseract-core-lstm", "tesseract-core-simd-lstm", "tesseract-core-relaxedsimd-lstm"].map(
    (n) => [join(nm, "tesseract.js-core", `${n}.wasm.js`), join(out, "tesseract", `${n}.wasm.js`)]
  ),
];

let missing = 0;
for (const [src, dst] of files) {
  if (!existsSync(src)) {
    console.error(`[vision] FALTA: ${src}`);
    missing++;
    continue;
  }
  copyFileSync(src, dst);
}
if (missing) {
  console.error(`[vision] ${missing} archivo(s) no encontrados. ¿Corriste "npm ci"?`);
  process.exit(1);
}
console.log(`[vision] ${files.length} archivos copiados a public/vision`);
