import { expect, it } from 'vitest';
const url = 'http://example.com/p';
it('normalises the method and the URL, and refuses what a request cannot be', () => {
  expect(['get', 'Post', 'patch', 'Patch', 'custom'].map((method) => new Request(url, { method, body: method === 'get' ? undefined : 'x' }).method)).toEqual(['GET', 'POST', 'patch', 'Patch', 'custom']);
  expect(() => new Request(url, { method: 'a b' })).toThrow(TypeError);
  expect(() => new Request(url, { method: 'trace' })).toThrow('unsupported');
  expect(new Request('HTTP://Example.com').url).toBe('http://example.com/');
  expect(() => new Request('/relative')).toThrow('Failed to parse URL');
  expect(() => new Request('http://user:pass@example.com/')).toThrow('credentials');
  expect(() => new Request(url, { body: 'x' })).toThrow('GET/HEAD');
  expect(() => new Request(url, { method: 'HEAD', body: 'x' })).toThrow('GET/HEAD');
  expect(new Request(url, { method: 'GET', body: null }).body).toBe(null);
  expect(() => new Request(url, { redirect: 'nope' as never })).toThrow(TypeError);
  expect(Object.keys(new Request(url))).toEqual([]);
  expect(Object.prototype.toString.call(new Request(url))).toBe('[object Request]');
  class Sub extends Request { get url() { return 'sub'; } }
  expect(new Sub(url).url).toBe('sub');
});
it('has a signal of its own that follows the one it was given', () => {
  const plain = new Request(url);
  expect(plain.signal).toBeInstanceOf(AbortSignal);
  expect(plain.signal.aborted).toBe(false);
  const controller = new AbortController();
  const request = new Request(url, { signal: controller.signal });
  expect(request.signal).not.toBe(controller.signal);
  const derived = new Request(request);
  const cloned = request.clone();
  controller.abort('why');
  expect([request.signal.aborted, derived.signal.aborted, cloned.signal.aborted]).toEqual([true, true, true]);
  expect(request.signal.reason).toBe('why');
  const done = new AbortController();
  done.abort();
  expect(new Request(url, { signal: done.signal }).signal.aborted).toBe(true);
  expect(new Request(url, { signal: null as never }).signal.aborted).toBe(false);
});
it('copies from a request, keeping its own headers and handing the body over', async () => {
  const source = new Request(url, { method: 'PUT', headers: { a: '1' }, body: 'payload', redirect: 'manual', cache: 'no-store' });
  const copy = new Request(source, { headers: { c: '3' } });
  expect([copy.method, copy.redirect, copy.cache, [...copy.headers.keys()], source.bodyUsed]).toEqual(['PUT', 'manual', 'no-store', ['c'], true]);
  expect(await copy.text()).toBe('payload');
  const again = new Request(source.url, { method: 'POST', body: null });
  expect(await again.text()).toBe('');
  const kept = new Request(url, { method: 'POST', body: 'x', headers: { a: '1' } });
  const twin = kept.clone();
  twin.headers.set('a', '2');
  expect([kept.headers.get('a'), twin.headers.get('a'), await kept.text(), await twin.text()]).toEqual(['1', '2', 'x', 'x']);
  await expect(Promise.resolve().then(() => new Request(source))).rejects.toThrow(TypeError);
});
it('drops a null body and keeps what init says', async () => {
  const source = new Request(url, { method: 'POST', body: 'x' });
  const request = new Request(source, { body: null });
  expect(await request.text()).toBe('x');
});
it('leaves the body of a request unused when the copy is refused', () => {
  const source = new Request(url, { method: 'POST', body: 'x' });
  expect(() => new Request(source, { method: 'GET' })).toThrow('GET/HEAD');
  expect(source.bodyUsed).toBe(false);
});
