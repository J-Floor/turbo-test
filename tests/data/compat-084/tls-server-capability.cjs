const testCase = globalThis.test || require('node:test');
const assert = require('node:assert/strict');
const tls = require('node:tls');

testCase('TLS server construction does not call its listener', () => {
  let called = false;
  const listener = () => { called = true; };
  for (const server of [new tls.Server({}, listener), tls.Server({}, listener), tls.createServer({}, listener)]) {
    assert.equal(server instanceof tls.Server, true);
    assert.deepEqual(server.listeners('secureConnection'), [listener]);
    assert.equal(server.listening, false);
  }
  assert.equal(called, false);
});

testCase('a class derived from the TLS Server constructs', () => {
  class Derived extends tls.Server {}
  const server = new Derived();
  assert.equal(server instanceof Derived && server instanceof tls.Server, true);
});
