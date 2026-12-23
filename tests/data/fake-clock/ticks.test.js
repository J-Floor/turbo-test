import { expect, test, vi } from 'vitest';
const FAKED = { toFake: ['setTimeout', 'queueMicrotask', 'Date'] };
// the delays, on the fake clock, of zero-delay timers set by `run`
function clock(options = FAKED) {
  vi.useFakeTimers(options);
  const start = Date.now(), ran = [];
  return { ran, zero: () => setTimeout(() => ran.push(Date.now() - start), 0) };
}
const zeroIsDueNow = () => {
  const { ran, zero } = clock();
  zero();
  vi.advanceTimersByTime(0);
  vi.useRealTimers();
  return ran.length === 1;
};
test('a job that throws ends the tick', () => {
  const { ran, zero } = clock();
  queueMicrotask(() => { throw new Error('job'); });
  expect(() => vi.advanceTimersByTime(5)).toThrow('job');
  vi.useRealTimers();
  expect(zeroIsDueNow()).toBe(true);
});
test('so does one of an async tick', async () => {
  clock();
  queueMicrotask(() => { throw new Error('job'); });
  await expect(vi.advanceTimersByTimeAsync(5)).rejects.toThrow('job');
  vi.useRealTimers();
  expect(zeroIsDueNow()).toBe(true);
});
test('a tick still running when the clock is replaced', async () => {
  clock();
  setTimeout(() => {}, 1);
  const left = vi.advanceTimersByTimeAsync(5);
  await new Promise((resolve) => setImmediate(resolve));
  vi.useRealTimers();
  expect(zeroIsDueNow()).toBe(true);
  await left;
});
// [how the clock moves, when the job's timer has run by the end of that]
for (const [name, move, at] of [
  ['advanceTimersToNextTimer', () => vi.advanceTimersToNextTimer(), []],
  ['advanceTimersToNextTimerAsync', () => vi.advanceTimersToNextTimerAsync(), []],
  ['runOnlyPendingTimers', () => vi.runOnlyPendingTimers(), []],
  ['runOnlyPendingTimersAsync', () => vi.runOnlyPendingTimersAsync(), []],
  ['runAllTimers', () => vi.runAllTimers(), [1]],
  ['runAllTimersAsync', () => vi.runAllTimersAsync(), [1]],
  ['advanceTimersByTime', () => vi.advanceTimersByTime(5), [1]],
]) {
  test(`a job after a timer belongs to the tick: ${name}`, async () => {
    const { ran, zero } = clock();
    setTimeout(() => queueMicrotask(zero), 0);
    await move();
    expect(ran).toEqual(at);
    vi.runAllTimers();
    vi.useRealTimers();
    expect(ran).toEqual([1]);
  });
}
test('a tick inside a timer ends the outer one', () => {
  const { ran, zero } = clock();
  setTimeout(() => { vi.advanceTimersByTime(3); zero(); }, 0);
  vi.advanceTimersByTime(10);
  vi.useRealTimers();
  expect(ran).toEqual([3]);
});
