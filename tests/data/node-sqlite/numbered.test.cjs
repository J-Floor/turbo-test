const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const values = (sql, args, prepare = (statement) => statement) => {
  const database = new DatabaseSync(':memory:');
  try { return Object.values(prepare(database.prepare(sql)).get(...args)); } finally { database.close(); }
};

test('numbered parameters bind by position', () => {
  for (const [sql, args, expected] of [
    ['SELECT ?1 AS a, ?2 AS b', [1, 2], [1, 2]], ['SELECT ?1 AS a, ?1 AS b', [1], [1, 1]], ['SELECT ?2 AS a', [5, 6], [6]], ['SELECT ?2 AS a', [5], [null]],
    ['SELECT ?3 AS a, ?1 AS b', [1, 2, 3], [3, 1]], ['SELECT ?2 AS a, ? AS b', [7, 8, 9], [8, 9]], ['SELECT ?1 AS a, $b AS b, ? AS c', [{ b: 1 }, 5, 6], [5, 1, 6]],
  ]) assert.deepEqual(values(sql, args), expected, sql);
  assert.throws(() => values('SELECT ?1 AS a, ?1 AS b', [1, 2]), { code: 'ERR_SQLITE_ERROR' });
});
test('numbered parameters bind by an object, with and without the question mark', () => {
  assert.deepEqual(values('SELECT ?1 AS a, ?1 AS b', [{ 1: 7 }]), [7, 7]);
  assert.deepEqual(values('SELECT ?1 AS a, ?2 AS b', [{ 1: 7, 2: 8 }]), [7, 8]);
  assert.deepEqual(values('SELECT ?2 AS a', [{ 2: 7 }]), [7]);
  assert.deepEqual(values('SELECT ?1 AS a', [{ '?1': 7 }]), [7]);
  assert.deepEqual(values('SELECT ?1 AS a, $b AS b', [{ b: 1, 1: 2 }]), [2, 1]);
  assert.deepEqual(values('SELECT ?01 AS a', [{ '01': 4 }]), [4]);
});
test('names that are not there, or that conflict, are refused', () => {
  const unknown = { code: 'ERR_INVALID_STATE', message: "Unknown named parameter '1'" };
  assert.throws(() => values('SELECT ?2 AS a', [{ 1: 7 }]), unknown);
  assert.throws(() => values('SELECT ? AS a', [{ 1: 7 }]), unknown);
  const strict = (statement) => { statement.setAllowBareNamedParameters(false); return statement; };
  assert.throws(() => values('SELECT ?1 AS a', [{ 1: 7 }], strict), unknown);
  assert.deepEqual(values('SELECT ?1 AS a', [{ '?1': 7 }], strict), [7]);
  assert.throws(() => values('SELECT ?1 AS a, :1 AS b', [{ 1: 4 }]), /conflicting names '\?1' and ':1'/);
});
