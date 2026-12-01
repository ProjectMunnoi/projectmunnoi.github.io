import {
  account,
  bodyBytes,
  field,
  HttpError,
  integer,
  isHash,
  isId,
  now,
  preferences,
  publicUserColumns,
  rateLimit,
  readJson,
  requireThat,
  result,
  setting,
  sql,
} from './common.js';
import { boundedBucket, objectKey, putObject, validCover } from './storage.js';
import { inspectPackage } from './package.js';

const levelFields =
  'l.id,l.authorId,u.username AS authorName,l.title,l.description,l.bpm,l.difficulty,l.version,l.downloads,l.createdAt,l.updatedAt,l.status,v.coverSize';
const levelFrom =
  " FROM levels l JOIN users u ON u.id=l.authorId JOIN uploads v ON v.levelId=l.id AND v.version=l.version AND v.state='live' ";
export const versionBase = (base, id, v) => base + '/levels/' + id + '/versions/' + v;
function levelDto(row, base) {
  const { coverSize, ...level } = row;
  return { ...level, coverUrl: coverSize > 0 ? versionBase(base, row.id, row.version) + '/cover' : null };
}
export async function listLevels(env, url, base) {
  const p = url.searchParams,
    args = [],
    filters = ["l.status='public'"];
  if (p.get('q')) {
    const like = '%' + field(p.get('q'), 1, 80, 'Búsqueda').replace(/[\\%_]/g, '\\$&') + '%';
    filters.push("(l.title LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')");
    args.push(like, like);
  }
  if (p.get('difficulty')) {
    requireThat(preferences.includes(p.get('difficulty')), 400, 'Dificultad desconocida.');
    filters.push('l.difficulty=?');
    args.push(p.get('difficulty'));
  }
  for (const [key, operator] of [
    ['minBpm', '>='],
    ['maxBpm', '<='],
  ])
    if (p.get(key)) {
      const n = Number(p.get(key));
      requireThat(Number.isFinite(n) && n >= 0 && n <= 1500, 400, 'BPM fuera de rango.');
      filters.push('l.bpm' + operator + '?');
      args.push(n);
    }
  if (p.get('author')) {
    filters.push('l.authorId=?');
    args.push(p.get('author'));
  }
  const sort = {
    recent: 'l.updatedAt DESC',
    downloads: 'l.downloads DESC',
    title: 'l.title COLLATE NOCASE',
    bpm: 'l.bpm',
  };
  const key = p.get('sort') || 'recent';
  requireThat(Object.hasOwn(sort, key), 400, 'Orden desconocido.');
  const offset = integer(Number(p.get('offset') || 0), 0, 100000, 'Página');
  const rows = await sql(
    env,
    'SELECT ' +
      levelFields +
      levelFrom +
      ' WHERE ' +
      filters.join(' AND ') +
      ' ORDER BY ' +
      sort[key] +
      ',l.id LIMIT 25 OFFSET ?',
    ...args,
    offset,
  ).all();
  return result({
    items: rows.results.slice(0, 24).map((x) => levelDto(x, base)),
    hasMore: rows.results.length > 24,
  });
}
export async function details(env, id, base) {
  const row = await sql(
    env,
    'SELECT ' + levelFields + levelFrom + " WHERE l.id=? AND l.status='public'",
    id,
  ).first();
  requireThat(row, 404, 'Nivel no disponible.');
  const rows = await sql(
    env,
    "SELECT version,sha256,size,noteCount,durationMs,mode,rankable,createdAt,coverSize FROM uploads WHERE levelId=? AND state='live' ORDER BY version DESC",
    id,
  ).all();
  const versions = rows.results.map(({ coverSize, ...v }) => ({
    ...v,
    rankable: !!v.rankable,
    downloadUrl: versionBase(base, id, v.version) + '/download',
    coverUrl: coverSize ? versionBase(base, id, v.version) + '/cover' : null,
  }));
  return result({ level: levelDto(row, base), versions });
}
export async function profile(env, req, id, base) {
  const u = await sql(env, 'SELECT ' + publicUserColumns + ' FROM users WHERE id=?', id).first();
  requireThat(u, 404, 'Perfil no disponible.');
  const viewer = await account(req, env, false);
  const status = viewer?.id === id ? "l.status IN ('public','hidden')" : "l.status='public'";
  const rows = await sql(
    env,
    'SELECT ' +
      levelFields +
      levelFrom +
      ' WHERE l.authorId=? AND ' +
      status +
      ' ORDER BY l.updatedAt DESC LIMIT 100',
    id,
  ).all();
  return result({ user: u, levels: rows.results.map((x) => levelDto(x, base)) });
}
export async function reserve(req, env, user) {
  const data = await readJson(req);
  const title = field(data.title, 1, 100, 'Título'),
    description = field(data.description ?? '', 0, 2000, 'Descripción');
  requireThat(
    typeof data.bpm === 'number' &&
      data.bpm >= 1 &&
      data.bpm <= 1500 &&
      preferences.includes(data.difficulty),
    400,
    'BPM o dificultad no válidos.',
  );
  const size = integer(data.size, 1, setting(env, 'MAX_LEVEL_BYTES'), 'Tamaño del nivel');
  const coverSize = integer(data.coverSize ?? 0, 0, setting(env, 'MAX_COVER_BYTES'), 'Tamaño de la portada');
  const coverType = coverSize ? data.coverType : '';
  requireThat(
    !coverSize || ['image/jpeg', 'image/png'].includes(coverType),
    415,
    'La portada debe ser JPEG o PNG.',
  );
  requireThat(isHash(data.sha256), 400, 'Se requiere SHA-256 hexadecimal.');
  const existing = !!data.levelId;
  if (existing) {
    requireThat(isId(data.levelId), 400, 'Identificador de nivel no válido.');
    const target = await sql(env, 'SELECT authorId,status FROM levels WHERE id=?', data.levelId).first();
    requireThat(target && target.status !== 'deleted', 404, 'Nivel no disponible.');
    requireThat(
      target.authorId === user.id && target.status === 'public',
      403,
      'Sólo puedes actualizar tus niveles publicados y visibles.',
    );
  }
  await rateLimit(env, 'reserve', user.id, 18, 86400);
  const levelId = data.levelId || crypto.randomUUID(),
    id = crypto.randomUUID(),
    stamp = now(),
    batch = [];
  if (!existing)
    batch.push(
      sql(
        env,
        'INSERT INTO levels(id,authorId,createdAt,updatedAt) VALUES(?,?,?,?)',
        levelId,
        user.id,
        stamp,
        stamp,
      ),
    );
  const query =
    'INSERT INTO uploads(id,levelId,owner,version,title,description,bpm,difficulty,size,sha256,coverSize,coverType,createdAt,expires) ' +
    'SELECT ?,l.id,l.authorId,MAX(l.version,COALESCE((SELECT MAX(version) FROM uploads WHERE levelId=l.id),0))+1,?,?,?,?,?,?,?,?,?,? ' +
    "FROM levels l JOIN users u ON u.id=l.authorId JOIN storage s ON s.id=1 WHERE l.id=? AND l.authorId=? AND l.status IN ('draft','public') AND u.allocated+?<=? AND s.allocated+?<=? " +
    "AND NOT EXISTS(SELECT 1 FROM uploads WHERE levelId=l.id AND state IN ('pending','checking'))";
  batch.push(
    sql(
      env,
      query,
      id,
      title,
      description,
      data.bpm,
      data.difficulty,
      size,
      data.sha256,
      coverSize,
      coverType,
      stamp,
      Date.now() + 3600000,
      levelId,
      user.id,
      size + coverSize,
      setting(env, 'USER_BYTES'),
      size + coverSize,
      setting(env, 'STORAGE_BYTES'),
    ),
  );
  if (!existing)
    batch.push(
      sql(
        env,
        "DELETE FROM levels WHERE id=? AND status='draft' AND NOT EXISTS(SELECT 1 FROM uploads WHERE levelId=?)",
        levelId,
        levelId,
      ),
    );
  const responses = await env.DB.batch(batch);
  requireThat(
    responses[existing ? 0 : 1].meta.changes,
    409,
    'No hay cuota disponible o el nivel ya tiene una subida pendiente.',
  );
  const row = await sql(env, 'SELECT version FROM uploads WHERE id=?', id).first();
  return result({ id, levelId, version: row.version }, 201);
}
async function owned(env, id, user) {
  const r = await sql(env, 'SELECT * FROM uploads WHERE id=? AND owner=?', id, user.id).first();
  requireThat(r, 404, 'Subida no disponible.');
  return r;
}
export async function uploadFile(req, env, user, id, cover) {
  const row = await owned(env, id, user),
    flag = cover ? 'coverReady' : 'packageReady',
    size = cover ? row.coverSize : row.size;
  requireThat(
    size && row.state === 'pending' && row.expires > Date.now(),
    409,
    'La reserva no admite este archivo.',
  );
  const length = req.headers.get('Content-Length');
  requireThat(
    length !== null && Number(length) === size,
    400,
    'El tamaño enviado no coincide con la reserva.',
  );
  requireThat(
    req.headers.get('Content-Type')?.split(';')[0] === (cover ? row.coverType : 'application/zip'),
    415,
    'Tipo de archivo incorrecto.',
  );
  if (row[flag] === 1) return result({ ok: true });
  const claim = await sql(
    env,
    'UPDATE uploads SET ' + flag + "=-1 WHERE id=? AND state='pending' AND " + flag + '=0 AND expires>?',
    id,
    Date.now(),
  ).run();
  requireThat(claim.meta.changes, 409, 'Ya hay una escritura en curso.');
  try {
    let stream = req.body;
    if (cover) {
      const bytes = await bodyBytes(stream, size);
      requireThat(bytes.length === size, 422, 'Portada incompleta.');
      validCover(bytes, row.coverType);
      stream = new Response(bytes).body;
    }
    await putObject(env, objectKey(id, cover), stream, size, cover ? null : row.sha256);
    const done = await sql(
      env,
      'UPDATE uploads SET ' + flag + "=1 WHERE id=? AND state='pending' AND " + flag + '=-1',
      id,
    ).run();
    requireThat(done.meta.changes, 409, 'La reserva ha caducado.');
    return result({ ok: true });
  } catch (e) {
    await sql(
      env,
      'UPDATE uploads SET ' + flag + "=0 WHERE id=? AND state='pending' AND " + flag + '=-1',
      id,
    ).run();
    throw e;
  }
}
export async function publish(env, user, id) {
  const row = await owned(env, id, user);
  if (row.state === 'live') return result({ levelId: row.levelId, version: row.version });
  const claimed = await sql(
    env,
    "UPDATE uploads SET state='checking',expires=? WHERE id=? AND state='pending' AND packageReady=1 AND (coverSize=0 OR coverReady=1) AND expires>?",
    Date.now() + 3600000,
    id,
    Date.now(),
  ).run();
  requireThat(claimed.meta.changes, 409, 'Faltan archivos, la reserva caducó o ya se está comprobando.');
  try {
    const check = await inspectPackage(boundedBucket(env, row.size, row.sha256), objectKey(id), row.size);
    const stamp = now();
    const [version, level] = await env.DB.batch([
      sql(
        env,
        "UPDATE uploads SET state='live',noteCount=?,durationMs=?,mode=?,rankable=?,createdAt=? WHERE id=? AND state='checking' AND EXISTS(SELECT 1 FROM levels WHERE id=? AND status IN ('public','draft'))",
        check.noteCount,
        check.durationMs,
        check.mode,
        check.rankable ? 1 : 0,
        stamp,
        id,
        row.levelId,
      ),
      sql(
        env,
        "UPDATE levels SET status='public',title=?,description=?,bpm=?,difficulty=?,version=?,updatedAt=? WHERE id=? AND status IN ('public','draft') AND version<? AND EXISTS(SELECT 1 FROM uploads WHERE id=? AND state='live')",
        row.title,
        row.description,
        row.bpm,
        row.difficulty,
        row.version,
        stamp,
        row.levelId,
        row.version,
        id,
      ),
    ]);
    requireThat(version.meta.changes && level.meta.changes, 409, 'La versión ya no se puede publicar.');
    return result({ levelId: row.levelId, version: row.version }, 201);
  } catch (e) {
    const invalid = e.status === 422;
    await sql(
      env,
      "UPDATE uploads SET state=?,expires=? WHERE id=? AND state='checking'",
      invalid ? 'garbage' : 'pending',
      Date.now() + (invalid ? 0 : 3600000),
      id,
    ).run();
    if (invalid) throw new HttpError(422, e.message);
    throw e;
  }
}
export async function eraseLevel(env, user, id) {
  const row = await sql(env, 'SELECT authorId FROM levels WHERE id=?', id).first();
  requireThat(row, 404, 'Nivel no disponible.');
  requireThat(row.authorId === user.id, 403, 'Sólo el autor puede eliminar el nivel.');
  await env.DB.batch([
    sql(env, "UPDATE levels SET status='deleted' WHERE id=?", id),
    sql(
      env,
      "UPDATE uploads SET state='garbage',expires=CASE WHEN state IN ('pending','checking') THEN MAX(expires,?) ELSE ? END WHERE levelId=?",
      Date.now() + 3600000,
      Date.now(),
      id,
    ),
  ]);
  return result({ ok: true });
}
export async function fileResponse(env, req, id, version, cover) {
  const row = await sql(
    env,
    "SELECT v.id,v.size,v.coverSize,v.coverType,v.sha256 FROM uploads v JOIN levels l ON l.id=v.levelId WHERE l.id=? AND l.status='public' AND v.version=? AND v.state='live'",
    id,
    version,
  ).first();
  requireThat(row && (!cover || row.coverSize > 0), 404, 'Archivo no disponible.');
  const size = cover ? row.coverSize : row.size,
    etag = cover ? row.id : row.sha256;
  const headers = {
    'Content-Type': cover ? row.coverType : 'application/zip',
    'Content-Length': String(size),
    ETag: '"' + etag + '"',
    'Cache-Control': 'no-store',
  };
  if (!cover) {
    headers['Content-Disposition'] = 'attachment; filename="YARM-' + id + '-v' + version + '.zip"';
    headers['X-Content-SHA256'] = row.sha256;
  }
  if (req.method === 'HEAD') return new Response(null, { headers });
  const object = await boundedBucket(env, size, etag).get(objectKey(row.id, cover));
  requireThat(object?.body, 503, 'El archivo no está disponible temporalmente.');
  if (!cover)
    await sql(env, "UPDATE levels SET downloads=downloads+1 WHERE id=? AND status='public'", id).run();
  return new Response(object.body, { headers });
}
