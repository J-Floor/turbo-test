const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { promisify } = require('node:util');

// Half of a surrogate pair has no UTF-8: Node writes U+FFFD. The backslashes stay as they are.
const GIVEN = 'a\ud83d \\ud83d \\\\ud83d \udc00b \ud83d\ude00';
const TAKEN = 'a\ufffd \\ud83d \\\\ud83d \ufffdb \ud83d\ude00';

test('SQLite takes it in values and in statements', () => {
  const db = new DatabaseSync(':memory:');
  assert.equal(db.prepare('select ? as v').get(GIVEN).v, TAKEN);
  assert.equal(db.prepare('select $v as v').get({ $v: GIVEN }).v, TAKEN);
  assert.equal(db.prepare(`select '${GIVEN}' as v`).get().v, TAKEN);
  db.close();
});

test('a child process takes it in arguments and in its environment', async () => {
  assert.equal(String(execFileSync('printf', ['%s', GIVEN])), TAKEN);
  assert.equal((await promisify(execFile)('printf', ['%s', GIVEN])).stdout, TAKEN);
  assert.equal(String(execFileSync('sh', ['-c', 'printf %s "$TEXT"'], { env: { ...process.env, TEXT: GIVEN } })), TAKEN);
});
