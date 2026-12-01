import {
  sql,
  requireThat,
  field,
  randomHex,
  sha,
  hex,
  now,
  isHash,
  readJson,
  result,
  rateLimit,
  ipFor,
  account,
  publicUserColumns,
} from './common.js';

const encoder = new TextEncoder();
async function passwordKey(env, password, salt) {
  requireThat(env.AUTH_PEPPER?.length >= 32, 503, 'El servicio de cuentas no está configurado.');
  const pepper = await crypto.subtle.importKey(
    'raw',
    encoder.encode(env.AUTH_PEPPER),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const prehash = await crypto.subtle.sign('HMAC', pepper, encoder.encode(password));
  const key = await crypto.subtle.importKey('raw', prehash, 'PBKDF2', false, ['deriveBits']);
  return hex(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(salt), iterations: 100000 },
      key,
      256,
    ),
  );
}
async function challenge(req, env, token, action) {
  requireThat(env.TURNSTILE_SECRET, 503, 'Turnstile no está configurado.');
  requireThat(
    typeof token === 'string' && token.length > 0 && token.length <= 2048,
    400,
    'Completa la verificación de Turnstile.',
  );
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({
      secret: env.TURNSTILE_SECRET,
      response: token,
      remoteip: ipFor(req) === 'local' ? '127.0.0.1' : ipFor(req),
    }),
  });
  requireThat(response.ok, 503, 'Turnstile no está disponible.');
  const data = await response.json();
  const host = new URL(env.PORTAL_ORIGIN).hostname;
  const test =
    ['127.0.0.1', 'localhost'].includes(host) &&
    ['127.0.0.1', 'localhost'].includes(new URL(req.url).hostname);
  requireThat(
    data.success === true && (test || (data.hostname === host && data.action === action)),
    403,
    'La verificación de Turnstile caducó o no es válida.',
  );
}
async function session(env, userId, grant) {
  const token = randomHex(32),
    hash = await sha(token),
    expires = Date.now() + 7 * 86400000;
  if (grant) {
    const [insert] = await env.DB.batch([
      sql(
        env,
        'INSERT INTO sessions(hash,userId,expires) SELECT ?,userId,? FROM grants WHERE challenge=? AND userId=? AND expires>?',
        hash,
        expires,
        grant,
        userId,
        Date.now(),
      ),
      sql(env, 'DELETE FROM grants WHERE challenge=? AND userId=?', grant, userId),
    ]);
    requireThat(insert.meta.changes, 409, 'Este enlace de juego ya se usó.');
  } else {
    await sql(env, 'INSERT INTO sessions VALUES(?,?,?)', hash, userId, expires).run();
  }
  const user = await sql(env, 'SELECT ' + publicUserColumns + ' FROM users WHERE id=?', userId).first();
  return { token, user };
}
export async function authRoute(action, req, env) {
  if (action === 'logout') {
    await account(req, env);
    await sql(
      env,
      'DELETE FROM sessions WHERE hash=?',
      await sha(req.headers.get('Authorization').slice(7)),
    ).run();
    return result({ ok: true });
  }
  if (action === 'connect') {
    const user = await account(req, env),
      data = await readJson(req);
    requireThat(isHash(data.challenge), 400, 'Solicitud de enlace no válida.');
    await rateLimit(env, 'pair', user.id, 20, 600);
    const grant = await sql(
      env,
      'INSERT INTO grants VALUES(?,?,?) ON CONFLICT DO NOTHING',
      data.challenge,
      user.id,
      Date.now() + 180000,
    ).run();
    requireThat(grant.meta.changes, 409, 'Ya se ha autorizado esta solicitud.');
    return result({ ok: true });
  }
  if (action === 'exchange') {
    await rateLimit(env, 'exchange', ipFor(req), 150, 300);
    const data = await readJson(req);
    requireThat(isHash(data.verifier), 400, 'Código de enlace no válido.');
    const challengeHash = await sha(data.verifier);
    const grant = await sql(
      env,
      'SELECT userId FROM grants WHERE challenge=? AND expires>?',
      challengeHash,
      Date.now(),
    ).first();
    return grant ? result(await session(env, grant.userId, challengeHash)) : result({ pending: true }, 202);
  }
  requireThat(action === 'login' || action === 'register', 404, 'Ruta inexistente.');
  await rateLimit(env, action, ipFor(req), action === 'register' ? 5 : 20, 600);
  const data = await readJson(req),
    username = field(data.username, 3, 28, 'Nombre de jugador');
  requireThat(
    /^[a-zA-Z0-9_-]+$/.test(username),
    400,
    'Utiliza letras, números, guion o guion bajo para el nombre.',
  );
  requireThat(
    typeof data.password === 'string' &&
      data.password.length >= (action === 'register' ? 12 : 1) &&
      data.password.length <= 128,
    400,
    'La contraseña debe tener entre 12 y 128 caracteres.',
  );
  await challenge(req, env, data.turnstileToken, action);
  if (action === 'register') {
    const id = crypto.randomUUID(),
      salt = randomHex(16),
      hash = await passwordKey(env, data.password, salt);
    const r = await sql(
      env,
      'INSERT INTO users(id,username,salt,passwordHash,createdAt) VALUES(?,?,?,?,?) ON CONFLICT(username) DO NOTHING',
      id,
      username,
      salt,
      hash,
      now(),
    ).run();
    requireThat(r.meta.changes, 409, 'Ese nombre de jugador ya está en uso.');
    return result(await session(env, id), 201);
  }
  const user = await sql(env, 'SELECT id,salt,passwordHash FROM users WHERE username=?', username).first();
  const calculated = await passwordKey(env, data.password, user?.salt || '00000000000000000000000000000000');
  const expected = encoder.encode(user?.passwordHash || '0'.repeat(64));
  requireThat(
    crypto.subtle.timingSafeEqual(encoder.encode(calculated), expected) && user,
    401,
    'Usuario o contraseña incorrectos.',
  );
  return result(await session(env, user.id));
}
