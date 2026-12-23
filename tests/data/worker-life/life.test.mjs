// How long a worker lives that shares memory with the test: it ends when nothing is left that can
// happen, not before and not after, and with the right code.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, test } from './open.mjs';

const HEAD = `const { parentPort, workerData, ...threads } = require('node:worker_threads');
const say = (value) => parentPort.postMessage(value);
process.on('exit', (code) => say('exit ' + code));
`;
const started = (code, options) => new Worker(HEAD + code, { eval: true, workerData: new Int32Array(new SharedArrayBuffer(64)), ...options });
// Everything a worker says until its end. Its error and its messages have no order in Node.
async function life(code, options, act) {
  const worker = started(code, options);
  const errors = [];
  const messages = [];
  worker.on('message', (value) => messages.push(value)).on('error', (error) => errors.push(`error ${error?.message ?? error}`));
  await act?.(worker);
  const exit = await worker.ended;
  return [...errors, ...messages, exit];
}
const ends = (name, code, expected, options, act) => test(name, async () => { assert.deepEqual(await life(code, options, act), expected); });

ends('nothing to do', '', ['exit 0', 0]);
ends('a timer, an interval that stops, an immediate and a tick', `
  let count = 0; const interval = setInterval(() => { if (++count === 3) { clearInterval(interval); say('interval'); setTimeout(() => say('timeout'), 5); } }, 1);
  process.nextTick(() => say('tick')); setImmediate(() => say('immediate'));`, ['tick', 'immediate', 'interval', 'timeout', 'exit 0', 0]);
ends('timers without a reference hold nothing, and run while something else does', `
  setTimeout(() => say('never'), 60000).unref(); setInterval(() => {}, 1000).unref();
  setTimeout(() => say('beside'), 5).unref(); setTimeout(() => say('held'), 40);`, ['beside', 'held', 'exit 0', 0]);
ends('a reference taken back', `const timer = setTimeout(() => say('ran'), 20); timer.unref(); timer.ref();`, ['ran', 'exit 0', 0]);
ends('an immediate without a reference runs in the first turn, and holds no second one', `setImmediate(() => { say('first'); setImmediate(() => say('never')).unref(); }).unref();`, ['first', 'exit 0', 0]);
ends('AbortSignal.timeout holds nothing', `AbortSignal.timeout(60000).addEventListener('abort', () => say('never'));`, ['exit 0', 0]);
ends('timers/promises', `require('node:timers/promises').setTimeout(20, 'slept').then(say);`, ['slept', 'exit 0', 0]);
ends('a promise that nothing settles', `new Promise(() => {}).then(() => say('never')); (async () => { await new Promise(() => {}); })();`, ['exit 0', 0]);
ends('files, hashes, compression and a lookup', `
  const done = (name) => () => say(name);
  (async () => {
    await require('node:fs/promises').readFile(process.execPath.slice(0, 0) || '/etc/hosts').then(done('file'));
    await new Promise((resolve) => require('node:fs').stat('/', () => { say('stat'); resolve(); }));
    await crypto.subtle.digest('SHA-256', new Uint8Array(4)).then(done('digest'));
    await new Promise((resolve) => require('node:crypto').scrypt('a', 'b', 16, () => { say('scrypt'); resolve(); }));
    await new Promise((resolve) => require('node:zlib').gzip('abc', () => { say('gzip'); resolve(); }));
    await new Promise((resolve) => require('node:dns').lookup('localhost', () => { say('lookup'); resolve(); }));
  })();`, ['file', 'stat', 'digest', 'scrypt', 'gzip', 'lookup', 'exit 0', 0]);
ends('WebAssembly', `WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(() => say('compiled'));`, ['compiled', 'exit 0', 0]);
ends('a child process', `
  const child = require('node:child_process').spawn('sh', ['-c', 'sleep 0.05; echo out']);
  child.stdout.on('data', (chunk) => say(String(chunk).trim())); child.on('close', () => say('closed'));`, ['out', 'closed', 'exit 0', 0]);
ends('a child process without a reference', `
  const child = require('node:child_process').spawn('sleep', ['5'], { stdio: 'ignore' }); child.unref(); child.on('exit', () => say('never'));
  process.on('exit', () => child.kill());`, ['exit 0', 0]);
ends('a server until it closes, and one without a reference', `
  const net = require('node:net');
  net.createServer().listen(0).unref();
  const server = net.createServer((socket) => socket.end('hello')).listen(0, '127.0.0.1', () => {
    net.connect(server.address().port, '127.0.0.1').on('data', (data) => say(String(data))).on('close', () => server.close(() => say('server closed')));
  });`, ['hello', 'server closed', 'exit 0', 0]);
ends('an HTTP server and a request that keeps its connection', `
  const http = require('node:http');
  const server = http.createServer((request, response) => response.end('body')).listen(0, '127.0.0.1', () => {
    http.get({ port: server.address().port, host: '127.0.0.1' }, (response) => { response.resume(); response.on('end', () => { say(response.statusCode); server.close(); }); });
  });`, [200, 'exit 0', 0]);
ends('a UDP socket until it closes, and one without a reference', `
  const dgram = require('node:dgram');
  dgram.createSocket('udp4').bind(0, '127.0.0.1').unref();
  const socket = dgram.createSocket('udp4').on('message', (bytes) => { say(String(bytes)); setTimeout(() => socket.close(() => say('closed')), 20); });
  socket.bind(0, '127.0.0.1', () => socket.send('datagram', socket.address().port, '127.0.0.1'));`, ['datagram', 'closed', 'exit 0', 0]);
ends('a request with fetch', `
  const server = require('node:http').createServer((request, response) => response.end('body')).listen(0, '127.0.0.1', async () => {
    say(await (await fetch('http://127.0.0.1:' + server.address().port)).text()); server.close(); server.closeAllConnections();
  });`, ['body', 'exit 0', 0]);
test('a file watcher, with and without a reference', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-life-'));
  const code = `const fs = require('node:fs'); fs.watch(${JSON.stringify(folder)}, { persistent: false });`;
  assert.deepEqual(await life(code), ['exit 0', 0]);
  const watching = `${code} const watcher = fs.watch(${JSON.stringify(folder)}, () => { watcher.close(); say('seen'); }); say('ready');`;
  assert.deepEqual(await life(watching, {}, (worker) => { once(worker, 'message').then(() => fs.mkdirSync(path.join(folder, 'new'))); }), ['ready', 'seen', 'exit 0', 0]);
  fs.rmSync(folder, { recursive: true });
});

ends('a listener on parentPort holds the worker until it goes', `parentPort.on('message', function hear(value) { say('got ' + value); parentPort.off('message', hear); });`,
  ['got 1', 'exit 0', 0], {}, (worker) => worker.postMessage(1));
ends('parentPort.close and parentPort.unref let it go', `parentPort.on('message', () => {}); if (workerData[0]) parentPort.unref(); else parentPort.close(() => { workerData[1] = 1; });`, [0], {}, undefined);
ends('parentPort.unref', `parentPort.on('message', () => {}); parentPort.unref();`, ['exit 0', 0]);
ends('a channel of its own', `
  const { port1, port2 } = new threads.MessageChannel();
  port2.on('message', (value) => { say(value); port2.close(); }); setTimeout(() => port1.postMessage('through'), 10);`, ['through', 'exit 0', 0]);
ends('messages to a worker that never listens', `setTimeout(() => {}, 20);`, ['exit 0', 0], {}, (worker) => { worker.postMessage(1); worker.postMessage(2); });

ends('process.exit runs nothing after it', `
  process.nextTick(() => say('never')); Promise.resolve().then(() => say('never'));
  try { process.exit(3); } finally { say('never'); }`, ['exit 3', 3]);
ends('process.exit in a promise, a timer and a listener of exit', `
  process.on('exit', () => { say('again'); process.exit(5); say('never'); });
  Promise.resolve().then(() => setTimeout(() => { process.exit(4); say('never'); }, 5)); setInterval(() => {}, 1);`, ['exit 4', 'again', 5]);
ends('process.exitCode', `process.exitCode = 6;`, ['exit 6', 6]);
ends('beforeExit can start something new', `
  let count = 0; process.on('beforeExit', () => { say('before'); if (count++ < 2) setTimeout(() => say('more'), 1); });`, ['before', 'more', 'before', 'more', 'before', 'exit 0', 0]);

ends('an error that is thrown', `setInterval(() => {}, 1); throw new Error('broken');`, ['error broken', 'exit 1', 1]);
ends('an error in a timer', `setInterval(() => {}, 1); setTimeout(() => { throw new RangeError('late'); }, 5);`, ['error late', 'exit 1', 1]);
ends('a rejection that nobody handles', `setInterval(() => {}, 1); Promise.reject(new Error('rejected'));`, ['error rejected', 'exit 1', 1]);
ends('an error that is no error', `throw 'text';`, ['error text', 'exit 1', 1]);
ends('uncaughtException keeps it running', `
  process.on('uncaughtException', (error) => say('caught ' + error.message)); setTimeout(() => say('on'), 20); throw new Error('one');`, ['caught one', 'on', 'exit 0', 0]);
ends('unhandledRejection keeps it running', `
  process.on('unhandledRejection', (reason) => say('caught ' + reason)); setTimeout(() => say('on'), 20); Promise.reject('two');`, ['caught two', 'on', 'exit 0', 0]);
ends('a syntax error', `this is no program`, ["error Unexpected identifier 'is'", 1]);

const terminates = (name, code, wanted = 'up') => test(`terminate ends ${name}`, async () => {
  const worker = started(code);
  const [first] = await once(worker, 'message');
  assert.equal(first, wanted);
  assert.equal(await worker.terminate(), 1);
  assert.equal(worker.threadId, -1);
});
terminates('an endless loop', `say('up'); for (;;);`);
terminates('Atomics.wait', `say('up'); Atomics.wait(workerData, 0, 0);`);
terminates('an endless chain of promises', `say('up'); (function next() { Promise.resolve().then(next); })();`);
terminates('an endless chain of ticks', `say('up'); (function next() { process.nextTick(next); })();`);
terminates('a worker that waits for messages', `parentPort.on('message', () => {}); say('up');`);
terminates('a worker with timers and a server', `require('node:net').createServer().listen(0); setInterval(() => {}, 1); say('up');`);
terminates('a worker that catches everything', `process.on('uncaughtException', () => {}); say('up'); for (;;) { try { for (;;); } catch {} finally { for (;;); } }`);
test('terminate right after the start, twice, and after the end', async () => {
  const early = started(`setInterval(() => {}, 1);`);
  const codes = await Promise.all([early.terminate(), early.terminate()]);
  // 0 when it had not started yet
  assert.ok(codes.every((code) => code === 0 || code === 1), `${codes}`);
  const over = started('');
  await over.ended;
  assert.equal(await over.terminate(), undefined);
});
test('many workers at once end each for itself', async () => {
  const lives = await Promise.all(Array.from({ length: 12 }, (_, at) => life(`setTimeout(() => process.exit(${at}), ${at % 3});`)));
  assert.deepEqual(lives, Array.from({ length: 12 }, (_, at) => [`exit ${at}`, at]));
});
