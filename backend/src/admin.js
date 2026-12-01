import { field, now, rateLimit, readJson, requireThat, result, setting, sql, staff } from './common.js';
import { eraseObjects, storageName } from './storage.js';

export async function report(req, env, user, id) {
  const reason = field((await readJson(req)).reason, 5, 500, 'Motivo');
  await rateLimit(env, 'report', user.id, 8, 86400);
  const r = await sql(
    env,
    "INSERT INTO reports(id,levelId,reporter,reason,createdAt) SELECT ?,id,?,?,? FROM levels WHERE id=? AND status='public' ON CONFLICT DO NOTHING",
    crypto.randomUUID(),
    user.id,
    reason,
    now(),
    id,
  ).run();
  requireThat(r.meta.changes, 409, 'El nivel no está disponible o ya enviaste una denuncia.');
  return result({ ok: true }, 201);
}
export async function reports(env, user) {
  staff(user);
  const rows = await sql(
    env,
    "SELECT r.id,r.levelId,l.title,r.reason,r.status,r.createdAt,l.status AS levelStatus FROM reports r JOIN levels l ON l.id=r.levelId ORDER BY (r.status='open') DESC,r.createdAt DESC LIMIT 100",
  ).all();
  return result({ items: rows.results });
}
export async function moderate(req, env, user, id) {
  staff(user);
  const { action } = await readJson(req);
  requireThat(['dismiss', 'hide', 'restore'].includes(action), 400, 'Acción no válida.');
  const row = await sql(env, 'SELECT levelId FROM reports WHERE id=?', id).first();
  requireThat(row, 404, 'Denuncia no disponible.');
  const statements = [];
  if (action === 'hide' || action === 'restore')
    statements.push(
      sql(
        env,
        "UPDATE levels SET status=? WHERE id=? AND status IN ('hidden','public')",
        action === 'hide' ? 'hidden' : 'public',
        row.levelId,
      ),
    );
  statements.push(
    sql(env, 'UPDATE reports SET status=?,reviewedBy=?,reviewedAt=? WHERE id=?', action, user.id, now(), id),
  );
  await env.DB.batch(statements);
  return result({ ok: true });
}
export async function metrics(env, user) {
  staff(user, true);
  const month = now().slice(0, 7),
    start = month + '-01',
    end = month + '-32';
  const [files, ops, api] = await env.DB.batch([
    sql(
      env,
      'SELECT COALESCE(SUM(size+coverSize),0) AS allocated,COALESCE(SUM((packageReady=1)*size+(coverReady=1)*coverSize),0) AS stored,COALESCE(SUM((packageReady=1)+(coverReady=1)),0) AS files FROM uploads',
    ),
    sql(
      env,
      'SELECT COALESCE(SUM(reads),0) AS reads,COALESCE(SUM(writes),0) AS writes,COALESCE(SUM(deletes),0) AS deletes FROM operations WHERE period>=? AND period<?',
      start,
      end,
    ),
    sql(
      env,
      'SELECT COALESCE(SUM(requests),0) AS requests FROM days WHERE period>=? AND period<?',
      start,
      end,
    ),
  ]);
  const f = files.results[0],
    o = ops.results[0];
  const r2 = !!env.FILES;
  const estimate = r2
    ? 0.015 * Math.max(0, Math.ceil(f.allocated / 1e9) - 10) +
      4.5 * Math.max(0, Math.ceil(o.writes / 1e6) - 1) +
      0.36 * Math.max(0, Math.ceil(o.reads / 1e6) - 10)
    : 0;
  return result({
    period: month,
    storageProvider: storageName(env),
    storageBytes: f.stored,
    reservedBytes: f.allocated - f.stored,
    storageLimit: setting(env, 'STORAGE_BYTES'),
    files: f.files,
    apiRequests: api.results[0].requests,
    storageReads: o.reads,
    storageWrites: o.writes,
    storageDeletes: o.deletes,
    r2Reads: r2 ? o.reads : 0,
    r2Writes: r2 ? o.writes : 0,
    estimatedR2Usd: estimate,
    estimatedUsd: estimate,
  });
}
export async function cleanup(env) {
  const t = Date.now();
  await env.DB.batch([
    ...['sessions', 'grants', 'rate', 'runs'].map((table) =>
      sql(
        env,
        'DELETE FROM ' +
          table +
          ' WHERE rowid IN (SELECT rowid FROM ' +
          table +
          ' WHERE expires<? LIMIT 500)',
        t,
      ),
    ),
    sql(
      env,
      "UPDATE uploads SET state='garbage' WHERE id IN (SELECT id FROM uploads WHERE state IN ('pending','checking') AND expires<? LIMIT 30)",
      t,
    ),
    sql(env, 'DELETE FROM days WHERE period<?', new Date(t - 100 * 86400000).toISOString().slice(0, 10)),
    sql(
      env,
      'DELETE FROM operations WHERE period<?',
      new Date(t - 100 * 86400000).toISOString().slice(0, 10),
    ),
  ]);
  const dead = await sql(
    env,
    "SELECT id,levelId,size,coverSize FROM uploads WHERE state='garbage' AND expires<=? ORDER BY expires LIMIT 2",
    t,
  ).all();
  for (const row of dead.results) {
    await eraseObjects(env, row);
    await env.DB.batch([
      sql(env, "DELETE FROM uploads WHERE id=? AND state='garbage'", row.id),
      sql(
        env,
        "DELETE FROM levels WHERE id=? AND status='draft' AND NOT EXISTS(SELECT 1 FROM uploads WHERE levelId=?)",
        row.levelId,
        row.levelId,
      ),
    ]);
  }
}
