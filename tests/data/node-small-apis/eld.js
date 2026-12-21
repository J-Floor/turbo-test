const { monitorEventLoopDelay } = require('node:perf_hooks');
const failure = (f) => { try { f(); } catch (e) { return [e.name, e.code]; } return 'no error'; };
test('an empty histogram has Node\'s shape and values', () => {
 const h = monitorEventLoopDelay();
 expect([h.count, h.min, h.max, h.exceeds, Number.isNaN(h.mean), Number.isNaN(h.stddev)]).toEqual([0, 9223372036854776000, 0, 0, true, true]);
 expect([h.countBigInt, h.minBigInt, h.maxBigInt, h.exceedsBigInt]).toEqual([0n, 9223372036854775807n, 0n, 0n]);
 expect([...h.percentiles]).toEqual([[100, 0]]);
 expect(h.constructor.name).toBe('ELDHistogram');
 expect(typeof h.reset).toBe('function');
});
test('enable and disable report whether they changed anything', () => {
 const h = monitorEventLoopDelay({ resolution: 5 });
 expect([h.enable(), h.enable(), h.disable(), h.disable()]).toEqual([true, false, true, false]);
});
test('an enabled histogram records the gaps between its ticks in nanoseconds', async () => {
 const h = monitorEventLoopDelay({ resolution: 5 });
 h.enable();
 await new Promise((resolve) => setTimeout(resolve, 80));
 h.disable();
 expect(h.count).toBeGreaterThan(3);
 expect(h.min).toBeGreaterThan(1e6);
 expect(h.max).toBeGreaterThanOrEqual(h.min);
 expect(h.mean).toBeGreaterThanOrEqual(h.min);
 expect(h.mean).toBeLessThanOrEqual(h.max);
 expect(h.stddev).toBeGreaterThanOrEqual(0);
 expect(h.percentile(50)).toBeGreaterThanOrEqual(h.min);
 expect(h.percentile(100)).toBeGreaterThanOrEqual(h.percentile(50));
 expect(typeof h.percentileBigInt(50)).toBe('bigint');
 const keys = [...h.percentiles.keys()];
 expect([keys[0], keys[keys.length - 1]]).toEqual([0, 100]);
  expect(h.countBigInt).toBe(BigInt(h.count));
 expect(Object.keys(h.toJSON())).toEqual(['count', 'min', 'max', 'mean', 'exceeds', 'stddev', 'percentiles']);
 h.reset();
 expect([h.count, h.min, h.max]).toEqual([0, 9223372036854776000, 0]);
});
test('a histogram never disabled is no pending Timeout and does not hold the file', async () => {
 const timeouts = () => process.getActiveResourcesInfo().filter((type) => type === 'Timeout').length;
 const before = timeouts();
 const h = monitorEventLoopDelay({ resolution: 10 });
 h.enable();
 expect(timeouts()).toBe(before);
 await new Promise((resolve) => setTimeout(resolve, 35));
 expect(h.count).toBeGreaterThan(0);
 expect(timeouts()).toBe(before);
});
test('bad options and percentiles are rejected with Node\'s errors', () => {
 const h = monitorEventLoopDelay();
 expect(failure(() => monitorEventLoopDelay({ resolution: 0 }))).toEqual(['RangeError', 'ERR_OUT_OF_RANGE']);
 expect(failure(() => monitorEventLoopDelay({ resolution: 'a' }))).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE']);
 expect(failure(() => monitorEventLoopDelay(1))).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE']);
 expect(failure(() => h.percentile(0))).toEqual(['RangeError', 'ERR_OUT_OF_RANGE']);
 expect(failure(() => h.percentile(101))).toEqual(['RangeError', 'ERR_OUT_OF_RANGE']);
 expect(failure(() => h.percentile('a'))).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE']);
});
