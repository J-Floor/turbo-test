const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');

const failure = (run) => {
  try {
    return run();
  } catch (error) {
    return [error.name, error.code];
  }
};

test('a large text goes both ways', () => {
  const text = 'wasm\0\xff\x80'.repeat(100_000);
  const encoded = btoa(text);
  assert.strictEqual(encoded, Buffer.from(text, 'latin1').toString('base64'));
  assert.strictEqual(atob(encoded) === text, true);
});

test('padding and white space', () => {
  assert.deepStrictEqual(['YQ==', 'YQ', ' Y Q\n= =', 'YWI=', 'YWI', 'YWJj', ''].map((s) => atob(s)), ['a', 'a', 'a', 'ab', 'ab', 'abc', '']);
});

test('what is not base64 is refused', () => {
  const refused = ['InvalidCharacterError', 5];
  for (const text of ['a', 'YQ=', 'Y=Q=', 'YWJj=', '====', 'YW-_', 'é', 'YWJjZ']) assert.deepStrictEqual([text, failure(() => atob(text))], [text, refused]);
  assert.deepStrictEqual(failure(() => btoa('\u0100')), refused);
  assert.deepStrictEqual(failure(() => btoa()), ['TypeError', 'ERR_MISSING_ARGS']);
  assert.deepStrictEqual(failure(() => atob()), ['TypeError', 'ERR_MISSING_ARGS']);
});

test('other values are read as text', () => {
  assert.deepStrictEqual([btoa(12), btoa(null), atob(1234)], ['MTI=', 'bnVsbA==', atob('1234')]);
});
