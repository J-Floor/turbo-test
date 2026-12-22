import { expect, it } from 'vitest';
it('Response.error() is a network error response', async () => {
  const error = Response.error();
  expect([error.status, error.type, error.ok, error.statusText, error.url, error.redirected, error.body, error.bodyUsed]).toEqual([0, 'error', false, '', '', false, null, false]);
  expect(await error.text()).toBe('');
  expect(error.clone().type).toBe('error');
  expect(Response.error()).not.toBe(error);
  expect(Object.prototype.toString.call(error)).toBe('[object Response]');
});
it('Response.redirect() validates its URL and status', () => {
  const redirect = Response.redirect('http://example.com/a b?q#f', 307);
  expect([redirect.status, redirect.headers.get('location'), redirect.type, redirect.body, redirect.ok]).toEqual([307, 'http://example.com/a%20b?q#f', 'default', null, false]);
  expect([301, 302, 303, 307, 308].map((status) => Response.redirect('http://example.com/', status).status)).toEqual([301, 302, 303, 307, 308]);
  expect(Response.redirect('http://example.com/').status).toBe(302);
  expect(Response.redirect('http://example.com/', '301' as never).status).toBe(301);
  expect(Response.redirect(new URL('http://example.com/o')).headers.get('location')).toBe('http://example.com/o');
  for (const status of [200, 300, 304, 309, 0]) expect(() => Response.redirect('http://example.com/', status)).toThrow(RangeError);
  expect(() => Response.redirect('/relative')).toThrow('Failed to parse URL');
});
it('clone copies the metadata and gives the clone its own headers', async () => {
  const response = new Response('hello', { status: 201, statusText: 'Cr', headers: { a: 'b' } });
  const clone = response.clone();
  clone.headers.set('a', 'z');
  expect([clone.status, clone.statusText, clone.type, clone.url, clone.redirected, response.headers.get('a'), clone.headers.get('a'), clone instanceof Response]).toEqual([201, 'Cr', 'default', '', false, 'b', 'z', true]);
  expect([await clone.text(), await response.text()]).toEqual(['hello', 'hello']);
  expect(() => response.clone()).toThrow(TypeError);
  expect(new Response(null, { status: 204 }).clone().body).toBe(null);
});
it('keeps what a plain Response carries: json(), statusText and enumerable members', async () => {
  const json = Response.json({ a: 1 }, { status: 202, statusText: 'Acc', headers: { 'Content-Type': 'text/x' } });
  expect([json.status, json.statusText, json.headers.get('content-type'), await json.text()]).toEqual([202, 'Acc', 'text/x', '{"a":1}']);
  expect(Response.json([1]).headers.get('content-type')).toBe('application/json');
  expect(() => Response.json(undefined)).toThrow(TypeError);
  expect(new Response('x', { status: 404 }).statusText).toBe('');
  expect(() => new Response('x', { statusText: 'a\nb' })).toThrow('Invalid statusText');
  expect(new Response('x').type).toBe('default');
  expect(Object.keys(Response.prototype)).toEqual(expect.arrayContaining(['status', 'clone', 'text', 'bytes', 'formData', 'type']));
  expect(Object.keys(new Response('x'))).toEqual([]);
  const headers = new Headers({ a: '1' });
  const response = new Response('x', { headers });
  headers.set('a', '2');
  expect(response.headers.get('a')).toBe('1');
});
