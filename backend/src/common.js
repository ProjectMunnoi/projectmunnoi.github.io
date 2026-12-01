export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function requireThat(condition, status, message) {
  if (!condition) throw new HttpError(status, message);
}
export const sql = (env, statement, ...bindings) => env.DB.prepare(statement).bind(...bindings);
export const now = () => new Date().toISOString();
export const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
export const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
export const sha = async (value) =>
  hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
export const isHash = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
export const isId = (s) => typeof s === 'string' && /^[a-f0-9-]{36}$/.test(s);
export const preferences = ['easy', 'normal', 'hard', 'expert'];
export function setting(env, key) {
  const n = Number(env[key]);
  requireThat(Number.isSafeInteger(n) && n > 0, 503, 'La configuración de límites está incompleta.');
  return n;
}
export function integer(n, min, max, label) {
  requireThat(Number.isSafeInteger(n) && n >= min && n <= max, 400, label + ' fuera de rango.');
  return n;
}
export function field(value, min, max, label) {
  requireThat(typeof value === 'string', 400, label + ' obligatorio.');
  const s = value.trim();
  requireThat(
    s.length >= min && s.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s),
    400,
    label + ' no válido.',
  );
  return s;
}
export async function bodyBytes(stream, max) {
  requireThat(stream, 400, 'Falta el contenido.');
  const reader = stream.getReader(),
    parts = [];
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > max) {
        await reader.cancel();
        throw new HttpError(413, 'El contenido supera el límite.');
      }
      parts.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
export async function readJson(req) {
  requireThat(
    req.headers.get('content-type')?.split(';')[0].trim() === 'application/json',
    415,
    'Se requiere JSON.',
  );
  const data = await bodyBytes(req.body, 8192);
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    throw new HttpError(400, 'JSON no válido.');
  }
  requireThat(
    value && typeof value === 'object' && !Array.isArray(value),
    400,
    'Se requiere un objeto JSON.',
  );
  return value;
}
export function result(value, status = 200) {
  return Response.json(value, { status });
}
export async function rateLimit(env, bucket, identity, limit, seconds) {
  const window = Math.floor(Date.now() / (seconds * 1000));
  const key = [bucket, window, await sha(identity)].join('/');
  const response = await sql(
    env,
    'INSERT INTO rate(key,count,expires) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1 WHERE count<?',
    key,
    (window + 1) * seconds * 1000,
    limit,
  ).run();
  if (!response.meta.changes) {
    const error = new HttpError(429, 'Demasiadas solicitudes. Inténtalo más tarde.');
    error.retryAfter = Math.max(1, Math.ceil((window + 1) * seconds - Date.now() / 1000));
    throw error;
  }
}
export function ipFor(req) {
  return req.headers.get('CF-Connecting-IP') || 'local';
}
export async function countRequest(env) {
  const day = now().slice(0, 10);
  const r = await sql(
    env,
    'INSERT INTO days(period,requests) VALUES(?,1) ON CONFLICT(period) DO UPDATE SET requests=requests+1 WHERE requests<?',
    day,
    setting(env, 'DAILY_API_LIMIT'),
  ).run();
  if (!r.meta.changes) {
    const error = new HttpError(429, 'Se alcanzó el límite diario de solicitudes.');
    error.retryAfter = Math.ceil((86400000 - (Date.now() % 86400000)) / 1000);
    throw error;
  }
}
export const publicUserColumns = 'id,username,role,createdAt';
export async function account(req, env, required = true) {
  const raw = req.headers.get('Authorization') || '';
  if (!raw && !required) return null;
  requireThat(/^Bearer [0-9a-f]{64}$/.test(raw), 401, 'Inicia sesión para continuar.');
  const hash = await sha(raw.slice(7));
  const u = await sql(
    env,
    'SELECT u.id,u.username,u.role,u.createdAt FROM sessions s JOIN users u ON u.id=s.userId WHERE s.hash=? AND s.expires>?',
    hash,
    Date.now(),
  ).first();
  requireThat(u, 401, 'Tu sesión ha caducado. Vuelve a iniciar sesión.');
  return u;
}
export function staff(user, adminOnly = false) {
  requireThat(
    user && (user.role === 'admin' || (!adminOnly && user.role === 'moderator')),
    403,
    'Tu cuenta no tiene permiso para esta operación.',
  );
}
