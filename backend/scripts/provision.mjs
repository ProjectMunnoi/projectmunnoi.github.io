import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const options = new Set(process.argv.slice(2));
const production = 'wrangler.production.json';
const portal = 'https://hadqueddani.github.io';
function cli(args, input, capture = false) {
  const r = spawnSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...args], {
    encoding: 'utf8',
    input,
    stdio: capture ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'inherit', 'inherit'],
    env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' },
  });
  if (r.status !== 0)
    throw new Error(
      'Falló Wrangler al ejecutar ' +
        args.slice(0, 2).join(' ') +
        '. Comprueba la sesión y los permisos de Cloudflare.',
    );
  return (r.stdout || '').trim();
}
function authJson(args) {
  return JSON.parse(cli(args, undefined, true));
}
const identity = authJson(['whoami', '--json']);
if (!identity.loggedIn || !identity.accounts.length) throw new Error('Autoriza primero Wrangler con login.');
const acct =
  process.env.CLOUDFLARE_ACCOUNT_ID || (identity.accounts.length === 1 ? identity.accounts[0].id : null);
if (!acct) throw new Error('Elige una cuenta con CLOUDFLARE_ACCOUNT_ID.');
const credential = authJson(['auth', 'token', '--json']).token;
async function api(path, method = 'GET', body, allowMissing = false) {
  const res = await fetch('https://api.cloudflare.com/client/v4/accounts/' + acct + '/' + path, {
    method,
    headers: { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (allowMissing && res.status === 404) return null;
  if (!res.ok || !json.success)
    throw new Error(
      path + ': ' + (json.errors?.map((e) => e.code + ' ' + e.message).join(', ') || res.status),
    );
  return json.result;
}

const cfg = JSON.parse(readFileSync('wrangler.json', 'utf8'));
cfg.account_id = acct;
const database = cfg.d1_databases[0];
let db = (await api('d1/database?name=' + database.database_name)).find(
  (d) => d.name === database.database_name,
);
if (!db) db = await api('d1/database', 'POST', { name: database.database_name });
database.database_id = db.uuid;
const active = await api('workers/scripts/' + cfg.name + '/settings', 'GET', undefined, true);
const previous = active?.bindings?.find((b) => ['FILES', 'BLOBS'].includes(b.name));
const destination = options.has('--r2') ? 'FILES' : 'BLOBS';
if (previous && previous.name !== destination) {
  const counts = await api('d1/database/' + db.uuid + '/query', 'POST', {
    sql: 'SELECT COUNT(*) AS total FROM uploads',
  });
  if (counts[0]?.results?.[0]?.total !== 0)
    throw new Error(
      'Hay archivos o reservas en el almacén anterior. Migra y verifica sus objetos antes de cambiar el binding.',
    );
}
if (options.has('--r2')) {
  // The operator must already have explicitly enabled R2 for this account.
  const name = 'yarm-community-levels',
    existing = await api('r2/buckets');
  if (!existing.buckets.some((b) => b.name === name)) cli(['r2', 'bucket', 'create', name]);
  delete cfg.kv_namespaces;
  cfg.r2_buckets = [{ binding: 'FILES', bucket_name: name }];
} else {
  const title = 'yarm-community-files';
  let ns = (await api('storage/kv/namespaces?per_page=100')).find((n) => n.title === title);
  if (!ns) ns = await api('storage/kv/namespaces', 'POST', { title });
  cfg.kv_namespaces = [{ binding: 'BLOBS', id: ns.id }];
}
let domain = await api('workers/subdomain', 'GET', undefined, true);
if (!domain?.subdomain) {
  const desired = 'yarm-' + acct.slice(0, 8);
  domain = await api('workers/subdomain', 'PUT', { subdomain: desired });
  if (!domain?.subdomain) domain = await api('workers/subdomain');
}
const host = new URL(portal).hostname;
let widget = (await api('challenges/widgets')).find(
  (w) => w.name === 'YARM Community' && w.domains.includes(host),
);
widget = widget
  ? await api('challenges/widgets/' + widget.sitekey)
  : await api('challenges/widgets', 'POST', { name: 'YARM Community', mode: 'managed', domains: [host] });
cfg.vars.PORTAL_ORIGIN = portal;
cfg.vars.TURNSTILE_SITE_KEY = widget.sitekey;
writeFileSync(production, JSON.stringify(cfg, null, 2) + '\n');
cli(['d1', 'migrations', 'apply', 'DB', '--remote', '--config', production]);
console.log('D1, ' + (cfg.r2_buckets ? 'R2' : 'KV') + ', Turnstile y el subdominio están preparados.');
if (!options.has('--prepare')) {
  cli(['deploy', '--config', production, '--keep-vars', '--no-autoconfig']);
  const secrets = authJson(['secret', 'list', '--config', production]);
  const additions = { TURNSTILE_SECRET: widget.secret };
  if (!secrets.some((s) => s.name === 'AUTH_PEPPER')) additions.AUTH_PEPPER = randomBytes(48).toString('hex');
  if (!additions.TURNSTILE_SECRET) throw new Error('Falta el secreto de Turnstile.');
  cli(['secret', 'bulk', '--config', production], JSON.stringify(additions));
  const base = 'https://' + cfg.name + '.' + domain.subdomain + '.workers.dev/api';
  let ready = false;
  for (let i = 0; i < 18 && !ready; i++) {
    try {
      const r = await fetch(base + '/health');
      ready = r.ok && (await r.json()).ready === true;
    } catch {
      /* allow DNS propagation */
    }
    if (!ready) await new Promise((r) => setTimeout(r, 3500));
  }
  if (!ready) throw new Error('Worker desplegado pero pendiente de verificación en ' + base + '/health');
  const publicConfig = { apiBase: base, turnstileSiteKey: widget.sitekey };
  writeFileSync(
    '../community-endpoint.json',
    JSON.stringify({ apiBase: base, portalBase: portal }, null, 2) + '\n',
  );
  writeFileSync(
    '../community-config.js',
    'window.YARM_CONFIG = ' +
      JSON.stringify(publicConfig) +
      ';\n' +
      'if (["127.0.0.1", "localhost"].includes(location.hostname)) {\n' +
      '  window.YARM_CONFIG = { apiBase: "http://127.0.0.1:8787/api", turnstileSiteKey: "1x00000000000000000000AA" };\n}\n',
  );
  console.log('API verificada: ' + base);
}
