import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectPackage, PackageValidationError } from '../src/package.js';
import { createLevelZip, demoChart, makeWave } from './package-fixture.mjs';

function objectStore(archive) {
  const reads = [];
  return {
    reads,
    async get(key, { range, onlyIf }) {
      assert.equal(key, 'package');
      if (reads.length) assert.equal(onlyIf.etagMatches, 'revision-1');
      const slice = archive.subarray(range.offset, range.offset + range.length);
      assert.equal(slice.length, range.length);
      reads.push(range);
      let offset = 0;
      return {
        etag: 'revision-1',
        arrayBuffer: async () => slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength),
        body: new ReadableStream({
          pull(controller) {
            if (offset >= slice.length) {
              controller.close();
              return;
            }
            const next = slice.subarray(offset, offset + 257);
            offset += next.length;
            controller.enqueue(next);
          },
        }),
      };
    },
  };
}

async function inspect(archive) {
  const bucket = objectStore(archive);
  const result = await inspectPackage(bucket, 'package', archive.length);
  assert.ok(bucket.reads.length <= 3);
  return result;
}

test('reads an exported directory with stored members and real PCM audio', async () => {
  assert.deepEqual(await inspect(createLevelZip({ store: true, folder: 'Prueba rítmica' })), {
    mode: '3D',
    noteCount: 2,
    durationMs: 750,
    rankable: true,
  });
});

test('reads raw DEFLATE and streaming ZIP data descriptors', async () => {
  assert.deepEqual(await inspect(createLevelZip({ descriptors: true, folder: 'Prueba' })), {
    mode: '3D',
    noteCount: 2,
    durationMs: 750,
    rankable: true,
  });
});

test('counts only the alternate track in 2D and applies its audio offset', async () => {
  const chart = { ...demoChart, offset: 20, blocks2D: [{ type: 1, keyOrder: 3, timeMilliseconds: 550 }] };
  assert.deepEqual(await inspect(createLevelZip({ chart, mode: '2D' })), {
    mode: '2D',
    noteCount: 1,
    durationMs: 530,
    rankable: true,
  });
});

test('mirrored hybrid events score once, mixed judges stay unranked', async () => {
  const mirrored = await inspect(createLevelZip({ mode: '3D2D' }));
  assert.equal(mirrored.noteCount, 2);
  assert.equal(mirrored.rankable, true);
  const chart = {
    ...demoChart,
    blocks2D: [...demoChart.blocks, { type: 1, keyOrder: 2, timeMilliseconds: 850 }],
  };
  assert.deepEqual(await inspect(createLevelZip({ chart, mode: '3D2D' })), {
    mode: '3D2D',
    noteCount: 3,
    durationMs: 850,
    rankable: false,
  });
});

test('rejects an interrupted transfer, a bad WAV header and a modified stored sample', async () => {
  const archive = createLevelZip({ store: true });
  await assert.rejects(() => inspect(archive.subarray(0, archive.length - 3)), PackageValidationError);
  await assert.rejects(
    () => inspect(createLevelZip({ wave: Buffer.from('nota de ensayo') })),
    PackageValidationError,
  );
  // One bit of recorded PCM was lost after the ZIP was created.
  const damaged = Buffer.from(archive);
  damaged[damaged.indexOf(makeWave().subarray(0, 44)) + 99] ^= 1;
  await assert.rejects(() => inspect(damaged), /CRC/);
});

test('checks declared resources and declines ordinary unreferenced extras', async () => {
  await assert.rejects(
    () => inspect(createLevelZip({ extra: [['notas.txt', 'Comentarios del ensayo']] })),
    /no utiliza/,
  );
  await assert.rejects(
    () =>
      inspect(
        createLevelZip({ info: '!songData: chart.json\n!effectsMap: effects.json\n!musicClip: otra.wav' }),
      ),
    /recurso compatible/,
  );
});

test('requires data-only exports and real playable notes', async () => {
  await assert.rejects(
    () => inspect(createLevelZip({ effects: { mode: '2D', notes: [], hasAddressableScene: true } })),
    /Addressables/,
  );
  await assert.rejects(() => inspect(createLevelZip({ chart: { blocks: [] } })), /notas jugables/);
});

test('accepts a legacy exported effects CSV', async () => {
  const info = '!songData: chart.json\n!effectsMap: effects.csv\n!musicClip: music.wav';
  const effectText = 'Prueba;1000;120;0;1;0;Prueba;3D;0\n4;250;300;0;"0|0.01|0.04|#FFFFFF|1"\n';
  const facts = await inspect(createLevelZip({ info, effectName: 'effects.csv', effectText }));
  assert.deepEqual(facts, { mode: '3D', noteCount: 2, durationMs: 750, rankable: true });
});

test('validates static effect media kept in a level subdirectory', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAuMBKuVD6V0AAAAASUVORK5CYII=',
    'base64',
  );
  const effects = {
    folderName: 'Prueba',
    mode: '3D',
    bpm: 120,
    notes: [
      {
        rowID: 8,
        typeNote: 0,
        startTime: 200,
        endTime: 500,
        values: { relativePath: 'imagenes/portada.png' },
      },
    ],
  };
  const result = await inspect(createLevelZip({ effects, extra: [['imagenes/portada.png', png]] }));
  assert.equal(result.noteCount, 2);
});

test('rejects ambiguous copies of the same exported property', async () => {
  const chartText = JSON.stringify(demoChart).replace('"bpm":120', '"bpm":120,"bpm":120');
  await assert.rejects(() => inspect(createLevelZip({ chartText })), /propiedad ambigua/);
});
