const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const diagnostics = require('node:diagnostics_channel');
const fs = require('node:fs');
const http2 = require('node:http2');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { constants, ZLIB_VERNUM } = require('node:zlib');
const { BroadcastChannel: Channel, receiveMessageOnPort } = require('node:worker_threads');
const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
const code = (run) => { try { run(); } catch (error) { return error.code ?? error.name; } return 'nothing thrown'; };

test('a BroadcastChannel reaches the others of its name', async () => {
  assert.strictEqual(Channel, BroadcastChannel);
  const [first, second, other] = ['q', 'q', 'z'].map((name) => new BroadcastChannel(name));
  const heard = [];
  first.onmessage = () => heard.push('itself');
  other.onmessage = () => heard.push('another name');
  second.onmessage = (event) => heard.push([event.data, event.type, event.target === second]);
  second.addEventListener('message', (event) => heard.push(event.data.size));
  first.postMessage(new Map([[1, 2]]));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepStrictEqual(heard, [[new Map([[1, 2]]), 'message', true], 1]);
  assert.strictEqual(code(() => first.postMessage(() => 1)), 25);
  for (const channel of [first, second, other]) channel.close();
  assert.strictEqual(code(() => first.postMessage(1)), 11);
  assert.deepStrictEqual([new BroadcastChannel(5).unref().name, code(() => new BroadcastChannel())], ['5', 'ERR_MISSING_ARGS']);
});

test('receiveMessageOnPort takes one message at once', () => {
  const { port1, port2 } = new MessageChannel();
  port1.postMessage({ hello: 1 });
  port1.postMessage(2);
  assert.deepStrictEqual([1, 2, 3].map(() => receiveMessageOnPort(port2)), [{ message: { hello: 1 } }, { message: 2 }, undefined]);
  port1.close();
  assert.strictEqual(code(() => receiveMessageOnPort(1)), 'ERR_INVALID_ARG_TYPE');
  const [from, to] = [new BroadcastChannel('k'), new BroadcastChannel('k')];
  from.postMessage('one');
  assert.deepStrictEqual([receiveMessageOnPort(to), receiveMessageOnPort(to)], [{ message: 'one' }, undefined]);
  from.close();
  to.close();
});

test('the settings and constants of http2', () => {
  assert.deepStrictEqual([http2.constants.HTTP2_HEADER_PATH, http2.constants.NGHTTP2_CANCEL, http2.constants.HTTP_STATUS_OK], [':path', 8, 200]);
  assert.strictEqual(http2.getPackedSettings({ headerTableSize: 5, enablePush: false }).toString('hex'), '000100000005000200000000');
  const settings = http2.getUnpackedSettings(Buffer.from('000100000005000200000000000600000007', 'hex'));
  assert.deepStrictEqual([settings.headerTableSize, settings.enablePush, settings.maxHeaderListSize], [5, false, 7]);
  assert.deepStrictEqual([code(() => http2.getPackedSettings({ maxFrameSize: 3 })), code(() => http2.getUnpackedSettings(Buffer.alloc(5)))], ['ERR_HTTP2_INVALID_SETTING_VALUE', 'ERR_HTTP2_INVALID_PACKED_SETTINGS_LENGTH']);
  const { headerTableSize, enablePush, initialWindowSize, maxFrameSize, enableConnectProtocol } = http2.getDefaultSettings();
  assert.deepStrictEqual([headerTableSize, enablePush, initialWindowSize, maxFrameSize, enableConnectProtocol], [4096, true, 65535, 16384, false]);
});

test('WebAssembly from a response', async () => {
  const response = (type, status = 200) => new Response(wasm, { status, headers: { 'content-type': type } });
  assert.ok(await WebAssembly.compileStreaming(response('application/wasm')) instanceof WebAssembly.Module);
  assert.deepStrictEqual(Object.keys(await WebAssembly.instantiateStreaming(Promise.resolve(response('application/wasm')), {})), ['module', 'instance']);
  for (const bad of [response('text/html'), response('application/wasm', 404), 5]) await assert.rejects(WebAssembly.compileStreaming(bad), TypeError);
  for (let turn = 0; turn < 3; turn++) assert.ok(await WebAssembly.compile(wasm) instanceof WebAssembly.Module);
});

// a module of 60000 different functions: x plus twelve numbers
const number = (value) => { const bytes = []; do { bytes.push((value & 127) | (value > 127 ? 128 : 0)); value >>>= 7; } while (value); return bytes; };
const section = (id, bytes) => [id, ...number(bytes.length)].concat(bytes);
const count = 60000, bodies = number(count);
for (let index = 0; index < count; index++) {
  const adds = Array.from({ length: 12 }, (_, step) => [0x20, 0, 0x41, (index + step) & 63, 0x6a, 0x21, 0]).flat();
  bodies.push(adds.length + 4, 0, ...adds, 0x20, 0, 0x0b);
}
const large = new Uint8Array([...wasm].concat(section(1, [1, 0x60, 1, 0x7f, 1, 0x7f]), section(3, [...number(count), ...Array(count).fill(0)]), section(10, bodies)));

test('the clock does not run ahead while WebAssembly is compiled', async () => {
  let late = false;
  const timer = setTimeout(() => { late = true; }, 500);
  assert.ok(await WebAssembly.compile(large) instanceof WebAssembly.Module);
  clearTimeout(timer);
  assert.strictEqual(late, false);
});

test('constants and small methods', async () => {
  assert.deepStrictEqual([constants.ZLIB_VERNUM, os.constants.UV_UDP_REUSEADDR], [ZLIB_VERNUM, 4]);
  const channel = diagnostics.channel('made-up');
  assert.deepStrictEqual([channel, {}, Object.create(diagnostics.Channel.prototype)].map((value) => value instanceof diagnostics.Channel), [true, false, true]);
  const message = new MessageEvent('a').initMessageEvent('b', true, true, 5, 'o');
  assert.deepStrictEqual([message.type, message.bubbles, message.data, message.origin], ['b', true, 5, 'o']);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'made-up-'));
  fs.writeFileSync(path.join(folder, 'a'), '');
  const names = [];
  for await (const entry of fs.opendirSync(folder).entries()) names.push(entry.name);
  fs.rmSync(folder, { recursive: true });
  assert.deepStrictEqual(names, ['a']);
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 9000)']);
  child[Symbol.dispose]();
  assert.deepStrictEqual([await once(child, 'exit'), child.killed], [[null, 'SIGTERM'], true]);
});
