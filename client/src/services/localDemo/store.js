// Local demo only: IndexedDB is persistent on this browser, never a shared or trusted DB.
// A single state record makes each mutation atomic. Web Locks coordinate multiple tabs.
const DB = 'civitraq-local-demo-v1';
const STORE = 'demo';
let opening;
let tail = Promise.resolve();
function open() {
  if (!opening) opening = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((err) => { opening = undefined; throw err; });
  return opening;
}
async function read() {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE).objectStore(STORE).get('state');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function write(state) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(state, 'state');
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error ?? Error('Local storage transaction failed'));
    tx.onerror = () => reject(tx.error);
  });
}
export function withState(seed, task) {
  const perform = async () => {
    const previous = await read();
    const state = previous ?? await seed();
    const result = await task(state);
    // Save only after a successful mutation; failed validation cannot change storage.
    if (!previous || result.write) await write(state);
    return result.value;
  };
  const run = () => globalThis.navigator?.locks?.request(DB, perform) ?? perform();
  const work = tail.then(run);
  tail = work.catch(() => {});
  return work;
}
