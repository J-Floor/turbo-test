import { afterEach, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest';

it('two failures', () => {
  expect.soft(1).toBe(2);
  expect.soft({ a: 1 }).toEqual({ a: 2 });
  expect.soft(3).toBe(3);
});
it('then a thrown one', () => {
  expect.soft('a').toBe('b');
  throw new TypeError('thrown');
});
it('then a hard assertion', () => {
  expect.soft('a', 'with a message').toBe('b');
  expect(1).toBe(3);
});
it('with an assertion count', () => {
  expect.assertions(3);
  expect.soft(1).toBe(2);
});
let round = 0;
it('fails, then passes', { retry: 2 }, () => {
  round++;
  if (round < 3) { expect.soft(round).toBe(0); expect.soft(round).toBe(-1); }
});
it('fails in each retry', { retry: 1 }, () => {
  expect.soft(1).toBe(10);
  expect.soft(1).toBe(11);
});
let turn = 0;
it('fails in one repeat', { repeats: 2 }, () => { if (turn++ === 1) { expect.soft('x').toBe('y'); expect.soft('x').toBe('z'); } });
describe('concurrent', () => {
  for (const n of [1, 2, 3]) {
    it.concurrent(`number ${n}`, async ({ expect }) => {
      expect.soft(n).toBe(0);
      await new Promise((resolve) => setTimeout(resolve, 4 - n));
      expect.soft(n).toBe(-1);
      if (n === 3) throw new Error('third');
    });
  }
});
describe('hooks', () => {
  beforeEach(() => { expect.soft('before').toBe('b'); });
  afterEach(() => { expect.soft('after').toBe('a'); expect.soft('after').toBe('c'); });
  it('passes by itself', () => {});
  it('fails too', () => { expect.soft(1).toBe(2); });
});
it('handlers', () => {
  const seen = [];
  onTestFailed(({ task }) => { if (task.result.errors.length !== 2) throw new Error(`${task.result.errors.length} errors`); expect.soft(seen).toEqual(['finished']); });
  onTestFinished(({ task }) => { seen.push('finished', task.result.state); });
  expect.soft(1).toBe(2);
  expect.soft(1).toBe(3);
});
it('sees its state', ({ task }) => {
  expect.soft(1).toBe(2);
  expect(task.result.state).toBe('fail');
  expect(task.result.errors.length).toBe(1);
});
it('promises', async () => {
  await expect.soft(Promise.resolve(1)).resolves.toBe(2);
  await expect.soft(Promise.reject(new Error('no'))).resolves.toBe(2);
  await expect.soft(Promise.resolve(1)).rejects.toThrow('x');
  await expect.soft(Promise.reject(new Error('no'))).rejects.toThrow('yes');
});
expect.extend({
  toBeOdd: (value) => ({ pass: value % 2 === 1, message: () => `${value} is even`, actual: value, expected: 'odd' }),
  async toBeLate(value) { await null; return { pass: false, message: () => `${value} is late` }; },
});
it('own matchers', async () => {
  expect.soft(2).toBeOdd();
  await expect.soft(2).toBeLate();
  expect.soft(4).toBeOdd();
});
it('throwing and chai', () => {
  expect.soft(() => {}).toThrow('x');
  expect.soft(() => { throw new Error('one'); }).throws('two');
  expect.soft(1).to.equal(2);
});
it('snapshots', () => {
  expect.soft({ a: 1 }).toMatchInlineSnapshot(`"other"`);
  expect.soft(1).not.toBe(1);
});
it.fails('is expected to fail', () => { expect.soft(1).toBe(2); expect.soft(1).toBe(3); });
it('is skipped after a failure', ({ skip }) => { expect.soft(1).toBe(2); skip('enough'); });
it('throws an AggregateError', () => { throw new AggregateError([new Error('first'), new TypeError('second')], 'both'); });
it('throws a list', () => { throw [new Error('first'), 'second']; });
it('one failure', () => { expect.soft(1).toBe(2); });
it('passes', () => { expect.soft(1).toBe(1); });
