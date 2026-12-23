const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

// Only a database that is not defensive lets SQL write its own schema.
const writable = (db) => {
  db.exec('PRAGMA writable_schema = ON');
  return db.prepare('PRAGMA writable_schema').get().writable_schema;
};

test('a database is defensive unless it is told not to be', () => {
  assert.equal(writable(new DatabaseSync(':memory:')), 0);
  assert.equal(writable(new DatabaseSync(':memory:', { defensive: false })), 1);
  assert.throws(() => new DatabaseSync(':memory:', { defensive: 1 }), { code: 'ERR_INVALID_ARG_TYPE' });
});

test('enableDefensive changes it', () => {
  const db = new DatabaseSync(':memory:');
  assert.equal(db.enableDefensive(false), undefined);
  assert.equal(writable(db), 1);
  assert.throws(() => db.enableDefensive(1), { message: 'The "active" argument must be a boolean.' });
  db.close();
  assert.throws(() => db.enableDefensive(true), { code: 'ERR_INVALID_STATE' });
});
