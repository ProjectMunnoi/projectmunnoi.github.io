import { crc32, deflateRawSync } from 'node:zlib';

// Small, playable PCM recording made for the tests. No third-party level or music.
export function makeWave() {
  const rate = 8000,
    samples = rate;
  const wav = Buffer.alloc(44 + 2 * samples);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(2 * rate, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(2 * samples, 40);
  for (let i = 0; i < samples; i++)
    wav.writeInt16LE(Math.round(2400 * Math.sin((i * 2 * Math.PI * 220) / rate)), 44 + 2 * i);
  return wav;
}

export function zipFiles(files, { store = false, descriptors = false } = {}) {
  const locals = [],
    directory = [];
  let offset = 0;
  for (const [path, content] of files) {
    const name = Buffer.from(path),
      raw = Buffer.from(content);
    const compressed = store ? raw : deflateRawSync(raw);
    const hash = crc32(raw);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800 | (descriptors ? 8 : 0), 6);
    header.writeUInt16LE(store ? 0 : 8, 8);
    if (!descriptors) {
      header.writeUInt32LE(hash, 14);
      header.writeUInt32LE(compressed.length, 18);
      header.writeUInt32LE(raw.length, 22);
    }
    header.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    header.copy(record, 6, 4, 26);
    record.writeUInt32LE(hash, 16);
    record.writeUInt32LE(compressed.length, 20);
    record.writeUInt32LE(raw.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(offset, 42);
    if (path.endsWith('/')) record.writeUInt32LE(0x10, 38);
    directory.push(record, name);
    locals.push(header, name, compressed);
    offset += header.length + name.length + compressed.length;
    if (descriptors) {
      const tail = Buffer.alloc(16);
      tail.writeUInt32LE(0x08074b50);
      tail.writeUInt32LE(hash, 4);
      tail.writeUInt32LE(compressed.length, 8);
      tail.writeUInt32LE(raw.length, 12);
      locals.push(tail);
      offset += tail.length;
    }
  }
  const index = Buffer.concat(directory),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, index, end]);
}

export const demoChart = {
  bpm: 120,
  offset: 0,
  snappingDivisions: 4,
  blocks: [
    { keyOrder: 0, type: 1, timeMilliseconds: 250 },
    {
      keyOrder: 2,
      type: 2,
      timeMilliseconds: 500,
      durationMilliseconds: 250,
      subBlock: [{ timeMilliseconds: 750 }],
    },
  ],
};

export function createLevelZip(options = {}) {
  const folder = options.folder ?? '';
  const prefix = folder ? folder + '/' : '';
  const info = [
    '!isACustomLevel: "yes"',
    '!nameLevel: "Prueba de ritmo"',
    '!songData: "chart.json"',
    '!effectsMap: "effects.json"',
    '!musicClip: "music.wav"',
  ].join('\n');
  const files = [
    ['levelinfo.txt', options.info ?? info],
    ['chart.json', options.chartText ?? JSON.stringify(options.chart ?? demoChart)],
    [
      options.effectName ?? 'effects.json',
      options.effectText ??
        JSON.stringify(
          options.effects ?? {
            folderName: 'Prueba',
            length: 1000,
            bpm: 120,
            mode: options.mode ?? '3D',
            hasAddressableScene: false,
            notes: [],
          },
        ),
    ],
    ['music.wav', options.wave ?? makeWave()],
    ...(options.extra ?? []),
  ].map(([name, data]) => [prefix + name, data]);
  if (folder) files.unshift([prefix, new Uint8Array()]);
  return zipFiles(files, options);
}
