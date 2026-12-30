import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import 'fake-indexeddb/auto';

globalThis.window = new EventTarget();
Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true });

let version = 1;
const submitted = [];
mock.module('../src/services/api.js', { namedExports: {
  authSession: () => version,
  api: async (_path, { body }) => { submitted.push(body.get('title')); },
} });
mock.module('../src/utils/media.js', { namedExports: {
  fileToDataUrl: async () => 'data:image/jpeg;base64,AA==',
  dataUrlToFile: async () => {
    version++;
    return new File(['image'], 'image.jpg', { type: 'image/jpeg' });
  },
} });
const { queueReport, listQueued, flushQueue, removeQueued } = await import('../src/utils/offlineQueue.js');

test('offline reports are scoped to the owning account', async () => {
  await queueReport('citizen-a', { title: 'A draft' }, []);
  await queueReport('citizen-b', { title: 'B draft' }, []);
  assert.equal((await listQueued()).length, 0);
  const [draft] = await listQueued('citizen-a');
  assert.equal(draft.fields.title, 'A draft');
  await removeQueued('citizen-b', draft.id);
  assert.equal((await listQueued('citizen-a')).length, 1);
  assert.equal(await flushQueue('citizen-b'), 1);
  assert.deepEqual(submitted, ['B draft']);
  assert.equal((await listQueued('citizen-a')).length, 1);
  assert.equal(await flushQueue('citizen-a'), 1);
  assert.deepEqual(submitted, ['B draft', 'A draft']);
});

test('account switch during media preparation stops syncing', async () => {
  await queueReport('citizen-a', { title: 'Private draft' }, [{ field: 'images', file: new File(['photo'], 'photo.jpg') }]);
  assert.equal(await flushQueue('citizen-a'), 0);
  assert.equal((await listQueued('citizen-a')).length, 1);
  assert.equal(submitted.includes('Private draft'), false);
});
