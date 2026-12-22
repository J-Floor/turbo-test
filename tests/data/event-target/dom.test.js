// A DOM environment brings its own EventTarget; Node's objects keep Node's.
const { performance: nodePerformance } = require('node:perf_hooks');
const { MessageChannel: NodeChannel } = require('node:worker_threads');

const counted = (target, event) => {
  const seen = [];
  const listener = () => seen.push('called');
  target.addEventListener('mine', listener, { once: true });
  target.addEventListener('mine', listener);
  target.addEventListener('mine', () => seen.push('again'));
  target.dispatchEvent(event());
  target.dispatchEvent(event());
  return seen;
};
const rules = ['called', 'again', 'again'];

test('the targets of the DOM', () => {
  const targets = [new EventTarget(), document.createElement('p'), new AbortController().signal, new FileReader(), window];
  for (const target of targets) {
    expect(counted(target, () => new Event('mine'))).toEqual(rules);
    expect(target instanceof EventTarget).toBe(true);
  }
});

test('the targets of Node', () => {
  const { port1 } = new NodeChannel();
  const events = [];
  nodePerformance.addEventListener('mine', (event) => events.push(event));
  expect(() => nodePerformance.dispatchEvent({ type: 'mine' })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }));
  expect(events).toEqual([]);
  expect(typeof port1.addEventListener).toBe('function');
});

test('an event stops in a FileReader and its attribute keeps its place', async () => {
  const reader = new FileReader();
  const seen = [];
  reader.onload = () => seen.push('replaced');
  reader.addEventListener('load', (event) => { seen.push(event.target === reader, event.loaded); event.stopImmediatePropagation(); });
  reader.addEventListener('load', () => seen.push('not reached'));
  reader.onload = function (event) { seen.push(this === reader, event.type); };
  await new Promise((resolve) => { reader.onloadend = resolve; reader.readAsText(new Blob(['text'])); });
  expect(seen).toEqual([true, 'load', true, expect.any(Number)]);
  expect(reader.result).toBe('text');
});
