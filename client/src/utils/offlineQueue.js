import { api, authSession } from '../services/api.js';
import { dataUrlToFile, fileToDataUrl } from './media.js';

// Reports made while offline are kept in IndexedDB and sent when the connection returns.
const DB = 'civitraq';
const STORE = 'outbox';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(out?.result ?? out); };
    t.onabort = t.onerror = () => { db.close(); reject(t.error); };
  });
}

export async function queueReport(ownerId, fields, files, idempotencyKey = crypto.randomUUID()) {
  if (!ownerId) throw new Error('Sign in to save an offline report');
  const media = await Promise.all(files.map(async (f) => ({ field: f.field, name: f.file.name, data: await fileToDataUrl(f.file) })));
  await tx('readwrite', (s) => s.add({ ownerId, fields, media, idempotencyKey, queuedAt: Date.now() }));
  window.dispatchEvent(new Event('outbox:changed'));
}

// Legacy drafts without an owner cannot safely be attributed to any account.
export const listQueued = async (ownerId) => ownerId ? (await tx('readonly', (s) => s.getAll()).catch(() => [])).filter((item) => item.ownerId === ownerId) : [];
export const queuedCount = async (ownerId) => (await listQueued(ownerId)).length;

export async function removeQueued(ownerId, id) {
  if (!(await listQueued(ownerId)).some((item) => item.id === id)) return;
  await tx('readwrite', (s) => s.delete(id));
  window.dispatchEvent(new Event('outbox:changed'));
}

export async function retryQueued(ownerId, id) {
  const items = await listQueued(ownerId);
  const item = items.find((entry) => entry.id === id);
  if (item) await tx('readwrite', (s) => s.put({ ...item, failed: false, lastError: undefined, failedAt: undefined }));
  return flushQueue(ownerId);
}

let syncing = false;
export async function flushQueue(ownerId) {
  if (!ownerId || syncing || !navigator.onLine) return 0;
  syncing = true;
  let sent = 0;
  const session = authSession();
  try {
    const items = await listQueued(ownerId);
    for (const item of items || []) {
      if (session !== authSession()) break;
      if (item.failed) continue;
      if (!item.idempotencyKey) {
        item.idempotencyKey = crypto.randomUUID();
        await tx('readwrite', (s) => s.put(item));
      }
      const fd = new FormData();
      Object.entries(item.fields).forEach(([k, v]) => v !== '' && v != null && fd.append(k, v));
      try {
        for (const m of item.media) fd.append(m.field, await dataUrlToFile(m.data, m.name));
        if (session !== authSession()) break;
        await api('/complaints', { method: 'POST', body: fd, headers: { 'Idempotency-Key': item.idempotencyKey } });
        await tx('readwrite', (s) => s.delete(item.id));
        sent += 1;
      } catch (err) {
        if (err.status === 0 || err.status === 401 || err.status === 429 || err.status >= 500) break;
        // Keep rejected submissions for the citizen to review; never erase a report silently.
        await tx('readwrite', (s) => s.put({ ...item, failed: true, lastError: err.message, failedAt: Date.now() }));
      }
    }
  } finally {
    syncing = false;
    window.dispatchEvent(new Event('outbox:changed'));
  }
  return sent;
}
