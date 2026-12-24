// Imports of built-ins under the Vite host and the Vite module runner. A name turbo-test does not
// support always loads. Under the module runner (TURBO_VITE_MODULES) the import is the stand-in
// that throws when used; with the host alone the transformed import reads require()'s object,
// where the name is undefined.
import { it, expect } from 'vitest';
import process_, { argv0, execArgv, title } from 'node:process';
import crypto, { argon2Sync } from 'node:crypto';
import stream, { duplexPair } from 'node:stream';
import { codes, crc32 } from 'node:zlib';
import * as util from 'node:util';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

it('reads the names the built-ins have', () => {
  expect([argv0, execArgv, title]).toEqual([process.argv0, process.execArgv, 'node']);
  expect(process_).toBe(process);
  expect(require('node:process')).toBe(process);
  expect([codes.Z_OK, crc32('hello'), typeof duplexPair, typeof util.types.isDate]).toEqual([0, 907060870, 'function', 'function']);
  expect(require('node:stream')).toBe(stream);
});

it('keeps an unsupported name undefined for require() and the default import', () => {
  expect([crypto.argon2Sync, require('node:crypto').argon2Sync, require('node:assert').CallTracker]).toEqual([undefined, undefined, undefined]);
  expect('argon2Sync' in crypto).toBe(false);
  expect(typeof argon2Sync).toBe(process.env.TURBO_VITE_MODULES ? 'function' : 'undefined');
});
