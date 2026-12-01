import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateScore } from '../src/ranking.js';
import { validCover } from '../src/storage.js';

const mark = readFileSync(new URL('../../assets/mark.png', import.meta.url));
test('validates the complete PNG, including the pixel data', () => {
  validCover(mark, 'image/png');
  assert.throws(() => validCover(mark.subarray(0, 33), 'image/png'), { status: 422 });
  const damaged = Buffer.from(mark);
  damaged[damaged.indexOf('IDAT') + 4] ^= 1;
  assert.throws(() => validCover(damaged, 'image/png'), { status: 422 });
});
test('computes the score from the judgments of the published game mode', () => {
  const judgments = {
    marvelous: 1,
    perfect: 0,
    great: 0,
    good: 0,
    okay: 0,
    bad: 1,
    misses: 0,
    maxCombo: 1,
    gameVersion: '1',
    modifiers: [],
  };
  assert.equal(evaluateScore(judgments, { noteCount: 2, mode: '2D' }).score, 500000);
  assert.equal(evaluateScore(judgments, { noteCount: 2, mode: '3D' }).score, 550000);
  assert.throws(() => evaluateScore({ ...judgments, maxCombo: 0 }, { noteCount: 2, mode: '2D' }), {
    status: 422,
  });
});
