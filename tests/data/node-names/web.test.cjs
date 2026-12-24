const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { inspect } = require('node:util');
const { BlockList, SocketAddress } = require('node:net');
const { StringDecoder } = require('node:string_decoder');
const fails = (run) => { try { run(); } catch (error) { return [error.code, error.message]; } return 'nothing thrown'; };

test('the web classes print what they hold', () => {
  const form = new FormData();
  for (const value of ['1', '2']) form.append('a', value);
  assert.deepStrictEqual([
    new Headers({ b: '1', a: '2' }), form, new Blob(['abc'], { type: 't/x' }), new File(['abc'], 'n.txt', { lastModified: 5 }), new TextDecoder('latin1'), new TextEncoder(), Buffer.from('ab'),
  ].map((value) => inspect(value)), [
    "Headers { b: '1', a: '2' }", "FormData { a: [ '1', '2' ] }", "Blob { size: 3, type: 't/x' }", "File { size: 3, type: '', name: 'n.txt', lastModified: 5 }",
    "TextDecoder { encoding: 'windows-1252', fatal: false, ignoreBOM: false }", "{ encoding: 'utf-8' }", '<Buffer 61 62>',
  ]);
  assert.strictEqual(inspect({ a: new Blob([]), b: new Headers() }, { depth: 0 }), '{ a: [Blob], b: Headers {} }');
  assert.match(inspect(new Request('http://a.example/', { method: 'POST', body: 'x' })), /^Request \{\n {2}method: 'POST',\n {2}url: 'http:\/\/a\.example\/',\n {2}headers: Headers \{ 'content-type': 'text\/plain;charset=UTF-8' \}/);
  assert.match(inspect(new Response('x', { status: 201 })), /^Response \{\n {2}status: 201,\n {2}statusText: '',/);
  assert.match(inspect(new CompressionStream('gzip')), /^CompressionStream \{\n {2}readable: ReadableStream \{ locked: false/);
  assert.ok(Object.hasOwn(Buffer.prototype, 'subarray') && Buffer.from('abc').subarray(1) instanceof Buffer);
});

test('a DOMException has its name on the prototype', () => {
  const error = new DOMException('gone', { name: 'DataCloneError', cause: 3 });
  assert.deepStrictEqual(Object.getOwnPropertyNames(error).sort(), ['cause', 'stack']);
  assert.deepStrictEqual([error.name, error.message, error.code, error.cause, String(error)], ['DataCloneError', 'gone', 25, 3, 'DataCloneError: gone']);
  assert.ok(error instanceof Error && error.stack.startsWith('DataCloneError: gone\n'));
  assert.deepStrictEqual([DOMException.ABORT_ERR, error.NOT_FOUND_ERR, new DOMException().name, new DOMException('a', 'b').code], [20, 8, 'Error', 0]);
  assert.strictEqual(Object.prototype.toString.call(error), '[object DOMException]');
});

test('crypto and console have classes', () => {
  assert.deepStrictEqual([crypto, crypto.subtle, console].map((value) => Object.prototype.toString.call(value)), ['[object Crypto]', '[object SubtleCrypto]', '[object console]']);
  assert.ok(crypto instanceof Crypto && crypto.subtle instanceof SubtleCrypto && console instanceof console.Console);
  assert.deepStrictEqual([Object.keys(crypto), Object.keys(crypto.subtle)], [[], []]);
  assert.strictEqual(typeof SubtleCrypto.prototype.digest, 'function');
  assert.strictEqual(fails(() => new Crypto())[0], 'ERR_ILLEGAL_CONSTRUCTOR');
  assert.strictEqual(`${require('node:os').arch}`, process.arch);
});

test('a StringDecoder tells what it waits for', () => {
  const decoder = new StringDecoder();
  assert.deepStrictEqual([decoder.lastNeed, decoder.lastTotal], [0, 0]);
  assert.strictEqual(decoder.write(Buffer.from([0x61, 0xe2, 0x82])), 'a');
  assert.deepStrictEqual([decoder.lastNeed, decoder.lastTotal, decoder.lastChar.subarray(0, 2)], [1, 3, Buffer.from([0xe2, 0x82])]);
  assert.strictEqual(decoder.text(Buffer.from('xyz'), 1), 'yz');
  const wide = new StringDecoder('utf16le');
  wide.write(Buffer.from([0x61]));
  assert.deepStrictEqual([wide.lastNeed, wide.lastTotal], [1, 2]);
  const base = new StringDecoder('base64');
  base.write(Buffer.from([1, 2]));
  assert.deepStrictEqual([base.lastNeed, base.lastTotal], [1, 3]);
});

test('SocketAddress and BlockList', () => {
  const address = new SocketAddress({ address: '0:0:0::1', family: 'IPv6', port: 80 });
  assert.deepStrictEqual([address.address, address.family, Object.keys(address)], ['::1', 'ipv6', []]);
  assert.strictEqual(inspect(SocketAddress.parse('1.2.3.4:8080')), "SocketAddress { address: '1.2.3.4', port: 8080, family: 'ipv4', flowlabel: 0 }");
  assert.deepStrictEqual([SocketAddress.parse('[::1]:7').toJSON(), SocketAddress.parse('host')], [{ address: '::1', port: 7, family: 'ipv6', flowlabel: 0 }, undefined]);
  assert.deepStrictEqual(fails(() => new SocketAddress({ port: 70000 })), ['ERR_SOCKET_BAD_PORT', 'options.port should be >= 0 and < 65536. Received type number (70000).']);
  const list = new BlockList();
  list.addAddresses(['5.5.5.5', address]);
  list.addCIDRs(['10.0.0.0/8', 'fc00::/7']);
  list.addRange('1.1.1.1', '1.1.1.9');
  list.addAddress('5.5.5.5');
  const rules = ['Address: IPv6 ::1', 'Address: IPv4 5.5.5.5', 'Subnet: IPv6 fc00::/7', 'Subnet: IPv4 10.0.0.0/8', 'Range: IPv4 1.1.1.1-1.1.1.9'];
  assert.deepStrictEqual([list.rules, list.size, JSON.parse(JSON.stringify(list))], [rules, 5, rules]);
  const copy = new BlockList();
  copy.fromJSON(JSON.stringify(list));
  assert.deepStrictEqual([...copy.rules].sort(), [...rules].sort());
  list.removeCIDR('10.0.0.0/8');
  list.removeAddress('5.5.5.5');
  list.removeRange('1.1.1.1', '1.1.1.9');
  assert.deepStrictEqual([list.check('10.1.1.1'), copy.check('10.1.1.1'), list.check(address), list.check('no address')], [false, true, true, false]);
  assert.strictEqual(inspect(list), "BlockList { rules: [ 'Address: IPv6 ::1', 'Subnet: IPv6 fc00::/7' ] }");
  list.clear();
  assert.strictEqual(list.size, 0);
  assert.ok(BlockList.PRIVATE_RANGES.includes('127.0.0.0/8'));
  assert.deepStrictEqual(fails(() => list.addCIDR('x')), ['ERR_INVALID_ARG_VALUE', 'The argument \'cidr\' must contain a prefix length (e.g. "10.0.0.0/8"). Received \'x\'']);
  assert.strictEqual(fails(() => list.addSubnet('1.1.1.1', 33))[0], 'ERR_OUT_OF_RANGE');
  assert.strictEqual(fails(() => list.addRange('2.0.0.2', '2.0.0.1'))[1].split('.')[0], "The argument 'start' must come before end");
});

test('a clone of an error or a key is one too', async () => {
  const error = new DOMException('gone', 'AbortError');
  const { one, list: [other] } = structuredClone({ one: error, list: [error] });
  assert.ok(one instanceof DOMException && one !== error && one === other);
  assert.deepStrictEqual([one.message, one.name, one.code, one.stack], ['gone', 'AbortError', 20, error.stack]);
  const { port1, port2 } = new MessageChannel();
  const received = new Promise((resolve) => { port2.onmessage = ({ data }) => resolve(data); });
  port1.postMessage([error]);
  const [sent] = await received;
  port1.close();
  assert.deepStrictEqual([sent instanceof DOMException, sent.message], [true, 'gone']);
  const { KeyObject, createSecretKey } = require('node:crypto'), key = createSecretKey(Buffer.from('made up'));
  const { copy } = structuredClone({ copy: key });
  assert.ok(copy instanceof KeyObject && copy !== key && copy.equals(key));
  const secret = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, true, ['sign']);
  const [cloned] = structuredClone([secret]);
  assert.ok(cloned instanceof CryptoKey && cloned !== secret);
  assert.deepStrictEqual(await crypto.subtle.sign('HMAC', cloned, new Uint8Array(1)), await crypto.subtle.sign('HMAC', secret, new Uint8Array(1)));
  assert.throws(() => structuredClone({ url: new URL('http://a.example/') }), { name: 'DataCloneError' });
});
