import { crc32 } from 'node:zlib';

// Community packages are portable data. Unity's trusted desktop importer also
// understands executable extensions and platform bundles that do not belong here.
const MiB = 1024 * 1024;
const maxExpanded = 96 * MiB;
const maxTextTotal = 4 * MiB;
const maxEntries = 128;
const maxDuration = 90 * 60 * 1000;
const textTypes = new Set(['txt', 'json', 'csv']);
const audioTypes = new Set(['ogg', 'wav', 'mp3']);
const imageTypes = new Set(['png', 'jpg', 'jpeg']);
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const u16 = (v, i) => v.getUint16(i, true);
const u32 = (v, i) => v.getUint32(i, true);
const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export class PackageValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PackageValidationError';
    this.status = 422;
  }
}

function check(condition, message = 'El ZIP está incompleto o contiene datos incompatibles.') {
  if (!condition) throw new PackageValidationError(message);
}

function decode(bytes) {
  try {
    return utf8.decode(bytes);
  } catch {
    throw new PackageValidationError('Guarda los nombres y los documentos del nivel en UTF-8.');
  }
}

function portablePath(name) {
  const parts = name.split('/');
  check(
    name.length <= 220 &&
      parts.length <= 8 &&
      name === name.normalize('NFC') &&
      parts.every(
        (part) =>
          part.length > 0 &&
          part.length <= 100 &&
          /^[\p{L}\p{M}\p{N}_()\[\] '+!.&-]+$/u.test(part) &&
          !/^[. ]|[. ]$/.test(part) &&
          !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(part),
      ),
    'El nivel contiene una ruta no portable. Usa nombres relativos de archivos y carpetas.',
  );
  return name;
}

function checkExtra(bytes) {
  const v = view(bytes);
  let p = 0;
  // These commonly emitted fields contain timestamps or Unix owner metadata.
  // Other extensions can change offsets, encryption, names or link semantics.
  while (p < bytes.length) {
    check(p + 4 <= bytes.length);
    const tag = u16(v, p),
      length = u16(v, p + 2);
    check(
      [0x5455, 0x000a, 0x7875].includes(tag) && p + 4 + length <= bytes.length,
      'El ZIP usa extensiones no admitidas. Vuelve a exportarlo como ZIP estándar.',
    );
    p += 4 + length;
  }
}

async function getRange(bucket, key, offset, length, etag) {
  const options = { range: { offset, length } };
  if (etag) options.onlyIf = { etagMatches: etag };
  const object = await bucket.get(key, options);
  if (!object?.body) throw new Error('El objeto de R2 cambió o dejó de estar disponible durante la lectura.');
  return object;
}

function readEnd(bytes, start, size) {
  const v = view(bytes);
  for (let p = bytes.length - 22; p >= 0; p--) {
    if (u32(v, p) !== 0x06054b50 || p + 22 + u16(v, p + 20) !== bytes.length) continue;
    const count = u16(v, p + 10),
      length = u32(v, p + 12),
      offset = u32(v, p + 16);
    check(
      u16(v, p + 4) === 0 && u16(v, p + 6) === 0 && u16(v, p + 8) === count,
      'Los ZIP de varios volúmenes no son compatibles.',
    );
    check(
      count >= 4 && count <= maxEntries && length <= 128 * 1024 && length >= count * 46,
      'El paquete debe contener un nivel y un máximo de 128 entradas.',
    );
    check(offset > 0 && offset + length === start + p && offset < size);
    return { offset, length, count };
  }
  throw new PackageValidationError('El archivo no es un ZIP estándar completo.');
}

function directory(bytes, count) {
  const v = view(bytes),
    entries = [],
    paths = new Map();
  let p = 0,
    expanded = 0,
    textSize = 0;
  for (let i = 0; i < count; i++) {
    check(p + 46 <= bytes.length && u32(v, p) === 0x02014b50);
    const version = u16(v, p + 6),
      flags = u16(v, p + 8),
      method = u16(v, p + 10);
    const checksum = u32(v, p + 16),
      compressed = u32(v, p + 20),
      size = u32(v, p + 24);
    const n = u16(v, p + 28),
      x = u16(v, p + 30),
      c = u16(v, p + 32);
    const attributes = u32(v, p + 38),
      offset = u32(v, p + 42);
    const end = p + 46 + n + x + c;
    check(end <= bytes.length && n > 0 && n < 640 && x <= 4096 && u16(v, p + 34) === 0);
    check(
      version <= 20 && (method === 0 || method === 8) && (flags & ~0x080e) === 0,
      'Exporta el ZIP sin cifrado, con compresión Deflate o sin compresión.',
    );
    check(method !== 0 || compressed === size);
    const rawName = bytes.subarray(p + 46, p + 46 + n);
    check(
      (flags & 0x0800) !== 0 || rawName.every((byte) => byte < 128),
      'Marca UTF-8 al comprimir nombres con caracteres internacionales.',
    );
    const name = decode(rawName),
      isDir = name.endsWith('/');
    const path = portablePath(isDir ? name.slice(0, -1) : name);
    const kind = (attributes >>> 16) & 0xf000;
    check(
      !(attributes & 0x400) &&
        (!kind || kind === (isDir ? 0x4000 : 0x8000)) &&
        (!(attributes & 0x10) || isDir),
      'El ZIP sólo admite archivos y directorios ordinarios.',
    );
    check(!isDir || (size === 0 && checksum === 0));
    checkExtra(bytes.subarray(p + 46 + n, p + 46 + n + x));
    const ext = isDir ? '' : path.split('/').at(-1).split('.').pop().toLowerCase();
    if (!isDir) {
      check(
        size > 0 && (textTypes.has(ext) || imageTypes.has(ext) || audioTypes.has(ext)),
        'El paquete admite datos del nivel, audio WAV/OGG/MP3 e imágenes PNG/JPEG.',
      );
      check(
        !/(?:^|\/)(?:catalog[^/]*\.json|yarm-(?:addressables|levelcode)[^/]*)$/i.test(path),
        'Las extensiones de código y los catálogos Addressables requieren una distribución de confianza.',
      );
      if (textTypes.has(ext)) {
        textSize += size;
        check(
          size <= 3 * MiB && textSize <= maxTextTotal,
          'Los documentos del nivel superan el límite de 4 MiB en conjunto.',
        );
      }
      expanded += size;
      check(
        expanded <= maxExpanded && size <= Math.max(256 * 1024, compressed * 160),
        'El nivel supera los límites de expansión segura del ZIP.',
      );
    }
    const parts = path.split('/');
    for (let j = 1; j <= parts.length; j++) {
      const full = parts.slice(0, j).join('/'),
        id = full.toLowerCase();
      const dir = j < parts.length || isDir,
        existing = paths.get(id);
      const explicit = j === parts.length;
      check(
        !existing || (dir && existing.dir && existing.full === full && !(explicit && existing.explicit)),
        'El ZIP contiene rutas duplicadas o incompatibles.',
      );
      paths.set(id, { full, dir, explicit: explicit || existing?.explicit });
    }
    entries.push({ name, path, isDir, ext, flags, version, method, checksum, compressed, size, offset });
    p = end;
  }
  check(p === bytes.length);
  return entries.sort((a, b) => a.offset - b.offset);
}

// One forward-only R2 range serves all local entries. Individual media never
// need to reside in memory, even when the archive approaches the upload cap.
class Cursor {
  constructor(stream) {
    this.reader = stream.getReader();
    this.chunk = new Uint8Array(0);
    this.position = 0;
    this.readError = null;
  }
  async part(max) {
    while (!this.chunk.length) {
      let packet;
      try {
        packet = await this.reader.read();
      } catch (error) {
        this.readError = error;
        throw error;
      }
      const { value, done } = packet;
      check(!done);
      this.chunk = value;
    }
    const result = this.chunk.subarray(0, max);
    this.chunk = this.chunk.subarray(result.length);
    this.position += result.length;
    return result;
  }
  async read(length) {
    if (!length) return new Uint8Array(0);
    if (length <= this.chunk.length) return this.part(length);
    const result = new Uint8Array(length);
    for (let p = 0; p < length; ) {
      const chunk = await this.part(length - p);
      result.set(chunk, p);
      p += chunk.length;
    }
    return result;
  }
  slice(length, chunkSize) {
    const cursor = this;
    return new ReadableStream(
      {
        async pull(controller) {
          if (!length) {
            controller.close();
            return;
          }
          const piece = await cursor.part(Math.min(length, chunkSize));
          length -= piece.length;
          controller.enqueue(piece);
        },
      },
      { highWaterMark: 0 },
    );
  }
}

async function inspectEntry(cursor, e, end) {
  check(cursor.position === e.offset, 'El ZIP contiene archivos solapados o datos fuera de su directorio.');
  const header = view(await cursor.read(30));
  check(
    u32(header, 0) === 0x04034b50 &&
      u16(header, 4) === e.version &&
      u16(header, 6) === e.flags &&
      u16(header, 8) === e.method,
  );
  const descriptor = Boolean(e.flags & 8);
  for (const [pos, expected] of [
    [14, e.checksum],
    [18, e.compressed],
    [22, e.size],
  ]) {
    const actual = u32(header, pos);
    check(actual === expected || (descriptor && actual === 0));
  }
  const n = u16(header, 26),
    x = u16(header, 28);
  check(n > 0 && n < 640 && x <= 4096 && cursor.position + n + x + e.compressed <= end);
  check(decode(await cursor.read(n)) === e.name, 'Las rutas del directorio y del archivo local difieren.');
  if (x) checkExtra(await cursor.read(x));
  const descriptorBytes = end - cursor.position - e.compressed;
  check(descriptor ? descriptorBytes === 12 || descriptorBytes === 16 : descriptorBytes === 0);

  const target = textTypes.has(e.ext) ? e.size : Math.min(e.size, 64 * 1024);
  const prefix = new Uint8Array(target);
  let stream = cursor.slice(e.compressed, e.method === 8 ? 8192 : 256 * 1024);
  if (e.method === 8) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  let seen = 0,
    crc = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      check(seen + value.byteLength <= e.size, 'La expansión real supera el tamaño declarado.');
      if (seen < target) prefix.set(value.subarray(0, target - seen), seen);
      crc = crc32(value, crc);
      seen += value.byteLength;
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (cursor.readError) throw cursor.readError;
    if (error instanceof PackageValidationError) throw error;
    // An interrupted R2 stream must remain retryable. Decompression errors
    // from the native stream indicate invalid archive content.
    if (e.method === 8 && (error instanceof TypeError || error.code?.startsWith('Z_'))) {
      throw new PackageValidationError('No se ha podido descomprimir un archivo del nivel.');
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
  check(seen === e.size && crc === e.checksum, 'El tamaño o CRC de un archivo del nivel no coincide.');
  if (descriptor) {
    const d = view(await cursor.read(descriptorBytes));
    const at = descriptorBytes - 12;
    check(
      (!at || u32(d, 0) === 0x08074b50) &&
        u32(d, at) === e.checksum &&
        u32(d, at + 4) === e.compressed &&
        u32(d, at + 8) === e.size,
    );
  }
  check(cursor.position === end);
  return prefix;
}

function mediaHeader(ext, bytes, size) {
  const v = view(bytes);
  const tag = (i, s) => Array.from(s).every((c, j) => bytes[i + j] === c.charCodeAt(0));
  const signature = (...signatureBytes) => signatureBytes.every((b, i) => bytes[i] === b);
  const invalid = 'Un recurso multimedia no coincide con el formato indicado por su extensión.';
  if (ext === 'wav') {
    check(bytes.length >= 44 && tag(0, 'RIFF') && tag(8, 'WAVE') && u32(v, 4) + 8 <= size, invalid);
    let p = 12,
      playable = false;
    while (p + 8 <= bytes.length) {
      const n = u32(v, p + 4);
      check(p + 8 + n <= size, invalid);
      if (tag(p, 'fmt ')) {
        check(
          n >= 16 &&
            p + 24 <= bytes.length &&
            [1, 3, 65534].includes(u16(v, p + 8)) &&
            u16(v, p + 10) >= 1 &&
            u16(v, p + 10) <= 8 &&
            u32(v, p + 12) >= 8000 &&
            u32(v, p + 12) <= 192000,
          invalid,
        );
        playable = true;
      }
      if (tag(p, 'data')) {
        check(playable && n > 0, invalid);
        return 0;
      }
      p += 8 + n + (n % 2);
    }
    check(false, invalid);
  }
  if (ext === 'ogg') {
    const packet = 27 + (bytes[26] || 0);
    check(
      bytes.length >= packet + 7 &&
        tag(0, 'OggS') &&
        bytes[4] === 0 &&
        (bytes[5] & 2) !== 0 &&
        bytes[packet] === 1 &&
        tag(packet + 1, 'vorbis'),
      invalid,
    );
    return 0;
  }
  if (ext === 'mp3') {
    let p = 0;
    if (tag(0, 'ID3')) {
      check(
        bytes.length >= 10 && bytes[3] >= 2 && bytes[3] <= 4 && bytes.subarray(6, 10).every((b) => b < 128),
        invalid,
      );
      p =
        10 +
        bytes.subarray(6, 10).reduce((n, b) => n * 128 + b, 0) +
        (bytes[3] === 4 && bytes[5] & 16 ? 10 : 0);
    }
    check(
      p + 4 <= bytes.length &&
        bytes[p] === 255 &&
        (bytes[p + 1] & 0xe0) === 0xe0 &&
        (bytes[p + 1] & 0x18) !== 0x08 &&
        (bytes[p + 1] & 0x06) === 2 &&
        (bytes[p + 2] & 0xf0) !== 0xf0 &&
        (bytes[p + 2] & 0x0c) !== 0x0c,
      'El MP3 necesita una trama MPEG válida en sus primeros 64 KiB. Reduce la carátula ID3 si es necesario.',
    );
    return 0;
  }
  let width = 0,
    height = 0;
  if (ext === 'png') {
    check(
      bytes.length >= 33 &&
        signature(137, 80, 78, 71, 13, 10, 26, 10) &&
        v.getUint32(8) === 13 &&
        tag(12, 'IHDR') &&
        crc32(bytes.subarray(12, 29)) === v.getUint32(29),
      invalid,
    );
    width = v.getUint32(16);
    height = v.getUint32(20);
  } else {
    check(signature(255, 216, 255), invalid);
    for (let p = 2; p + 4 <= bytes.length; ) {
      check(bytes[p++] === 255, invalid);
      while (bytes[p] === 255) p++;
      const marker = bytes[p++];
      if (p + 2 > bytes.length || marker === 0xda || marker === 0xd9) break;
      const length = v.getUint16(p);
      check(length >= 2, invalid);
      if ([0xc0, 0xc1, 0xc2].includes(marker)) {
        check(length >= 8 && p + length <= bytes.length, invalid);
        height = v.getUint16(p + 3);
        width = v.getUint16(p + 5);
        break;
      }
      p += length;
    }
  }
  check(
    width > 0 && height > 0 && width <= 4096 && height <= 4096,
    'Las imágenes del nivel deben declarar dimensiones de hasta 4096 × 4096 en su cabecera.',
  );
  return width * height;
}

const levelKeys = new Set([
  '!isACustomLevel',
  '!littleName',
  '!nameLevel',
  '!songData',
  '!effectsMap',
  '!musicClip',
  '!musicDemoClip',
  '!iconLevel',
  '!description',
  '!levelAuthor',
  '!musicAuthor',
  '!keycount',
  '!duration',
  '!speed',
  '!bpm',
  '!difficulty',
  '!video',
  '!color',
]);

function levelMetadata(text) {
  const values = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('!')) continue;
    const i = line.indexOf(':');
    const key = line.slice(0, i).trim();
    check(
      i > 0 && levelKeys.has(key) && !values.has(key),
      'Hay una propiedad de levelinfo.txt desconocida o repetida.',
    );
    const value = line
      .slice(i + 1)
      .split('//', 1)[0]
      .replaceAll('"', '')
      .trim();
    check(
      value.length <= 1024 && !/[\u0000-\u001f\u007f<>]/.test(value),
      'Hay texto no válido en levelinfo.txt.',
    );
    values.set(key, value);
  }
  check(!values.get('!video'), 'Exporta el nivel comunitario sin vídeo de fondo.');
  return values;
}

function rangeNumber(value, lo, hi, integer = false) {
  const number =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)
        ? Number(value)
        : NaN;
  check(
    Number.isFinite(number) && number >= lo && number <= hi && (!integer || Number.isInteger(number)),
    'Un número del chart o de los efectos está fuera de rango.',
  );
  return number;
}

function checkJsonKeys(text) {
  // Json.NET can populate the same managed collection twice on duplicate
  // properties, while JSON.parse retains only the final property.
  const stack = [];
  let tokens = 0;
  for (const match of text.matchAll(/"((?:[^"\\]|\\[\s\S])*)"(\s*:)?|[{}\[\]]/g)) {
    check(++tokens <= 230000, 'El documento contiene demasiados elementos.');
    if (match[2]) {
      const key = match[1],
        lower = key.toLowerCase(),
        keys = stack.at(-1);
      check(
        keys &&
          /^[\p{L}\p{N}_ .-]{1,90}$/u.test(key) &&
          !keys.has(lower) &&
          !['constructor', 'prototype', '__proto__'].includes(lower),
        'El documento contiene una propiedad ambigua.',
      );
      keys.add(lower);
    } else if (match[0] === '{' || match[0] === '[') {
      check(stack.length < 20, 'El documento del nivel es demasiado complejo.');
      stack.push(match[0] === '{' ? new Set() : null);
    } else if (match[0] === '}' || match[0] === ']') {
      stack.pop();
    }
  }
}

function jsonDocument(text, files, references) {
  checkJsonKeys(text);
  let root;
  try {
    root = JSON.parse(text);
  } catch {
    throw new PackageValidationError('Exporta el chart y los efectos como documentos JSON válidos.');
  }
  check(isRecord(root), 'El chart y los efectos deben ser objetos JSON del editor YARM.');
  let nodes = 0;
  // All strings reaching gameplay must be plain data. A path may identify
  // only a raster/audio member within this same level, including in effect values.
  function visit(value, key, depth) {
    check(++nodes <= 140000 && depth <= 20, 'El documento del nivel es demasiado complejo.');
    if (value === null) return;
    if (typeof value === 'number') {
      check(
        Number.isFinite(value) && Math.abs(value) <= 1e8,
        'El documento contiene un número no finito o excesivo.',
      );
      return;
    }
    if (typeof value === 'boolean') return;
    if (typeof value === 'string') {
      check(
        value.length <= 2048 && !/[\\:\u0000-\u001f\u007f<>%{}"]/.test(value) && !value.includes('..'),
        'Los valores del nivel sólo admiten datos y referencias locales.',
      );
      for (const item of value.split('|')) {
        const piece = item.trim();
        if (!piece) continue;
        if (
          piece.includes('/') ||
          /\.[a-z][\p{L}\p{N}]{0,10}$/iu.test(piece) ||
          /(?:path|filepath|luttemplate)$/i.test(key)
        ) {
          const file = files.get(portablePath(piece));
          check(
            file && (imageTypes.has(file.ext) || audioTypes.has(file.ext)),
            'Un efecto o el chart hace referencia a un recurso ausente o incompatible.',
          );
          references.add(file);
        }
      }
      return;
    }
    if (Array.isArray(value)) {
      check(value.length <= 20000, 'El documento contiene demasiados elementos.');
      for (const element of value) visit(element, key, depth + 1);
      return;
    }
    for (const [name, child] of Object.entries(value)) {
      visit(child, name, depth + 1);
    }
  }
  visit(root, '', 0);
  return root;
}

function effectDocument(text, files, references) {
  if (text.startsWith('{')) return jsonDocument(text, files, references);
  // CSV is still supported by Unity's CsvLoader. The gameplay loader uses
  // the first physical line verbatim for the header, then reads quoted rows.
  const firstLine = text.split(/\r?\n/, 1)[0];
  check(!firstLine.includes('"'), 'Usa una cabecera CSV simple o exporta los efectos como JSON.');
  const table = [];
  let row = [],
    field = '',
    quoted = false;
  for (let i = 0; i <= text.length; i++) {
    const c = i === text.length ? '\n' : text[i];
    if (quoted) {
      check(i < text.length, 'El CSV contiene un campo entre comillas incompleto.');
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && !field) quoted = true;
    else if (c === ';' || c === '\n' || c === '\r') {
      row.push(field);
      check(row.length <= 9, 'El archivo CSV tiene columnas adicionales.');
      field = '';
      if (c === ';') continue;
      if (row.some((value) => value.trim())) table.push(row);
      check(table.length <= 6001, 'El CSV supera 6000 efectos.');
      row = [];
      if (c === '\r' && text[i + 1] === '\n') i++;
    } else field += c;
    check(field.length <= 16000, 'El CSV contiene un campo demasiado largo.');
  }
  const [header, ...rows] = table;
  check(
    header && (header.length === 8 || header.length === 9),
    'El archivo de efectos necesita una cabecera YARM.',
  );
  check(
    !header[8]?.trim() || header[8].trim() === '0',
    'La comunidad admite niveles de datos sin Addressables.',
  );
  const doc = {
    songName: header[0],
    length: rangeNumber(header[1].trim(), 0, maxDuration, true),
    bpm: rangeNumber(header[2].trim(), 1, 2000, true),
    cameraBeatsDropdownType: rangeNumber(header[4].trim(), 0, 64, true),
    folderName: header[6].trim(),
    mode: header[7].trim().toUpperCase(),
    notes: [],
  };
  for (const fields of rows) {
    check(fields.length === 5 || fields.length === 6, 'Hay una fila de efectos CSV incompleta.');
    const values = fields[4].trim();
    doc.notes.push({
      rowID: fields[0].trim(),
      startTime: fields[1].trim(),
      endTime: fields[2].trim(),
      typeNote: fields[3].trim(),
      values: values.startsWith('{') ? jsonDocument(values, files, references) : values,
    });
  }
  return jsonDocument(JSON.stringify(doc), files, references);
}

function effectMode(doc) {
  check(['2D', '3D', '3D2D'].includes(doc.mode), 'Los efectos deben indicar el modo 2D, 3D o 3D2D.');
  check(
    [undefined, null, false, 0, '0'].includes(doc.hasAddressableScene),
    'Este nivel usa un escenario Addressables. Exporta la versión comunitaria sólo con datos.',
  );
  if (doc.folderName) {
    check(
      typeof doc.folderName === 'string' && !doc.folderName.includes('/'),
      'folderName debe ser un nombre de carpeta local.',
    );
    portablePath(doc.folderName);
  }
  if (doc.length !== undefined) rangeNumber(doc.length, 0, maxDuration);
  if (doc.bpm !== undefined) rangeNumber(doc.bpm, 1, 2000);
  check(
    Array.isArray(doc.notes) && doc.notes.length <= 6000,
    'El archivo de efectos necesita hasta 6000 entradas en notes.',
  );
  for (const note of doc.notes) {
    check(isRecord(note));
    const row = rangeNumber(note.rowID, 0, 21, true);
    const maxType = row === 0 ? 37 : [10, 16, 17, 19, 20, 21].includes(row) ? 1 : 0;
    rangeNumber(note.typeNote, 0, maxType, true);
    const start = rangeNumber(note.startTime, 0, maxDuration);
    rangeNumber(note.endTime, start, maxDuration);
    // XML atlases and hardware-specific video loaders are outside the data profile.
    check(
      row !== 11 && row !== 19,
      'El perfil comunitario admite imágenes estáticas y efectos de datos. Retira los efectos de vídeo o atlas XML.',
    );
  }
  return doc.mode;
}

function chartTrack(blocks, twoD) {
  check(
    Array.isArray(blocks) && blocks.length <= 20000,
    'El chart necesita una pista de hasta 20 000 notas.',
  );
  const heads = new Set(),
    notes = new Set();
  let last = 0;
  for (const block of blocks) {
    check(isRecord(block), 'El chart contiene una nota inválida.');
    const lane = rangeNumber(block.keyOrder, 0, 3, true);
    const type = rangeNumber(block.type, 1, 2, true);
    const start = Math.fround(rangeNumber(block.timeMilliseconds, 0, maxDuration));
    const duration = Math.fround(rangeNumber(block.durationMilliseconds ?? 0, 0, maxDuration));
    const tails = block.subBlock ?? [];
    check(Array.isArray(tails) && tails.length <= 16, 'La nota larga contiene finales incompatibles.');
    const times = tails.map((tail) => {
      check(isRecord(tail));
      return Math.fround(rangeNumber(tail.timeMilliseconds, start, maxDuration));
    });
    let end = start;
    if (type === 2) {
      const sum = Math.fround(start + duration);
      end = twoD ? (duration > 0 ? sum : Math.max(start, ...times)) : (times[0] ?? sum);
      check(end > start && end <= maxDuration, 'Una nota larga tiene una duración inválida.');
    }
    const head = lane + ',' + start;
    check(!heads.has(head), 'El chart repite una nota en el mismo instante y carril.');
    heads.add(head);
    notes.add(head + ',' + end);
    last = Math.max(last, end);
  }
  return { notes, last };
}

function inspectChart(doc, mode) {
  if (doc.bpm !== undefined) rangeNumber(doc.bpm, 1, 2000);
  if (doc.snappingDivisions !== undefined) rangeNumber(doc.snappingDivisions, 1, 256, true);
  const offset = rangeNumber(doc.offset ?? 0, -30000, 30000);
  check(Array.isArray(doc.blocks), 'Exporta un chart YARM con una pista blocks.');
  if (doc.blocks2D != null) check(Array.isArray(doc.blocks2D), 'blocks2D debe ser una pista.');
  const a = chartTrack(doc.blocks, false);
  const b = mode === '3D' && doc.blocks2D == null ? a : chartTrack(doc.blocks2D ?? doc.blocks, true);
  let noteCount,
    last,
    rankable = true;
  if (mode === '2D') {
    noteCount = b.notes.size;
    last = b.last - offset;
  } else if (mode === '3D') {
    noteCount = a.notes.size;
    last = a.last;
  } else {
    let unique = 0;
    for (const note of b.notes) if (!a.notes.has(note)) unique++;
    noteCount = a.notes.size + unique;
    last = Math.max(a.last, b.last - Math.max(0, offset));
    // An aggregate histogram cannot distinguish the two judges' different
    // weights for Bad on a hybrid chart with unique on-screen 2D events.
    rankable = unique === 0;
  }
  check(noteCount > 0, 'La pista seleccionada no contiene notas jugables.');
  return { mode, noteCount, durationMs: Math.max(0, Math.floor(last)), rankable };
}

function levelFiles(entries) {
  const metadata = entries.filter((e) => !e.isDir && e.path.split('/').at(-1) === 'levelinfo.txt');
  check(
    metadata.length === 1 && metadata[0].size <= 48 * 1024,
    'El ZIP debe contener exactamente un levelinfo.txt de hasta 48 KiB.',
  );
  const base = metadata[0].path.slice(0, -'levelinfo.txt'.length);
  const files = new Map();
  for (const e of entries) {
    if (e.isDir) {
      check(
        !base || base.startsWith(e.name) || e.name.startsWith(base),
        'Todas las carpetas deben pertenecer al mismo nivel.',
      );
    } else {
      check(e.path.startsWith(base), 'Todos los archivos deben pertenecer al mismo nivel.');
      files.set(e.path.slice(base.length), e);
    }
  }
  return { files, info: metadata[0] };
}

/** Validate the immutable private object before the publication transaction. */
export async function inspectPackage(bucket, key, size) {
  check(Number.isSafeInteger(size) && size >= 22 && size < 0xffffffff, 'El tamaño del ZIP no es válido.');
  const tailLength = Math.min(65535 + 22, size);
  const tailObject = await getRange(bucket, key, size - tailLength, tailLength);
  check(
    tailObject.size === undefined || tailObject.size === size,
    'El tamaño del objeto almacenado no coincide con la reserva.',
  );
  const tail = new Uint8Array(await tailObject.arrayBuffer());
  check(tail.length === tailLength);
  const end = readEnd(tail, size - tailLength, size);
  const listing =
    end.offset >= size - tailLength
      ? tail.subarray(end.offset - (size - tailLength), end.offset + end.length - (size - tailLength))
      : new Uint8Array(
          await (await getRange(bucket, key, end.offset, end.length, tailObject.etag)).arrayBuffer(),
        );
  check(listing.length === end.length);
  const entries = directory(listing, end.count);
  const { files, info } = levelFiles(entries);
  const body = await getRange(bucket, key, 0, end.offset, tailObject.etag);
  const cursor = new Cursor(body.body);
  let pixels = 0;
  try {
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const prefix = await inspectEntry(cursor, e, entries[i + 1]?.offset ?? end.offset);
      if (e.isDir) continue;
      if (textTypes.has(e.ext))
        e.text = decode(prefix)
          .replace(/^\uFEFF/, '')
          .trim();
      else {
        pixels += mediaHeader(e.ext, prefix, e.size);
        check(
          pixels <= 32 * 1024 * 1024,
          'La suma de las dimensiones de las imágenes supera el límite del paquete.',
        );
      }
    }
  } finally {
    try {
      await cursor.reader.cancel();
    } finally {
      cursor.reader.releaseLock();
    }
  }
  const metadata = levelMetadata(info.text),
    used = new Set([info]);
  const pick = (key, types, optional = false) => {
    const relative = metadata.get(key);
    if (!relative && optional) return;
    check(relative, 'Falta ' + key + ' en levelinfo.txt.');
    const e = files.get(portablePath(relative));
    check(e && types.has(e.ext) && e !== info, 'No se encuentra un recurso compatible para ' + key + '.');
    used.add(e);
    return e;
  };
  const effects = pick('!effectsMap', textTypes),
    chart = pick('!songData', textTypes);
  check(effects !== chart, 'El chart y los efectos deben guardarse en archivos separados.');
  pick('!musicClip', audioTypes);
  pick('!musicDemoClip', audioTypes, true);
  pick('!iconLevel', imageTypes, true);
  const mode = effectMode(effectDocument(effects.text, files, used));
  const facts = inspectChart(jsonDocument(chart.text, files, used), mode);
  check(used.size === files.size, 'El ZIP contiene archivos que el nivel no utiliza.');
  return facts;
}
