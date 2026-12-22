// Event and EventTarget as in Node: the listener rules, the event's state and the errors.
const assert = require('node:assert/strict');
const { inspect } = require('node:util');
const { setMaxListeners, getEventListeners } = require('node:events');
const test = globalThis.it ?? require('node:test').test;

// a target, what its listeners noted, and a way to dispatch on it
function setup(type = 'ping') {
  const target = new EventTarget();
  const seen = [];
  const note = (name) => () => { seen.push(name); };
  return { target, seen, note, fire: (init) => target.dispatchEvent(new Event(type, init)) };
}
const failure = (code, name, message) => ({ code, name, message });

test('once listeners run one time and may be added again', () => {
  const { target, seen, note, fire } = setup();
  const listener = note('once');
  target.addEventListener('ping', listener, { once: true });
  fire(); fire();
  target.addEventListener('ping', listener, { once: true });
  fire();
  assert.deepEqual(seen, ['once', 'once']);
  assert.equal(getEventListeners(target, 'ping').length, 0);
});

test('a once listener is gone before it runs', () => {
  const { target, fire } = setup();
  let calls = 0;
  target.addEventListener('ping', () => { calls++; if (calls < 3) target.dispatchEvent(new Event('ping')); }, { once: true });
  fire();
  assert.equal(calls, 1);
});

test('a listener is one per type and capture', () => {
  const { target, seen, note, fire } = setup();
  const listener = note('x');
  target.addEventListener('ping', listener);
  target.addEventListener('ping', listener, { once: true });
  target.addEventListener('ping', listener, { capture: false, passive: true });
  target.addEventListener('ping', listener, true);
  target.addEventListener('ping', listener, { capture: true });
  fire();
  assert.equal(seen.length, 2);
  target.removeEventListener('ping', listener);
  fire();
  assert.equal(seen.length, 3);
  target.removeEventListener('ping', listener, { capture: true });
  fire();
  assert.equal(seen.length, 3);
});

test('stopImmediatePropagation keeps the later listeners from running', () => {
  const { target, seen, note, fire } = setup();
  target.addEventListener('ping', (event) => { seen.push('first'); event.stopImmediatePropagation(); seen.push(event.cancelBubble); });
  target.addEventListener('ping', note('second'));
  assert.equal(fire(), true);
  assert.deepEqual(seen, ['first', true]);
  const other = setup();
  other.target.addEventListener('ping', (event) => event.stopPropagation());
  other.target.addEventListener('ping', other.note('still'));
  other.fire();
  assert.deepEqual(other.seen, ['still']);
});

test('the signal option removes the listener', () => {
  const { target, seen, note, fire } = setup();
  const controller = new AbortController();
  target.addEventListener('ping', note('kept'));
  target.addEventListener('ping', note('signalled'), { signal: controller.signal });
  target.addEventListener('ping', note('captured'), { signal: controller.signal, capture: true });
  fire();
  controller.abort();
  fire();
  target.addEventListener('ping', note('late'), { signal: controller.signal });
  target.addEventListener('ping', note('aborted'), { signal: AbortSignal.abort() });
  fire();
  assert.deepEqual(seen, ['kept', 'signalled', 'captured', 'kept', 'kept']);
});

test('a listener of the signal cannot keep the others from being removed', () => {
  const { target, seen, note, fire } = setup();
  const controller = new AbortController();
  controller.signal.addEventListener('abort', (event) => event.stopImmediatePropagation());
  controller.signal.addEventListener('abort', note('not told'));
  target.addEventListener('ping', note('removed'), { signal: controller.signal });
  controller.abort();
  fire();
  assert.deepEqual(seen, []);
});

test('objects with handleEvent, read when the event comes', async () => {
  const { target, seen, fire } = setup();
  const listener = {};
  target.addEventListener('ping', listener);
  target.addEventListener('ping', listener);
  fire();
  listener.handleEvent = function (event) { seen.push(this === listener, event.type); };
  fire();
  await null;
  assert.deepEqual(seen, [true, 'ping']);
  target.removeEventListener('ping', listener);
  fire();
  assert.equal(seen.length, 2);
});

test('a null listener does nothing', async () => {
  const { target, fire } = setup();
  const warning = new Promise((resolve) => process.once('warning', resolve));
  assert.equal(target.addEventListener('ping', null), undefined);
  target.removeEventListener('ping', undefined);
  assert.equal(fire(), true);
  const { name, message } = await warning;
  assert.deepEqual([name, message], ['AddEventListenerArgumentTypeWarning', 'addEventListener called with null which has no effect.']);
});

test('listeners added and removed while an event is dispatched', () => {
  const { target, seen, note, fire } = setup();
  const removed = note('removed'), last = note('last');
  const late = () => { seen.push('late'); target.addEventListener('ping', last); };
  target.addEventListener('ping', () => { seen.push('first'); target.removeEventListener('ping', removed); target.addEventListener('ping', late); });
  target.addEventListener('ping', removed);
  target.addEventListener('ping', note('third'));
  fire();
  assert.deepEqual(seen, ['first', 'third', 'late']);
  seen.length = 0;
  fire();
  assert.deepEqual(seen, ['first', 'third', 'late', 'last']);
});

test('preventDefault counts for a cancelable event outside passive listeners', () => {
  const { target, fire } = setup();
  const states = [];
  target.addEventListener('ping', (event) => { event.preventDefault(); states.push(event.defaultPrevented, event.returnValue); });
  assert.equal(fire(), true);
  assert.equal(fire({ cancelable: true }), false);
  assert.deepEqual(states, [false, true, true, false]);
  const passive = setup();
  passive.target.addEventListener('ping', (event) => { event.preventDefault(); event.returnValue = false; }, { passive: true });
  assert.equal(passive.fire({ cancelable: true }), true);
  const legacy = new Event('a', { cancelable: true });
  legacy.returnValue = true;
  assert.equal(legacy.defaultPrevented, false);
  legacy.returnValue = false;
  assert.equal(legacy.defaultPrevented, true);
});

test('the state of an event before, during and after its dispatch', () => {
  const { target } = setup();
  const event = new Event('ping', { bubbles: true, composed: true });
  const state = () => [event.target, event.srcElement, event.currentTarget, event.eventPhase, event.composedPath()];
  assert.deepEqual(state(), [null, null, null, 0, []]);
  let during, self;
  target.addEventListener('ping', function (given) { during = state(); self = [this, given]; });
  target.dispatchEvent(event);
  [target, target, target, 2].forEach((value, index) => assert.equal(during[index], value));
  assert.equal(during[4][0], target);
  assert.deepEqual([self[0] === target, self[1] === event], [true, true]);
  assert.deepEqual([event.target === target, event.currentTarget, event.eventPhase, event.composedPath()], [true, null, 0, []]);
  assert.deepEqual([event.bubbles, event.composed, event.cancelable, event.isTrusted], [true, true, false, false]);
  assert.ok(event.timeStamp > 0 && event.timeStamp <= performance.now());
  assert.ok(new Event('later').timeStamp >= event.timeStamp);
  assert.deepEqual([Event.NONE, Event.CAPTURING_PHASE, Event.AT_TARGET, Event.BUBBLING_PHASE], [0, 1, 2, 3]);
  assert.equal(Reflect.set(event, 'type', 'other'), false);
  assert.equal(event.type, 'ping');
});

test('an event can be dispatched again, but not while it is dispatched', () => {
  const { target } = setup();
  const errors = [];
  const event = new Event('ping');
  const other = new EventTarget();
  target.addEventListener('ping', (given) => {
    given.initEvent('changed');
    try { other.dispatchEvent(given); } catch (error) { errors.push(error); }
  });
  target.dispatchEvent(event);
  target.dispatchEvent(event);
  assert.equal(errors.length, 2);
  assert.deepEqual([errors[0].name, errors[0].code, errors[0].message], ['Error', 'ERR_EVENT_RECURSION', 'The event "ping" is already being dispatched']);
  event.initEvent('changed', true, true);
  assert.deepEqual([event.type, event.bubbles, event.cancelable], ['changed', true, true]);
});

test('subclasses of Event and EventTarget', () => {
  class Counter extends EventTarget {
    count = 0;
    add(amount) { this.count += amount; return this.dispatchEvent(new Added(amount)); }
  }
  class Added extends Event {
    constructor(amount) { super('added', { cancelable: true }); this.amount = amount; }
  }
  const counter = new Counter();
  counter.addEventListener('added', function (event) { if (event.amount > 1) event.preventDefault(); assert.equal(this, counter); });
  assert.deepEqual([counter.add(1), counter.add(2), counter.count], [true, false, 3]);
  assert.ok(new Added(1) instanceof Event && counter instanceof EventTarget);
  assert.equal(inspect(counter), 'Counter {}');
  assert.match(inspect(new Added(1)), /^Added \{\n  type: 'added',\n  defaultPrevented: false,\n  cancelable: true,\n  timeStamp: [\d.]+\n\}$/);
  assert.equal(new CustomEvent('c', { detail: 4 }).detail, 4);
});

test('arguments are checked as in Node', () => {
  const target = new EventTarget();
  const listener = () => {};
  const both = failure('ERR_MISSING_ARGS', 'TypeError', 'The "type" and "listener" arguments must be specified');
  assert.throws(() => target.addEventListener('a'), both);
  assert.throws(() => target.removeEventListener('a'), both);
  assert.throws(() => target.addEventListener('a', 1), failure('ERR_INVALID_ARG_TYPE', 'TypeError', 'The "listener" argument must be an instance of EventListener. Received type number (1)'));
  assert.throws(() => target.addEventListener('a', listener, 1), failure('ERR_INVALID_ARG_TYPE', 'TypeError', 'The "options" argument must be of type object. Received type number (1)'));
  for (const [signal, received] of [[1, 'type number (1)'], [null, 'null']]) {
    assert.throws(() => target.addEventListener('a', listener, { signal }), failure('ERR_INVALID_ARG_TYPE', 'TypeError', `The "options.signal" property must be an instance of AbortSignal. Received ${received}`));
  }
  assert.throws(() => target.addEventListener(Symbol('a'), listener), failure('ERR_INVALID_ARG_TYPE', 'TypeError', 'Value is a Symbol and cannot be converted to a string.'));
  assert.throws(() => target.dispatchEvent(), failure('ERR_MISSING_ARGS', 'TypeError', 'The "event" argument must be specified'));
  assert.throws(() => target.dispatchEvent({ type: 'a' }), failure('ERR_INVALID_ARG_TYPE', 'TypeError', 'The "event" argument must be an instance of Event. Received an instance of Object'));
  assert.throws(() => new Event(), failure('ERR_MISSING_ARGS', 'TypeError', 'The "type" argument must be specified'));
  assert.throws(() => new Event('a', 1), failure('ERR_INVALID_ARG_TYPE', 'TypeError', 'The "options" argument must be of type object. Received type number (1)'));
  assert.throws(() => EventTarget.prototype.addEventListener.call({}, 'a', listener), failure('ERR_INVALID_THIS', 'TypeError', 'Value of "this" must be of type EventTarget'));
  assert.throws(() => Event.prototype.type, failure('ERR_INVALID_THIS', 'TypeError', 'Value of "this" must be of type Event'));
  assert.equal(new Event(null).type, 'null');
});

test('what a target and an event look like', () => {
  const target = new EventTarget(), event = new Event('a');
  assert.equal(inspect(target), 'EventTarget {}');
  assert.equal(inspect([[[target]]]), '[ [ [ EventTarget ] ] ]');
  assert.equal(String(target) + String(event), '[object EventTarget][object Event]');
  assert.deepEqual([Object.keys(target), Object.keys(event)], [[], []]);
  assert.deepEqual(Object.keys(EventTarget.prototype), ['addEventListener', 'removeEventListener', 'dispatchEvent']);
  assert.deepEqual([EventTarget.length, EventTarget.prototype.addEventListener.length, EventTarget.prototype.dispatchEvent.length], [0, 2, 1]);
  assert.deepEqual(event, event);
  assert.notDeepEqual(new Event('a'), new Event('b'));
});

test('more listeners than the limit give one warning', async () => {
  const target = new EventTarget();
  setMaxListeners(1, target);
  const warnings = [];
  const listen = (warning) => { if (warning.target === target) warnings.push(warning); };
  process.on('warning', listen);
  for (let index = 0; index < 4; index++) target.addEventListener('full', () => {});
  await new Promise((resolve) => setImmediate(resolve));
  process.off('warning', listen);
  assert.equal(warnings.length, 1);
  assert.deepEqual([warnings[0].name, warnings[0].type, warnings[0].count], ['MaxListenersExceededWarning', 'full', 2]);
  assert.equal(warnings[0].message, 'Possible EventTarget memory leak detected. 2 full listeners added to EventTarget. MaxListeners is 1. Use events.setMaxListeners() to increase limit');
});
