// Text to bytes and back: every result is written out as Node gives it.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { StringDecoder } = require('node:string_decoder');

const bytes = (hex) => Buffer.from(hex, 'hex');
const hex = (view) => Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('hex');
const long = (text) => text.repeat(5000);

test('broken UTF-8 gives one U+FFFD for each maximal part', () => {
  const cases = [
    ['', ''],
    ['61', 'a'],
    ['c3a9e6bca2f09f9880', 'é漢😀'],
    ['efbbbf61', '\ufeffa'],
    ['80', '\ufffd'],
    ['c0af', '\ufffd\ufffd'],
    ['c1bf', '\ufffd\ufffd'],
    ['e08080', '\ufffd\ufffd\ufffd'],
    ['e0a0', '\ufffd'],
    ['e0a061', '\ufffda'],
    ['eda080', '\ufffd\ufffd\ufffd'],
    ['ed9fbf', '\ud7ff'],
    ['f0808080', '\ufffd\ufffd\ufffd\ufffd'],
    ['f09f98', '\ufffd'],
    ['f09f9861', '\ufffda'],
    ['f09f61', '\ufffda'],
    ['f09ff09f9880', '\ufffd😀'],
    ['f48fbfbf', '\u{10ffff}'],
    ['f4908080', '\ufffd\ufffd\ufffd\ufffd'],
    ['f5808080', '\ufffd\ufffd\ufffd\ufffd'],
    ['fffe', '\ufffd\ufffd'],
    ['61e6bc62e6', 'a\ufffdb\ufffd'],
  ];
  for (const [input, text] of cases) {
    assert.strictEqual(bytes(input).toString(), text, input);
    assert.strictEqual(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes(input)), text, input);
    // the same bytes inside a text that is long enough for another way through the engine
    const around = Buffer.concat([Buffer.from(long('é')), bytes(input), Buffer.from(long('漢'))]);
    assert.strictEqual(around.toString('utf8'), long('é') + text + long('漢'), `long ${input}`);
  }
});

test('single bytes and UTF-16 units become text', () => {
  const all = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
  const codes = Array.from(all);
  assert.strictEqual(all.toString('latin1'), String.fromCharCode(...codes));
  assert.strictEqual(all.toString('binary'), String.fromCharCode(...codes));
  assert.strictEqual(all.toString('ascii'), String.fromCharCode(...codes.map((code) => code & 0x7f)));
  assert.strictEqual(bytes('61003dd800de62').toString('utf16le'), 'a\ud83d\ude00');
  assert.strictEqual(bytes('3dd8').toString('ucs2'), '\ud83d');
  assert.strictEqual(bytes('ff').toString('utf16le'), '');
  for (const encoding of ['utf8', 'latin1', 'ascii', 'utf16le', 'hex', 'base64', 'base64url']) {
    assert.strictEqual(Buffer.alloc(0).toString(encoding), '');
    assert.strictEqual(Buffer.from('', encoding).length, 0);
  }
});

test('ranges, odd addresses and shared memory', () => {
  const whole = Buffer.from('xé漢😀z');
  assert.strictEqual(whole.toString('utf8', 1, 3), 'é');
  assert.strictEqual(whole.toString('utf8', 2, 6), '\ufffd漢');
  assert.strictEqual(whole.toString('utf8', 1, 5), 'é\ufffd');
  assert.strictEqual(whole.toString('utf8', 6, 9), '\ufffd');
  assert.strictEqual(whole.subarray(1).toString('utf16le', 0, 5), '\ua9c3\ubce6');
  assert.strictEqual(whole.toString('latin1', -4, 2), 'x\xc3');
  assert.strictEqual(whole.toString('ascii', 1, 400), 'C)f<"p\x1f\x18\x00z');
  const shared = Buffer.from(new SharedArrayBuffer(12), 1, 9);
  assert.strictEqual(shared.write('é漢x', 1), 6);
  assert.strictEqual(shared.toString('utf8', 1, 7), 'é漢x');
  assert.strictEqual(shared.write('\u6f22b', 0, 'utf16le'), 4);
  assert.strictEqual(shared.toString('hex'), '226f6200bca2780000');
  assert.strictEqual(new Uint8Array(shared.buffer)[0], 0);
});

test('a text longer than a string can be', () => {
  // zeroed memory that nobody writes to costs nothing
  const zeros = Buffer.alloc(0x1fffffe9);
  for (const [encoding, length] of [['latin1', 0x1fffffe9], ['hex', 0x0ffffff5], ['base64', 0x18000000], ['base64url', 0x18000000]]) {
    assert.throws(() => zeros.toString(encoding, 0, length), { name: 'Error', code: 'ERR_STRING_TOO_LONG' }, encoding);
  }
});

test('text becomes bytes', () => {
  const cases = [
    ['é漢😀', 'utf8', 'c3a9e6bca2f09f9880'],
    ['\ud83dx\udc00', 'utf8', 'efbfbd78efbfbd'],
    ['\ude00\ud83d', 'utf8', 'efbfbdefbfbd'],
    ['é漢😀', 'latin1', 'e9223d00'],
    ['é漢😀', 'ascii', 'e9223d00'],
    ['é漢\ud83d', 'utf16le', 'e900226f3dd8'],
    ['abc', 'hex', 'ab'],
    ['aBCdzzef', 'hex', 'abcd'],
    ['ab c', 'hex', 'ab'],
    ['QUJDREVG', 'base64', '414243444546'],
    ['QUJDRE==', 'base64', '41424344'],
    ['QUJDR', 'base64', '414243'],
    ['QU-_', 'base64', '414fbf'],
    ['QU+/', 'base64url', '414fbf'],
    ['QU+_', 'base64', '414fbf'],
    ['Q!U\n\u00e9J D', 'base64', '414243'],
    ['QUJD\u6f22REVG', 'base64', '414243444546'],
    ['QU=JD', 'base64', '41'],
    ['QQ==QUJD', 'base64', '41'],
    ['=QUJD', 'base64', ''],
    ['Q', 'base64', ''],
  ];
  for (const [text, encoding, result] of cases) {
    const label = JSON.stringify([text, encoding]);
    assert.strictEqual(Buffer.from(text, encoding).toString('hex'), result, label);
    const target = Buffer.alloc(16, 0xee);
    assert.strictEqual(target.write(text, 1, encoding), result.length / 2, label);
    assert.strictEqual(target.toString('hex'), `ee${result}`.padEnd(32, 'e'), label);
  }
  assert.strictEqual(Buffer.from(long('é漢😀\ud83d'), 'utf8').toString(), long('é漢😀\ufffd'));
  assert.strictEqual(Buffer.byteLength(long('é漢😀\ud83d')), 60000);
  assert.strictEqual(Buffer.byteLength(long('\xe9a')), 15000);
});

test('a write stops before the character that does not fit', () => {
  const written = (text, length, encoding) => {
    const target = Buffer.alloc(12, 0xee);
    const count = target.write(text, 1, length, encoding);
    assert.strictEqual(target.toString('hex', 1 + count), 'ee'.repeat(11 - count));
    return target.toString('hex', 1, 1 + count);
  };
  const text = 'é漢😀';
  const sizes = [0, 0, 2, 2, 2, 5, 5, 5, 5, 9, 9];
  sizes.forEach((size, room) => assert.strictEqual(written(text, room, 'utf8'), 'c3a9e6bca2f09f9880'.slice(0, size * 2), `${room}`));
  assert.strictEqual(written('\ud83dx', 2, 'utf8'), '');
  assert.strictEqual(written('x\ud83d', 3, 'utf8'), '78');
  assert.strictEqual(written(text, 2, 'latin1'), 'e922');
  assert.strictEqual(written(text, 5, 'utf16le'), 'e900226f');
  assert.strictEqual(written('abcdzz', 1, 'hex'), 'ab');
  assert.strictEqual(written('QUJDREVG', 5, 'base64'), '4142434445');
  assert.strictEqual(written('QU!JDREVG', 4, 'base64'), '41424344');
  const small = Buffer.alloc(3);
  assert.strictEqual(small.write('漢漢'), 3);
  assert.strictEqual(small.write('abc', 3), 0);
  assert.strictEqual(small.toString(), '漢');
  assert.strictEqual(small.utf8Write('éé', 0, 3), 2);
  assert.strictEqual(small.toString('hex'), 'c3a9a2');
});

test('TextEncoder counts what it read and wrote', () => {
  const encoder = new TextEncoder();
  const into = (text, size) => {
    const target = new Uint8Array(size);
    const { read, written } = encoder.encodeInto(text, target);
    return [read, written, hex(target)];
  };
  assert.deepStrictEqual(into('a😀', 4), [1, 1, '61000000']);
  assert.deepStrictEqual(into('a😀', 5), [3, 5, '61f09f9880']);
  assert.deepStrictEqual(into('a\ud83d', 3), [1, 1, '610000']);
  assert.deepStrictEqual(into('a\ud83d', 4), [2, 4, '61efbfbd']);
  assert.deepStrictEqual(into('é', 1), [0, 0, '00']);
  assert.deepStrictEqual(into('é', 0), [0, 0, '']);
  assert.deepStrictEqual(into('', 2), [0, 0, '0000']);
  const target = new Uint8Array(100);
  encoder.encodeInto('漢', target.subarray(97));
  assert.strictEqual(hex(target.subarray(96)), '00e6bca2');
  const encoded = encoder.encode('\udc00é');
  assert.strictEqual(encoded.constructor, Uint8Array);
  assert.strictEqual(encoded.buffer.byteLength, 5);
  assert.strictEqual(hex(encoded), 'efbfbdc3a9');
  assert.strictEqual(encoder.encode().length, 0);
});

test('TextDecoder refuses, streams and strips the mark', () => {
  const strict = new TextDecoder('utf-8', { fatal: true });
  for (const input of ['80', 'e0a0', 'eda080', 'f4908080', '61ff']) {
    assert.throws(() => strict.decode(bytes(input)), { name: 'TypeError', code: 'ERR_ENCODING_INVALID_ENCODED_DATA' }, input);
  }
  assert.strictEqual(strict.decode(bytes('efbbbfc3a9')), 'é');
  assert.strictEqual(strict.decode(bytes('f09f'), { stream: true }), '');
  assert.strictEqual(strict.decode(bytes('9880')), '😀');
  const chunks = (...inputs) => {
    const decoder = new TextDecoder();
    return [...inputs.map((input) => decoder.decode(bytes(input), { stream: true })), decoder.decode()];
  };
  assert.deepStrictEqual(chunks('ef', 'bb', 'bf61', 'efbbbf'), ['', '', 'a', '\ufeff', '']);
  assert.deepStrictEqual(chunks('61f0', '9f98', '80e6'), ['a', '', '😀', '\ufffd']);
  assert.deepStrictEqual(chunks('f09f', '61'), ['', '\ufffda', '']);
  assert.deepStrictEqual(chunks('e080', '80'), ['\ufffd\ufffd', '\ufffd', '']);
  assert.strictEqual(new TextDecoder().decode(new Uint16Array([0x6261, 0x6463]).subarray(1)), 'cd');
});

test('StringDecoder joins chunks, also when the caller uses its buffer again', () => {
  const pieces = (encoding, ...inputs) => {
    const decoder = new StringDecoder(encoding);
    const chunk = Buffer.alloc(8);
    const read = (input) => {
      const length = bytes(input).copy(chunk);
      const text = decoder.write(chunk.subarray(0, length));
      chunk.fill(0);
      return text;
    };
    return [...inputs.map(read), decoder.end()];
  };
  assert.deepStrictEqual(pieces('utf8', '61e6', 'bc', 'a262f0'), ['a', '', '漢b', '\ufffd']);
  assert.deepStrictEqual(pieces('utf16le', '61', '003dd8', '00de'), ['', 'a', '😀', '']);
  assert.deepStrictEqual(pieces('base64', '4142', '4344'), ['', 'QUJD', 'RA==']);
  assert.deepStrictEqual(pieces('base64url', 'fbff', 'fefb'), ['', '-__-', '-w']);
  assert.deepStrictEqual(pieces('latin1', 'e961'), ['éa', '']);
  assert.deepStrictEqual(pieces('ascii', 'e961'), ['ia', '']);
  assert.deepStrictEqual(pieces('hex', '0aff'), ['0aff', '']);
});

test('btoa and atob', () => {
  const text = String.fromCharCode(...Array.from({ length: 256 }, (_, index) => index));
  const encoded = Buffer.from(text, 'latin1').toString('base64');
  assert.strictEqual(btoa(text), encoded);
  assert.strictEqual(atob(encoded), text);
  assert.strictEqual(atob(' Y W\nJ j '), 'abc');
  assert.strictEqual(atob('YR'), 'a');
  assert.strictEqual(atob(''), '');
  assert.strictEqual(btoa(''), '');
  assert.throws(() => btoa('漢'), { name: 'InvalidCharacterError' });
  for (const bad of ['a', 'YQ=', 'Y-_w', 'YQ==YQ==']) assert.throws(() => atob(bad), { name: 'InvalidCharacterError' }, bad);
});
