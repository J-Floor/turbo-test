import { it, expect } from 'vitest';
import process_, { cwd, env, argv, argv0, execArgv, title, kill, exitCode, getuid, platform } from 'node:process';
import * as ns from 'process';
import { createRequire } from 'node:module';
import Module from 'node:module';
import { codes, crc32 } from 'node:zlib';
import { Cipher, Decipher, Hash } from 'node:crypto';
import { _extend } from 'node:util';
import { init, EventEmitter } from 'node:events';
import { constants } from 'node:perf_hooks';
import { lchmod } from 'node:fs';
import { startupSnapshot } from 'node:v8';

const require = createRequire(import.meta.url);

it('imports the names of node:process, and leaves the global process as it is', () => {
  expect([cwd(), env, argv, platform, exitCode]).toEqual([process.cwd(), process.env, process.argv, process.platform, undefined]);
  expect([typeof kill, typeof getuid, typeof ns.abort]).toEqual(['function', 'function', 'function']);
  expect([argv0, execArgv, title]).toEqual([process.argv0, process.execArgv, process.title]);
  expect([typeof argv0, Array.isArray(execArgv), title]).toEqual(['string', true, 'node']);
  expect(process_).toBe(process);
  expect(require('node:process')).toBe(process);
});

it('has the zlib, crypto, util, events, perf_hooks, fs, module and v8 names', () => {
  expect([codes.Z_OK, codes['-3'], Object.isFrozen(codes)]).toEqual([0, 'Z_DATA_ERROR', true]);
  expect([crc32('hello'), crc32('world', crc32('hello')), crc32(Buffer.from('hello'))]).toEqual([907060870, 4192936109, 907060870]);
  expect(() => crc32(1)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }));
  expect(() => crc32('a', -1)).toThrow(expect.objectContaining({ code: 'ERR_OUT_OF_RANGE' }));
  expect([Cipher, Decipher, typeof Hash]).toEqual([undefined, undefined, 'function']);
  expect([_extend({ a: 1 }, { b: 2 }), _extend({ a: 1 }, null)]).toEqual([{ a: 1, b: 2 }, { a: 1 }]);
  const emitter = Object.create(EventEmitter.prototype);
  init.call(emitter);
  expect(emitter.listenerCount('x')).toBe(0);
  expect([constants.NODE_PERFORMANCE_GC_MAJOR, lchmod, typeof Module._cache, Boolean(startupSnapshot.isBuildingSnapshot())]).toEqual([4, undefined, 'object', false]);
});
