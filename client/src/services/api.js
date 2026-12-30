export const API_ORIGIN = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
const BASE = `${API_ORIGIN}/api/v1`;

let token = null;
try { token = localStorage.getItem('token'); } catch { /* storage blocked */ }

export const hasToken = () => Boolean(token);
let sessionVersion = 0;
export const authSession = () => sessionVersion;

export function setToken(t) {
  if (token !== t) sessionVersion += 1;
  token = t;
  try { t ? localStorage.setItem('token', t) : localStorage.removeItem('token'); } catch { /* ignore */ }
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

export const imageUrl = (p) => (p?.startsWith('http') ? p : `${API_ORIGIN}${p}`);
