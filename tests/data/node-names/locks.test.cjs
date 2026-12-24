const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const dgram = require('node:dgram');
const dns = require('node:dns');
const { once } = require('node:events');
const { locks } = navigator;
const code = (run) => { try { run(); } catch (error) { return error.code; } return 'nothing thrown'; };
const later = (time) => new Promise((resolve) => setTimeout(resolve, time));

test('locks are given in the order in which they were asked for', async () => {
  assert.strictEqual(require('node:worker_threads').locks, locks);
  const log = [];
  const work = (name, options) => locks.request('made-up', options, async () => { log.push(`+${name}`); await later(5); log.push(`-${name}`); return name; });
  const all = [work('a', { mode: 'shared' }), work('b', { mode: 'shared' }), work('c', {}), work('d', { mode: 'shared' })];
  assert.strictEqual(await locks.request('made-up', { ifAvailable: true }, (lock) => lock), null);
  const { held, pending } = await locks.query();
  assert.deepStrictEqual([held.map(({ mode }) => mode), pending.map(({ mode }) => mode)], [['shared', 'shared'], ['exclusive', 'shared']]);
  assert.deepStrictEqual(await Promise.all(all), ['a', 'b', 'c', 'd']);
  assert.deepStrictEqual(log, ['+a', '+b', '-a', '-b', '+c', '-c', '+d', '-d']);
});

test('a lock can be stolen, and waiting for one stopped', async () => {
  const lost = locks.request('stolen', () => new Promise(() => {}));
  const stolen = assert.rejects(lost, { name: 'AbortError' });
  assert.strictEqual(await locks.request('stolen', { steal: true }, () => 7), 7);
  await stolen;
  const stop = new AbortController();
  const hold = locks.request('stopped', () => later(10));
  const waits = locks.request('stopped', { signal: stop.signal }, () => 'never');
  stop.abort();
  await assert.rejects(waits, { name: 'AbortError' });
  await hold;
  await assert.rejects(locks.request('-a', () => 1), { name: 'NotSupportedError' });
  await assert.rejects(locks.request('a', { mode: 'x' }, () => 1), { code: 'ERR_INVALID_ARG_VALUE' });
});

test('datagrams without waiting', async () => {
  const [server, client] = [dgram.createSocket('udp4'), dgram.createSocket('udp4')];
  const { address, port } = server.bindSync({ address: '127.0.0.1' });
  assert.deepStrictEqual([address, port > 0, code(() => server.bindSync())], ['127.0.0.1', true, 'ERR_SOCKET_ALREADY_BOUND']);
  client.connectSync(port, '127.0.0.1');
  assert.strictEqual(client.remoteAddress().port, port);
  client.send('hi');
  assert.strictEqual(String((await once(server, 'message'))[0]), 'hi');
  const other = dgram.createSocket('udp4');
  assert.deepStrictEqual([code(() => other.bindSync({ address: 'localhost' })), code(() => other.bindSync({ address: '192.0.2.7' }))], ['ERR_INVALID_ARG_VALUE', 'EADDRNOTAVAIL']);
  for (const socket of [server, client, other]) socket.close();
});

// (the name server can take long to say that it has no name)
test('the names of an address and a port', { timeout: 60000 }, async () => {
  const { hostname, service } = await dns.promises.lookupService('127.0.0.1', 80);
  assert.ok(hostname.length > 0 && service.length > 0);
  const [error, ...names] = await new Promise((resolve) => dns.lookupService('127.0.0.1', 80, (...answer) => resolve(answer)));
  assert.deepStrictEqual([error, names], [null, [hostname, service]]);
  await assert.rejects(dns.promises.lookupService('192.0.2.1', 80), { syscall: 'getnameinfo', message: /^getnameinfo E\w+$/ });
  const failed = await new Promise((resolve) => dns.lookupService('192.0.2.1', 80, resolve));
  assert.deepStrictEqual([failed.syscall, failed.hostname], ['getnameinfo', '192.0.2.1']);
  assert.deepStrictEqual([code(() => dns.lookupService('a', 80, () => {})), code(() => dns.promises.lookupService('127.0.0.1'))], ['ERR_INVALID_ARG_VALUE', 'ERR_MISSING_ARGS']);
});
