import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.serialdata.app",
  appName: "Serial Data",
  webDir: "out",
  // Permisos Android: cámara, archivos y vibración se gestionan vía AndroidManifest
  // generado por npx cap add android. Aquí declaramos server para WebView estático.
  server: {
    androidScheme: "https",
  },
  android: {
    // Permite que el WebView cargue la cámara sin necesidad de HTTPS público.
    allowMixedContent: false,
  },
  plugins: {
    Filesystem: {
      // Sin configuración extra: usamos Directory.Documents para el .xlsx exportado.
    },
  },
};

export default config;
