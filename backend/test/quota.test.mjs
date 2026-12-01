import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { reserve } from '../src/levels.js';
import { cleanup } from '../src/admin.js';

test('concurrent reservations stop at both quotas and recover space after object cleanup', async () => {
  const proxy = await getPlatformProxy({
    configPath: fileURLToPath(new URL('../wrangler.json', import.meta.url)),
    persist: false,
  });
  try {
    const env = { ...proxy.env, STORAGE_BYTES: '70', USER_BYTES: '65' };
    const migration = readFileSync(new URL('../migrations/0001_community.sql', import.meta.url), 'utf8');
    const statements = unstable_splitSqlQuery(migration).filter((s) => !s.startsWith('PRAGMA'));
    await env.DB.batch(statements.map((s) => env.DB.prepare(s)));
    const people = [{ id: crypto.randomUUID() }, { id: crypto.randomUUID() }];
    await env.DB.batch(
      people.map((u) =>
        env.DB.prepare(
          "INSERT INTO users(id,username,salt,passwordHash,createdAt) VALUES(?,?,'fixture','fixture',?)",
        ).bind(u.id, 'quota_' + u.id, new Date().toISOString()),
      ),
    );
    const request = (user, size) =>
      reserve(
        new Request('http://localhost/api/uploads', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: 'Cuotas',
            description: '',
            bpm: 120,
            difficulty: 'easy',
            size,
            sha256: '0'.repeat(64),
            coverSize: 0,
          }),
        }),
        env,
        user,
      );
    const attempts = await Promise.allSettled(people.map((u) => request(u, 50)));
    const winner = attempts.findIndex((r) => r.status === 'fulfilled');
    assert.ok(winner >= 0);
    assert.equal(attempts[1 - winner].reason.status, 409);
    const { id } = await attempts[winner].value.json();
    assert.equal(await env.DB.prepare('SELECT allocated FROM storage').first('allocated'), 50);
    assert.equal(await env.DB.prepare('SELECT COUNT(*) AS n FROM levels').first('n'), 1);
    env.STORAGE_BYTES = '200';
    await assert.rejects(request(people[winner], 20), { status: 409 });
    const key = 'levels/' + id + '/level.zip/0';
    await env.BLOBS.put(key, new Uint8Array(50));
    await env.DB.prepare('UPDATE uploads SET expires=0,packageReady=1 WHERE id=?').bind(id).run();
    await cleanup(env);
    assert.equal(await env.BLOBS.get(key), null);
    assert.equal(await env.DB.prepare('SELECT allocated FROM storage').first('allocated'), 0);
    assert.equal((await request(people[winner], 50)).status, 201);
  } finally {
    await proxy.dispose();
  }
});
