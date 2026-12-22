const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { Readable, Writable } = require('node:stream');
const { finished, pipeline } = require('node:stream/promises');

for (const name of ['stdout', 'stderr']) {
  test(`process.${name} is a stream`, async () => {
    const stream = process[name], seen = [];
    assert.ok(stream instanceof Writable || stream.writable);
    assert.equal(process[name], stream);
    assert.deepEqual([stream.writableLength, stream.writable, stream.fd], [0, true, name === 'stdout' ? 1 : 2]);
    assert.equal(stream.once('drain', () => {}).listenerCount('drain'), 1);
    stream.removeAllListeners('drain');
    assert.equal(stream.write(`[${name} text]\n`, 'utf8', () => seen.push('written')), true);
    stream.write(Buffer.from('[caf\u00e9 '));
    stream.write(Buffer.from('\u00e9').subarray(0, 1)); stream.write(Buffer.from('\u00e9]\n').subarray(1));
    stream.write('5b6865785d0a', 'hex');
    assert.deepEqual(seen, []);
    await new Promise((resolve) => stream.write('', resolve));
    assert.deepEqual(seen, ['written']);
    assert.throws(() => stream.write(1), { code: 'ERR_INVALID_ARG_TYPE' });
    assert.equal(Object.getOwnPropertyDescriptor(process, name).set, undefined);
  });
}

// Node writes to files here: a pipe it ends is closed for good, which a run's shared output is not
test('pipe leaves process.stdout open, and an ended one takes writes again', async () => {
  const source = Readable.from(['[piped]\n']);
  source.pipe(process.stdout);
  await finished(source);
  assert.equal(process.stdout.writable, true);
  await pipeline(Readable.from(['[pipeline]\n']), process.stdout);
  assert.equal(process.stdout.writable, true);
  const finish = once(process.stderr, 'finish');
  process.stderr.end('[ended]\n');
  await finish;
  await new Promise((resolve, reject) => process.stderr.write('[after]\n', (error) => (error ? reject(error) : resolve())));
});

test('process.stdin gives the lines of the input and then ends', async () => {
  const { createInterface } = require('node:readline');
  assert.ok(process.stdin instanceof Readable);
  assert.deepEqual([process.stdin.fd, process.stdin.readableEnded, process.stdin.isTTY], [0, false, undefined]);
  const lines = [];
  for await (const line of createInterface({ input: process.stdin })) lines.push(line);
  assert.deepEqual(lines, ['one', 'two \u00e9', 'three']);
  assert.equal(process.stdin.readableEnded, true);
});
