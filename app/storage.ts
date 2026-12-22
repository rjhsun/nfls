/**
 * Library folders on the user's computer. Chrome and Edge can read and write a folder directly.
 * Other browsers can only read one that the user picks, and "saving" there downloads the file.
 */
import type { LibraryFile } from "../src/index.ts";

export interface Folder {
  name: string;
  files: LibraryFile[];
  /** Missing in browsers that can't write to folders. */
  handle?: FileSystemDirectoryHandle;
}

// These are not in TypeScript's own list of browser features yet.
type Permission = "granted" | "denied" | "prompt";
interface HandleWithPermission extends FileSystemDirectoryHandle {
  queryPermission(o: { mode: "readwrite" }): Promise<Permission>;
  requestPermission(o: { mode: "readwrite" }): Promise<Permission>;
}
interface PickerWindow {
  showDirectoryPicker(o: { id: string; mode: "readwrite" }): Promise<FileSystemDirectoryHandle>;
}

export const canWriteFolders = "showDirectoryPicker" in window;

const MAX_DEPTH = 8;
const MAX_FILES = 5000;
const skip = (name: string) => name.startsWith(".") || name === "node_modules";

async function readAll(dir: FileSystemDirectoryHandle, prefix = "", depth = 0, files: LibraryFile[] = []): Promise<LibraryFile[]> {
  for await (const entry of dir.values()) {
    if (skip(entry.name)) continue;
    if (entry.kind === "directory") {
      if (depth < MAX_DEPTH) await readAll(entry as FileSystemDirectoryHandle, `${prefix}${entry.name}/`, depth + 1, files);
    } else if (entry.name.toLowerCase().endsWith(".json")) {
      if (files.length >= MAX_FILES) throw new Error(`"${entry.name}" and others were not read, because this folder has more than ${MAX_FILES} files. Pick a smaller folder.`);
      files.push({ path: prefix + entry.name, text: await (await (entry as FileSystemFileHandle).getFile()).text() });
    }
  }
  return files;
}

export async function readFolder(handle: FileSystemDirectoryHandle): Promise<Folder> {
  return { name: handle.name, handle, files: await readAll(handle) };
}

/** Asks the user for a folder. Returns undefined if they change their mind. */
export async function pickFolder(): Promise<Folder | undefined> {
  if (!canWriteFolders) return pickReadOnly(true);
  try {
    return await readFolder(await (window as unknown as PickerWindow).showDirectoryPicker({ id: "nfls", mode: "readwrite" }));
  } catch (e) {
    if ((e as Error).name === "AbortError") return undefined;
    throw e;
  }
}

/** Where browsers that can't write to folders keep files that were opened or saved one by one. */
export const LOOSE = "my_library";

/** Lets the user pick a folder, or one or more files. */
export function pickReadOnly(folder: boolean): Promise<Folder | undefined> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json";
    input.multiple = true;
    input.webkitdirectory = folder;
    input.oncancel = () => resolve(undefined);
    input.onchange = async () => {
      try {
        const files: LibraryFile[] = [];
        let name = LOOSE;
        for (const file of input.files ?? []) {
          const [root = name, ...rest] = (file.webkitRelativePath || `${LOOSE}/${file.name}`).split("/");
          name = root;
          if (rest.some(skip) || !file.name.toLowerCase().endsWith(".json") || files.length >= MAX_FILES) continue;
          files.push({ path: rest.join("/"), text: await file.text() });
        }
        resolve({ name, files });
      } catch (e) {
        reject(e as Error);
      }
    };
    input.click();
  });
}

async function subfolder(root: FileSystemDirectoryHandle, category: string): Promise<FileSystemDirectoryHandle> {
  let dir = root;
  for (const part of category.split("/").filter(Boolean)) dir = await dir.getDirectoryHandle(part, { create: true });
  return dir;
}

/** The text of a file now, or undefined if there is no such file. */
export async function readFile(root: FileSystemDirectoryHandle, category: string, fileName: string): Promise<string | undefined> {
  try {
    const dir = await subfolder(root, category);
    return await (await (await dir.getFileHandle(fileName)).getFile()).text();
  } catch (e) {
    if ((e as Error).name === "NotFoundError") return undefined;
    throw e;
  }
}

export async function writeFile(root: FileSystemDirectoryHandle, category: string, fileName: string, text: string): Promise<void> {
  const file = await (await subfolder(root, category)).getFileHandle(fileName, { create: true });
  // The browser writes to a temporary file and swaps it in on close, so a crash can't leave half a file.
  const out = await file.createWritable();
  await out.write(text);
  await out.close();
}

export function download(fileName: string, text: string): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

// ---- Remembering folders between visits

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("nfls", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("folders");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, f: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = f(db.transaction("folders", mode).objectStore("folders"));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export const rememberFolder = (handle: FileSystemDirectoryHandle): Promise<unknown> => withStore("readwrite", (s) => s.put(handle, handle.name));
export const forgetFolder = (name: string): Promise<unknown> => withStore("readwrite", (s) => s.delete(name));

/** Folders from earlier visits, and whether the browser still allows using them without asking. */
export async function rememberedFolders(): Promise<{ handle: FileSystemDirectoryHandle; allowed: boolean }[]> {
  if (!canWriteFolders) return [];
  const handles = (await withStore("readonly", (s) => s.getAll())) as HandleWithPermission[];
  return Promise.all(handles.map(async (handle) => ({ handle, allowed: (await handle.queryPermission({ mode: "readwrite" })) === "granted" })));
}

export async function askPermission(handle: FileSystemDirectoryHandle): Promise<boolean> {
  return (await (handle as HandleWithPermission).requestPermission({ mode: "readwrite" })) === "granted";
}

// ---- Settings and unsaved work, kept in the browser

/** Some people block this storage, and then everything still works, but nothing is remembered. */
export function readSetting(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
/** Returns false if the browser doesn't allow it or has no room. */
export function writeSetting(key: string, value?: string): boolean {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
/** Whether wires are colored by their value. */
export const VALUES = "nfls.values";

export interface Draft {
  library?: string;
  category: string;
  text: string;
  /** What its file contained when it was opened. */
  stored?: string | undefined;
}
const DRAFTS = "nfls.drafts";
/** Every tab keeps its own drafts. It holds a lock while it is open, so that other tabs leave them alone. */
const mine = `${DRAFTS}.${Math.random()}`;
void navigator.locks?.request(mine, () => new Promise(() => {}));

export const saveDrafts = (drafts: Draft[]): boolean => writeSetting(mine, drafts.length ? JSON.stringify(drafts) : undefined);

/** Takes over the drafts of tabs that are gone. */
export async function adoptDrafts(): Promise<Draft[]> {
  const found: Draft[] = [];
  const adopt = (key: string) => {
    try {
      const data: unknown = JSON.parse(readSetting(key) ?? "[]");
      if (Array.isArray(data)) found.push(...(data as Draft[]).filter((d) => typeof d?.text === "string"));
    } catch {
      // Not something this program wrote.
    }
    if (saveDrafts(found)) writeSetting(key);
  };
  let keys: string[] = [];
  try {
    keys = Object.keys(localStorage).filter((k) => k.startsWith(DRAFTS) && k !== mine);
  } catch {
    // The storage is blocked.
  }
  for (const key of keys) {
    // A tab that is being reloaded may take a moment to let go.
    if (navigator.locks) await navigator.locks.request(key, { signal: AbortSignal.timeout(300) }, () => adopt(key)).catch(() => {});
    else adopt(key);
  }
  return found;
}
