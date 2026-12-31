// What should outlive a crash of the whole browser. localStorage can be read at once, but a browser
// may take minutes to write it to disk; IndexedDB is written right away, but can only be read a
// moment later. So it goes to both, and a page that starts takes over what is newer in the second.

/** Everything kept here says when it was. */
interface Kept {
  at: number;
}

const DATABASE = "intuitread";
const STORE = "kept";
/** The page doesn't wait longer than this for what may have been lost. */
const WAIT_MS = 400;

let database: Promise<IDBDatabase | null> | null = null;

function connect(): Promise<IDBDatabase | null> {
  return (database ??= new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null); // blocked, as in some private windows
    }
  }));
}

function change(work: (store: IDBObjectStore) => void): void {
  void connect().then((db) => {
    try {
      if (db) work(db.transaction(STORE, "readwrite").objectStore(STORE));
    } catch {
      // the database is being closed: localStorage has it
    }
  });
}

export function keep<T extends Kept>(key: string, value: T): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage is full or blocked
  }
  change((store) => store.put(value, key));
}

export function forget(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // storage is blocked
  }
  change((store) => store.delete(key));
}

/** Whether what was kept is newer than what is in localStorage. */
export function isNewer(kept: Partial<Kept> | undefined, here: string | null): boolean {
  if (!kept || typeof kept.at !== "number") return false;
  try {
    const at = (JSON.parse(here ?? "null") as Partial<Kept> | null)?.at;
    return typeof at !== "number" || at < kept.at;
  } catch {
    return true;
  }
}

/** Puts back what the browser lost when it crashed. */
export async function recover(): Promise<void> {
  const reading = (async () => {
    const db = await connect();
    if (!db) return;
    await new Promise<void>((resolve) => {
      const cursor = db.transaction(STORE).objectStore(STORE).openCursor();
      cursor.onerror = () => resolve();
      cursor.onsuccess = () => {
        const found = cursor.result;
        if (!found) return resolve();
        const key = String(found.key);
        if (isNewer(found.value as Kept, window.localStorage.getItem(key))) window.localStorage.setItem(key, JSON.stringify(found.value));
        found.continue();
      };
    });
  })().catch(() => undefined);
  await Promise.race([reading, new Promise((resolve) => setTimeout(resolve, WAIT_MS))]);
}
