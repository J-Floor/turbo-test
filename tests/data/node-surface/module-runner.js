// Under the module runner (the Vite host, the Vite module runner) an import of a built-in is its
// require() object: the names Node has are read from it, and a name turbo-test does not support
// loads and stays undefined.
import { it, expect } from 'vitest';
import process_, { argv0, execArgv, title } from 'node:process';
import stream, { compose, duplexPair } from 'node:stream';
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
  expect([compose, stream.compose, require('node:stream').compose, require('node:util').MIMEType]).toEqual([undefined, undefined, undefined, undefined]);
  expect('compose' in stream).toBe(false);
});
