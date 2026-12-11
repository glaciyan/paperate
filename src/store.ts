// Browser storage. Small settings live in localStorage; files (recent sessions, and PDF
// versions downloaded from GitLab, which never change for a commit) live in IndexedDB.

// ----------------------------------------------------------------- preferences

const PREF = "paperate:pref:";

export function getPref<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(PREF + key);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
}

export function setPref(key: string, value: unknown) {
  try {
    localStorage.setItem(PREF + key, JSON.stringify(value));
  } catch {
    /* full or unavailable: the preference is simply not kept */
  }
}

// ------------------------------------------------------------------ dismissals

export function loadDismissed(scope: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(`paperate:dismissed:${scope}`) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

export function saveDismissed(scope: string, keys: Set<string>) {
  localStorage.setItem(`paperate:dismissed:${scope}`, JSON.stringify([...keys]));
}

// ------------------------------------------------------------------- IndexedDB

export interface StoredFile {
  role: "pdf" | "review" | "oldPdf" | "newPdf" | "log";
  name: string;
  bytes: Uint8Array;
}

export interface StoredSession {
  mode: "review" | "diff";
  files: StoredFile[];
  savedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("paperate", 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains("session")) d.createObjectStore("session");
      if (!d.objectStoreNames.contains("blobs")) d.createObjectStore("blobs");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function get<T>(store: string, key: string): Promise<T | undefined> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = d.transaction(store).objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function put(store: string, key: string, value: unknown): Promise<void> {
  const d = await db();
  await new Promise<void>((resolve, reject) => {
    const tx = d.transaction(store, "readwrite");
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ------------------------------------------------------------- recent sessions

const MAX_RECENT = 6;

function signature(s: StoredSession): string {
  return s.mode + "|" + s.files.map((f) => `${f.role}:${f.name}`).sort().join("|");
}

/** Recently opened sessions, newest first. */
export async function loadSessions(): Promise<StoredSession[]> {
  try {
    const list = await get<StoredSession[]>("session", "recent");
    if (list) return list;
    const last = await get<StoredSession>("session", "last"); // from before the list existed
    return last ? [last] : [];
  } catch {
    return [];
  }
}

/** Adds a session to the front of the recent list; the same files replace their older entry. */
export async function saveSession(s: StoredSession): Promise<void> {
  try {
    const sig = signature(s);
    const list = (await loadSessions()).filter((x) => signature(x) !== sig);
    await put("session", "recent", [s, ...list].slice(0, MAX_RECENT));
  } catch {
    /* storage unavailable: nothing to restore later */
  }
}

// ------------------------------------------------------------------- file cache

const MAX_CACHED = 40;

interface CacheEntry {
  bytes: Uint8Array;
  usedAt: number;
}

export async function cacheGet(key: string): Promise<Uint8Array | undefined> {
  try {
    const e = await get<CacheEntry>("blobs", key);
    if (!e) return undefined;
    void put("blobs", key, { bytes: e.bytes, usedAt: Date.now() });
    return e.bytes;
  } catch {
    return undefined;
  }
}

export async function cachePut(key: string, bytes: Uint8Array): Promise<void> {
  try {
    await put("blobs", key, { bytes, usedAt: Date.now() });
    // Keep the most recently used entries only.
    const d = await db();
    const entries: Array<{ key: string; usedAt: number }> = await new Promise((resolve, reject) => {
      const out: Array<{ key: string; usedAt: number }> = [];
      const req = d.transaction("blobs").objectStore("blobs").openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return resolve(out);
        out.push({ key: String(c.key), usedAt: (c.value as CacheEntry).usedAt });
        c.continue();
      };
      req.onerror = () => reject(req.error);
    });
    if (entries.length <= MAX_CACHED) return;
    entries.sort((a, b) => b.usedAt - a.usedAt);
    const tx = d.transaction("blobs", "readwrite");
    for (const e of entries.slice(MAX_CACHED)) tx.objectStore("blobs").delete(e.key);
  } catch {
    /* cache is optional */
  }
}

// --------------------------------------------------------------- scroll positions

const MAX_POSITIONS = 60;

/** Where a document was last scrolled to, by a key such as its file name. */
export function recallPosition(key: string): { page: number; frac: number } | null {
  return getPref<Record<string, { page: number; frac: number; at: number }>>("positions", {})[key] ?? null;
}

export function rememberPosition(key: string, pos: { page: number; frac: number }) {
  const all = getPref<Record<string, { page: number; frac: number; at: number }>>("positions", {});
  all[key] = { ...pos, at: Date.now() };
  const keys = Object.keys(all);
  if (keys.length > MAX_POSITIONS) {
    keys.sort((a, b) => all[a].at - all[b].at);
    for (const k of keys.slice(0, keys.length - MAX_POSITIONS)) delete all[k];
  }
  setPref("positions", all);
}
