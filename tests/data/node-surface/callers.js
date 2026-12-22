import { it, expect } from 'vitest';
import url from 'node:url';
import http from 'node:http';
import v8 from 'node:v8';
import module from 'node:module';
import { duplexPair } from 'node:stream';

it('lets a caller build and recognise a legacy URL', () => {
  // what parseurl (express, connect, serve-static, finalhandler) does
  const made = url.Url !== undefined ? new url.Url() : {};
  expect(made).toBeInstanceOf(url.Url);
  expect(Object.keys(made)).toEqual(['protocol', 'slashes', 'auth', 'host', 'port', 'hostname', 'hash', 'search', 'query', 'pathname', 'path', 'href']);
  expect(url.parse('/a?b')).toBeInstanceOf(url.Url);
});

it('resolves references as url.resolve does', () => {
  const cases = [['/a', '//host/b', '//host/b'], ['//h/a', 'b', '//h/b'], ['foo:a', 'b', 'foo:b'], ['/a/b/c', 'd', '/a/b/d'], ['a/b', '../c', 'c'], ['a/b', 'c', 'a/c'], ['', 'x', 'x'], ['/a', '?q=1', '/a?q=1'], ['http://a/b', '//c/d', 'http://c/d'], ['http://example.com/a', '/b', 'http://example.com/b'], ['mailto:a@b', 'c@d', 'mailto:c@d'], ['file:///x/y', 'z', 'file:///x/z']];
  for (const [from, to, expected] of cases) expect([from, to, url.resolve(from, to)]).toEqual([from, to, expected]);
  expect(url.resolveObject('http://a/b/c', '../d').pathname).toBe('/d');
});

it('has the names that callers run or check without asking', () => {
  const response = new http.ServerResponse({ method: 'GET', httpVersionMajor: 1, httpVersionMinor: 1 });
  expect(response).toBeInstanceOf(http.OutgoingMessage);
  expect([module.syncBuiltinESMExports(), module.findSourceMap('x'), module.register('data:text/javascript,'), v8.takeCoverage(), v8.stopCoverage()]).toEqual([undefined, undefined, undefined, undefined, undefined]);
  expect(Array.isArray(v8.getHeapSpaceStatistics())).toBe(true);
});

it("runs a duplex pair's write callback before the other end's data", async () => {
  const order = async (run) => {
    const [a, b] = duplexPair();
    const log = [];
    run(a, b, log);
    await new Promise((resolve) => setTimeout(resolve, 10));
    return log;
  };
  expect(await order((a, b, log) => { b.on('data', () => log.push('data')); a.write('x', () => log.push('callback')); })).toEqual(['callback', 'data']);
  expect(await order((a, b, log) => { a.write('x', () => log.push('callback')); b.on('data', () => log.push('data')); })).toEqual(['callback', 'data']);
});
