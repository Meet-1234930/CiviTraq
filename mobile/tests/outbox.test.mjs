import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

const storage = new Map();
let version = 1;
const sent = [];
mock.module('@react-native-async-storage/async-storage', { defaultExport: {
  getItem: async (key) => storage.get(key) ?? null,
  setItem: async (key, value) => storage.set(key, value),
} });
mock.module('../src/lib/api.js', { namedExports: {
  authSession: () => version,
  appendImage: async () => { version++; },
  api: async (_path, { body }) => { sent.push(body.get('title')); },
} });
const { queueReport, listQueued, flushOutbox, removeQueued } = await import('../src/lib/outbox.js');

test('mobile outbox keeps each account separate and excludes unowned legacy drafts', async () => {
  storage.set('outbox', JSON.stringify([{ fields: { title: 'Unowned draft' } }]));
  await queueReport('a', { title: 'A' }, []);
  await queueReport('b', { title: 'B' }, []);
  assert.deepEqual(await listQueued(), []);
  const [draft] = await listQueued('a');
  assert.equal(draft.fields.title, 'A');
  await removeQueued('b', draft.id);
  assert.equal(await flushOutbox('b'), 1);
  assert.deepEqual(sent, ['B']);
  assert.equal(await flushOutbox('a'), 1);
  assert.deepEqual(sent, ['B', 'A']);
  assert.ok(storage.has('outbox'));
});
test('mobile sync stops when the account switches during attachment preparation', async () => {
  await queueReport('a', { title: 'Private' }, [{ uri: 'photo.jpg' }]);
  assert.equal(await flushOutbox('a'), 0);
  assert.equal((await listQueued('a')).length, 1);
  assert.ok(!sent.includes('Private'));
});
