import { test } from 'vitest';
import crypto from 'node:crypto';
test('leaves a digest running', () => { crypto.subtle.digest('SHA-256', new Uint8Array(4)); });
