import type { RigConfig, StoredModelRecord } from '../types/rig';

const DB_NAME = 'slitrig_models_v1';
const DB_VERSION = 1;
const STORE_NAME = 'models';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
    req.onsuccess = () => resolve(req.result);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('uploadedAt', 'uploadedAt', { unique: false });
      }
    };
  });
}

export async function listStoredModels(): Promise<Omit<StoredModelRecord, 'buffer'>[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => {
      const rows = (req.result as StoredModelRecord[]).map((row) => ({
        id: row.id,
        name: row.name,
        fileName: row.fileName,
        format: row.format,
        sizeBytes: row.sizeBytes,
        uploadedAt: row.uploadedAt,
        updatedAt: row.updatedAt,
        thumbnailDataUrl: row.thumbnailDataUrl,
        rig: row.rig,
      }));
      rows.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(rows);
    };
    req.onerror = () => reject(req.error ?? new Error('Failed to read models'));
  });
}

export async function getStoredModel(id: string): Promise<StoredModelRecord | null> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(id);
    req.onsuccess = () => resolve((req.result as StoredModelRecord | undefined) ?? null);
    req.onerror = () => reject(req.error ?? new Error('Failed to load model record'));
  });
}

export async function saveStoredModel(record: StoredModelRecord): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    // Clone buffer safely so caller can keep using its own copy
    const safeRecord: StoredModelRecord = {
      ...record,
      buffer: record.buffer.slice(0),
      updatedAt: Date.now(),
    };
    const req = store.put(safeRecord);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('Failed to persist model'));
  });
}

export async function updateStoredModelRig(
  id: string,
  rig: RigConfig,
  thumbnailDataUrl?: string | null,
): Promise<void> {
  const existing = await getStoredModel(id);
  if (!existing) return;
  await saveStoredModel({
    ...existing,
    rig,
    thumbnailDataUrl: thumbnailDataUrl !== undefined ? thumbnailDataUrl : existing.thumbnailDataUrl,
    updatedAt: Date.now(),
  });
}

export async function renameStoredModel(id: string, name: string): Promise<void> {
  const existing = await getStoredModel(id);
  if (!existing) return;
  await saveStoredModel({
    ...existing,
    name: name.trim() || existing.name,
    updatedAt: Date.now(),
  });
}

export async function deleteStoredModel(id: string): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('Failed to delete model'));
  });
}

const ACTIVE_MODEL_KEY = 'slitrig_active_model_id';

export function getSavedActiveModelId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_MODEL_KEY);
  } catch {
    return null;
  }
}

export function setSavedActiveModelId(id: string | null): void {
  try {
    if (id) localStorage.setItem(ACTIVE_MODEL_KEY, id);
    else localStorage.removeItem(ACTIVE_MODEL_KEY);
  } catch {
    // ignore storage errors
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
