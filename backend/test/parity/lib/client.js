/**
 * API calls as one signed-in user. Paths are relative to /admin, as the frontend calls them.
 * The answer envelope is part of what both backends must share: { status, message, data }.
 *   api.get(path)            -> { status, body }      any answer, for scenarios that check refusals
 *   api.ok.get(path)         -> data                  fails the scenario on a refusal, with the server's message
 * Without a token: a visitor who is not signed in (the supplier's quotation link).
 */
export const client = (target, token) => {
  const call = async (method, path, body) => {
    const res = await fetch(`${target.baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await res.json(); } catch { /* no JSON body */ }
    return { status: res.status, body: json };
  };
  const api = {
    get: (path) => call('GET', path),
    post: (path, body = {}) => call('POST', path, body),
    put: (path, body = {}) => call('PUT', path, body),
    patch: (path, body = {}) => call('PATCH', path, body),
    delete: (path, body = {}) => call('DELETE', path, body),
  };
  api.ok = {};
  for (const method of Object.keys(api).filter((k) => k !== 'ok')) {
    api.ok[method] = async (path, body) => {
      const { status, body: b } = await api[method](path, body);
      if (status >= 400 || b?.status === false) {
        throw new Error(`${method.toUpperCase()} ${path} → ${status}: ${b?.message || ''} ${JSON.stringify(b?.errors || '')}`.trim());
      }
      const data = b?.data;
      // A single document may come wrapped once more ({ data: { data: doc } }); lists keep their pagination
      return data?.data !== undefined && data?.pagination === undefined && data?.data?._id ? data.data : data;
    };
  }
  return api;
};

/** The id of a document or of a reference (populated or not) */
export const idOf = (v) => String(v?._id || v);
/** The rows of a list answer, whatever its shape */
export const rowsOf = (v) => (Array.isArray(v) ? v : v?.data || v?.rows || v?.docs || []);
