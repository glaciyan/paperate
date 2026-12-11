// Browser storage: dismissed findings (localStorage) and the last opened files (IndexedDB),
// so a page reload does not lose a session opened by drag and drop.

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

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("paperate", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("session");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveSession(s: StoredSession): Promise<void> {
  try {
    const d = await db();
    await new Promise<void>((resolve, reject) => {
      const tx = d.transaction("session", "readwrite");
      tx.objectStore("session").put(s, "last");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* storage unavailable: nothing to restore later */
  }
}

export async function loadSession(): Promise<StoredSession | null> {
  try {
    const d = await db();
    return await new Promise((resolve, reject) => {
      const req = d.transaction("session").objectStore("session").get("last");
      req.onsuccess = () => resolve((req.result as StoredSession) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}
