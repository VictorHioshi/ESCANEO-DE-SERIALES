"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ExpectedSerialEntry,
  NormalizationConfig,
  NormalizedScan,
  PersistedState,
  ScannerConfig,
} from "@/types/scanner";
import { defaultNormalizationConfig } from "@/utils/serialNormalizer";

/**
 * Hook de persistencia local para Serial Data.
 *
 * Estrategia:
 *   - Estado principal (scans, expected, configs) en localStorage con clave única.
 *   - Si la lista de escaneos crece demasiado (> ~4 MB), se migra a IndexedDB
 *     automáticamente y localStorage guarda solo un puntero + resumen.
 *   - Auto-guardado: cada mutación relevante serializa el estado completo.
 *
 * El hook es "client-only": se inicializa vacío en el servidor (para SSR/SSG)
 * y se hidrata desde localStorage en el primer effect del cliente.
 */

const STORAGE_KEY = "serialdata:persistence:v1";
const IDB_DB_NAME = "serialdata-db";
const IDB_STORE = "kv";
const IDB_KEY = "persistence";
// Umbral de tamaño: si el JSON serializado supera ~4MB, migramos a IndexedDB.
const IDB_MIGRATION_THRESHOLD_BYTES = 4 * 1024 * 1024;

const DEFAULT_SCANNER_CONFIG: ScannerConfig = {
  cooldownMs: 1300,
  soundEnabled: true,
  vibrateEnabled: true,
  torchOn: false,
  facingMode: "environment",
  serialOnly: true,
};

function emptyState(): PersistedState {
  const now = new Date().toISOString();
  return {
    scans: [],
    expected: [],
    expectedFileName: "",
    expectedColumn: "",
    normalization: defaultNormalizationConfig(),
    scanner: DEFAULT_SCANNER_CONFIG,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Hook que mantiene PersistedState sincronizado con localStorage / IndexedDB.
 */
export function useScannerStorage() {
  const [state, setState] = useState<PersistedState>(() => emptyState());
  const [hydrated, setHydrated] = useState(false);
  const [persistedViaIdb, setPersistedViaIdb] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // --- Hidratación inicial ---
  useEffect(() => {
    let cancelled = false;

    async function hydrate() {
      try {
        const rawLs = localStorage.getItem(STORAGE_KEY);
        if (rawLs) {
          const parsed = JSON.parse(rawLs) as PersistedState;
          if (parsed && Array.isArray(parsed.scans)) {
            if (!cancelled) {
              setState(mergeWithDefaults(parsed));
              setHydrated(true);
            }
            return;
          }
        }
        // Si no había en localStorage, probamos IndexedDB (migración previa).
        const idbData = await readFromIndexedDB(IDB_KEY);
        if (idbData && !cancelled) {
          setState(mergeWithDefaults(idbData as PersistedState));
          setPersistedViaIdb(true);
        }
      } catch {
        // ignore: estado corrupto -> reset.
      } finally {
        if (!cancelled) setHydrated(true);
      }
    }

    hydrate();
    return () => {
      cancelled = true;
    };
  }, []);

  // --- Auto-guardado debounced ---
  const persist = useCallback((next: PersistedState) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      void persistState(next).then((usedIdb) => setPersistedViaIdb(usedIdb));
    }, 250);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    persist(state);
  }, [state, hydrated, persist]);

  // --- Mutaciones públicas ---
  const setScans = useCallback((updater: (prev: NormalizedScan[]) => NormalizedScan[]) => {
    setState((s) => ({
      ...s,
      scans: updater(s.scans),
      updatedAt: new Date().toISOString(),
    }));
  }, []);

  const addScan = useCallback((scan: NormalizedScan) => {
    setState((s) => ({
      ...s,
      scans: [...s.scans, scan],
      updatedAt: new Date().toISOString(),
    }));
  }, []);

  const clearScans = useCallback(() => {
    setState((s) => ({
      ...s,
      scans: [],
      updatedAt: new Date().toISOString(),
    }));
  }, []);

  const setExpected = useCallback(
    (expected: ExpectedSerialEntry[], fileName: string, column: string) => {
      setState((s) => ({
        ...s,
        expected,
        expectedFileName: fileName,
        expectedColumn: column,
        updatedAt: new Date().toISOString(),
      }));
    },
    []
  );

  const setNormalization = useCallback((cfg: NormalizationConfig) => {
    setState((s) => ({
      ...s,
      normalization: cfg,
      updatedAt: new Date().toISOString(),
    }));
  }, []);

  const setScannerConfig = useCallback((cfg: Partial<ScannerConfig>) => {
    setState((s) => ({
      ...s,
      scanner: { ...s.scanner, ...cfg },
      updatedAt: new Date().toISOString(),
    }));
  }, []);

  const resetAll = useCallback(() => {
    const fresh = emptyState();
    setState(fresh);
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    void removeFromIndexedDB(IDB_KEY).catch(() => undefined);
  }, []);

  return {
    state,
    hydrated,
    persistedViaIdb,
    setScans,
    addScan,
    clearScans,
    setExpected,
    setNormalization,
    setScannerConfig,
    resetAll,
  };
}

// ---------------------------------------------------------------------------
// Helpers de persistencia (localStorage + IndexedDB)
// ---------------------------------------------------------------------------

function mergeWithDefaults(partial: Partial<PersistedState>): PersistedState {
  const base = emptyState();
  return {
    scans: Array.isArray(partial.scans) ? partial.scans : [],
    expected: Array.isArray(partial.expected) ? partial.expected : [],
    expectedFileName: partial.expectedFileName ?? "",
    expectedColumn: partial.expectedColumn ?? "",
    normalization: { ...base.normalization, ...(partial.normalization ?? {}) },
    scanner: { ...base.scanner, ...(partial.scanner ?? {}) },
    createdAt: partial.createdAt ?? base.createdAt,
    updatedAt: new Date().toISOString(),
  };
}

async function persistState(next: PersistedState): Promise<boolean> {
  const json = JSON.stringify(next);
  // Si supera el umbral, guardamos en IndexedDB y dejamos en localStorage
  // solo un puntero + resumen (sin scans).
  if (json.length > IDB_MIGRATION_THRESHOLD_BYTES) {
    try {
      await writeToIndexedDB(IDB_KEY, next);
      const summary: PersistedState = {
        ...next,
        scans: [], // no guardamos los scans en LS para no exceder la cuota.
      };
      localStorage.setItem(STORAGE_KEY + ":idb", "1");
      localStorage.setItem(STORAGE_KEY, JSON.stringify(summary));
      return true;
    } catch {
      // Si IDB falla, intentamos LS aunque sea grande.
      try {
        localStorage.setItem(STORAGE_KEY, json);
      } catch {
        // Cuota excedida: el usuario deberá exportar y limpiar.
      }
      return false;
    }
  }
  try {
    localStorage.setItem(STORAGE_KEY, json);
    // Limpieza de bandera IDB si migró de vuelta.
    localStorage.removeItem(STORAGE_KEY + ":idb");
  } catch {
    // Cuota excedida: intentamos IDB como respaldo.
    try {
      await writeToIndexedDB(IDB_KEY, next);
      return true;
    } catch {
      // ignore
    }
  }
  return false;
}

// --- IndexedDB helpers minimalistas ---

function openIndexedDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB no disponible"));
      return;
    }
    const req = indexedDB.open(IDB_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function writeToIndexedDB(key: string, value: unknown): Promise<void> {
  const db = await openIndexedDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function readFromIndexedDB<T>(key: string): Promise<T | null> {
  try {
    const db = await openIndexedDB();
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function removeFromIndexedDB(key: string): Promise<void> {
  try {
    const db = await openIndexedDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}
