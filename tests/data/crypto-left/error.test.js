import { test } from 'vitest';
import crypto from 'node:crypto';
const late = {
  digest: () => { crypto.subtle.digest('SHA-256', new Uint8Array(4)).then(() => { throw new Error('plum'); }); },
  key: () => { crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, true, ['sign']).then(() => { throw new Error('plum'); }); },
  pbkdf2: () => { crypto.pbkdf2('a', 'b', 1, 8, 'sha256', () => { throw new Error('plum'); }); },
};
test('leaves an error behind', () => { late[process.env.LATE](); });
