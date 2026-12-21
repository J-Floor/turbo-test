import { expect, it } from 'vitest';
const entries = (headers: Headers) => [...headers.entries()];
it('iterates sorted by name and keeps set-cookie apart', () => {
  const headers = new Headers([['Zed', '1'], ['b', '2'], ['B', '3'], ['Set-Cookie', 'a=1'], ['set-cookie', 'b=2']]);
  expect(entries(headers)).toEqual([['b', '2, 3'], ['set-cookie', 'a=1'], ['set-cookie', 'b=2'], ['zed', '1']]);
  expect(headers.get('set-cookie')).toBe('a=1, b=2');
  expect(headers.getSetCookie()).toEqual(['a=1', 'b=2']);
  expect([...headers.keys()]).toEqual(['b', 'set-cookie', 'set-cookie', 'zed']);
  expect(new Headers().getSetCookie()).toEqual([]);
  headers.set('set-cookie', 'c=3');
  expect(headers.getSetCookie()).toEqual(['c=3']);
  headers.delete('SET-COOKIE');
  expect(headers.get('set-cookie')).toBe(null);
});
it('accepts pairs, records, maps and headers, and trims values', () => {
  expect(entries(new Headers({ A: ' x y \t' }))).toEqual([['a', 'x y']]);
  expect(entries(new Headers(new Map([['m', '1']]) as never))).toEqual([['m', '1']]);
  expect(entries(new Headers(new Headers({ k: 'v' })))).toEqual([['k', 'v']]);
  expect(entries(new Headers(undefined))).toEqual([]);
  expect(Object.keys(new Headers({ a: '1' }))).toEqual([]);
  expect(Object.prototype.toString.call(new Headers())).toBe('[object Headers]');
  expect(Object.keys(Headers.prototype)).toContain('getSetCookie');
});
it('validates names, values and the shape of the init', () => {
  expect(() => new Headers({ 'a b': '1' })).toThrow(TypeError);
  expect(() => new Headers({ '': '1' })).toThrow(TypeError);
  expect(() => new Headers({ a: '1\n2' })).toThrow(TypeError);
  expect(() => new Headers({ a: '\u20ac' })).toThrow(TypeError);
  expect(() => new Headers([['a']] as never)).toThrow('length 2');
  expect(() => new Headers(null as never)).toThrow(TypeError);
  expect(() => new Headers('a' as never)).toThrow(TypeError);
  const headers = new Headers();
  expect(() => headers.get('a b')).toThrow(TypeError);
  expect(() => (headers as any).append('a')).toThrow('2 arguments required');
  expect(() => (headers as any).forEach(1)).toThrow(TypeError);
  const seen: unknown[] = [];
  new Headers({ a: '1' }).forEach(function (this: unknown, value, name, owner) { seen.push([value, name, owner instanceof Headers, this]); }, 'T' as never);
  expect(seen[0]).toEqual(['1', 'a', true, 'T']);
});
it('keeps the headers of Response.error(), Response.redirect() and a clone of one immutable', () => {
  for (const response of [Response.error(), Response.redirect('http://example.com/', 301)]) {
    expect(() => response.headers.set('a', 'b')).toThrow('immutable');
    expect(() => response.headers.append('a', 'b')).toThrow('immutable');
    expect(() => response.headers.delete('a')).toThrow('immutable');
    expect(() => response.clone().headers.set('a', 'b')).toThrow('immutable');
    const copy = new Headers(response.headers);
    copy.set('a', 'b');
    expect(copy.get('a')).toBe('b');
  }
  const plain = new Response('x');
  plain.headers.set('a', 'b');
  expect(plain.headers.get('a')).toBe('b');
});
