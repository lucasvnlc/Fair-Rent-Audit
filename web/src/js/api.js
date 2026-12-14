// Cliente da API REST (mesma origem; a sessão vai em cookie httpOnly).

export class ApiError extends Error {
  constructor(status, body) {
    // A API responde { error: { code, message, details: [{ path, message }] } }.
    const err = body?.error && typeof body.error === 'object' ? body.error : {};
    super(err.message || (status === 0 ? 'Sem conexão com o servidor. Verifique sua internet e tente de novo.' : 'Algo deu errado.'));
    this.status = status;
    this.code = err.code ?? null;
    /** { campo: mensagem } — erros de validação por campo, quando a API os envia. */
    this.fields = {};
    for (const d of err.details ?? []) if (d.path && !(d.path in this.fields)) this.fields[d.path] = d.message;
  }
}

async function request(path, { method = 'GET', body, signal } = {}) {
  let res;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError(0, null);
  }
  if (res.status === 204) return null;
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* corpo vazio ou não-JSON */
  }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

/** Objeto -> querystring; ignora vazios e junta arrays com vírgula. */
export function qs(params = {}) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    u.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const s = u.toString();
  return s ? `?${s}` : '';
}

export const api = {
  config: () => request('/config'),
  neighborhoods: (finalidade) => request(`/neighborhoods${qs({ finalidade })}`),
  properties: (params, signal) => request(`/properties${qs(params)}`, { signal }),
  property: (id) => request(`/properties/${encodeURIComponent(id)}`),
  propertyByUrl: (url) => request(`/properties/by-url${qs({ url })}`),
  heatmap: (params, signal) => request(`/heatmap${qs(params)}`, { signal }),
  microRegions: (params, signal) => request(`/micro-regions${qs(params)}`, { signal }),
  audit: (body) => request('/audit-property', { method: 'POST', body }),

  register: (body) => request('/auth/register', { method: 'POST', body }),
  login: (body) => request('/auth/login', { method: 'POST', body }),
  logout: () => request('/auth/logout', { method: 'POST' }),
  me: () => request('/auth/me').then((r) => r.user).catch((e) => (e.status === 401 ? null : Promise.reject(e))),

  savedQueries: () => request('/saved-queries'),
  createSavedQuery: (body) => request('/saved-queries', { method: 'POST', body }),
  patchSavedQuery: (id, body) => request(`/saved-queries/${id}`, { method: 'PATCH', body }),
  deleteSavedQuery: (id) => request(`/saved-queries/${id}`, { method: 'DELETE' }),
  alerts: () => request('/alerts'),
  readAlert: (id) => request(`/alerts/${id}/read`, { method: 'POST' }),
  readAllAlerts: () => request('/alerts/read-all', { method: 'POST' }),
};
