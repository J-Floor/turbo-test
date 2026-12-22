// The web-platform-tests cases of the URL parser and setters, and the shape of the URL object.
// The same file passes under `node --test` and turbo-test.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { inspect } = require('node:util');

const read = (name) => JSON.parse(readFileSync(join(__dirname, name), 'utf8'));
const pick = (object, keys) => Object.fromEntries(keys.map((key) => [key, object[key]]));
// Node takes a label that is `xn--` alone or not valid Punycode; the standard refuses both
const nodeDiffers = (text) => /xn--(pokxncvks|\/|$)/i.test(text);

test('parses the web-platform-tests cases', () => {
  const cases = read('urltestdata.json').filter((item) => typeof item !== 'string' && !nodeDiffers(item.input));
  assert.ok(cases.length > 850);
  const wrong = [];
  for (const { input, base, failure, comment, relativeTo, searchParams, ...parts } of cases) {
    const url = URL.parse(input, base ?? undefined);
    const got = url && pick(url, Object.keys(parts));
    const want = failure ? null : pick(parts, Object.keys(parts));
    if (URL.canParse(input, base ?? undefined) !== !failure || inspect(got) !== inspect(want)) wrong.push({ input, base, got, want });
    if (url && searchParams !== undefined && url.searchParams.toString() !== searchParams) wrong.push({ input, searchParams });
    if (url && new URL(url.href).href !== url.href) wrong.push({ input, href: url.href });
  }
  assert.deepEqual(wrong, []);
});

test('sets the members as the web-platform-tests cases do', () => {
  const { comment, ...members } = read('setters_tests.json');
  const wrong = [];
  let count = 0;
  for (const [member, cases] of Object.entries(members)) {
    for (const { href, new_value: value, expected } of cases.filter((item) => !nodeDiffers(item.new_value))) {
      count++;
      const url = new URL(href);
      try { url[member] = value; } catch (error) { if (member !== 'href') wrong.push({ member, href, value, error }); }
      const got = pick(url, Object.keys(expected));
      if (inspect(got) !== inspect({ ...expected })) wrong.push({ member, href, value, got, expected });
    }
  }
  assert.ok(count > 270);
  assert.deepEqual(wrong, []);
});

for (const [input, host] of [
  ['https://%31%39%32.168.100.3:8443/', '192.168.100.3:8443'], ['https://3232\t261123:8443/', '192.168.100.3:8443'],
  ['https:\\\\3232261123/', '192.168.100.3'], ['https:3232261123/', '192.168.100.3'],
  ['https://ex%41mple.com/', 'example.com'], ['https://a:b@%31.2.3.4/', '1.2.3.4'],
  ['https://BÜCHER.example/', 'xn--bcher-kva.example'], ['https://192。168。0。1/', '192.168.0.1'],
]) test('reads the host of ' + JSON.stringify(input), () => assert.equal(new URL(input).host, host));

test('refuses forbidden code points in a host', () => {
  for (const input of ['https://%zz/', 'https://a b/', 'https://a%20b/', 'https://a%00b/', 'https://a%2fb/', 'https://1.2.3.4.5/']) {
    assert.equal(URL.canParse(input), false, input);
    assert.equal(URL.parse(input), null, input);
    assert.throws(() => new URL(input), { name: 'TypeError', message: 'Invalid URL', code: 'ERR_INVALID_URL', input });
  }
});

test('an error names the input and the base', () => {
  const caught = (run) => { try { run(); } catch (error) { return { ...error, type: error instanceof TypeError }; } };
  const code = 'ERR_INVALID_URL';
  assert.deepEqual(caught(() => new URL('/a')), { code, input: '/a', type: true });
  assert.deepEqual(caught(() => new URL('/a', 'mailto:x')), { code, input: '/a', base: 'mailto:x', type: true });
  assert.deepEqual(caught(() => new URL('/a', null)), { code, input: '/a', base: 'null', type: true });
  assert.deepEqual(caught(() => { new URL('http://a/').href = 'b'; }), { code, input: 'b', type: true });
  for (const run of [() => new URL(), () => URL.canParse(), () => URL.parse()]) assert.throws(run, { code: 'ERR_MISSING_ARGS' });
  assert.throws(() => new URL(Symbol('a')), TypeError);
});

test('searchParams and search follow each other', () => {
  const url = new URL('http://a/?a=1&b=~#h');
  const params = url.searchParams;
  assert.equal(url.href, 'http://a/?a=1&b=~#h');
  params.append('c', 'x y');
  assert.equal(url.href, 'http://a/?a=1&b=%7E&c=x+y#h');
  url.search = '?d=%20é\ud800';
  assert.equal(url.searchParams, params);
  assert.deepEqual([...params], [['d', ' é\ufffd']]);
  assert.equal(url.search, '?d=%20%C3%A9%EF%BF%BD');
  url.href = 'http://b/?e=2';
  assert.equal(params.get('e'), '2');
  params.delete('e');
  assert.equal(url.href, 'http://b/');
  const empty = new URL('http://a/?#');
  assert.deepEqual([empty.href, empty.search, empty.hash], ['http://a/?#', '', '']);
  empty.searchParams.sort();
  assert.equal(empty.href, 'http://a/#');
});

test('has no own keys, and its members are those of Web IDL', () => {
  const url = new URL('http://a/');
  assert.deepEqual(Reflect.ownKeys(url), []);
  assert.deepEqual(Object.keys(url.searchParams), []);
  assert.deepEqual(Object.keys(URL.prototype), ['toString', 'href', 'origin', 'protocol', 'username', 'password', 'host', 'hostname', 'port', 'pathname', 'search', 'searchParams', 'hash', 'toJSON']);
  assert.deepEqual(Object.keys(URL).sort(), ['canParse', 'createObjectURL', 'parse', 'revokeObjectURL']);
  assert.equal(Object.prototype.toString.call(url), '[object URL]');
  assert.equal(URL.length, 1);
});

test('serializes, prints and extends', () => {
  class Link extends URL { get first() { return this.pathname.split('/')[1]; } }
  const link = new Link('b/c?q=1', 'http://u:p@a:81/x');
  assert.ok(link instanceof URL && link instanceof Link);
  assert.equal(link.first, 'b');
  assert.equal(JSON.stringify({ link }), '{"link":"http://u:p@a:81/b/c?q=1"}');
  assert.equal(`${link}`, link.href);
  assert.equal(inspect(link), `Link {
  href: 'http://u:p@a:81/b/c?q=1',
  origin: 'http://a:81',
  protocol: 'http:',
  username: 'u',
  password: 'p',
  host: 'a:81',
  hostname: 'a',
  port: '81',
  pathname: '/b/c',
  search: '?q=1',
  searchParams: URLSearchParams { 'q' => '1' },
  hash: ''
}`);
});

test('takes the origin of the URL in a blob URL', () => {
  const origins = ['blob:https://a.example:81/x', 'blob:ftp://a/x', 'blob:x', 'file:///x', 'foo://a/'].map((input) => new URL(input).origin);
  assert.deepEqual(origins, ['https://a.example:81', 'null', 'null', 'null', 'null']);
});
