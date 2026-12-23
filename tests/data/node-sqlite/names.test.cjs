const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

// Every name and constant of node:sqlite, as a text that this file and Node 24 both make.
const surface = `(() => {
  const sqlite = require('node:sqlite');
  const db = new sqlite.DatabaseSync(':memory:');
  const statement = db.prepare('SELECT 1');
  const store = db.createTagStore();
  const names = (object) => Reflect.ownKeys(object).map(String).filter((key) => key !== 'constructor').sort();
  const enumerable = (object) => names(object).filter((key) => Object.keys(object).includes(key));
  const { DatabaseSync, StatementSync, Session, constants, backup } = sqlite;
  const lengths = (one) => names(one.prototype).map((key) => one.prototype[key]?.length);
  return JSON.stringify({
    lengths: [DatabaseSync, StatementSync, Session].map((one) => [one.length, lengths(one)]),
    module: Object.keys(sqlite), constants, backup: [backup.name, backup.length],
    prototypes: [DatabaseSync, StatementSync, Session, store.constructor].map((one) => [one.name, names(one.prototype), enumerable(one.prototype)]),
    iterator: names(Object.getPrototypeOf(statement.iterate())).filter((key) => key !== 'Symbol(Symbol.iterator)'),
    objects: [db, statement, db.createSession(), store, db.limits].map(names),
  });
})()`;

test('the names and constants are those of Node 24', () => {
  const node = (code) => execFileSync(process.execPath, ['--no-warnings', '-p', code], { encoding: 'utf8' }).trim();
  if (!node('process.version').startsWith('v24.')) return;
  assert.deepEqual(JSON.parse(eval(surface)), JSON.parse(node(surface)));
});
