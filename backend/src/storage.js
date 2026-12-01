import { requireThat, setting, sql, now, hex, HttpError } from './common.js';
import { crc32 } from 'node:zlib';

const chunkBytes = 4 * 1024 * 1024;
const blocks = (size) => Math.ceil(size / chunkBytes);
const chunkKey = (key, i) => key + '/' + i;
export const storageName = (env) => (env.FILES ? 'R2 Standard' : 'Workers KV Free');

async function budget(env, reads, writes, deletes = 0) {
  const caps = [
    setting(env, 'DAILY_STORAGE_READS'),
    setting(env, 'DAILY_STORAGE_WRITES'),
    setting(env, 'DAILY_STORAGE_DELETES'),
  ];
  requireThat(
    reads <= caps[0] && writes <= caps[1] && deletes <= caps[2],
    429,
    'Se alcanzó el límite de almacenamiento de hoy.',
  );
  const r = await sql(
    env,
    'INSERT INTO operations(period,reads,writes,deletes) VALUES(?,?,?,?) ON CONFLICT(period) DO UPDATE SET reads=reads+excluded.reads,writes=writes+excluded.writes,deletes=deletes+excluded.deletes WHERE reads+excluded.reads<=? AND writes+excluded.writes<=? AND deletes+excluded.deletes<=?',
    now().slice(0, 10),
    reads,
    writes,
    deletes,
    ...caps,
  ).run();
  requireThat(r.meta.changes, 429, 'Se alcanzó el límite diario de operaciones de almacenamiento.');
}

export function objectKey(id, cover = false) {
  return 'levels/' + id + '/' + (cover ? 'cover' : 'level.zip');
}

export async function putObject(env, key, body, size, sha256) {
  requireThat(body, 400, 'Falta el archivo.');
  await budget(env, 0, env.FILES ? 1 : blocks(size));
  if (env.FILES) {
    try {
      await env.FILES.put(key, body, sha256 ? { sha256 } : undefined);
    } catch (e) {
      if (/checksum|digest/i.test(e.message)) throw new HttpError(422, 'El SHA-256 del archivo no coincide.');
      throw e;
    }
    return;
  }
  // The immutable object ID and its length live in D1. Only committed versions can be served.
  const reader = body.getReader(),
    digest = sha256 ? new crypto.DigestStream('SHA-256') : null;
  const writer = digest?.getWriter();
  let index = 0,
    within = 0,
    total = 0,
    buffer = new Uint8Array(Math.min(size, chunkBytes));
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      requireThat(total <= size, 413, 'El archivo excede la reserva.');
      if (writer) await writer.write(value);
      for (let pos = 0; pos < value.byteLength; ) {
        const count = Math.min(buffer.length - within, value.byteLength - pos);
        buffer.set(value.subarray(pos, pos + count), within);
        pos += count;
        within += count;
        if (within === buffer.length) {
          await env.BLOBS.put(chunkKey(key, index++), buffer);
          within = 0;
          buffer = new Uint8Array(Math.min(Math.max(0, size - index * chunkBytes), chunkBytes));
        }
      }
    }
    requireThat(total === size, 422, 'La longitud del archivo no coincide.');
    if (writer) {
      await writer.close();
      requireThat(hex(await digest.digest) === sha256, 422, 'El SHA-256 del archivo no coincide.');
    }
  } finally {
    reader.releaseLock();
    writer?.releaseLock();
  }
}

export function boundedBucket(env, size, etag) {
  return {
    async get(key, options = {}) {
      const offset = options.range?.offset ?? 0,
        length = options.range?.length ?? size - offset;
      requireThat(
        Number.isSafeInteger(offset) &&
          Number.isSafeInteger(length) &&
          offset >= 0 &&
          length > 0 &&
          offset + length <= size,
        416,
        'Rango no válido.',
      );
      const first = Math.floor(offset / chunkBytes),
        last = Math.floor((offset + length - 1) / chunkBytes);
      await budget(env, env.FILES ? 1 : last - first + 1, 0);
      if (env.FILES) return env.FILES.get(key, options);
      if (options.onlyIf?.etagMatches && options.onlyIf.etagMatches !== etag) return null;
      let index = first;
      const part = async (i) => {
        const raw = await env.BLOBS.get(chunkKey(key, i), 'arrayBuffer');
        requireThat(
          raw && raw.byteLength === Math.min(chunkBytes, size - i * chunkBytes),
          503,
          'El archivo se está propagando. Reintenta en un minuto.',
        );
        return new Uint8Array(raw).subarray(
          i === first ? offset % chunkBytes : 0,
          i === last ? ((offset + length - 1) % chunkBytes) + 1 : raw.byteLength,
        );
      };
      // Fetch the first chunk before sending a successful response. Other chunks are pulled on demand.
      let initial = await part(index++);
      const body = new ReadableStream({
        async pull(controller) {
          if (initial) {
            controller.enqueue(initial);
            initial = null;
          } else controller.enqueue(await part(index++));
          if (index > last) controller.close();
        },
      });
      return {
        body,
        etag,
        httpEtag: '"' + etag + '"',
        size,
        arrayBuffer: () => new Response(body).arrayBuffer(),
      };
    },
  };
}
export async function eraseObjects(env, row) {
  const files = [[objectKey(row.id), row.size]];
  if (row.coverSize) files.push([objectKey(row.id, true), row.coverSize]);
  const keys = env.FILES
    ? files.map(([key]) => key)
    : files.flatMap(([key, len]) => Array.from({ length: blocks(len) }, (_, i) => chunkKey(key, i)));
  await budget(env, 0, 0, keys.length);
  if (env.FILES) await env.FILES.delete(keys);
  else {
    // Bound in-flight work and include any pieces left by a failed upload.
    for (let i = 0; i < keys.length; i += 4)
      await Promise.all(keys.slice(i, i + 4).map((k) => env.BLOBS.delete(k)));
  }
}
export function validCover(bytes, type) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0,
    height = 0;
  if (
    type === 'image/png' &&
    bytes.length >= 33 &&
    [137, 80, 78, 71, 13, 10, 26, 10].every((x, i) => bytes[i] === x) &&
    view.getUint32(8) === 13 &&
    view.getUint32(12) === 0x49484452
  ) {
    width = view.getUint32(16);
    height = view.getUint32(20);
    let pixels = false,
      complete = false,
      chunks = 0;
    for (let p = 8; p + 12 <= bytes.length; ) {
      const n = view.getUint32(p),
        tag = view.getUint32(p + 4);
      requireThat(
        ++chunks <= 4096 &&
          n <= bytes.length - p - 12 &&
          crc32(bytes.subarray(p + 4, p + 8 + n)) === view.getUint32(p + 8 + n),
        422,
        'La portada PNG está incompleta o dañada.',
      );
      requireThat(
        (p === 8 || tag !== 0x49484452) && tag !== 0x6163544c,
        422,
        'La portada debe ser una imagen estática.',
      );
      if (tag === 0x49444154 && n > 0) pixels = true;
      p += 12 + n;
      if (tag === 0x49454e44) {
        complete = n === 0 && p === bytes.length;
        break;
      }
    }
    requireThat(pixels && complete, 422, 'La portada PNG no contiene una imagen completa.');
  } else if (type === 'image/jpeg' && bytes.length >= 12 && bytes[0] === 255 && bytes[1] === 216) {
    requireThat(bytes.at(-2) === 255 && bytes.at(-1) === 217, 422, 'La portada JPEG está incompleta.');
    let hasScan = false;
    for (let p = 2; p + 8 < bytes.length; ) {
      if (bytes[p++] !== 255) break;
      while (bytes[p] === 255 && p < bytes.length) p++;
      if (p + 3 > bytes.length) break;
      const marker = bytes[p++],
        n = view.getUint16(p);
      if (n < 2 || p + n > bytes.length) break;
      if ([192, 193, 194].includes(marker) && n >= 8) {
        height = view.getUint16(p + 3);
        width = view.getUint16(p + 5);
      }
      if (marker === 218) {
        hasScan = p + n < bytes.length - 2;
        break;
      }
      if (marker === 217) break;
      p += n;
    }
    requireThat(hasScan, 422, 'La portada JPEG no contiene una imagen completa.');
  }
  requireThat(
    width > 0 && height > 0 && width <= 4096 && height <= 4096 && width * height <= 12000000,
    422,
    'Utiliza una portada JPEG o PNG válida de hasta 4096 px y 12 megapíxeles.',
  );
}
