const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const readline = require('node:readline');
const { PassThrough } = require('node:stream');
const { fileURLToPathBuffer, pathToFileURL } = require('node:url');
const { resolveObjectURL } = require('node:buffer');
const fails = (run) => { try { run(); } catch (error) { return [error.name, error.code, error.message]; } return 'nothing thrown'; };

test('process tells the facts of the Node it names', () => {
  const [versions, release, config, flags] = JSON.parse(execFileSync(process.execPath, ['-p', 'JSON.stringify([process.versions, process.release, process.config, [...process.allowedNodeEnvironmentFlags]])'], { encoding: 'utf8' }));
  if (versions.node.split('.')[0] === process.versions.node.split('.')[0]) {
    for (const name of ['openssl', 'uv', 'zlib', 'unicode', 'undici']) assert.strictEqual(process.versions[name], versions[name], name);
    assert.deepStrictEqual(Object.keys(versions).filter((name) => !Object.keys(process.versions).includes(name)), []);
  } else assert.match(process.versions.openssl, /^\d+\.\d+/);
  assert.deepStrictEqual({ ...process.release }, release);
  assert.strictEqual(process.config.variables.napi_build_version, config.variables.napi_build_version);
  assert.throws(() => { 'use strict'; process.config.variables.asan = 5; }, TypeError);
  const allowed = process.allowedNodeEnvironmentFlags;
  assert.deepStrictEqual([...allowed], flags);
  assert.deepStrictEqual(['--stack-trace-limit=5', '--max_old_space_size', 'max-old-space-size', '--none', 1].map((flag) => allowed.has(flag)), [true, true, true, false, false]);
  assert.strictEqual(allowed.add('--none').has('--none'), false);
  assert.strictEqual(process.features.inspector, true);
  assert.strictEqual(Object.prototype.toString.call(process), '[object process]');
});

test('process.exitCode takes a whole number', () => {
  const before = process.exitCode;
  try {
    process.exitCode = '3';
    assert.strictEqual(process.exitCode, 3);
    assert.deepStrictEqual(fails(() => { process.exitCode = 1.5; }), ['RangeError', 'ERR_OUT_OF_RANGE', 'The value of "code" is out of range. It must be an integer. Received 1.5']);
    assert.strictEqual(fails(() => { process.exitCode = {}; })[1], 'ERR_INVALID_ARG_TYPE');
    process.exitCode = undefined;
    assert.strictEqual(process.exitCode, undefined);
  } finally { process.exitCode = before; }
});

test('process.set*id checks its arguments', () => {
  assert.strictEqual(process.setuid(process.getuid()), undefined);
  assert.strictEqual(process.setegid(process.getegid()), undefined);
  assert.strictEqual(fails(() => process.setuid({}))[1], 'ERR_INVALID_ARG_TYPE');
  assert.deepStrictEqual(fails(() => process.setgid('no-such-group')), ['Error', 'ERR_UNKNOWN_CREDENTIAL', 'Group identifier does not exist: no-such-group']);
  assert.strictEqual(fails(() => process.setgroups(1))[1], 'ERR_INVALID_ARG_TYPE');
  if (process.geteuid() !== 0) assert.deepStrictEqual(fails(() => process.setuid(0)).slice(1), ['EPERM', 'EPERM, Operation not permitted']);
});

test('emitKeypressEvents decodes the keys of a stream', async () => {
  const input = new EventEmitter(), keys = [];
  readline.emitKeypressEvents(input, { escapeCodeTimeout: 10 });
  input.on('keypress', (text, key) => keys.push([text, key.name, key.ctrl, key.meta, key.shift]));
  for (const chunk of ['aB1 \r', '\x03', '\x1b[A\x1b[1;5C', '\x1b[3~\x1bOP', '\x1bx', '\x1b', '[Z', '\u00e9']) input.emit('data', Buffer.from(chunk));
  input.emit('data', Buffer.from('\x1b'));
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepStrictEqual(keys, [
    ['a', 'a', false, false, false], ['B', 'b', false, false, true], ['1', '1', false, false, false], [' ', 'space', false, false, false], ['\r', 'return', false, false, false],
    ['\x03', 'c', true, false, false], [undefined, 'up', false, false, false], [undefined, 'right', true, false, false], [undefined, 'delete', false, false, false], [undefined, 'f1', false, false, false],
    [undefined, 'x', false, true, false], [undefined, 'tab', false, false, true], ['\u00e9', undefined, false, false, false], [undefined, 'escape', false, true, false],
  ]);
});

test('promises.Readline writes its commands at once', async () => {
  const output = new PassThrough();
  const screen = new readline.promises.Readline(output);
  screen.cursorTo(1).cursorTo(1, 2).moveCursor(-1, 3).clearLine(-1).clearLine(0).clearScreenDown();
  assert.strictEqual(output.read(), null);
  await screen.commit();
  assert.strictEqual(String(output.read()), '\x1b[2G\x1b[3;2H\x1b[1D\x1b[3B\x1b[1K\x1b[2K\x1b[0J');
  await screen.clearLine(1).rollback().commit();
  assert.strictEqual(output.read(), null);
  new readline.promises.Readline(output, { autoCommit: true }).clearLine(1);
  await once(output, 'readable');
  assert.strictEqual(String(output.read()), '\x1b[0K');
  assert.strictEqual(fails(() => new readline.promises.Readline({}))[1], 'ERR_INVALID_ARG_TYPE');
  assert.strictEqual(fails(() => screen.cursorTo('a'))[1], 'ERR_INVALID_ARG_TYPE');
});

test('findPackageJSON finds the nearest or the package\'s', () => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'names-')));
  try {
    const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true }); fs.writeFileSync(path.join(folder, name), text); };
    write('package.json', '{"name":"whole","exports":"./a.js"}');
    write('src/a.js', '');
    write('node_modules/@made/up/package.json', '{"main":"x.js"}');
    const from = path.join(folder, 'src/a.js'), own = path.join(folder, 'package.json'), other = path.join(folder, 'node_modules/@made/up/package.json');
    assert.strictEqual(Module.findPackageJSON('..', from), own);
    assert.strictEqual(Module.findPackageJSON(pathToFileURL(from)), own);
    assert.strictEqual(Module.findPackageJSON('whole', from), own);
    assert.strictEqual(Module.findPackageJSON('@made/up/deep/file', pathToFileURL(from)), other);
    assert.deepStrictEqual(fails(() => Module.findPackageJSON('none', from)), ['Error', 'ERR_MODULE_NOT_FOUND', `Cannot find package 'none' imported from ${from}`]);
    assert.strictEqual(fails(() => Module.findPackageJSON())[1], 'ERR_MISSING_ARGS');
  } finally { fs.rmSync(folder, { recursive: true }); }
});

test('SourceMap finds the source of a place', () => {
  const payload = { version: 3, sources: ['one.ts', 'two.ts'], names: ['first'], mappings: 'AAAA,IAAMA;;ACCN,GAAI;' };
  const map = new Module.SourceMap(payload, { lineLengths: [8, 0, 5] });
  assert.deepStrictEqual(map.findEntry(0, 5), { generatedLine: 0, generatedColumn: 4, originalSource: 'one.ts', originalLine: 0, originalColumn: 6, name: 'first' });
  assert.deepStrictEqual(map.findOrigin(3, 5), { name: undefined, fileName: 'two.ts', lineNumber: 2, columnNumber: 6 });
  assert.deepStrictEqual([map.payload, map.lineLengths], [payload, [8, 0, 5]]);
  assert.notStrictEqual(map.payload.sources, payload.sources);
  assert.deepStrictEqual(new Module.SourceMap({ ...payload, mappings: '' }).findEntry(1, 1), {});
  assert.strictEqual(Module.wrap('x'), Module.wrapper.join('x'));
  assert.ok(Module.globalPaths.every((one) => path.isAbsolute(one)));
  assert.deepStrictEqual({ ...Module.getSourceMapsSupport() }, { enabled: false, nodeModules: false, generatedCode: false });
});

test('blob URLs and the bytes of a file URL', async () => {
  const blob = new Blob(['abc'], { type: 'text/x' });
  const url = URL.createObjectURL(blob);
  assert.match(url, /^blob:nodedata:[0-9a-f-]{36}$/);
  const found = resolveObjectURL(url);
  assert.deepStrictEqual([await found.text(), found.type], ['abc', 'text/x']);
  URL.revokeObjectURL(url);
  assert.strictEqual(resolveObjectURL(url), undefined);
  assert.strictEqual(fails(() => URL.createObjectURL({}))[1], 'ERR_INVALID_ARG_TYPE');
  assert.deepStrictEqual(fileURLToPathBuffer('file:///a%FFb%20c'), Buffer.from([0x2f, 0x61, 0xff, 0x62, 0x20, 0x63]));
  assert.strictEqual(fails(() => fileURLToPathBuffer('http://host/'))[1], 'ERR_INVALID_URL_SCHEME');
  assert.strictEqual(fails(() => fileURLToPathBuffer(1))[1], 'ERR_INVALID_ARG_TYPE');
});
