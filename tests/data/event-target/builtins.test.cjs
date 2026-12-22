// The event targets Node has: AbortSignal, MessagePort, performance; and node:events with them.
const assert = require('node:assert/strict');
const events = require('node:events');
const { inspect } = require('node:util');
const { Readable } = require('node:stream');
const test = globalThis.it ?? require('node:test').test;
const later = () => new Promise((resolve) => setImmediate(resolve));

test('an AbortSignal follows the listener rules', () => {
  const controller = new AbortController();
  const { signal } = controller;
  const seen = [];
  const listener = (event) => seen.push(event.type, event.isTrusted, event.target === signal, signal.aborted);
  signal.addEventListener('abort', listener);
  signal.addEventListener('abort', listener);
  signal.addEventListener('other', () => seen.push('other'), { once: true });
  signal.dispatchEvent(new Event('other'));
  signal.dispatchEvent(new Event('other'));
  assert.deepEqual(seen, ['other']);
  controller.abort();
  controller.abort();
  assert.deepEqual(seen, ['other', 'abort', true, true, true]);
  assert.ok(signal instanceof EventTarget);
});

test('an AbortSignal has read-only state', () => {
  const controller = new AbortController();
  const { signal } = controller;
  assert.equal(inspect(controller), 'AbortController { signal: AbortSignal { aborted: false } }');
  assert.deepEqual([Object.keys(signal), signal.onabort, signal.reason], [[], null, undefined]);
  assert.equal(Reflect.set(signal, 'aborted', true), false);
  assert.equal(signal.aborted, false);
  controller.abort();
  assert.deepEqual([signal.reason.name, signal.reason.message], ['AbortError', 'This operation was aborted']);
  assert.throws(() => signal.throwIfAborted(), (error) => error === signal.reason);
  assert.throws(() => new AbortSignal(), { code: 'ERR_ILLEGAL_CONSTRUCTOR', name: 'TypeError', message: 'Illegal constructor' });
  assert.throws(() => AbortSignal.prototype.aborted, { code: 'ERR_INVALID_THIS' });
  assert.throws(() => AbortSignal.timeout('1'), { code: 'ERR_INVALID_ARG_TYPE', message: 'The "delay" argument must be of type number. Received type string (\'1\')' });
  assert.throws(() => AbortSignal.timeout(-1), { code: 'ERR_OUT_OF_RANGE', message: 'The value of "delay" is out of range. It must be >= 0 && <= 4294967295. Received -1' });
});

test('onabort keeps the place it was first set at', () => {
  const controller = new AbortController();
  const { signal } = controller;
  const seen = [];
  signal.onabort = () => seen.push('replaced');
  signal.addEventListener('abort', () => seen.push('listener'));
  signal.onabort = function (event) { seen.push(this === signal, event.type); };
  assert.equal(typeof signal.onabort, 'function');
  controller.abort();
  assert.deepEqual(seen, [true, 'abort', 'listener']);
  const cleared = new AbortController();
  cleared.signal.onabort = () => seen.push('cleared');
  cleared.signal.onabort = null;
  cleared.abort();
  assert.deepEqual([seen.length, cleared.signal.onabort], [3, null]);
});

test('AbortSignal.any aborts before the first listener runs', () => {
  const first = new AbortController(), second = new AbortController();
  const inner = AbortSignal.any([first.signal, second.signal]);
  const outer = AbortSignal.any([inner]);
  const seen = [];
  first.signal.addEventListener('abort', (event) => { seen.push('source', inner.aborted, outer.aborted); event.stopImmediatePropagation(); });
  outer.addEventListener('abort', () => seen.push('outer'));
  inner.addEventListener('abort', () => seen.push('inner'));
  first.abort('why');
  second.abort('late');
  assert.deepEqual(seen.slice(0, 3), ['source', true, true]);
  assert.deepEqual(seen.slice(3).sort(), ['inner', 'outer']);
  assert.deepEqual([inner.reason, outer.reason], ['why', 'why']);
  assert.equal(AbortSignal.any([second.signal]).reason, 'late');
  assert.equal(AbortSignal.any([]).aborted, false);
});

test('performance is an EventTarget', () => {
  const seen = [];
  const listener = () => seen.push(1);
  performance.addEventListener('mine', listener, { once: true });
  performance.addEventListener('mine', listener);
  performance.dispatchEvent(new Event('mine'));
  performance.dispatchEvent(new Event('mine'));
  assert.equal(seen.length, 1);
});

test('a MessagePort gives data to on() and events to addEventListener()', async () => {
  const { port1, port2 } = new MessageChannel();
  const seen = [];
  port1.on('message', (value) => seen.push(value));
  port1.addEventListener('message', (event) => seen.push(event instanceof MessageEvent, event.data, event.target === port1, event.ports.length));
  port1.onmessage = (event) => seen.push(event.type);
  const { port1: sent } = new MessageChannel();
  port2.postMessage('hello', [sent]);
  await new Promise((resolve) => port1.once('message', resolve));
  await later();
  assert.deepEqual(seen, ['hello', true, 'hello', true, 1, 'message']);
  const closed = new Promise((resolve) => port1.on('close', resolve));
  port2.close();
  assert.equal((await closed).type, 'close');
});

test('addEventListener starts a port and the last listener to go stops it', async () => {
  const { port1, port2 } = new MessageChannel();
  const seen = [];
  assert.equal(port1.hasRef(), false);
  const listener = (event) => seen.push(event.data);
  port1.addEventListener('message', listener);
  assert.equal(port1.hasRef(), true);
  port2.postMessage(1);
  while (!seen.length) await later();
  port1.removeEventListener('message', listener);
  assert.equal(port1.hasRef(), false);
  port2.postMessage(2);
  await later(); await later();
  assert.deepEqual(seen, [1]);
  port1.once('message', (value) => seen.push(value));
  while (seen.length < 2) await later();
  assert.deepEqual([seen, port1.hasRef()], [[1, 2], false]);
  port1.close();
});

test('the emitter methods of a MessagePort', () => {
  const { port1 } = new MessageChannel();
  const seen = [];
  const listener = (value) => seen.push(value);
  assert.equal(port1.on('note', listener), port1);
  port1.addListener('note', listener);
  port1.addEventListener('note', (event) => seen.push(event.type, event.detail));
  assert.deepEqual([port1.listenerCount('note'), port1.eventNames().includes('note'), port1.getMaxListeners()], [2, true, 10]);
  assert.deepEqual([port1.emit('note', 5), port1.emit('nothing')], [true, false]);
  assert.deepEqual(seen, [5, 'note', 5]);
  assert.equal(port1.off('note', listener).listenerCount('note'), 1);
  assert.equal(port1.removeAllListeners('note').listenerCount('note'), 0);
  assert.throws(() => port1.emit(1), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.ok(port1 instanceof EventTarget);
  assert.equal(port1.listeners, undefined);
  assert.throws(() => port1.on('note', 1), { code: 'ERR_INVALID_ARG_TYPE' });
  port1.close();
});

test('events.getEventListeners and the listener limits', () => {
  const target = new EventTarget();
  const listener = () => {}, object = { handleEvent() {} };
  target.addEventListener('a', listener);
  target.addEventListener('a', object, { once: true });
  const list = events.getEventListeners(target, 'a');
  assert.deepEqual([list.length, list[0] === listener, list[1] === object, events.getEventListeners(target, 'b')], [2, true, true, []]);
  assert.deepEqual([events.getMaxListeners(target), events.getMaxListeners(new AbortController().signal)], [10, 0]);
  events.setMaxListeners(3, target);
  assert.equal(events.getMaxListeners(target), 3);
  assert.throws(() => events.setMaxListeners(-1, target), { code: 'ERR_OUT_OF_RANGE', message: 'The value of "setMaxListeners" is out of range. It must be >= 0. Received -1' });
  assert.throws(() => events.setMaxListeners(1, {}), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => events.getEventListeners({}, 'a'), { code: 'ERR_INVALID_ARG_TYPE' });
});

test('events.once and events.on take an EventTarget', async () => {
  const target = new EventTarget();
  const event = new Event('go');
  const once = events.once(target, 'go');
  target.dispatchEvent(event);
  const got = await once;
  assert.deepEqual([got.length, got[0] === event, events.getEventListeners(target, 'go').length], [1, true, 0]);
  const controller = new AbortController();
  controller.signal.addEventListener('abort', (given) => given.stopImmediatePropagation());
  const waiting = events.once(target, 'never', { signal: controller.signal });
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError', code: 'ABORT_ERR' });
  assert.equal(events.getEventListeners(target, 'never').length, 0);
  const types = [];
  const iterator = events.on(target, 'step');
  target.dispatchEvent(new Event('step'));
  target.dispatchEvent(new Event('step'));
  for await (const [step] of iterator) if (types.push(step.type) === 2) break;
  assert.deepEqual([types, events.getEventListeners(target, 'step').length], [['step', 'step'], 0]);
  await assert.rejects(async () => events.once({}, 'x'), { code: 'ERR_INVALID_ARG_TYPE' });
});

test('Readable.from holds one item', async () => {
  let made = 0;
  const readable = Readable.from((function* () { while (made < 20) yield ++made; })());
  assert.deepEqual([readable.readableHighWaterMark, Readable.from([1], { highWaterMark: 4 }).readableHighWaterMark], [1, 4]);
  await new Promise((resolve) => readable.once('readable', resolve));
  await later();
  assert.ok(made <= 2, `${made} items were made`);
});
