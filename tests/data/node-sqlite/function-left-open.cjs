// Leaves a query of a JavaScript function in the middle, for the next file of the isolate.
const { DatabaseSync } = require('node:sqlite');

test('a function works, and its database stays open', () => {
  const db = new DatabaseSync(':memory:');
  db.function('twice', (n) => n * 2);
  const rows = db.prepare('SELECT twice(1) AS v UNION ALL SELECT twice(2)').iterate();
  expect(rows.next().value.v).toBe(2);
});
