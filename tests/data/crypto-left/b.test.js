import { expect, test } from 'vitest';
import crypto from 'node:crypto';
test('gets its own', async () => { expect((await crypto.subtle.digest('SHA-256', new Uint8Array(4))).byteLength).toBe(32); });
