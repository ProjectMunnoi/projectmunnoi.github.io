import { field, integer, isId, now, rateLimit, readJson, requireThat, result, sql } from './common.js';

export async function startRun(req, env, user) {
  const data = await readJson(req);
  requireThat(isId(data.levelId), 400, 'Identificador de nivel no válido.');
  const version = integer(data.version, 1, 10000000, 'Versión');
  await rateLimit(env, 'run', user.id, 45, 3600);
  const id = crypto.randomUUID(),
    issued = Date.now(),
    expires = issued + 2 * 3600000;
  const r = await sql(
    env,
    "INSERT INTO runs(id,userId,uploadId,issued,expires) SELECT ?,?,v.id,?,? FROM uploads v JOIN levels l ON l.id=v.levelId WHERE v.levelId=? AND v.version=? AND l.status='public' AND v.state='live' AND v.rankable=1",
    id,
    user.id,
    issued,
    expires,
    data.levelId,
    version,
  ).run();
  requireThat(r.meta.changes, 422, 'Esta versión no admite partidas clasificadas.');
  return result(
    { id, issuedAt: new Date(issued).toISOString(), expiresAt: new Date(expires).toISOString() },
    201,
  );
}
export function evaluateScore(data, contract) {
  const labels = ['marvelous', 'perfect', 'great', 'good', 'okay', 'bad', 'misses'];
  const counts = labels.map((key) => integer(data[key], 0, contract.noteCount, key));
  requireThat(
    counts.reduce((a, b) => a + b, 0) === contract.noteCount,
    422,
    'Los juicios no coinciden con las notas de esta versión.',
  );
  const [marvelous, perfect, great, good, okay, bad, misses] = counts,
    hits = contract.noteCount - misses,
    successes = hits - bad;
  const maxCombo = integer(data.maxCombo, 0, successes, 'Combo máximo');
  requireThat(
    maxCombo >= Math.ceil(successes / (bad + misses + 1)),
    422,
    'El combo no es coherente con los juicios.',
  );
  const weighted =
    100 * (marvelous + perfect) +
    95 * great +
    60 * good +
    30 * okay +
    (contract.mode === '2D' ? 0 : 10) * bad;
  const accuracy = Number((weighted / contract.noteCount).toFixed(4));
  const score = Math.floor((weighted * 10000) / contract.noteCount);
  requireThat(
    Array.isArray(data.modifiers) &&
      data.modifiers.length <= 8 &&
      data.modifiers.every((s) => typeof s === 'string' && /^[a-z0-9_-]{1,32}$/i.test(s)),
    400,
    'Modificadores no válidos.',
  );
  const modifiers = [...new Set(data.modifiers)].sort();
  const gameVersion = field(data.gameVersion, 1, 50, 'Versión del juego'),
    replayId = data.replayId || null;
  requireThat(
    !replayId || (typeof replayId === 'string' && /^[\w.-]{1,96}$/.test(replayId)),
    400,
    'Repetición no válida.',
  );
  return {
    score,
    accuracy,
    maxCombo,
    hits,
    misses,
    judgments: JSON.stringify(Object.fromEntries(labels.map((label, i) => [label, counts[i]]))),
    modifiers: JSON.stringify(modifiers),
    gameVersion,
    replayId,
  };
}
export async function submitScore(req, env, user, id) {
  const row = await sql(
    env,
    "SELECT r.*,v.noteCount,v.durationMs,v.mode FROM runs r JOIN uploads v ON v.id=r.uploadId JOIN levels l ON l.id=v.levelId WHERE r.id=? AND r.userId=? AND v.state='live' AND l.status='public'",
    id,
    user.id,
  ).first();
  requireThat(row, 404, 'Partida no disponible.');
  const elapsed = Date.now() - row.issued;
  requireThat(!row.used && Date.now() < row.expires, 409, 'La partida caducó o ya se registró.');
  requireThat(elapsed + 1200 >= row.durationMs, 422, 'La partida terminó antes de la duración del chart.');
  const value = evaluateScore(await readJson(req), row),
    stamp = now();
  const add = await sql(
    env,
    'INSERT INTO scores(id,userId,uploadId,score,accuracy,maxCombo,hits,misses,judgments,modifiers,gameVersion,replayId,verification,createdAt) ' +
      "SELECT r.id,r.userId,r.uploadId,?,?,?,?,?,?,?,?,?,'summary-v1',? FROM runs r JOIN uploads v ON v.id=r.uploadId JOIN levels l ON l.id=v.levelId WHERE r.id=? AND r.userId=? AND r.used=0 AND r.expires>? AND v.state='live' AND l.status='public' ON CONFLICT(id) DO NOTHING",
    value.score,
    value.accuracy,
    value.maxCombo,
    value.hits,
    value.misses,
    value.judgments,
    value.modifiers,
    value.gameVersion,
    value.replayId,
    stamp,
    id,
    user.id,
    Date.now(),
  ).run();
  requireThat(add.meta.changes, 409, 'La partida ya no está disponible.');
  return result(
    {
      score: value.score,
      accuracy: value.accuracy,
      ranked: value.modifiers === '[]',
      verification: 'summary-v1',
    },
    201,
  );
}
export async function ranking(env, id, version) {
  const row = await sql(
    env,
    "SELECT v.id,v.rankable FROM uploads v JOIN levels l ON l.id=v.levelId WHERE l.id=? AND l.status='public' AND v.version=? AND v.state='live'",
    id,
    version,
  ).first();
  requireThat(row, 404, 'Versión no disponible.');
  const list = await sql(
    env,
    'SELECT s.userId,u.username,s.score,s.accuracy,s.maxCombo,s.hits,s.misses,s.modifiers,s.createdAt,s.gameVersion,s.replayId,s.verification FROM bests b JOIN scores s ON s.id=b.scoreId JOIN users u ON u.id=b.userId WHERE b.uploadId=? ORDER BY b.points DESC,b.combo DESC,b.createdAt,b.userId LIMIT 100',
    row.id,
  ).all();
  return result({
    rankable: !!row.rankable,
    items: list.results.map((s) => ({ ...s, modifiers: JSON.parse(s.modifiers) })),
  });
}
