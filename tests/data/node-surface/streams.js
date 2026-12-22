import { it, expect } from 'vitest';
import { duplexPair, addAbortSignal, destroy, isDestroyed, isDisturbed, isErrored, isReadable, isWritable, Readable, PassThrough } from 'node:stream';

const text = async (readable) => {
  let out = '';
  for await (const chunk of readable) out += chunk;
  return out;
};

it('carries each end of a duplex pair to the other', async () => {
  const [a, b] = duplexPair();
  a.end('hi');
  b.end('there');
  expect(await Promise.all([text(b), text(a)])).toEqual(['hi', 'there']);
});

it('finishes a write once the other end reads', async () => {
  const [a, b] = duplexPair({ highWaterMark: 1 });
  const done = [];
  a.write('one', () => done.push('one'));
  a.write('', () => done.push('empty'));
  await new Promise((resolve) => setImmediate(resolve));
  const early = done.length;
  b.resume();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect([early, done]).toEqual([0, ['one', 'empty']]);
});

it('reports the state of a stream', async () => {
  const s = new PassThrough();
  expect([isReadable(s), isWritable(s), isDestroyed(s), isErrored(s), isDisturbed(s)]).toEqual([true, true, false, false, false]);
  expect([isReadable({}), isWritable({}), isDestroyed({})]).toEqual([null, null, null]);
  destroy(s);
  await new Promise((resolve) => s.on('error', resolve));
  expect([isReadable(s), isWritable(s), isDestroyed(s), isErrored(s)]).toEqual([false, false, true, true]);
});

it('destroys a stream when its signal aborts', async () => {
  const controller = new AbortController();
  const s = addAbortSignal(controller.signal, new Readable({ read() {} }));
  const failed = new Promise((resolve) => s.on('error', resolve));
  controller.abort();
  expect((await failed).name).toBe('AbortError');
  expect(() => addAbortSignal({}, s)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }));
});
