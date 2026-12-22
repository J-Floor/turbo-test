// The web-platform-tests cases of the URL parser and setters, and the shape of the URL object.
// The same file passes under `node --test` and turbo-test.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { inspect } = require('node:util');

const read = (name) => JSON.parse(readFileSync(join(__dirname, name), 'utf8'));
const pick = (object, keys) => Object.fromEntries(keys.map((key) => [key, object[key]]));
// The suite refuses an ASCII host with a label that is `xn--` alone or not valid Punycode. Node
// takes both, as the standard now does: these cases are checked for that.
const isTaken = (text) => /xn--(pokxncvks|\/|$)/i.test(text);

test('parses the web-platform-tests cases', () => {
  const cases = read('urltestdata.json').filter((item) => typeof item !== 'string');
  assert.ok(cases.length > 850);
  const wrong = [];
  for (const { input, base, failure, comment, relativeTo, searchParams, ...parts } of cases) {
    const url = URL.parse(input, base ?? undefined);
    if (failure && isTaken(input)) {
      if (!url) wrong.push({ input });
      continue;
    }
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
    for (const { href, new_value: value, expected } of cases) {
      count++;
      const url = new URL(href);
      try { url[member] = value; } catch (error) { if (member !== 'href') wrong.push({ member, href, value, error }); }
      const got = pick(url, Object.keys(expected));
      if (isTaken(value)) {
        if (url.hostname !== value) wrong.push({ member, value, got });
        continue;
      }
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

test('takes an ASCII host whose xn-- label does not decode', () => {
  for (const host of ['xn--test.com', 'xn--example', 'xn--a.b', 'foo.xn--my-app.com', '1.xn--4db', 'a.xn--4db', 'xn--4db.a1']) {
    assert.equal(new URL(`http://${host.toUpperCase()}/`).host, host);
    const url = new URL('http://a:81/');
    url.hostname = host;
    assert.equal(url.host, host + ':81');
    url.host = host + ':82';
    assert.equal(url.href, `http://${host}:82/`);
  }
  assert.equal(new URL('file://xn--test/p').host, 'xn--test');
  for (const host of ['xn--test.é', 'xn--a.1', '1\u05d0', 'xn--a%2541', '%5B::1]', '%2531', 'xn--a b']) {
    assert.equal(URL.canParse(`http://${host}/`), false, host);
  }
});

test('a right-to-left label sets no rules for its neighbours', () => {
  // as in Node 24; the parser of Node 26 (ada 4.1) looks at the whole domain
  const wholeDomain = /^(4\.[1-9]|[5-9])/.test(process.versions.ada ?? '');
  for (const [host, ascii] of [['1.\u05d0', '1.xn--4db'], ['%d7%90。a-', 'xn--4db.a-']]) {
    assert.equal(URL.parse(`http://${host}/`)?.host, wholeDomain ? undefined : ascii);
    const url = new URL('http://a/');
    url.hostname = host;
    assert.equal(url.host, wholeDomain ? 'a' : ascii);
  }
});

test('works on when a test replaces a static method or a getter', () => {
  const { canParse, parse } = URL;
  try {
    URL.canParse = () => false;
    assert.equal(URL.parse('http://a/').href, 'http://a/');
    URL.canParse = () => true;
    assert.equal(URL.parse('nope'), null);
    URL.parse = () => null;
    assert.equal(new URL('blob:http://a:81/b').origin, 'http://a:81');
  } finally {
    Object.assign(URL, { canParse, parse });
  }
  class Fixed extends URL { get search() { return '?over=1'; } get protocol() { return 'x:'; } get host() { return 'h'; } }
  const fixed = new Fixed('http://a/?r=2');
  assert.equal(String(fixed.searchParams), 'r=2');
  fixed.searchParams.append('x', '1');
  assert.equal(fixed.href, 'http://a/?r=2&x=1');
  fixed.href = 'http://a/?s=3';
  assert.equal(String(fixed.searchParams), 's=3');
  assert.equal(fixed.origin, 'http://h');
});

test('prints the prototypes', () => {
  assert.match(inspect(URL.prototype), /\[URL\] \{/);
  assert.match(inspect(URLSearchParams.prototype), /URLSearchParams/);
});

test('writes many parameters fast', () => {
  const url = new URL('http://a/' + 'x'.repeat(1e5));
  const start = performance.now();
  for (let i = 0; i < 1e4; i++) url.searchParams.append('k' + i, 'v');
  for (let i = 0; i < 100; i++) url.searchParams.set('k0', i);
  // a second is far above what one write of the query takes, and far below 10000 of them
  assert.ok(performance.now() - start < 1000);
  assert.equal(url.search.length, url.searchParams.toString().length + 1);
  url.hash = 'h';
  url.searchParams.delete('k0');
  assert.ok(url.href.startsWith('http://a/xxx') && url.href.endsWith('&k9999=v#h'));
  assert.equal(url.pathname.length, 1e5 + 1);
});

test('a pending change of searchParams comes before a setter and is lost to href', () => {
  const url = new URL('data:x  ?a=1#h');
  url.searchParams.append('b', '2');
  url.hash = 'i';
  assert.equal(url.href, 'data:x %20?a=1&b=2#i');
  url.searchParams.append('c', '3');
  assert.throws(() => { url.href = 'nope'; }, { code: 'ERR_INVALID_URL' });
  assert.equal(url.search, '?a=1&b=2&c=3');
  url.searchParams.append('d', '4');
  url.href = 'http://a/?e=5';
  assert.equal(url.href, 'http://a/?e=5');
});

test('an error holds well-formed text', () => {
  assert.throws(() => new URL('\ud800', '\udc00'), { input: '\ufffd', base: '\ufffd' });
});
