export const LOCAL_DEMO = import.meta.env.VITE_LOCAL_DEMO === 'true' || import.meta.env.MODE === 'local-demo';
const TOKEN_KEY = LOCAL_DEMO ? 'civitraq-demo-session' : 'token';
export const API_ORIGIN = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
const BASE = `${API_ORIGIN}/api/v1`;

let token = null;
try { token = localStorage.getItem(TOKEN_KEY); } catch { /* storage blocked */ }

export const hasToken = () => Boolean(token);
let sessionVersion = 0;
export const authSession = () => sessionVersion;

export function setToken(t) {
  if (token !== t) sessionVersion += 1;
  token = t;
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
}

export class ApiError extends Error {
  constructor(status, error) {
    super(error?.message || 'Request failed');
    this.status = status;
    this.code = error?.code;
    this.details = error?.details;
  }
}

// body may be a plain object (sent as JSON) or FormData (multipart, for photos)
export async function api(path, { method = 'GET', body, query, headers: extraHeaders = {} } = {}) {
  const qs = query ? `?${new URLSearchParams(Object.entries(query).filter(([, v]) => v !== '' && v != null))}` : '';
  const headers = { ...extraHeaders };
  if (method === 'POST' && path === '/complaints' && !headers['Idempotency-Key']) headers['Idempotency-Key'] = crypto.randomUUID();
  const idempotencyKey = headers['Idempotency-Key'];
  const requestToken = token;
  if (LOCAL_DEMO) {
    try {
      const { localDemoApi } = await import('./localDemo/api.js');
      return await localDemoApi(path, { method, body, query: query || {}, headers, token: requestToken });
    } catch (err) {
      if (err.status === 401 && requestToken && token === requestToken) { setToken(null); window.dispatchEvent(new Event('auth:expired')); }
      const error = new ApiError(err.status || 400, { message: err.message });
      error.idempotencyKey = idempotencyKey;
      throw error;
    }
  }

  if (requestToken) headers.Authorization = `Bearer ${requestToken}`;
  if (body && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`${BASE}${path}${qs}`, { method, headers, body: body instanceof FormData ? body : body && JSON.stringify(body) });
  } catch {
    const error = new ApiError(0, { message: 'Cannot reach the server. Check your connection or that the API is running.' });
    error.idempotencyKey = idempotencyKey;
    throw error;
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.success !== true) {
    if (res.status === 401 && requestToken && token === requestToken) { setToken(null); window.dispatchEvent(new Event('auth:expired')); }
    const error = new ApiError(res.ok ? 502 : res.status, json.error || { message: 'Unexpected API response. Check VITE_API_URL or the server configuration.' });
    error.idempotencyKey = idempotencyKey;
    throw error;
  }
  return { data: json.data, meta: json.meta };
}

export const imageUrl = (p) => ((p?.startsWith('http') || (LOCAL_DEMO && /^data:(image\/(jpeg|png|webp)|video\/(mp4|webm|quicktime));base64,/.test(p))) ? p : `${API_ORIGIN}${p}`);


export async function downloadLocalData(format, city = '') {
  const { data } = await api('/public/open-data.json', { query: { city } });
  const keys = ['referenceId', 'city', 'ward', 'category', 'status', 'priority', 'createdAt', 'lat', 'lng', 'upvotes'];
  const csv = (v) => '"' + String(v ?? '').replaceAll('"', '""') + '"';
  const contents = format === 'csv'
    ? [keys.join(','), ...data.map((row) => keys.map((k) => csv(row[k])).join(','))].join('\n')
    : JSON.stringify(data, null, 2);
  const url = URL.createObjectURL(new Blob([contents], { type: format === 'csv' ? 'text/csv' : 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = 'civitraq-local-demo.' + format; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
