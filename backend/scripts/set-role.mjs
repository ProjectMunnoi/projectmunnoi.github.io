import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const [id, role, scope] = process.argv.slice(2);
if (
  !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id || '') ||
  !['user', 'moderator', 'admin'].includes(role) ||
  !['--local', '--remote'].includes(scope)
) {
  throw new Error('Uso: node scripts/set-role.mjs UUID user|moderator|admin --local|--remote');
}
const r = spawnSync(
  process.execPath,
  [
    'node_modules/wrangler/bin/wrangler.js',
    'd1',
    'execute',
    'DB',
    scope,
    ...(scope === '--remote' ? ['--config', 'wrangler.production.json'] : []),
    '--command',
    "UPDATE users SET role='" + role + "' WHERE id='" + id + "' RETURNING id,username,role;",
    '--json',
  ],
  { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' },
);
if (r.status !== 0) throw new Error('Wrangler no pudo modificar el rol.');
const user = JSON.parse(r.stdout)[0]?.results?.[0];
if (!user) throw new Error('No existe una cuenta con ese UUID.');
console.log(user.username + ' (' + user.id + ') → ' + user.role);
