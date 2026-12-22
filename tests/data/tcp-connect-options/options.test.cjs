const test = globalThis.it ?? require('node:test').test; const assert = require('node:assert/strict');
const net = require('node:net'), http = require('node:http'), { performance, PerformanceObserver } = require('node:perf_hooks');
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const once = (e, n) => new Promise((ok, no) => { e.once(n, (...a) => ok(a)); if (n !== 'error') e.once('error', no); });
const echo = async (run) => { const s = net.createServer((c) => { c.on('error', () => {}); c.pipe(c); }); try { return await run(await listen(s)); } finally { s.close(); } };
test('connect takes null for options that are not given', () => echo(async (port) => {
  const c = net.connect({ port, host: '127.0.0.1', localAddress: null, localPort: null, lookup: null, signal: null, onread: null, path: null }); await once(c, 'connect'); c.end('x'); assert.equal(String((await once(c, 'data'))[0]), 'x');
}));
test('connect resolves the host with lookup', () => echo(async (port) => {
  const asked = []; const lookup = (host, options, done) => { asked.push(host); setImmediate(() => { if (options.all) done(null, [{ address: '127.0.0.1', family: 4 }]); else done(null, '127.0.0.1', 4); }); };
  const c = net.connect({ port, host: 'made-up.example', lookup }); const seen = []; c.on('lookup', (...a) => seen.push(a)); await once(c, 'connect'); c.destroy();
  assert.deepEqual(asked, ['made-up.example']); assert.deepEqual(seen, [[null, '127.0.0.1', 4, 'made-up.example']]);
}));
test('a failing lookup is the socket\'s error', async () => {
  const c = net.connect({ port: 1, host: 'made-up.example', lookup: (h, o, done) => done(Object.assign(new Error('no such host'), { code: 'ENOTFOUND' })) }); const [e] = await once(c, 'error').catch((e) => [e]); assert.equal(e.code, 'ENOTFOUND');
});
test('an abort signal destroys the socket', () => echo(async (port) => {
  const a = new AbortController(); const c = net.connect({ port, host: '127.0.0.1', signal: a.signal }); await once(c, 'connect'); setImmediate(() => a.abort()); const [e] = await new Promise((r) => c.once('error', (e) => r([e]))); assert.equal(e.name, 'AbortError'); assert.equal(c.destroyed, true);
}));
test('an address as host needs no lookup', () => echo(async (port) => {
  const c = net.connect({ port, host: '127.0.0.1', lookup: () => { throw new Error('asked'); } }); await once(c, 'connect'); c.destroy();
}));
test('listen takes backlog and exclusive', async () => { const s = net.createServer(); s.listen({ port: 0, host: '127.0.0.1', backlog: 5, exclusive: true }); await once(s, 'listening'); s.close(); const h = http.createServer(); h.listen(0, '127.0.0.1', 5); await once(h, 'listening'); h.close(); });
test('performance.markResourceTiming', async () => {
  const seen = []; const o = new PerformanceObserver((l) => seen.push(...l.getEntries())); o.observe({ entryTypes: ['resource'] });
  const t = { startTime: 1, redirectStartTime: 0, redirectEndTime: 0, postRedirectStartTime: 1, finalServiceWorkerStartTime: 0, finalNetworkRequestStartTime: 2, finalNetworkResponseStartTime: 3, endTime: 4, encodedBodySize: 5, decodedBodySize: 6, finalConnectionTimingInfo: null };
  const e = performance.markResourceTiming(t, 'http://example.com/', 'fetch', globalThis, '', {}, 200, '');
  assert.equal(e.entryType, 'resource'); assert.equal(e.name, 'http://example.com/'); assert.equal(e.initiatorType, 'fetch'); assert.equal(e.startTime, 1); assert.equal(e.duration, 3); assert.equal(e.responseStatus, 200); assert.equal(e.transferSize, 305); assert.equal(e.encodedBodySize, 5);
  assert.equal(performance.getEntriesByType('resource').length, 1); await new Promise((r) => setTimeout(r, 20)); assert.equal(seen.length, 1); o.disconnect(); performance.clearResourceTimings(); assert.equal(performance.getEntriesByType('resource').length, 0); assert.equal(performance.setResourceTimingBufferSize(300), undefined);
});
const closedPort = async () => { const s = net.createServer(); const port = await listen(s); await new Promise((r) => s.close(r)); return port; };
const addresses = (...all) => (host, options, done) => done(null, all.map((address) => ({ address, family: 4 })));
const failure = (c) => new Promise((r) => c.once('error', r));
test('the next address is tried when one fails at once, and all errors are told', () => echo(async (port) => {
  const c = net.connect({ port, host: 'made-up.example', lookup: addresses('240.0.0.1', '127.0.0.1') }); await once(c, 'connect'); c.destroy();
  const dead = await closedPort(), both = await failure(net.connect({ port: dead, host: 'made-up.example', lookup: addresses('127.0.0.1', '127.0.0.2') }));
  assert.equal(both.name, 'AggregateError'); assert.equal(both.code, 'ECONNREFUSED'); assert.deepEqual(both.errors.map((e) => [e.message, e.address, e.port]), ['127.0.0.1', '127.0.0.2'].map((a) => [`connect ECONNREFUSED ${a}:${dead}`, a, dead]));
  const one = await failure(net.connect({ port: dead, lookup: (host, options, done) => { assert.equal(host, 'localhost'); addresses('127.0.0.1')(host, options, done); } })); assert.equal(one.message, `connect ECONNREFUSED 127.0.0.1:${dead}`); assert.equal(one.errors, undefined);
}));
test('a signal closes a listening server', async () => {
  const seen = [], stop = new AbortController(), s = net.createServer(); s.on('close', () => seen.push('close')); s.listen({ port: 0, signal: stop.signal }, () => { seen.push('listening'); stop.abort(); }); await once(s, 'close');
  const early = net.createServer(); early.on('listening', () => seen.push('early')); early.listen({ port: 0, signal: AbortSignal.abort() }); await once(early, 'close'); assert.deepEqual(seen, ['listening', 'close']);
});
test('arguments of the wrong type', async () => {
  for (const bad of [{ lookup: 'x' }, { signal: 'x' }]) assert.throws(() => net.connect({ port: 1, ...bad }), { code: 'ERR_INVALID_ARG_TYPE' }); assert.throws(() => net.createServer().listen({ port: 0, signal: 'x' }), { code: 'ERR_INVALID_ARG_TYPE' });
  const s = net.createServer(); s.listen(0, 5); await once(s, 'listening'); s.close();
});
test('PerformanceObserver keeps to one kind of observation', () => {
  assert.equal(globalThis.PerformanceObserver, PerformanceObserver); const o = new PerformanceObserver(() => {}); o.observe({ type: 'mark' }); assert.throws(() => o.observe({ entryTypes: ['mark'] }), { name: 'InvalidModificationError' }); o.disconnect(); o.observe({ entryTypes: ['mark'] }); o.disconnect();
  assert.throws(() => o.observe({ entryTypes: 'mark' }), { code: 'ERR_INVALID_ARG_TYPE' });
});
