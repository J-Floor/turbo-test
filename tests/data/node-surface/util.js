import { it, expect } from 'vitest';
import util, { types, aborted, toUSVString, isArray, isPrimitive, isError } from 'node:util';
import { isMap, isPromise, isUint8Array, isBoxedPrimitive, isAsyncFunction, isGeneratorObject } from 'node:util/types';
import events, { getMaxListeners, EventEmitter, captureRejections } from 'node:events';
import { isBuiltin, builtinModules } from 'module';
import { isBuiltin as prefixed } from 'node:module';
import url, { resolve, urlToHttpOptions, domainToASCII } from 'node:url';
import { devNull, machine } from 'node:os';
import { isAscii, isUtf8, transcode, INSPECT_MAX_BYTES, SlowBuffer } from 'node:buffer';
import { unescapeBuffer } from 'node:querystring';
import { F_OK, R_OK, openAsBlob, writeFileSync, openSync, closeSync, writevSync, readvSync, writev, readv, glob, promises } from 'node:fs';
import sys from 'sys';
import { createTask, context } from 'node:console';

it('tells built-in modules apart', () => {
  expect(['fs', 'node:fs', 'fs/promises', 'vitest', 'node:nope', 'node:node:fs', ''].map(isBuiltin)).toEqual([true, true, true, false, false, false, false]);
  expect(prefixed('path')).toBe(true);
  for (const name of ['assert/strict', 'cluster', 'fs', 'readline/promises', 'stream/promises', 'util']) expect(builtinModules).toContain(name);
});

it('checks types by brand', () => {
  const generator = (function* () {})();
  expect([isMap(new Map()), isPromise(Promise.resolve()), isUint8Array(new Uint8Array(1)), isAsyncFunction(async () => {}), isGeneratorObject(generator)]).toEqual([true, true, true, true, true]);
  expect([isMap(new Set()), isUint8Array(new Int8Array(1)), isAsyncFunction(() => {}), isBoxedPrimitive(1), isBoxedPrimitive(Object(1))]).toEqual([false, false, false, false, true]);
  expect([types.isWeakMap(new WeakMap()), types.isWeakSet(new WeakSet()), types.isArrayBufferView(new DataView(new ArrayBuffer(1))), types.isAnyArrayBuffer(new ArrayBuffer(1)), types.isModuleNamespaceObject(util)]).toEqual([true, true, true, true, false]);
  expect([types.isArgumentsObject((function () { return arguments; })()), types.isMapIterator(new Map().keys()), types.isSetIterator(new Set().values()), types.isDataView(new DataView(new ArrayBuffer(1))), types.isKeyObject({}), types.isCryptoKey({})]).toEqual([true, true, true, true, false, false]);
});

it('tells a proxy from its target', () => {
  expect([types.isProxy(new Proxy({}, {})), types.isProxy({}), types.isExternal({})]).toEqual([true, false, false]);
});

it('runs a console task, and keeps the console methods harmless', () => {
  expect(createTask('a').run(() => 7)).toBe(7);
  expect(() => createTask('')).toThrow('non-empty string');
  expect(typeof context('x').log).toBe('function');
});

it('has the small util helpers', async () => {
  const controller = new AbortController();
  const done = aborted(controller.signal, {});
  controller.abort();
  await done;
  await expect(aborted({}, {})).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' });
  expect([toUSVString('a\ud800'), isArray([]), isPrimitive(null), isPrimitive({}), isError(new TypeError())]).toEqual(['a\ufffd', true, true, false, true]);
});

it('reads listener limits', () => {
  const emitter = new EventEmitter();
  expect([getMaxListeners(emitter), getMaxListeners(emitter.setMaxListeners(3)), captureRejections, events.usingDomains]).toEqual([10, 3, false, false]);
});

it('resolves URLs', () => {
  expect([resolve('/a/b/c', 'd'), resolve('http://example.com/a', '/b'), resolve('a/b', '../c')]).toEqual(['/a/b/d', 'http://example.com/b', 'c']);
  expect(urlToHttpOptions(new URL('http://u:p@[::1]:81/x?y=1#z'))).toMatchObject({ hostname: '::1', port: 81, path: '/x?y=1', auth: 'u:p', hash: '#z' });
  expect([domainToASCII('EXAMPLE.com'), domainToASCII('a b'), typeof url.Url]).toEqual(['example.com', '', 'function']);
});

it('has the os, buffer, querystring and fs names', async () => {
  expect([devNull, machine().length > 0]).toEqual(['/dev/null', true]);
  expect([isAscii(Buffer.from('a')), isAscii(Buffer.from('é')), isUtf8(Buffer.from('é')), isUtf8(new Uint8Array([0xff])), INSPECT_MAX_BYTES, SlowBuffer(2).length]).toEqual([true, false, true, false, 50, 2]);
  expect([...transcode(Buffer.from('h€'), 'utf8', 'latin1')]).toEqual([104, 63]);
  expect([...transcode(Buffer.from([0xe9]), 'latin1', 'utf8')]).toEqual([0xc3, 0xa9]);
  expect(() => transcode(Buffer.from('a'), 'utf8', 'hex')).toThrow('Unable to transcode Buffer');
  expect([...unescapeBuffer('a%20%zz+', true)]).toEqual([...Buffer.from('a %zz ')]);
  writeFileSync('blob.txt', 'blob');
  expect([F_OK, R_OK, await (await openAsBlob('blob.txt', { type: 'text/plain' })).text()]).toEqual([0, 4, 'blob']);
});

it('reads and writes several buffers, and globs', async () => {
  const fd = openSync('vector.txt', 'w+');
  const parts = [Buffer.alloc(2), Buffer.alloc(4)];
  expect(writevSync(fd, [Buffer.from('ab'), Buffer.from('cd')])).toBe(4);
  expect([readvSync(fd, parts, 0), String(Buffer.concat(parts)).slice(0, 4)]).toEqual([4, 'abcd']);
  const call = (run) => new Promise((resolve, reject) => run((error, value) => (error ? reject(error) : resolve(value))));
  expect(await call((done) => writev(fd, [Buffer.from('ef')], 4, done))).toBe(2);
  expect(await call((done) => readv(fd, [Buffer.alloc(6)], 0, done))).toBe(6);
  closeSync(fd);
  expect(await call((done) => glob('vector.*', done))).toEqual(['vector.txt']);
  const found = [];
  for await (const match of promises.glob('vector.*')) found.push(match);
  expect([found, sys === util]).toEqual([['vector.txt'], true]);
});
