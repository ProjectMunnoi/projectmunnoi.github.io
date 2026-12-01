// Exercises the public HTTP entry points, the real Worker, D1 and its object store.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createLevelZip, makeWave } from '../test/package-fixture.mjs';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const remote = process.argv.includes('--remote');
const base = remote
  ? JSON.parse(readFileSync('../community-endpoint.json')).apiBase
  : 'http://127.0.0.1:8787/api';
if (remote) assert.match(base, /^https:\/\/yarm-community\.[a-z0-9-]+\.workers\.dev\/api$/);
const hash = (x) => createHash('sha256').update(x).digest('hex');
const pass = randomBytes(24).toString('hex'),
  actors = [],
  levels = [],
  prefix = 'qa_' + randomBytes(5).toString('hex') + '_';
const statements = [];
function db(query) {
  const r = spawnSync(
    process.execPath,
    [
      'node_modules/wrangler/bin/wrangler.js',
      'd1',
      'execute',
      'DB',
      ...(remote ? ['--remote', '--config', 'wrangler.production.json'] : ['--local']),
      '--command',
      query,
      '--json',
    ],
    { encoding: 'utf8', env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' } },
  );
  if (r.status !== 0)
    throw new Error('No se pudo preparar o limpiar el espacio de prueba en D1: ' + r.stderr.slice(0, 400));
  return JSON.parse(r.stdout);
}
async function request(
  path,
  { token, body, method = body === undefined ? 'GET' : 'POST', type, expect = 200, raw = false } = {},
) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = type || 'application/json';
  const r = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : type ? body : JSON.stringify(body),
  });
  if (r.status !== expect)
    throw new Error(
      method +
        ' ' +
        path +
        ' esperaba ' +
        expect +
        ' y devolvió ' +
        r.status +
        ': ' +
        (await r.text()).slice(0, 320),
    );
  return raw ? r : await r.json();
}
async function identity(name, role) {
  const username = prefix + name;
  let user;
  if (remote) {
    // Cloudflare's live bot check is for humans. These two isolated QA sessions use D1 operator access.
    const id = randomUUID(),
      token = randomBytes(32).toString('hex');
    db(
      "INSERT INTO users(id,username,salt,passwordHash,role,createdAt) VALUES('" +
        id +
        "','" +
        username +
        "','" +
        randomBytes(16).toString('hex') +
        "','" +
        randomBytes(32).toString('hex') +
        "','" +
        role +
        "',strftime('%Y-%m-%dT%H:%M:%fZ')); INSERT INTO sessions VALUES('" +
        hash(token) +
        "','" +
        id +
        "'," +
        (Date.now() + 1800000) +
        ');',
    );
    user = { user: { id, username, role }, token };
  } else {
    user = await request('/auth/register', {
      body: { username, password: pass, turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX' },
      expect: 201,
    });
    actors.push(user);
    await request('/auth/logout', { token: user.token, method: 'POST' });
    await request('/me', { token: user.token, expect: 401 });
    user = await request('/auth/login', {
      body: { username, password: pass, turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX' },
    });
    if (role === 'admin') db("UPDATE users SET role='admin' WHERE id='" + user.user.id + "';");
  }
  actors.push(user);
  return user;
}
async function upload(owner, bytes, cover, levelId) {
  const reservation = await request('/uploads', {
    token: owner.token,
    expect: 201,
    body: {
      title: 'Verificación técnica YARM ' + prefix,
      description: 'Nivel temporal de verificación del servicio.',
      bpm: 120,
      difficulty: 'normal',
      size: bytes.length,
      sha256: hash(bytes),
      coverSize: cover.length,
      coverType: 'image/png',
      levelId,
    },
  });
  if (!levels.includes(reservation.levelId)) levels.push(reservation.levelId);
  const path = '/uploads/' + reservation.id;
  await request(path + '/package', {
    token: owner.token,
    body: bytes,
    type: 'application/zip',
    method: 'PUT',
  });
  if (cover.length)
    await request(path + '/cover', { token: owner.token, body: cover, type: 'image/png', method: 'PUT' });
  // Immutable KV keys can take time to appear in another location.
  for (let i = 0; ; i++) {
    try {
      return await request(path + '/publish', { token: owner.token, method: 'POST', expect: 201 });
    } catch (e) {
      if (i >= 4 || !String(e).includes('503')) throw e;
      await new Promise((r) => setTimeout(r, 16000));
    }
  }
}
try {
  assert.equal((await request('/health')).ready, true);
  const cfg = await request('/config');
  assert.equal(cfg.maxLevelBytes, 50000000);
  await request('/uploads', { method: 'POST', expect: 401 });
  await request('/auth/login', {
    body: { username: 'qa_probe', password: 'unused', turnstileToken: '' },
    expect: 400,
  });
  statements.push('Salud, configuración, acceso anónimo y control de Turnstile');
  const owner = await identity('autor', 'user'),
    moderator = await identity('moderacion', 'admin');
  assert.equal((await request('/me', { token: owner.token })).user.id, owner.user.id);
  const verifier = randomBytes(32).toString('hex');
  await request('/auth/exchange', { body: { verifier }, expect: 202 });
  await request('/auth/connect', { token: owner.token, body: { challenge: hash(verifier) } });
  const exchanged = await request('/auth/exchange', { body: { verifier } });
  assert.equal(exchanged.user.id, owner.user.id);
  await request('/auth/exchange', { body: { verifier }, expect: 202 });
  await request('/auth/logout', { token: exchanged.token, method: 'POST' });
  statements.push('Sesiones y vinculación Unity de un solo uso');
  const zip = createLevelZip();
  const cover = readFileSync('../assets/mark.png');
  await request('/uploads', {
    token: owner.token,
    body: {
      title: 'Cuota',
      description: '',
      bpm: 120,
      difficulty: 'easy',
      size: cfg.maxLevelBytes + 1,
      sha256: hash(zip),
    },
    expect: 400,
  });
  const first = await upload(owner, zip, cover);
  const root = '/levels/' + first.levelId,
    path = root + '/versions/' + first.version;
  const detail = await request(root);
  assert.equal(detail.versions[0].noteCount, 2);
  assert.equal(detail.versions[0].sha256, hash(zip));
  assert.equal(
    hash(Buffer.from(await (await request(path + '/download', { raw: true })).arrayBuffer())),
    hash(zip),
  );
  assert.equal(
    hash(Buffer.from(await (await request(path + '/cover', { raw: true })).arrayBuffer())),
    hash(cover),
  );
  const query = await request(
    '/levels?q=' + prefix + '&difficulty=normal&minBpm=119&maxBpm=121&sort=downloads',
  );
  assert.ok(query.items.some((l) => l.id === first.levelId && l.downloads === 1));
  await request(root, { method: 'DELETE', token: moderator.token, expect: 403 });
  assert.ok((await request('/profiles/' + owner.user.id)).levels.some((l) => l.id === first.levelId));
  statements.push('Publicación, portada, descarga pública SHA-256, cuota, perfil, filtros y propiedad');
  const run = await request('/runs', {
    token: owner.token,
    body: { levelId: first.levelId, version: first.version },
    expect: 201,
  });
  const score = {
    marvelous: 2,
    perfect: 0,
    great: 0,
    good: 0,
    okay: 0,
    bad: 0,
    misses: 0,
    maxCombo: 2,
    modifiers: [],
    gameVersion: 'QA-1',
    replayId: 'qa-replay',
  };
  await request('/runs/' + run.id + '/score', {
    token: owner.token,
    body: { ...score, marvelous: 1 },
    expect: 422,
  });
  const accepted = await request('/runs/' + run.id + '/score', {
    token: owner.token,
    body: score,
    expect: 201,
  });
  assert.equal(accepted.score, 1000000);
  await request('/runs/' + run.id + '/score', { token: owner.token, body: score, expect: 409 });
  assert.equal((await request(path + '/ranking')).items[0].userId, owner.user.id);
  const second = await upload(owner, zip, Buffer.alloc(0), first.levelId);
  assert.equal(second.version, first.version + 1);
  assert.deepEqual((await request(root + '/versions/' + second.version + '/ranking')).items, []);
  assert.equal((await request(root)).versions.length, 2);
  statements.push('Partida, puntuación recalculada, rechazo de doble envío y rankings por versión');
  if (process.argv.includes('--boundary')) {
    const target = 50000000,
      header = makeWave();
    const overhead = createLevelZip({ store: true, wave: header }).length - header.length;
    const wave = Buffer.alloc(target - overhead);
    header.copy(wave, 0, 0, 44);
    wave.writeUInt32LE(wave.length - 8, 4);
    wave.writeUInt32LE(wave.length - 44, 40);
    const big = createLevelZip({ store: true, wave });
    assert.equal(big.length, target);
    const third = await upload(owner, big, Buffer.alloc(0), first.levelId);
    const download = await request(root + '/versions/' + third.version + '/download', { raw: true });
    assert.equal(hash(Buffer.from(await download.arrayBuffer())), hash(big));
    statements.push('Publicación y descarga con SHA-256 de exactamente 50 000 000 bytes');
  }
  await request(root + '/reports', {
    token: owner.token,
    body: { reason: 'Prueba de moderación autorizada.' },
    expect: 201,
  });
  await request('/admin/metrics', { token: owner.token, expect: 403 });
  const report = (await request('/admin/reports', { token: moderator.token })).items.find(
    (x) => x.levelId === first.levelId,
  );
  assert.ok(report);
  await request('/admin/reports/' + report.id, {
    method: 'PATCH',
    token: moderator.token,
    body: { action: 'hide' },
  });
  await request(path + '/download', { expect: 404 });
  await request('/admin/reports/' + report.id, {
    method: 'PATCH',
    token: moderator.token,
    body: { action: 'restore' },
  });
  await request(root);
  const meters = await request('/admin/metrics', { token: moderator.token });
  assert.ok(meters.storageReads > 0 && meters.storageWrites > 0 && meters.files >= 3);
  statements.push('Denuncias, moderación, restauración y métricas');
  await request(root, { method: 'DELETE', token: owner.token });
  await request(root, { expect: 404 });
  statements.push('Retirada del catálogo y bloqueo de descargas');
} finally {
  const owner = actors[0];
  if (owner)
    for (const id of levels) {
      // All transfers from this test have finished. Make its own abandoned reservations collectible immediately.
      db(
        "UPDATE uploads SET state='garbage',expires=0 WHERE levelId='" +
          id +
          "' AND owner='" +
          owner.user.id +
          "' AND state IN ('pending','checking','garbage');",
      );
      try {
        await request('/levels/' + id, {
          token: actors.find((a) => a.user.username.endsWith('_autor') && a !== owner)?.token || owner.token,
          method: 'DELETE',
        });
      } catch {
        /* verify cleanup below */
      }
    }
  // Only unique, generated IDs belonging to this invocation are cleaned.
  if (actors.length) {
    const ids = [...new Set(actors.map((a) => a.user.id))].map((id) => "'" + id + "'").join(',');
    for (let i = 0; i < 12; i++) {
      const remains = db('SELECT COUNT(*) AS n FROM uploads WHERE owner IN (' + ids + ');')[0].results[0].n;
      if (!remains) break;
      if (i === 11) throw new Error('La purga de archivos queda en la cola horaria para ' + prefix);
      for (const id of levels)
        await request('/levels/' + id, {
          token: actors.filter((a) => a.user.username.endsWith('_autor')).at(-1).token,
          method: 'DELETE',
        });
      await new Promise((r) => setTimeout(r, 2500));
    }
    db(
      'DELETE FROM reports WHERE reporter IN (' +
        ids +
        '); DELETE FROM grants WHERE userId IN (' +
        ids +
        '); DELETE FROM sessions WHERE userId IN (' +
        ids +
        '); DELETE FROM levels WHERE authorId IN (' +
        ids +
        '); DELETE FROM users WHERE id IN (' +
        ids +
        ');',
    );
  }
  for (const label of statements) console.log('OK ' + label);
}
console.log('Verificación completa sobre ' + base);
