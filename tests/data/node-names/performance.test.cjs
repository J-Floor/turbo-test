const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { inspect } = require('node:util');
const { createHistogram, performance, PerformanceObserver, timerify } = require('node:perf_hooks');
const fails = (run) => { try { run(); } catch (error) { return error.code; } return 'nothing thrown'; };

test('the methods of performance are on its class', () => {
  assert.deepStrictEqual(Object.keys(performance), []);
  for (const name of ['now', 'mark', 'measure', 'getEntries', 'clearMarks']) {
    assert.ok(!Object.hasOwn(performance, name) && Object.keys(Performance.prototype).includes(name), name);
  }
  const { now } = Performance.prototype;
  try {
    Performance.prototype.now = () => 7;
    assert.strictEqual(performance.now(), 7);
  } finally { Performance.prototype.now = now; }
  assert.ok(Math.abs(performance.timeOrigin + performance.now() - Date.now()) < 5000);
  const { timeOrigin, eventLoopUtilization } = JSON.parse(JSON.stringify(performance));
  assert.deepStrictEqual([timeOrigin, Object.keys(eventLoopUtilization)], [performance.timeOrigin, ['idle', 'active', 'utilization']]);
});

test('entries and observers have tags', () => {
  const mark = performance.mark('here', { detail: 1 });
  assert.strictEqual(Object.prototype.toString.call(mark), '[object PerformanceMark]');
  const observer = new PerformanceObserver(() => {});
  observer.observe({ entryTypes: ['mark'] });
  assert.strictEqual(inspect(observer), "PerformanceObserver { connected: true, pending: false, entryTypes: [ 'mark' ], buffer: [] }");
  observer.disconnect();
  performance.clearMarks();
});

test('a full buffer of resources is told', async () => {
  const add = (name) => performance.markResourceTiming({ startTime: 1, endTime: 3, encodedBodySize: 0, decodedBodySize: 0 }, name, 'fetch', globalThis, '', { contentType: 'text/x' }, 200);
  let told = 0;
  performance.clearResourceTimings();
  performance.setResourceTimingBufferSize(1);
  performance.onresourcetimingbufferfull = () => { told++; performance.setResourceTimingBufferSize(3); };
  const [first] = [add('a'), add('b')];
  assert.deepStrictEqual([first.contentType, first.renderBlockingStatus, first.duration], ['text/x', 'non-blocking', 2]);
  assert.strictEqual(performance.getEntriesByType('resource').length, 1);
  for (let turn = 0; !told && turn < 200; turn++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.strictEqual(told > 0, true);
  assert.deepStrictEqual(performance.getEntriesByType('resource').slice(0, 2).map(({ name }) => name), ['a', 'b']);
  performance.onresourcetimingbufferfull = null;
  performance.setResourceTimingBufferSize(250);
  performance.clearResourceTimings();
});

test('createHistogram counts as HDR histograms do', () => {
  const histogram = createHistogram();
  for (const value of [1, 5, 1000, 2047, 2048, 2049, 5000, 123456, 9007199254740, 3]) histogram.record(value);
  histogram.record(10n);
  assert.deepStrictEqual([histogram.min, histogram.max, histogram.count, histogram.exceeds, histogram.maxBigInt], [1, 9010841387007, 11, 0, 9010841387007n]);
  assert.deepStrictEqual([histogram.mean.toFixed(3), histogram.stddev.toFixed(2)], ['818776959578.727', '2589200045038.84']);
  assert.deepStrictEqual([...histogram.percentiles], [[0, 1], [50, 2047], [75, 5000], [87.5, 123456], [93.75, 9002251452416], [100, 9002251452416]]);
  assert.strictEqual(histogram.percentile(99), 9010841387007);
  const small = createHistogram({ lowest: 10, highest: 1000, figures: 1 });
  for (const value of [1, 7, 10, 15, 100, 999, 1000, 1500, 5000]) small.record(value);
  assert.deepStrictEqual([small.min, small.max, small.exceeds, small.count, small.mean.toFixed(4)], [0, 1023, 2, 7, '306.8571']);
  histogram.add(small);
  assert.deepStrictEqual([histogram.count, histogram.exceeds, histogram.min], [18, 2, 0]);
  histogram.reset();
  assert.deepStrictEqual([histogram.count, histogram.max, histogram.percentile(50)], [0, 0, 0]);
  histogram.recordDelta();
  histogram.recordDelta();
  assert.ok(histogram.count <= 1);
  assert.deepStrictEqual([() => histogram.record(-1), () => histogram.record('a'), () => histogram.add({}), () => createHistogram({ lowest: 5, highest: 9 }), () => createHistogram({ figures: 6 })].map(fails),
    ['ERR_OUT_OF_RANGE', 'ERR_INVALID_ARG_TYPE', 'ERR_INVALID_ARG_TYPE', 'ERR_OUT_OF_RANGE', 'ERR_OUT_OF_RANGE']);
  timerify(() => {}, { histogram })();
  assert.ok(histogram.count >= 1);
});
