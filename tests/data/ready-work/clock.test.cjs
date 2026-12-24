const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');

// (the file touches nothing real, so the clock can jump over the waits)
test('a wait takes its own time and not twice that', async () => {
  const times = [];
  for (let run = 0; run < 5; run += 1) {
    const start = performance.now();
    await new Promise((resolve) => setTimeout(resolve, 100));
    times.push(performance.now() - start);
  }
  const [least, , middle] = times.sort((a, b) => a - b);
  assert.ok(least > 98 && middle < 150, times.join(' '));
});
