import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/hooks/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        // Paleta de alto contraste para uso en almacén (modo oscuro dominante).
        warehouse: {
          bg: "#0b0f14",
          panel: "#121821",
          panel2: "#1a2230",
          border: "#263041",
          text: "#e6edf3",
          muted: "#8b97a7",
          ok: "#22c55e",
          warn: "#f59e0b",
          err: "#ef4444",
          accent: "#38bdf8",
        },
      },
      fontFamily: {
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      keyframes: {
        flash: {
          "0%": { backgroundColor: "rgba(34,197,94,0.35)" },
          "100%": { backgroundColor: "rgba(34,197,94,0)" },
        },
        flashErr: {
          "0%": { backgroundColor: "rgba(239,68,68,0.35)" },
          "100%": { backgroundColor: "rgba(239,68,68,0)" },
        },
      },
      animation: {
        flash: "flash 600ms ease-out",
        flashErr: "flashErr 600ms ease-out",
      },
    },
  },
  plugins: [],
};

export default config;
