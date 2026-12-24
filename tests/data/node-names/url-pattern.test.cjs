const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const url = require('node:url');
const code = (run) => { try { run(); } catch (error) { return error.code; } return 'nothing thrown'; };
const groups = (pattern, input, part = 'pathname') => { const found = new URLPattern(pattern).exec(input); return found && { ...found[part].groups }; };

test('a pattern finds the parts of a URL', () => {
  assert.strictEqual(url.URLPattern, URLPattern);
  const pattern = new URLPattern({ pathname: '/books/:id' });
  const found = pattern.exec('https://shop.example/books/5?q=1#top');
  assert.deepStrictEqual([found.inputs, found.pathname.input, { ...found.pathname.groups }, found.search.input, found.hash.input], [['https://shop.example/books/5?q=1#top'], '/books/5', { id: '5' }, 'q=1', 'top']);
  assert.deepStrictEqual([pattern.test('https://shop.example/pens/5'), pattern.exec('no URL'), pattern.test({ pathname: '/books/7' }), pattern.test('books/6', 'https://a.example/')], [false, null, true, true]);
  assert.deepStrictEqual([pattern.protocol, pattern.hostname, pattern.pathname, Object.keys(pattern)], ['*', '*', '/books/:id', []]);
});

test('names, wildcards, groups and modifiers', () => {
  assert.deepStrictEqual(groups({ pathname: '/a/:x?' }, { pathname: '/a' }), { x: undefined });
  assert.deepStrictEqual(groups({ pathname: '/a/:x+' }, { pathname: '/a/1/2' }), { x: '1/2' });
  assert.deepStrictEqual(groups({ pathname: '/*/:n(\\d+)' }, { pathname: '/q/w/12' }), { 0: 'q/w', n: '12' });
  assert.deepStrictEqual(groups({ pathname: '/p{/:x}?.html' }, { pathname: '/p/7.html' }), { x: '7' });
  assert.strictEqual(groups({ pathname: '/:n(\\d+)' }, { pathname: '/x' }), null);
  assert.deepStrictEqual(groups({ hostname: ':sub.example.com' }, 'https://a.example.com/', 'hostname'), { sub: 'a' });
});

test('a pattern as one string', () => {
  const pattern = new URLPattern('https://*.example.com:8080/:path*\\?q=:q#:h');
  assert.deepStrictEqual([pattern.protocol, pattern.hostname, pattern.port, pattern.pathname, pattern.search, pattern.hash], ['https', '*.example.com', '8080', '/:path*', 'q=:q', ':h']);
  assert.deepStrictEqual(new URLPattern('d/:x', 'https://a.example/b/c').pathname, '/b/d/:x');
  assert.deepStrictEqual([new URLPattern('/A', 'https://a.example', { ignoreCase: true }).test('https://a.example/a'), new URLPattern({ pathname: '/(a|b)' }).hasRegExpGroups, pattern.hasRegExpGroups], [true, true, false]);
  assert.deepStrictEqual([new URLPattern({ protocol: 'https', port: '443' }).port, new URLPattern({ pathname: '/caf\u00e9' }).pathname], ['', '/caf%C3%A9']);
});

test('what is not a pattern', () => {
  for (const make of [() => new URLPattern('/a'), () => new URLPattern({ pathname: '/:a/:a' }), () => new URLPattern({ pathname: '([' }), () => new URLPattern({ port: '99999' })]) assert.throws(make, TypeError);
  assert.deepStrictEqual([code(() => URLPattern({})), code(() => new URLPattern(5))], ['ERR_CONSTRUCT_CALL_REQUIRED', 'ERR_INVALID_ARG_TYPE']);
});

test('url.Url parses into itself', () => {
  const made = new url.Url();
  assert.strictEqual(made.parse('http://a:b@c.example:80/x?y=1#z', true), made);
  assert.deepStrictEqual([made.auth, made.host, made.port, made.pathname, { ...made.query }, made.hash], ['a:b', 'c.example:80', '80', '/x', { y: '1' }, '#z']);
  const host = new url.Url();
  host.host = 'a.example:81';
  host.parseHost();
  assert.deepStrictEqual([host.port, host.hostname], ['81', 'a.example']);
});
