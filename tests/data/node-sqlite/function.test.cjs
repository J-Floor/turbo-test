const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const ORCHARD = "CREATE TABLE fruit (name TEXT, kind TEXT, grams INTEGER); INSERT INTO fruit VALUES ('apple', 'red', 150), ('plum', 'blue', 40), ('cherry', 'red', 8)";
const orchard = () => {
  const db = new DatabaseSync(':memory:');
  db.exec(ORCHARD);
  return db;
};
const value = (db, sql, ...args) => db.prepare(`SELECT ${sql} AS v`).get(...args).v;
const rows = (list) => list.map((row) => ({ ...row }));
const sqliteError = (message) => ({ name: 'Error', code: 'ERR_SQLITE_ERROR', message, errcode: 1, errstr: 'SQL logic error' });
const stateError = (message) => ({ name: 'Error', code: 'ERR_INVALID_STATE', message });
const typeError = (message) => ({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message });

test('a function in a query, with and without options', () => {
  const db = orchard();
  const isRed = (kind) => (kind === 'red' ? 1 : 0);
  assert.equal(db.function('is_red', { deterministic: true }, isRed), undefined);
  db.function('shout', (text) => `${text}!`);
  const red = db.prepare('SELECT shout(name) AS name FROM fruit WHERE is_red(kind) = 1 ORDER BY name');
  assert.deepEqual(rows(red.all()), [{ name: 'apple!' }, { name: 'cherry!' }]);
  assert.deepEqual(rows([...red.iterate()]), [{ name: 'apple!' }, { name: 'cherry!' }]);
  assert.equal(red.get().name, 'apple!');
});

test('a function in an UPDATE of exec(), an index, a generated column and a trigger', () => {
  const db = orchard();
  db.function('half', { deterministic: true }, (n) => Math.floor(n / 2));
  const log = [];
  db.function('note', (text) => { log.push(text); });
  db.exec('UPDATE fruit SET grams = half(grams)');
  db.exec('CREATE INDEX by_half ON fruit (half(grams))');
  db.exec('CREATE TABLE box (n INTEGER, h GENERATED ALWAYS AS (half(n)) STORED)');
  db.exec('CREATE TRIGGER seen AFTER INSERT ON box BEGIN SELECT note(new.h); END');
  db.prepare('INSERT INTO box (n) VALUES (?)').run(9);
  assert.equal(value(db, '(SELECT h FROM box)'), 4);
  assert.deepEqual(log, [4]);
  assert.equal(value(db, '(SELECT name FROM fruit WHERE half(grams) = 37)'), 'apple');
  db.function('odd', () => 1);
  assert.throws(() => db.exec('CREATE INDEX never ON fruit (odd())'), sqliteError('non-deterministic functions prohibited in index expressions'));
  db.function('direct', { deterministic: true, directOnly: true }, () => 1);
  db.exec('CREATE VIEW hidden AS SELECT direct() AS v');
  assert.throws(() => db.prepare('SELECT * FROM hidden').get(), sqliteError('unsafe use of direct()'));
});

test('every SQLite type arrives as its JavaScript type', () => {
  const db = orchard();
  let seen;
  db.function('look', { varargs: true }, (...args) => { seen = args; });
  value(db, "look(1, 1.5, 'h\u00e9\u{1f600}', NULL, x'0102', x'', '')");
  assert.deepEqual(seen, [1, 1.5, 'h\u00e9\u{1f600}', null, new Uint8Array([1, 2]), new Uint8Array(0), '']);
  value(db, 'look()');
  assert.deepEqual(seen, []);
  db.function('look', { varargs: true, useBigIntArguments: true }, (...args) => { seen = args; });
  value(db, 'look(9007199254740993, 2.5)');
  assert.deepEqual(seen, [9007199254740993n, 2.5]);
  db.function('look', { varargs: true }, () => assert.fail('it is not called'));
  assert.throws(() => value(db, 'look(9007199254740993)'), {
    name: 'RangeError', code: 'ERR_OUT_OF_RANGE', message: 'Value is too large to be represented as a JavaScript number: 9007199254740993',
  });
});

test('a returned value becomes a SQLite value, or an error', () => {
  const db = orchard();
  let result;
  db.function('give', () => result);
  const given = (next) => { result = next; const row = db.prepare('SELECT give() AS v, typeof(give()) AS t').get(); return [row.v, row.t]; };
  assert.deepEqual(given(1), [1, 'real']);
  assert.deepEqual(given(-0), [-0, 'real']);
  assert.deepEqual(given(7n), [7, 'integer']);
  assert.deepEqual(given('a\0b'), ['a\0b', 'text']);
  assert.deepEqual(given('\ud800x'), ['\ufffdx', 'text']);
  for (const none of [undefined, null, NaN]) assert.deepEqual(given(none), [null, 'null']);
  const long = new Uint8Array(100).fill(7);
  for (const bytes of [new Uint8Array([1, 2]), new DataView(new ArrayBuffer(4), 1), new Uint8Array(0), long.subarray(3)]) {
    assert.deepEqual(given(bytes), [new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), 'blob']);
  }
  assert.deepEqual(given(new ArrayBuffer(2)), [new Uint8Array(2), 'blob']);
  assert.deepEqual(given(new SharedArrayBuffer(2)), [new Uint8Array(2), 'blob']);
  for (const other of [true, {}, [1], Symbol('s'), () => 1, new Date(0), { then() {} }]) {
    assert.throws(() => given(other), sqliteError('Returned JavaScript value cannot be converted to a SQLite value'));
  }
  assert.throws(() => given(Promise.resolve(1)), sqliteError('Asynchronous user-defined functions are not supported'));
  assert.throws(() => given(2n ** 63n), sqliteError('BigInt value is too large for SQLite'));
});

test('what a function throws comes out as the same object', () => {
  const db = orchard();
  const own = new TypeError('own');
  let thrown = own;
  db.function('fail', () => { throw thrown; });
  const select = db.prepare('SELECT fail() FROM fruit');
  const same = (run) => { try { run(); } catch (error) { return error === thrown; } return false; };
  for (thrown of [own, undefined, 'text', null]) {
    for (const use of [() => select.get(), () => select.all(), () => select.run(), () => db.exec('UPDATE fruit SET grams = fail()')]) assert.ok(same(use));
  }
  thrown = own;
  const iterator = select.iterate();
  assert.ok(same(() => iterator.next()));
  assert.ok(same(() => iterator.next()));
  assert.deepEqual({ ...iterator.return() }, { done: true, value: null });
  assert.equal(value(db, '(SELECT sum(grams) FROM fruit)'), 198, 'the update was undone');
});

test('the count of arguments is the length of the function', () => {
  const db = orchard();
  db.function('plus', (a, b) => a + b);
  assert.equal(value(db, 'plus(1, 2)'), 3);
  assert.throws(() => value(db, 'plus(1)'), sqliteError('wrong number of arguments to function plus()'));
  db.function('plus', (a) => a);
  assert.equal(value(db, 'plus(1) + plus(1, 2)'), 4, 'one function for each count');
  db.function('many', { varargs: true }, (...args) => args.length);
  assert.equal(value(db, 'many() + many(1, 2, 3)'), 3);
  assert.throws(() => value(db, 'none()'), sqliteError('no such function: none'));
});

test('a function gets no receiver', () => {
  const db = orchard();
  let receiver = 1;
  db.function('self', function self() { 'use strict'; receiver = this; });
  value(db, 'self()');
  assert.equal(receiver, undefined);
});

test('a function is replaced, also for a prepared statement, but not while one runs', () => {
  const db = orchard();
  db.function('label', () => 'old');
  const select = db.prepare('SELECT label() AS v FROM fruit');
  assert.equal(select.get().v, 'old');
  db.function('label', () => 'new');
  assert.equal(select.get().v, 'new');
  const iterator = select.iterate();
  iterator.next();
  assert.throws(() => db.function('label', () => 'later'), {
    code: 'ERR_SQLITE_ERROR', errcode: 5, message: 'unable to delete/modify user-function due to active statements',
  });
  assert.equal(iterator.next().value.v, 'new');
  iterator.return();
  db.function('itself', () => { db.function('itself', () => 2); return 1; });
  assert.throws(() => value(db, 'itself()'), { errcode: 5 });
  db.close();
  db.open();
  assert.throws(() => db.prepare('SELECT label()'), sqliteError('no such function: label'));
});

test('arguments are checked in the order of Node', () => {
  const db = orchard();
  const one = () => 1;
  for (const args of [[], [1], [null, one]]) assert.throws(() => db.function(...args), typeError('The "name" argument must be a string.'));
  for (const options of [undefined, null, 1]) assert.throws(() => db.function('f', options, one), typeError('The "options" argument must be an object.'));
  for (const args of [['f'], ['f', null], ['f', {}, 1], ['f', {}, undefined]]) assert.throws(() => db.function(...args), typeError('The "function" argument must be a function.'));
  const names = ['useBigIntArguments', 'varargs', 'deterministic', 'directOnly'];
  while (names.length) {
    const options = Object.fromEntries(names.map((name) => [name, 1]));
    assert.throws(() => db.function('f', options, 1), typeError(`The "options.${names.shift()}" argument must be a boolean.`));
  }
  assert.equal(db.function('f', one, one), undefined, 'a function is an object too');
  assert.equal(db.function.length, 0);
  db.close();
  assert.throws(() => db.function(1), stateError('database is not open'));
});

test('a function uses its own database', () => {
  const db = orchard();
  db.function('weight', (kind) => db.prepare('SELECT sum(grams) AS v FROM fruit WHERE kind = ?').get(kind).v);
  assert.deepEqual(rows(db.prepare('SELECT DISTINCT kind, weight(kind) AS w FROM fruit ORDER BY kind').all()), [{ kind: 'blue', w: 40 }, { kind: 'red', w: 158 }]);
  db.function('grow', () => { db.exec("INSERT INTO fruit VALUES ('fig', 'green', 1)"); return [...db.prepare('SELECT 1 FROM fruit').iterate()].length; });
  assert.equal(value(db, 'grow() + grow()'), 9);
  db.function('broken', () => { db.exec('nonsense'); });
  assert.throws(() => value(db, 'broken()'), sqliteError('near "nonsense": syntax error'));
  db.function('caught', () => { try { return value(db, 'broken()'); } catch (error) { return error.message; } });
  assert.equal(value(db, 'caught()'), 'near "nonsense": syntax error');
  db.function('define', () => { db.function('defined', () => 5); return value(db, 'defined()'); });
  assert.equal(value(db, 'define()'), 5);
});

test('a function uses another database, and closes it', () => {
  const db = orchard();
  const other = orchard();
  db.function('elsewhere', () => {
    const inner = new DatabaseSync(':memory:');
    inner.function('three', () => 3);
    const three = value(inner, 'three()');
    inner.close();
    other.close();
    return three;
  });
  assert.equal(value(db, 'elsewhere()'), 3);
  assert.equal(other.isOpen, false);
  const outer = orchard();
  outer.function('back', () => { db.function('close_outer', () => outer.close()); return value(db, 'close_outer()'); });
  assert.throws(() => value(outer, 'back()'), stateError('database cannot be closed while in a callback'));
  assert.equal(outer.isOpen, true);
});

test('the running database and statement cannot be closed or entered', () => {
  const db = orchard();
  let use;
  let select;
  db.function('use_it', () => use());
  const refused = (message, next, run = () => select.get()) => {
    use = next;
    select = db.prepare('SELECT use_it() AS v');
    assert.throws(run, stateError(message));
  };
  refused('database cannot be closed while in a callback', () => db.close());
  for (const next of [() => select.get(), () => select.run(), () => select.all(), () => select.iterate(), () => select.close(), () => select[Symbol.dispose]()]) {
    refused('statement is already being executed', next);
  }
  let iterator;
  const step = () => { iterator = select.iterate(); iterator.next(); };
  refused('statement is already being executed', () => iterator.next(), step);
  refused('statement is already being executed', () => iterator.return(), step);
  use = () => { db[Symbol.dispose](); return `${db.isOpen} ${select.sourceSQL} ${select.expandedSQL} ${select.columns().length}`; };
  select = db.prepare('SELECT use_it() AS v');
  assert.equal(select.get().v, 'true SELECT use_it() AS v SELECT use_it() AS v 1');
  db.close();
  assert.equal(db.isOpen, false);
});

test('a function that never ends its recursion throws a RangeError', () => {
  const db = orchard();
  db.function('deep', (n) => value(db, 'deep(?)', n + 1));
  assert.throws(() => value(db, 'deep(0)'), { name: 'RangeError', message: 'Maximum call stack size exceeded' });
  assert.equal(value(db, '1'), 1);
});

test('a time limit ends a query through its function', () => {
  const vm = require('node:vm');
  const db = orchard();
  db.function('spin', () => { for (;;); });
  db.function('same', (n) => n);
  for (const sql of ['SELECT spin()', 'WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c) SELECT sum(same(n)) FROM c']) {
    for (const run of [() => db.prepare(sql).get(), () => db.exec(sql)]) {
      assert.throws(() => vm.runInNewContext('run()', { run }, { timeout: 50 }), { code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' });
    }
  }
  assert.equal(value(db, 'same(5)'), 5);
  db.close();
});

test('a mock is a function', () => {
  const db = orchard();
  const double = (globalThis.vi ?? require('node:test').mock).fn((n) => n * 2);
  db.function('double', { varargs: true }, double);
  assert.equal(value(db, 'double(4)'), 8);
  assert.equal(double.mock.calls.length, 1);
  assert.deepEqual([...(double.mock.calls[0].arguments ?? double.mock.calls[0])], [4]);
});

test('a statement closes once, and an iterator ends when its statement runs again', () => {
  const db = orchard();
  const select = db.prepare('SELECT name FROM fruit');
  const iterator = select.iterate();
  iterator.next();
  select.get();
  assert.throws(() => iterator.next(), stateError('iterator was invalidated'));
  assert.deepEqual({ ...iterator.return() }, { done: true, value: null });
  assert.equal(select.close(), undefined);
  for (const use of [() => select.close(), () => select.get(), () => select.sourceSQL, () => select.setReadBigInts(true), () => iterator.next()]) {
    assert.throws(use, stateError('statement has been finalized'));
  }
  assert.equal(select[Symbol.dispose](), undefined);
});

test('prepare() takes the options of the statement', () => {
  const db = orchard();
  assert.deepEqual(db.prepare('SELECT 1 AS a', { readBigInts: true, returnArrays: true }).get(), [1n]);
  assert.throws(() => db.prepare('SELECT 1', null), typeError('The "options" argument must be an object.'));
  assert.throws(() => db.prepare('SELECT 1', { returnArrays: 1 }), typeError('The "options.returnArrays" argument must be a boolean.'));
});
