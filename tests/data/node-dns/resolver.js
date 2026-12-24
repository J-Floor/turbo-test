import { it, expect } from 'vitest';
import dns, { Resolver as CallbackResolver } from 'node:dns';
import { Resolver } from 'node:dns/promises';

// the test's own server: the records below, whatever name is asked
const server = '127.0.0.1:' + process.env.DNS_PORT;
const resolver = new Resolver();
resolver.setServers([server]);

it('reads every record type', async () => {
  expect(await resolver.resolve4('host.test')).toEqual(['192.0.2.1']);
  expect(await resolver.resolve4('host.test', { ttl: true })).toEqual([{ address: '192.0.2.1', ttl: 300 }]);
  expect(await resolver.resolve6('host.test')).toEqual(['2001:db8::1']);
  expect(await resolver.resolveTxt('host.test')).toEqual([['ab', 'cd']]);
  expect(await resolver.resolveMx('host.test')).toEqual([{ exchange: 'mx.host.test', priority: 10 }]);
  expect(await resolver.resolveSrv('host.test')).toEqual([{ name: 'svc.host.test', port: 80, priority: 1, weight: 2 }]);
  expect(await resolver.resolveCname('host.test')).toEqual(['alias.host.test']);
  expect(await resolver.resolveNs('host.test')).toEqual(['ns.host.test']);
  const [{ data, ...tlsa }] = await resolver.resolveTlsa('host.test');
  expect([tlsa, Buffer.from(data).toString('hex')]).toEqual([{ certUsage: 3, selector: 1, match: 1 }, 'abcd']);
  expect(await resolver.resolveCaa('host.test')).toEqual([{ critical: 0, issue: 'ca.test' }]);
  expect(await resolver.resolvePtr('host.test')).toEqual(['ptr.host.test']);
  expect(await resolver.resolveSoa('host.test')).toEqual({ nsname: 'ns.host.test', hostmaster: 'admin.host.test', serial: 1, refresh: 2, retry: 3, expire: 4, minttl: 5 });
  expect(await resolver.resolveNaptr('host.test')).toEqual([{ flags: 's', service: 'sip', regexp: '', replacement: 'svc.host.test', order: 1, preference: 2 }]);
  expect(await resolver.resolve('host.test', 'MX')).toHaveLength(1);
  expect(await resolver.reverse('192.0.2.7')).toEqual(['ptr.host.test']);
  expect(await resolver.reverse('2001:db8::7')).toEqual(['ptr.host.test']);
});

it('asks again over TCP after a truncated reply', async () => {
  expect(await resolver.resolve4('big.test')).toEqual(['192.0.2.1']);
});

it("fails with Node's codes", async () => {
  await expect(resolver.resolve4('missing.test')).rejects.toMatchObject({ code: 'ENOTFOUND', syscall: 'queryA', hostname: 'missing.test', message: 'queryA ENOTFOUND missing.test' });
  await expect(resolver.resolve4('empty.test')).rejects.toMatchObject({ code: 'ENODATA' });
  await expect(resolver.resolveMx('refused.test')).rejects.toMatchObject({ code: 'EREFUSED', syscall: 'queryMx' });
  const impatient = new Resolver({ timeout: 50, tries: 1 });
  impatient.setServers([server]);
  await expect(impatient.resolve4('slow.test')).rejects.toMatchObject({ code: 'ETIMEOUT' });
});

it('cancels the queries that are out', async () => {
  const cancelled = new Resolver();
  cancelled.setServers([server]);
  const query = cancelled.resolve4('slow.test');
  setTimeout(() => cancelled.cancel(), 20);
  await expect(query).rejects.toMatchObject({ code: 'ECANCELLED' });
});

it('answers callbacks, for a Resolver and for the module', async () => {
  const own = new CallbackResolver();
  own.setServers([server]);
  dns.setServers([server]);
  const ask = (target, method, ...args) => new Promise((resolve, reject) => target[method](...args, (error, value) => (error ? reject(error) : resolve(value))));
  expect(await ask(own, 'resolve4', 'host.test')).toEqual(['192.0.2.1']);
  expect(await ask(own, 'resolve', 'host.test', 'TXT')).toEqual([['ab', 'cd']]);
  expect(await ask(dns, 'resolve', 'host.test')).toEqual(['192.0.2.1']);
  expect(await dns.promises.resolveNs('host.test')).toEqual(['ns.host.test']);
  await expect(ask(dns, 'resolve4', 'missing.test')).rejects.toMatchObject({ code: 'ENOTFOUND' });
});

it('checks its arguments and keeps its servers', () => {
  const own = new CallbackResolver();
  own.setServers(['[::1]:5353', '::1', '192.0.2.53:53']);
  expect(own.getServers()).toEqual(['[::1]:5353', '::1', '192.0.2.53']);
  own.setLocalAddress('127.0.0.1', '::1');
  expect(() => own.setServers(['x'])).toThrow(expect.objectContaining({ code: 'ERR_INVALID_IP_ADDRESS', message: 'Invalid IP address: x' }));
  expect(() => own.resolve('a', 'BAD', () => {})).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }));
  expect(() => own.resolve4(1, () => {})).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }));
  expect(() => own.reverse('nope', () => {})).toThrow(expect.objectContaining({ code: 'EINVAL', syscall: 'getHostByAddr' }));
  expect(new Resolver().getServers().length).toBeGreaterThan(0);
  expect([dns.NOTFOUND, dns.getDefaultResultOrder()]).toEqual(['ENOTFOUND', 'verbatim']);
});

it('settles a query to a link-local server with a zone', async () => {
  const zoned = new Resolver({ timeout: 50, tries: 1 });
  zoned.setServers(['fe80::1%no-such-interface']);
  await expect(zoned.resolve4('host.test')).rejects.toMatchObject({ syscall: 'queryA' });
});

it('refuses a record of the wrong length', async () => {
  await expect(resolver.resolve4('short.test')).rejects.toMatchObject({ code: 'EBADRESP' });
});
