const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { AsyncLocalStorage, createHook, executionAsyncId } = require('node:async_hooks');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');

const { O_RDONLY, O_WRONLY, O_NONBLOCK } = fs.constants;
const folder = fs.mkdtempSync(join(tmpdir(), 'pipes-'));
process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true }));
let made = 0;
const newPipe = () => {
  const path = join(folder, `pipe-${made += 1}`);
  execFileSync('mkfifo', [path]);
  return path;
};
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const waits = async (promise, ms = 30) => assert.strictEqual(await Promise.race([promise, sleep(ms).then(() => 'waits')]), 'waits');
// the other end of a pipe that somebody opens for reading
const writer = async (path) => {
  for (;;) {
    try { return fs.openSync(path, O_WRONLY | O_NONBLOCK); } catch (error) { if (error.code !== 'ENXIO') throw error; }
    await sleep(1);
  }
};
const readFrom = (fd, bytes, position = null) => new Promise((resolve, reject) => {
  fs.read(fd, bytes, 0, bytes.length, position, (error, count) => (error ? reject(error) : resolve(count)));
});
const send = (fd, text) => { fs.writeSync(fd, text); fs.closeSync(fd); };
// both ends of a pipe, open and blocking
const bothEnds = () => {
  const path = newPipe(), first = fs.openSync(path, O_RDONLY | O_NONBLOCK);
  const input = fs.openSync(path, 'w'), output = fs.openSync(path, 'r');
  fs.closeSync(first);
  return { path, input, output };
};
const drain = async (fd) => {
  let text = '';
  for (const bytes = Buffer.alloc(65536); ;) {
    try {
      const count = fs.readSync(fd, bytes);
      if (count === 0 && text) return text;
      text += bytes.toString('latin1', 0, count);
    } catch (error) { if (error.code !== 'EAGAIN') throw error; }
    await sleep(1);
  }
};
const events = (stream, names) => {
  const seen = [];
  for (const name of names) stream.on(name, (value) => seen.push(value instanceof Error ? `${name} ${value.code}` : name));
  return seen;
};
const closed = (stream) => new Promise((resolve) => { stream.once('close', resolve); });

test('a read of a pipe goes on with the file that it opened', async () => {
  const path = newPipe();
  const older = fs.promises.readFile(path, 'utf8');
  const input = await writer(path);
  fs.unlinkSync(path);
  fs.writeFileSync(path, 'newer');
  assert.strictEqual(await fs.promises.readFile(path, 'utf8'), 'newer');
  send(input, 'text');
  assert.strictEqual(await older, 'text');
});

const readers = {
  'fs.readFile': (path) => promisify(fs.readFile)(path, 'utf8'),
  'fs.promises.readFile': async (path) => (await fs.promises.readFile(path)).toString(),
  'a FileHandle': async (path) => {
    const handle = await fs.promises.open(path);
    try { return await handle.readFile('utf8'); } finally { await handle.close(); }
  },
  'fs.open and fs.read': async (path) => {
    const fd = await promisify(fs.open)(path, 'r'), bytes = Buffer.alloc(9);
    let text = '';
    for (let count; count !== 0; text += bytes.toString('utf8', 0, count)) count = await readFrom(fd, bytes);
    fs.closeSync(fd);
    return text;
  },
  'fs.createReadStream': async (path) => {
    let text = '';
    for await (const piece of fs.createReadStream(path, 'utf8')) text += piece;
    return text;
  },
  'the lines of a FileHandle': async (path) => {
    const lines = [], handle = await fs.promises.open(path);
    for await (const line of handle.readLines()) lines.push(line);
    return lines.join('\n');
  },
};
for (const [name, read] of Object.entries(readers)) test(`${name} waits for a writer, and for each piece`, async () => {
  const path = newPipe(), text = read(path);
  await waits(text);
  const input = await writer(path);
  fs.writeSync(input, 'one\n');
  await waits(text);
  send(input, 'two');
  assert.strictEqual(await text, 'one\ntwo');
});

const writers = {
  'fs.writeFile': (path, text) => promisify(fs.writeFile)(path, text),
  'fs.appendFile': (path, text) => promisify(fs.appendFile)(path, text),
  'fs.promises.writeFile': (path, text) => fs.promises.writeFile(path, text),
  'fs.promises.appendFile': (path, text) => fs.promises.appendFile(path, Buffer.from(text)),
  'a FileHandle': async (path, text) => {
    const handle = await fs.promises.open(path, 'w');
    await handle.write(text.slice(0, 9));
    await handle.writeFile(text.slice(9));
    await handle.close();
  },
  'fs.createWriteStream': (path, text) => new Promise((resolve, reject) => {
    fs.createWriteStream(path).on('error', reject).on('close', resolve).end(text);
  }),
};
for (const [name, write] of Object.entries(writers)) test(`${name} waits for a reader, and for room`, async () => {
  // more than a pipe holds
  const path = newPipe(), text = 'x'.repeat(300_000), written = write(path, text);
  await waits(written);
  const output = fs.openSync(path, O_RDONLY | O_NONBLOCK);
  await waits(written);
  const [read] = await Promise.all([drain(output), written]);
  assert.strictEqual(read.length, text.length);
  fs.closeSync(output);
});

test('readv fills its buffers with one read, and writev makes one write', async () => {
  const { input, output } = bothEnds();
  const buffers = [Buffer.alloc(2), Buffer.alloc(4)];
  const read = new Promise((resolve, reject) => { fs.readv(output, buffers, (error, count) => (error ? reject(error) : resolve(count))); });
  await waits(read);
  const written = await new Promise((resolve, reject) => {
    fs.writev(input, [Buffer.from('ab'), Buffer.from('cde')], (error, count) => (error ? reject(error) : resolve(count)));
  });
  assert.deepStrictEqual([written, await read, buffers.map(String)], [5, 5, ['ab', 'cde\0']]);
  fs.closeSync(input);
  fs.closeSync(output);
});

test('a server and timers go on while a read waits', async () => {
  const path = newPipe(), text = fs.promises.readFile(path, 'utf8');
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 2);
  const server = net.createServer((socket) => socket.pipe(socket)).listen(0, '127.0.0.1');
  await new Promise((resolve) => { server.once('listening', resolve); });
  for (let round = 0; round < 5; round += 1) {
    const client = net.connect(server.address().port, '127.0.0.1');
    client.end(`round ${round}`);
    let reply = '';
    for await (const piece of client) reply += piece;
    assert.strictEqual(reply, `round ${round}`);
    await sleep(4);
  }
  assert.ok(ticks > 2, `${ticks}`);
  clearInterval(timer);
  server.close();
  send(await writer(path), 'text');
  assert.strictEqual(await text, 'text');
});

test('of two reads that wait, each has its own end', async () => {
  const paths = [newPipe(), newPipe()], order = [];
  const texts = paths.map((path) => fs.promises.readFile(path, 'utf8').then((text) => { order.push(text); }));
  const inputs = [await writer(paths[0]), await writer(paths[1])];
  send(inputs[1], 'second');
  await texts[1];
  send(inputs[0], 'first');
  await texts[0];
  assert.deepStrictEqual(order, ['second', 'first']);
});

test('a wait takes real time', async () => {
  const path = newPipe();
  execFileSync('sh', ['-c', '(sleep 0.3; echo late > "$1") > /dev/null 2>&1 &', 'sh', path], { stdio: 'ignore' });
  const late = new Promise((resolve) => { setTimeout(resolve, 20_000, 'timer').unref(); });
  assert.strictEqual(await Promise.race([fs.promises.readFile(path, 'utf8'), late]), 'late\n');
});

test('a wait uses no processor time', async () => {
  const path = newPipe(), text = fs.promises.readFile(path, 'utf8');
  await sleep(20);
  const before = process.cpuUsage();
  await sleep(600);
  const { user, system } = process.cpuUsage(before);
  assert.ok(user + system < 300_000, `${user} ${system}`);
  send(await writer(path), 'text');
  assert.strictEqual(await text, 'text');
});

const abortable = {
  'fs.promises.readFile': (path, signal) => fs.promises.readFile(path, { signal }),
  'fs.readFile': (path, signal) => promisify(fs.readFile)(path, { signal }),
};
for (const [name, read] of Object.entries(abortable)) test(`an abort of ${name} counts once the call that waits is over`, async () => {
  const path = newPipe(), control = new AbortController();
  const failed = read(path, control.signal).then(() => 'read', (error) => error.name);
  const input = await writer(path);
  await sleep(5);
  control.abort();
  await waits(failed);
  fs.writeSync(input, 'x');
  assert.strictEqual(await failed, 'AbortError');
  fs.closeSync(input);
});

test('an aborted stream closes once the call that waits is over', async () => {
  const path = newPipe(), control = new AbortController();
  const stream = fs.createReadStream(path, { signal: control.signal });
  const seen = events(stream, ['open', 'data', 'end', 'error', 'close']);
  await sleep(10);
  control.abort();
  await sleep(20);
  assert.deepStrictEqual(seen, []);
  const input = await writer(path);
  await closed(stream);
  assert.deepStrictEqual(seen, ['open', 'error ABORT_ERR', 'close']);
  fs.closeSync(input);
});

test('a destroyed stream closes once its read is over, and drops what it read', async () => {
  const path = newPipe(), stream = fs.createReadStream(path);
  const seen = events(stream, ['open', 'data', 'end', 'error', 'close']);
  const input = await writer(path);
  await sleep(20);
  stream.destroy();
  await sleep(20);
  assert.deepStrictEqual(seen, ['open']);
  send(input, 'x');
  await closed(stream);
  assert.deepStrictEqual([seen, stream.bytesRead], [['open', 'close'], 0]);
});

test('a destroyed stream closes once its write is over', async () => {
  const path = newPipe(), stream = fs.createWriteStream(path);
  const seen = events(stream, ['open', 'finish', 'error', 'close']);
  stream.write(Buffer.alloc(200_000), (error) => seen.push(`written ${error?.code}`));
  const output = fs.openSync(path, O_RDONLY | O_NONBLOCK);
  await sleep(20);
  stream.destroy();
  await sleep(20);
  assert.deepStrictEqual(seen, ['open']);
  await Promise.all([closed(stream), drain(output)]);
  assert.deepStrictEqual(seen, ['open', 'written ERR_STREAM_DESTROYED', 'error ERR_STREAM_DESTROYED', 'close']);
  fs.closeSync(output);
});

const facts = ({ code, syscall, path, message }) => [code, syscall, path, message];
const outcome = (promise) => promise.then(() => 'done', facts);
test('errors are those of the call', async () => {
  const { path, input, output } = bothEnds();
  assert.deepStrictEqual(await outcome(readFrom(output, Buffer.alloc(3), 5)), ['ESPIPE', 'read', undefined, 'ESPIPE: invalid seek, read']);
  fs.closeSync(output);
  const broken = ['EPIPE', 'write', undefined, 'EPIPE: broken pipe, write'];
  assert.deepStrictEqual(await outcome(promisify(fs.write)(input, 'x')), broken);
  assert.deepStrictEqual(await outcome(promisify(fs.writeFile)(input, 'x')), broken);
  fs.closeSync(input);
  const exists = `EEXIST: file already exists, open '${path}'`;
  assert.deepStrictEqual(await outcome(fs.promises.open(path, 'wx')), ['EEXIST', 'open', path, exists]);
  assert.deepStrictEqual(await outcome(promisify(fs.open)(path, 'wx')), ['EEXIST', 'open', path, exists]);
  const quiet = fs.openSync(path, O_RDONLY | O_NONBLOCK), silent = fs.openSync(path, 'w');
  const again = ['EAGAIN', 'read', undefined, 'EAGAIN: resource temporarily unavailable, read'];
  assert.deepStrictEqual(await outcome(readFrom(quiet, Buffer.alloc(3))), again);
  assert.strictEqual(await readFrom(silent, Buffer.alloc(0)), 0);
  fs.closeSync(quiet);
  fs.closeSync(silent);
});

test('what is wrong with the arguments is told at the call', async () => {
  const path = newPipe(), encoding = { code: 'ERR_INVALID_ARG_VALUE', message: "The argument 'encoding' is invalid encoding. Received 'bad'" };
  const flag = { code: 'ERR_INVALID_ARG_VALUE', message: "The argument 'flags' is invalid. Received 'bad'" };
  for (const [name, ...data] of [['readFile'], ['writeFile', 'x'], ['appendFile', 'x']]) {
    for (const [options, error] of [['bad', encoding], [{ encoding: 'bad' }, encoding], [{ flag: 'bad' }, flag]]) {
      assert.throws(() => fs[name](path, ...data, options, () => {}), error);
      await assert.rejects(fs.promises[name](path, ...data, options), error);
    }
  }
  const { input, output } = bothEnds();
  for (const buffers of ['x', null, [Buffer.alloc(1), 'x']]) for (const [name, fd] of [['readv', output], ['writev', input]]) {
    assert.throws(() => fs[name](fd, buffers, () => {}), { code: 'ERR_INVALID_ARG_TYPE' });
    assert.throws(() => fs[`${name}Sync`](fd, buffers), { code: 'ERR_INVALID_ARG_TYPE' });
  }
  fs.closeSync(input);
  fs.closeSync(output);
});

test('a read goes on when its descriptor closes, and never reads the file that gets the number', async () => {
  const { input, output } = bothEnds(), file = join(folder, 'regular'), bytes = Buffer.alloc(9);
  fs.writeFileSync(file, 'regular');
  const read = readFrom(output, bytes);
  await waits(read);
  fs.closeSync(output);
  const others = [];
  while (!others.includes(output) && others.length < 50) others.push(fs.openSync(file));
  assert.ok(others.includes(output));
  await waits(read);
  fs.writeSync(input, 'late');
  assert.strictEqual(await read, 4);
  assert.strictEqual(bytes.toString('utf8', 0, 4), 'late');
  assert.throws(() => fs.writeSync(input, 'x'), { code: 'EPIPE' });
  for (const fd of [...others, input]) fs.closeSync(fd);
});

test('close() of a FileHandle waits for its read', async () => {
  const { path, input, output } = bothEnds();
  const handle = await fs.promises.open(path);
  fs.closeSync(output);
  const read = handle.read(Buffer.alloc(9), 0, 9, null);
  await sleep(5);
  const close = handle.close();
  await waits(close);
  fs.writeSync(input, 'late');
  assert.strictEqual((await read).bytesRead, 4);
  await close;
  assert.strictEqual(handle.fd, -1);
  fs.closeSync(input);
});

test('the callback has the async context of its caller', async () => {
  const { input, output } = bothEnds();
  const storage = new AsyncLocalStorage(), store = new Map();
  const hook = createHook({ init(id) { store.set(id, store.get(executionAsyncId())); } }).enable();
  const found = new Promise((resolve) => {
    setTimeout(() => {
      store.set(executionAsyncId(), 'request');
      storage.run('context', () => fs.read(output, Buffer.alloc(1), 0, 1, null, () => resolve([store.get(executionAsyncId()), storage.getStore()])));
    }, 1);
  });
  await sleep(20);
  fs.writeSync(input, 'x');
  assert.deepStrictEqual(await found, ['request', 'context']);
  hook.disable();
  fs.closeSync(input);
  fs.closeSync(output);
});

test('an error in the callback is told before its ticks', async () => {
  const { input, output } = bothEnds();
  const listeners = process.listeners('uncaughtException'), seen = [];
  process.removeAllListeners('uncaughtException');
  await new Promise((resolve) => {
    process.once('uncaughtException', (error) => seen.push(error.message));
    fs.read(output, Buffer.alloc(1), 0, 1, null, () => {
      process.nextTick(() => seen.push('tick'));
      Promise.resolve().then(() => seen.push('promise'));
      setTimeout(resolve, 20);
      throw new Error('error');
    });
    setTimeout(() => fs.writeSync(input, 'x'), 5);
  });
  for (const listener of listeners) process.on('uncaughtException', listener);
  assert.deepStrictEqual(seen, ['error', 'tick', 'promise']);
  fs.closeSync(input);
  fs.closeSync(output);
});

test('an immediate that the callback sets comes before the next look at the sockets', async () => {
  const { input, output } = bothEnds(), seen = [];
  const server = net.createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => { server.once('listening', resolve); });
  const client = net.connect(server.address().port, '127.0.0.1');
  const [socket] = await Promise.all([new Promise((resolve) => { server.once('connection', resolve); }), new Promise((resolve) => { client.once('connect', resolve); })]);
  await new Promise((resolve) => {
    socket.once('data', () => { seen.push('data'); resolve(); });
    fs.read(output, Buffer.alloc(1), 0, 1, null, () => {
      client.write('x');
      setImmediate(() => { seen.push('immediate'); setImmediate(() => seen.push('later')); });
    });
    setTimeout(() => fs.writeSync(input, 'x'), 5);
  });
  assert.strictEqual(seen[0], 'immediate');
  client.destroy();
  socket.destroy();
  server.close();
  fs.closeSync(input);
  fs.closeSync(output);
});
