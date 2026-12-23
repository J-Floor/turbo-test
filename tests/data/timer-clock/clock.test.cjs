const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');

const work = (ms) => { for (const end = performance.now() + ms; performance.now() < end;); };
const turn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('a chain of short timers with work in each does not hold up a timer that is due', async () => {
  for (const step of [0, 1]) {
    let fired = false;
    setTimeout(() => { fired = true; }, 40);
    let steps = 0;
    while (!fired) { await turn(step); work(5); steps++; }
    assert.ok(steps <= 14, `${steps} steps of 5 ms before a timer of 40 ms`);
  }
});

test('timers run in the order of their times, also after work', async () => {
  const order = [];
  setTimeout(() => order.push('30'), 30);
  work(25);
  setTimeout(() => order.push('25 + 10'), 10);
  setTimeout(() => order.push('25 + 1'), 1);
  await turn(60);
  assert.deepStrictEqual(order, ['25 + 1', '30', '25 + 10']);
});

test('an interval keeps its pace beside the chain', async () => {
  let ticks = 0;
  const interval = setInterval(() => { ticks++; }, 20);
  for (const end = performance.now() + 200; performance.now() < end;) { await turn(0); work(4); }
  clearInterval(interval);
  assert.ok(ticks >= 5, `${ticks} ticks of 20 ms in 200 ms`);
});

test('a wait takes the time it asks for', async () => {
  const start = performance.now();
  await turn(50);
  assert.ok(performance.now() - start >= 48);
});
