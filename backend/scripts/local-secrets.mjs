import { randomBytes } from 'node:crypto';
import { writeFileSync, existsSync } from 'node:fs';
const path = new URL('../.dev.vars', import.meta.url);
if (!existsSync(path)) {
  writeFileSync(
    path,
    'AUTH_PEPPER=' +
      randomBytes(48).toString('hex') +
      '\nTURNSTILE_SECRET=1x0000000000000000000000000000000AA\n',
    { flag: 'wx', mode: 0o600 },
  );
}
console.log('Variables locales preparadas.');
