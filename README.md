# Serial Data

Aplicación híbrida Android (Next.js + Capacitor) para **escaneo en ráfaga de códigos seriales desde la cámara de un smartphone**, normalización y **conciliación en tiempo real** contra archivos Excel (.xlsx / .csv) entregados por proveedores (lotes de 20 a 200+ unidades).

Diseñada para uso intensivo en almacén: modo oscuro + alto contraste, botones grandes, linterna, vibración y sonido de feedback, avance automático sin tocar la pantalla entre lecturas, y exportación de conciliación a Excel compatible con APK.

---

## Características principales

### 1. Importador de lista del proveedor (Excel / CSV)
- Subida de `.xlsx`, `.xls` o `.csv` (SheetJS 100% en cliente).
- **Detección automática de columna de seriales** tolerante a mayúsculas, tildes, puntos y guiones (`S/N`, `SN`, `S-N`, `S.N.`, `SERIAL`, `SERIAL NUMBER`, `SERIAL NO`, `SERIAL #`, `SERIE`, `N° SERIE`, `NO. SERIE`, `NUMERO SERIAL`, `NÚMERO SERIAL`, `NUM SERIAL`, `NRO SERIAL`, `NUMERO DE SERIE`, `NÚMERO DE SERIE`, `CODIGO`, `CÓDIGO`, `CODE`, `ID`, `TAG`).
- Selector manual de columna + muestra *"Total esperados en guía: X seriales"*.
- Limpieza de espacios, ignorar filas vacías, normalización y mayúsculas al importar.

### 2. Escáner universal en ráfaga + avance automático
- **Formatos 1D y 2D habilitados simultáneamente:** `CODE_128`, `CODE_39`, `CODE_93`, `EAN_13`, `EAN_8`, `UPC_A`, `UPC_E`, `ITF`, `ITF_14`, `CODABAR`, `QR_CODE`, `DATA_MATRIX`, `PDF_417`, `AZTEC`.
- **Avance automático sin botones:** al detectar un código válido, registra, normaliza, concilia y continúa escaneando sin interacción.
- **Anti-rebote (cooldown configurable, por defecto 1.3 s)** sobre el MISMO código; permite capturar inmediatamente un código DIFERENTE.
- **Banner en vivo** con último serial, abreviatura de formato y estado (`VERIFICADO`, `SOBRANTE`, `DUPLICADO`).
- **Controles:** linterna (torch), selector de cámara, pausa/reanudar, ingreso manual para etiquetas dañadas, **botón de prueba en escritorio** (sin cámara).
- **Feedback sensorial:** sonido corto vía Web Audio API + `navigator.vibrate(100)` en lectura nueva; tono doble grave en duplicado.

### 3. Motor de normalización y limpieza ("Abreviado de Seriales")
Panel colapsable configurable en runtime (`src/utils/serialNormalizer.ts`):
1. Eliminar prefijos/etiquetas (`SERIAL NUMBER`, `NUMERO SERIAL`, `NÚMERO SERIAL`, `NUMERO DE SERIE`, `NÚMERO DE SERIE`, `S/N`, `SN`, `S-N`, `SER`, `SERIAL`, `N° SERIE`, `NO. SERIE`, `LOT`, `LOTE`, `REF`, `ID`) junto con separadores (`:`, `-`, `#`, `.`, espacios).
2. Extraer el identificador de serie de códigos GS1 con AI `(21)` o `21` sin confundir con `01`, `10` o `17`.
3. Recortar `N` caracteres iniciales o conservar últimos `N` caracteres.
4. Eliminar ceros a la izquierda (`lstrip('0')`).
5. Conservar siempre `rawCode` y `normalizedCode` (en mayúsculas).

### 4. Conciliación en tiempo real (cruce 3 vías) y exportación Excel
- Pestañas/contadores: **Coinciden**, **Faltantes**, **Sobrantes / No listados**, **Duplicados**, barra de progreso y buscador.
- Exportación a `SerialData_Conciliacion_YYYY-MM-DD_HHmm.xlsx` con:
  - **Hoja 1 (Resumen):** totales, fecha, archivo y columna seleccionados, avance.
  - **Hoja 2 (Detalle Completo):** `N°`, `Serial Normalizado`, `Serial Crudo`, `Formato (Abrev.)`, `Estado`, `Hora de Escaneo`.
- Compatible con APK Android: si Capacitor está disponible, el `.xlsx` se guarda en `Documents` y se ofrece compartir vía `@capacitor/share`; si no, hace fallback a descarga web estándar.

### 5. Persistencia local
- `localStorage` con auto-guardado debounced.
- Migración automática a `IndexedDB` cuando el estado supera ~4 MB (lotes grandes).
- Al recargar la app, se restauran escaneos, lista esperada y configuración.

---

## Estructura del repositorio

```
serial-data/
├── .github/workflows/build-apk.yml   # GitHub Actions: build web + sync + APK
├── .gitignore
├── .eslintrc.json
├── capacitor.config.ts               # appId com.serialdata.app, webDir out
├── next.config.mjs                    # output: export, images unoptimized
├── next-env.d.ts
├── package.json
├── postcss.config.mjs
├── README.md
├── tailwind.config.ts                 # modo oscuro + paleta almacén
├── tsconfig.json                      # strict: true
└── src/
    ├── app/
    │   ├── globals.css                # alto contraste, tipografía legible
    │   ├── layout.tsx                 # viewport Android, themeColor
    │   └── page.tsx                   # orquestador: importador + escáner + norm + dashboard
    ├── components/
    │   ├── BarcodeScanner.tsx         # escaneo en ráfaga + avance automático
    │   └── ReconciliationDashboard.tsx# conciliación + exportación
    ├── constants/
    │   └── barcodeFormats.ts          # catálogo de abreviaturas
    ├── hooks/
    │   └── useScannerStorage.ts       # persistencia localStorage + IndexedDB
    ├── types/
    │   └── scanner.ts                 # tipos del dominio
    └── utils/
        ├── excelHandler.ts            # import/export Excel + Capacitor
        └── serialNormalizer.ts        # motor de normalización
```

---

## Desarrollo local (web)

```bash
npm install
npm run dev          # http://localhost:3000
```

Para probar el flujo de escaneo sin cámara, usa el botón **"Prueba escritorio"** dentro del panel del escáner. Genera lecturas simuladas que recorren todo el pipeline (normalización, conciliación, feedback, banner).

---

## Build estático (compatible con Capacitor)

```bash
npm install
npm run build        # genera out/ con el sitio estático
```

`next.config.mjs` tiene `output: 'export'` e `images: { unoptimized: true }`, lo que produce un `out/` listo para empaquetar en el APK.

---

## Compilación APK Android (local)

Requisitos: Node 20+, JDK 17, Android SDK (Android Studio).

```bash
npm install
npm run build
npx cap add android        # solo la primera vez
npx cap sync android
npx cap open android       # abre Android Studio
# En Android Studio: Build > Build APK(s)
```

El `appId` es `com.serialdata.app` y `appName` es `Serial Data`.

Permisos Android necesarios (se agregan automáticamente al ejecutar `cap add android` por los plugins de Capacitor):
- `CAMERA`
- `VIBRATE`
- `WRITE_EXTERNAL_STORAGE` / acceso a `Documents` (Filesystem)

---

## Compilación APK Android (GitHub Actions)

El repositorio incluye `.github/workflows/build-apk.yml` que:

1. Instala Node 20 y JDK 17.
2. Instala dependencias con `npm ci`.
3. Ejecuta `npm run build` (genera `out/`).
4. Ejecuta `npx cap add android` (si no existe) + `npx cap sync android`.
5. Configura el `signing.properties` desde **GitHub Secrets** (`KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`) — opcional; si no se configuran, compila un APK debug.
6. Compila el APK con Gradle (`./gradlew assembleDebug` o `assembleRelease`).
7. Sube el artefacto `.apk` como descarga del workflow.

### Secrets recomendados (para release firmado)
| Secret | Descripción |
|--------|-------------|
| `KEYSTORE_BASE64` | Base64 del archivo `.keystore` o `.jks`. |
| `KEYSTORE_PASSWORD` | Contraseña del keystore. |
| `KEY_ALIAS` | Alias de la clave de firma. |
| `KEY_PASSWORD` | Contraseña de la clave. |

Genera el keystore con:
```bash
keytool -genkey -v -keystore serialdata.keystore -alias serialdata \
  -keyalg RSA -keysize 2048 -validity 10000
# Luego base64:
base64 -i serialdata.keystore > keystore.b64
```

---

## Dependencias clave

| Paquete | Uso |
|---------|-----|
| `next` (14.2.x) | App Router, build estático. |
| `react` / `react-dom` (18) | UI. |
| `tailwindcss` + `lucide-react` | Estilos + iconos (modo oscuro, alto contraste). |
| `html5-qrcode` | Motor de escaneo multiformato (cámara trasera). |
| `xlsx` (SheetJS) | Import/export Excel 100% en cliente. |
| `@capacitor/core`, `@capacitor/cli`, `@capacitor/android` | Contenedor APK. |
| `@capacitor/filesystem`, `@capacitor/share` | Guardado/compartido nativo del `.xlsx` en Android. |

---

## Catálogo de abreviaturas de formatos

| Formato | Abrev. |
|---------|--------|
| `CODE_128` | `C128` |
| `CODE_39` | `C39` |
| `CODE_93` | `C93` |
| `DATA_MATRIX` | `DM` |
| `QR_CODE` | `QR` |
| `PDF_417` | `PDF417` |
| `AZTEC` | `AZT` |
| `EAN_13` | `EAN13` |
| `EAN_8` | `EAN8` |
| `UPC_A` | `UPCA` |
| `UPC_E` | `UPCE` |
| `ITF` / `ITF_14` | `ITF14` |
| `CODABAR` | `CBAR` |

Definido en `src/constants/barcodeFormats.ts`.

---

## Calidad

- **TypeScript estricto** (`strict: true`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch`).
- **Sin datos mockeados fijos:** todo opera con archivos cargados por el usuario y lecturas reales de cámara (más el botón de prueba en escritorio).
- **Compilación limpia** con `npm run build` generando `out/` sin errores, lista para `npx cap sync android`.

---

## Licencia

Uso interno / propietario. Ajustar según necesidades del proyecto.
