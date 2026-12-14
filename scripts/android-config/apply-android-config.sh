#!/usr/bin/env bash
# Aplica la configuración Android personalizada de Serial Data al proyecto
# android/ generado por `npx cap add android`.
#
# Qué hace:
#   1. Copia MainActivity.java (con override de WebChromeClient para conceder
#      permisos de cámara al WebView cuando html5-qrcode llama getUserMedia).
#   2. Agrega los permisos CAMERA, VIBRATE y features de cámara al
#      AndroidManifest.xml generado por Capacitor.
#   3. Imprime un resumen de verificación.
#
# Uso (dentro del workflow de GitHub Actions, después de `npx cap add android`):
#   bash scripts/android-config/apply-android-config.sh

set -euo pipefail

REPO_ROOT="${1:-$(pwd)}"
ANDROID_DIR="$REPO_ROOT/android"

if [ ! -d "$ANDROID_DIR" ]; then
  echo "::error::No se encontró el directorio android/ en $ANDROID_DIR"
  echo "Ejecuta 'npx cap add android' antes de este script."
  exit 1
fi

PKG_PATH="com/serialdata/app"
SRC_MANIFEST="$REPO_ROOT/scripts/android-config/AndroidManifest.snippet.xml"
SRC_MAINACTIVITY="$REPO_ROOT/scripts/android-config/MainActivity.java"

if [ ! -f "$SRC_MANIFEST" ] || [ ! -f "$SRC_MAINACTIVITY" ]; then
  echo "::error::Faltan archivos en scripts/android-config/"
  exit 1
fi

# --- 1. Copiar MainActivity.java ---
JAVA_DST_DIR="$ANDROID_DIR/app/src/main/java/$PKG_PATH"
mkdir -p "$JAVA_DST_DIR"
cp "$SRC_MAINACTIVITY" "$JAVA_DST_DIR/MainActivity.java"
echo "MainActivity.java instalado en: $JAVA_DST_DIR/MainActivity.java"

# Eliminar cualquier MainActivity.kt duplicado generado por Capacitor
# (en algunas versiones Capacitor genera .kt en vez de .java).
find "$ANDROID_DIR/app/src/main/java" -name "MainActivity.kt" -delete || true

# --- 2. Patch AndroidManifest.xml: agregar permisos si no existen ---
MANIFEST="$ANDROID_DIR/app/src/main/AndroidManifest.xml"
if [ ! -f "$MANIFEST" ]; then
  echo "::error::No se encontró AndroidManifest.xml en $MANIFEST"
  exit 1
fi

# Verificar si los permisos ya están (idempotente).
NEEDS_CAMERA=$(grep -c 'android.permission.CAMERA' "$MANIFEST" || true)
NEEDS_VIBRATE=$(grep -c 'android.permission.VIBRATE' "$MANIFEST" || true)

if [ "$NEEDS_CAMERA" -eq 0 ] || [ "$NEEDS_VIBRATE" -eq 0 ]; then
  # Insertar el snippet justo antes de la etiqueta <application ...>.
  TMP_FILE=$(mktemp)
  awk -v snippet="$SRC_MANIFEST" '
    /<application/ && !done {
      while ((getline line < snippet) > 0) print line
      done = 1
    }
    { print }
  ' "$MANIFEST" > "$TMP_FILE"
  mv "$TMP_FILE" "$MANIFEST"
  echo "Permisos agregados a AndroidManifest.xml"
else
  echo "Permisos ya presentes en AndroidManifest.xml (idempotente)."
fi

# --- Branding: vector drawable, no external asset dependencies ---
RES="$ANDROID_DIR/app/src/main/res"
mkdir -p "$RES/drawable"
cat > "$RES/drawable/serial_brand.xml" <<'EOF'
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp"
    android:viewportWidth="108" android:viewportHeight="108">
    <path android:fillColor="#0B1628" android:pathData="M0,0H108V108H0Z"/>
    <path android:strokeColor="#38BDF8" android:strokeWidth="4" android:fillColor="#00000000"
        android:pathData="M28,43V28H43 M65,28H80V43 M80,65V80H65 M43,80H28V65"/>
    <path android:fillColor="#F1F5F9" android:pathData="M36,40H40V68H36Z M44,40H47V68H44Z M51,40H57V68H51Z M61,40H64V68H61Z M68,40H72V68H68Z"/>
    <path android:strokeColor="#4ADE80" android:strokeWidth="3" android:pathData="M32,54H76"/>
</vector>
EOF
sed -i 's|@mipmap/ic_launcher_round|@drawable/serial_brand|g; s|@mipmap/ic_launcher|@drawable/serial_brand|g' "$MANIFEST"
# Android 12+ splash uses the same vector when the generated theme supports it.
for theme in "$RES/values/styles.xml" "$RES/values-v31/styles.xml"; do
  if [ -f "$theme" ]; then
    sed -i 's|@drawable/splash|@drawable/serial_brand|g' "$theme"
  fi
done

# --- 3. Resumen de verificación ---
echo ""
echo "=== Verificación ==="
echo "Permisos en Manifest:"
grep -E 'uses-permission|uses-feature' "$MANIFEST" || true
echo ""
echo "MainActivity instalado:"
ls -la "$JAVA_DST_DIR/MainActivity.java"
