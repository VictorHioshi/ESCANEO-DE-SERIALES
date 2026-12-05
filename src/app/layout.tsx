import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Serial Data",
  description:
    "Escaneo en ráfaga y conciliación de seriales contra Excel para almacén (Next.js + Capacitor Android).",
  applicationName: "Serial Data",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "Serial Data",
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: "#0b0f14",
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="es" className="dark">
      <body className="min-h-screen bg-warehouse-bg text-warehouse-text antialiased">
        {children}
      </body>
    </html>
  );
}
