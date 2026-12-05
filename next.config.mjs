/** @type {import('next').NextConfig} */
const nextConfig = {
  // Build estático (out/) requerido por Capacitor para empaquetar dentro del APK.
  output: 'export',
  // Las imágenes deben estar sin optimización en el WebView de Android.
  images: {
    unoptimized: true,
  },
  // Sin trailing slashes para rutas limpias dentro del WebView de Capacitor.
  trailingSlash: true,
  reactStrictMode: true,
  // El escáner se inicializa solo en el cliente.
  eslint: {
    ignoreDuringBuilds: false,
  },
};

export default nextConfig;
