import AsyncStorage from '@react-native-async-storage/async-storage';
import { api, appendImage, authSession } from './api.js';

// Offline outbox: reports that could not reach the server are stored here and retried later.
// Photos are referenced by their local file URI, which stays valid in the app's cache.
// Legacy unowned drafts are retained but never attributed to a different user.
const key = (ownerId) => `outbox:${ownerId}`;
const listeners = new Set();
export const onOutboxChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

const read = async (ownerId) => {
  if (!ownerId) return [];
  const items = JSON.parse((await AsyncStorage.getItem(key(ownerId))) || '[]');
  let changed = false;
  const migrated = items.map((item) => {
    if (item.id && item.idempotencyKey) return item;
    changed = true;
    return {
      ...item,
      id: item.id || `${item.queuedAt || Date.now()}-${Math.random().toString(36).slice(2)}`,
      idempotencyKey: item.idempotencyKey || `${item.queuedAt || Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
  });
  if (changed) await AsyncStorage.setItem(key(ownerId), JSON.stringify(migrated));
  return migrated;
};
const write = async (ownerId, items) => { await AsyncStorage.setItem(key(ownerId), JSON.stringify(items)); listeners.forEach((fn) => fn()); };

export async function queueReport(ownerId, fields, photos, idempotencyKey = `${Date.now()}-${Math.random().toString(36).slice(2)}`) {
  if (!ownerId) throw new Error('Sign in to save an offline report');
  await write(ownerId, [...(await read(ownerId)), { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, fields, photos: photos.map(({ uri, mimeType, fileName }) => ({ uri, mimeType, fileName })), idempotencyKey, queuedAt: Date.now() }]);
}

export const queuedCount = async (ownerId) => (await read(ownerId)).length;
export const listQueued = read;
export const removeQueued = async (ownerId, id) => ownerId && write(ownerId, (await read(ownerId)).filter((item) => item.id !== id));
export async function retryQueued(ownerId, id) {
  if (!ownerId) return 0;
  await write(ownerId, (await read(ownerId)).map((item) => item.id === id ? { ...item, failed: false, lastError: undefined, failedAt: undefined } : item));
  return flushOutbox(ownerId);
}

let busy = false;
export async function flushOutbox(ownerId) {
  if (!ownerId || busy) return 0;
  busy = true;
  let sent = 0;
  const session = authSession();
  try {
    const items = await read(ownerId);
    const left = [];
    for (const [i, item] of items.entries()) {
      if (session !== authSession()) { left.push(...items.slice(i)); break; }
      if (item.failed) { left.push(item); continue; }
      try {
        const fd = new FormData();
        Object.entries(item.fields).forEach(([k, v]) => v !== '' && v != null && fd.append(k, String(v)));
        for (const [j, p] of item.photos.entries()) await appendImage(fd, 'images', p, j);
        if (session !== authSession()) { left.push(...items.slice(i)); break; }
        await api('/complaints', { method: 'POST', body: fd, headers: { 'Idempotency-Key': item.idempotencyKey } });
        sent += 1;
      } catch (err) {
        if (err.network || err.status === 401 || err.status === 429 || err.status >= 500) { left.push(...items.slice(i)); break; }
        // Preserve rejected reports so the citizen can review and correct them later.
        left.push({ ...item, failed: true, lastError: err.message, failedAt: Date.now() });
      }
    }
    // Preserve reports queued while a network request was in progress.
    const originalIds = new Set(items.map((item) => item.id));
    const latest = await read(ownerId);
    const latestIds = new Set(latest.map((item) => item.id));
    await write(ownerId, [...left.filter((item) => latestIds.has(item.id)), ...latest.filter((item) => !originalIds.has(item.id))]);
  } finally {
    busy = false;
  }
  return sent;
}
