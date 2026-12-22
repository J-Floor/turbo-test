// What Node's own modules do with a URL. The same file passes under `node --test` and turbo-test.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const nodeUrl = require('node:url');

test('structuredClone refuses a URL and URLSearchParams', () => {
  class Link extends URL {}
  for (const value of [new URL('http://a/'), new Link('http://a/'), { deep: [new URL('http://a/')] }, new URLSearchParams('a=1')]) {
    assert.throws(() => structuredClone(value), { name: 'DataCloneError', message: 'Cannot clone object of unsupported type.' });
  }
  assert.deepEqual(structuredClone({ a: [new Date(1), new Map([[1, 2]])] }), { a: [new Date(1), new Map([[1, 2]])] });
});

test('url.format and url.domainToUnicode show Unicode', () => {
  const format = (input, options) => nodeUrl.format(new URL(input), { unicode: true, ...options });
  assert.equal(format('http://xn--9ca:p@é.com:8/é?b#c'), 'http://xn--9ca:p@é.com:8/%C3%A9?b#c');
  assert.equal(format('http://u@é.com/a?b#c', { auth: false, fragment: false, search: false }), 'http://é.com/a');
  assert.equal(format('http://xn--test.xn--9ca.com/'), 'http://xn--test.é.com/');
  assert.equal(format('mailto:x?y'), 'mailto:x?y');
  assert.equal(nodeUrl.domainToUnicode('xn--fiq228c.com'), '中文.com');
  assert.equal(nodeUrl.domainToUnicode('xn--iñvalid.com'), '');
});

test('node:url keeps its own URL when a test stubs the global one', () => {
  const original = globalThis.URL;
  globalThis.URL = class { constructor() { this.href = 'fake'; } };
  try {
    assert.equal(nodeUrl.fileURLToPath('file:///q'), '/q');
    assert.equal(nodeUrl.pathToFileURL('/a b').href, 'file:///a%20b');
    assert.equal(nodeUrl.URL, original);
  } finally {
    globalThis.URL = original;
  }
});

test('existsSync of what is no file URL is false', () => {
  assert.equal(fs.existsSync(new URL('http://a/')), false);
  assert.equal(fs.existsSync(undefined), false);
  assert.equal(fs.existsSync(nodeUrl.pathToFileURL(__filename)), true);
});

test('http.get takes a URL-like object and what a URL carries', async () => {
  const server = http.createServer((request, response) => response.end(`${request.method} ${request.url}`));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const get = (input) => new Promise((resolve, reject) => {
    http.get(input, (response) => {
      let text = '';
      response.on('data', (part) => { text += part; }).on('end', () => resolve(text));
    }).on('error', reject);
  });
  const href = `http://127.0.0.1:${port}/l?q`;
  assert.equal(await get({ href, protocol: 'http:', hostname: '127.0.0.1', port, pathname: '/l', search: '?q' }), 'GET /l?q');
  assert.equal(await get({ href, protocol: 'http:', hostname: '127.0.0.1', port, pathname: '/l', path: '/given' }), 'GET /given');
  assert.equal(await get(Object.assign(new URL(href), { method: 'PUT' })), 'PUT /l?q');
  server.close();
  server.closeAllConnections();
});
