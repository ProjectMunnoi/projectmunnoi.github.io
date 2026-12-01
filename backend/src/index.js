import {
  account,
  countRequest,
  HttpError,
  ipFor,
  rateLimit,
  requireThat,
  result,
  setting,
  sql,
} from './common.js';
import { authRoute } from './auth.js';
import {
  details,
  eraseLevel,
  fileResponse,
  listLevels,
  profile,
  publish,
  reserve,
  uploadFile,
} from './levels.js';
import { ranking, startRun, submitScore } from './ranking.js';
import { cleanup, metrics, moderate, report, reports } from './admin.js';
import { storageName } from './storage.js';

async function route(req, env, ctx, url) {
  const parts = url.pathname.split('/').slice(1),
    [api, group, id, section, version, action] = parts;
  const n = parts.length,
    m = req.method,
    base = url.origin + '/api';
  requireThat(api === 'api' && group, 404, 'Ruta inexistente.');
  await rateLimit(env, 'api', ipFor(req), 180, 60);
  await countRequest(env);
  if (group === 'health' && n === 2 && m === 'GET') {
    const ready = !!((env.BLOBS || env.FILES) && env.AUTH_PEPPER && env.TURNSTILE_SECRET);
    await sql(env, 'SELECT id FROM storage WHERE id=1').first();
    return result({ ready, storage: storageName(env) }, ready ? 200 : 503);
  }
  if (group === 'config' && n === 2 && m === 'GET')
    return result({
      maxLevelBytes: setting(env, 'MAX_LEVEL_BYTES'),
      maxCoverBytes: setting(env, 'MAX_COVER_BYTES'),
      turnstileSiteKey: env.TURNSTILE_SITE_KEY,
      storageProvider: storageName(env),
    });
  if (group === 'auth' && n === 3 && m === 'POST') return authRoute(id, req, env);
  if (group === 'me' && n === 2 && m === 'GET') return result({ user: await account(req, env) });
  if (group === 'profiles' && n === 3 && m === 'GET') return profile(env, req, id, base);
  if (group === 'levels') {
    if (n === 2 && m === 'GET') return listLevels(env, url, base);
    if (n === 3 && m === 'GET') return details(env, id, base);
    if (n === 3 && m === 'DELETE') {
      const response = await eraseLevel(env, await account(req, env), id);
      ctx.waitUntil(cleanup(env));
      return response;
    }
    if (n === 4 && section === 'reports' && m === 'POST')
      return report(req, env, await account(req, env), id);
    if (n === 6 && section === 'versions' && /^[1-9]\d{0,7}$/.test(version)) {
      if (action === 'ranking' && m === 'GET') return ranking(env, id, Number(version));
      if (['download', 'cover'].includes(action) && ['GET', 'HEAD'].includes(m))
        return fileResponse(env, req, id, Number(version), action === 'cover');
    }
  }
  if (group === 'uploads') {
    const user = await account(req, env);
    if (n === 2 && m === 'POST') return reserve(req, env, user);
    if (n === 4 && ['package', 'cover'].includes(section) && m === 'PUT')
      return uploadFile(req, env, user, id, section === 'cover');
    if (n === 4 && section === 'publish' && m === 'POST') return publish(env, user, id);
  }
  if (group === 'runs' && m === 'POST') {
    const user = await account(req, env);
    if (n === 2) return startRun(req, env, user);
    if (n === 4 && section === 'score') return submitScore(req, env, user, id);
  }
  if (group === 'admin') {
    const user = await account(req, env);
    if (n === 3 && id === 'reports' && m === 'GET') return reports(env, user);
    if (n === 4 && id === 'reports' && m === 'PATCH') return moderate(req, env, user, section);
    if (n === 3 && id === 'metrics' && m === 'GET') return metrics(env, user);
  }
  throw new HttpError(404, 'Ruta inexistente.');
}
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url),
      origin = req.headers.get('Origin');
    const allowed = !origin || origin === env.PORTAL_ORIGIN || origin === url.origin;
    const headers = {
      Vary: 'Origin',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'X-Frame-Options': 'DENY',
    };
    if (origin && allowed)
      Object.assign(headers, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Expose-Headers': 'ETag, X-Content-SHA256, Content-Length',
        'Access-Control-Max-Age': '600',
      });
    let res;
    try {
      requireThat(allowed, 403, 'Origen no autorizado.');
      res = req.method === 'OPTIONS' ? new Response(null, { status: 204 }) : await route(req, env, ctx, url);
    } catch (e) {
      const known = e instanceof HttpError;
      if (!known) console.error('Fallo de servicio', e.name, e.message);
      res = result(
        { error: known ? e.message : 'El servicio no pudo completar la operación.' },
        known ? e.status : 503,
      );
      if (e.retryAfter) headers['Retry-After'] = String(e.retryAfter);
    }
    const out = new Response(res.body, res);
    for (const [name, value] of Object.entries(headers)) out.headers.set(name, value);
    return out;
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(cleanup(env));
  },
};
