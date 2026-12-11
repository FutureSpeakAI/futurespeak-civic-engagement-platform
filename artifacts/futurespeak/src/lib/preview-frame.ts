/* Isolated read-only preview frame. Only active when this document was loaded at
   <base>/preview/frame/... . Inside that document every same-origin API read is sent to
   GET /api/preview/read and every write is refused locally (the server denies them too).
   Nothing here touches the real session, roles or the outer application. */
const BASE = import.meta.env.BASE_URL.replace(/\/$/, '');
export const FRAME_BASE = `${BASE}/preview/frame`;
export const IS_PREVIEW_FRAME = typeof window !== 'undefined' && (window.location.pathname === FRAME_BASE || window.location.pathname.startsWith(`${FRAME_BASE}/`));
export const PREVIEW_MSG = 'futurespeak-preview';

/** Virtual operational route (path + search + hash) of the current frame document. */
export function frameRoute(): string {
  const p = window.location.pathname.slice(FRAME_BASE.length) || '/';
  return p + window.location.search + window.location.hash;
}

function deny(message = 'Read-only preview. Nothing was changed.', status = 403): Response {
  return new Response(JSON.stringify({ error: message, message }), { status, headers: { 'content-type': 'application/json' } });
}

export function gatewayUrl(q: Record<string, string | undefined>): string {
  const sp = new URLSearchParams();
  if(IS_PREVIEW_FRAME){
    const state=new URLSearchParams(window.parent.location.search).get('sampleState');
    if(state==='empty'||state==='error')sp.set('sampleState',state);
  }
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') sp.set(k, v);
  return `${BASE}/api/preview/read?${sp}`;
}

function installGateway() {
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const u = new URL(raw, window.location.origin);
    const method = (init.method || (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
    if (u.origin !== window.location.origin) return deny('External requests are disabled in the preview.');
    const path = BASE && u.pathname.startsWith(BASE) ? u.pathname.slice(BASE.length) : u.pathname;
    if (!path.startsWith('/api/')) return original(input, init);
    const signal = init.signal ?? undefined;
    const read = (url: string) => original(url, { method: 'GET', credentials: 'include', signal, headers: { accept: 'application/json' } });
    if (path === '/api/preview/demo-file.pdf' && method === 'GET') return original(`${BASE}${path}`, { credentials: 'include', signal });
    if (path.startsWith('/api/preview/') || path.startsWith('/api/auth/')) return deny('Account and preview controls are not available inside the read-only frame.');
    // Public brand configuration (name, colours, modules) is not member data; read it as-is so the frame reflects the installation’s configured appearance.
    if (path === '/api/site' && method === 'GET') {
      const res = await original(`${BASE}${path}`, { credentials: 'include', signal });
      if (!res.ok) return res;
      // The real community stays closed (state/closed fields untouched). Only the synthetic presentation actor
      // is given administrator-style navigation, and only inside this frame document. Grants nothing on the server.
      const site = await res.json() as Record<string, unknown>;
      const pl = (site.prelaunch && typeof site.prelaunch === 'object' ? site.prelaunch : {}) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...site, prelaunch: { ...pl, administratorAccess: true, identityState: 'administrator' }, presentationOnly: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (method === 'GET' || method === 'HEAD') return read(gatewayUrl({ path: path + u.search }));
    if (method === 'POST' && path === '/api/action') {
      let body: { action?: string; id?: string; kind?: string; value?: unknown } = {};
      try { body = JSON.parse(typeof init.body === 'string' ? init.body : '{}'); } catch { return deny(); }
      if (!body.action) return deny();
      return read(gatewayUrl({ action: body.action, id: body.id, kind: body.kind, value: body.value === undefined ? undefined : JSON.stringify(body.value) }));
    }
    return deny();
  };
}

if (IS_PREVIEW_FRAME) installGateway();

const ALLOWED = ['/news', '/issues', '/community', '/initiatives', '/events', '/search', '/people/', '/town-hall', '/civic-desk', '/participate', '/reference', '/account', '/admin'];
/** Only local operational routes: no scheme, host, backslash or dot-segment, and a known prefix. */
export const isPreviewRoute = (r: unknown): r is string => {
  if (typeof r !== 'string' || r.length > 512 || !r.startsWith('/') || r.startsWith('//') || /[\\\s]|\.\.|^\/api\b|^\/preview\b/.test(r)) return false;
  const p = r.split(/[?#]/)[0];
  return p === '/' || ALLOWED.some((a) => (a.endsWith('/') ? p.startsWith(a) && p.length > a.length : p === a || p.startsWith(`${a}/`)));
};
