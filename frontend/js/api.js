// API client for /api (spec section 5). Same origin, cookie session.

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let onUnauthorized = () => {};
export function setUnauthorizedHandler(fn) { onUnauthorized = fn; }

const FALLBACK = {
  400: 'Die Eingaben sind ungültig.',
  401: 'Bitte melden Sie sich an.',
  403: 'Für diese Aktion fehlt Ihnen die Berechtigung.',
  404: 'Der Eintrag wurde nicht gefunden.',
  409: 'Die Aktion steht im Konflikt mit vorhandenen Daten.',
};

/**
 * request('GET', '/employees', {query}) or request('POST', '/login', {body}).
 * opts.noAuthRedirect: do not jump to #/login on 401 (used by login itself).
 */
export async function request(method, path, opts = {}) {
  let url = '/api' + path;
  if (opts.query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(opts.query)) if (v !== undefined && v !== null && v !== '') qs.set(k, v);
    const s = qs.toString();
    if (s) url += '?' + s;
  }
  const init = { method, credentials: 'same-origin', headers: { Accept: 'application/json' } };
  if (opts.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  let res;
  try {
    res = await fetch(url, init);
  } catch {
    throw new ApiError(0, 'network', 'Der Server ist nicht erreichbar. Bitte prüfen Sie die Verbindung.');
  }
  if (res.status === 204) return null;
  let data = null;
  const text = await res.text();
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (!res.ok) {
    const err = new ApiError(res.status, data?.error || 'error',
      data?.message || FALLBACK[res.status] || `Unerwarteter Fehler (${res.status}).`);
    err.serverMessage = data?.message || null;
    if (res.status === 401 && !opts.noAuthRedirect) onUnauthorized(err);
    throw err;
  }
  return data;
}

export const api = {
  get: (path, query) => request('GET', path, { query }),
  post: (path, body) => request('POST', path, { body: body ?? {} }),
  patch: (path, body) => request('PATCH', path, { body }),
};

// ---------- occasions cache ----------

let occasionsPromise = null;
export function getOccasions() {
  if (!occasionsPromise) {
    occasionsPromise = api.get('/occasions').then((r) => r.items || []).catch((e) => { occasionsPromise = null; throw e; });
  }
  return occasionsPromise;
}
export function resetCaches() { occasionsPromise = null; }

/** Resolve the occasion of a row that carries occasion_code and/or occasion_id. */
export function occasionOf(row, occasions) {
  if (!row) return null;
  return occasions.find((o) => (row.occasion_code && o.code === row.occasion_code) || (row.occasion_id && o.id === row.occasion_id)) || null;
}
