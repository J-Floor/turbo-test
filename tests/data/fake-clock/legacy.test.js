// Zero-delay timers under jest's fake timers; the legacy ones have no 1 ms step between them.
let count;
function chain(first) {
  count = 0;
  const step = () => { if (++count < 5) setTimeout(step, 0); };
  jest.clearAllTimers();
  setTimeout(step, first);
}
const after = (first, move) => { chain(first); move(); return count; };

test.each([
  [true, { byZero: 5, byTen: 5, next: 5, pending: 1, all: 5 }],
  [false, { byZero: 1, byTen: 1, next: 1, pending: 1, all: 5 }],
])('legacyFakeTimers: %s', (legacyFakeTimers, expected) => {
  jest.useFakeTimers({ legacyFakeTimers });
  expect({
    byZero: after(0, () => jest.advanceTimersByTime(0)),
    byTen: after(10, () => jest.advanceTimersByTime(10)),
    next: after(0, () => jest.advanceTimersToNextTimer()),
    pending: after(0, () => jest.runOnlyPendingTimers()),
    all: after(0, () => jest.runAllTimers()),
  }).toEqual(expected);
  jest.useRealTimers();
});
