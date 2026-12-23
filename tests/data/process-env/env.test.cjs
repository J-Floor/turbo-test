const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { execFileSync, spawn, spawnSync } = require('node:child_process');

const env = process.env;
const KEY = Symbol('key');
const set = (value) => { env.T = value; return env.T; };

test('a value becomes a string', () => {
  const values = [5, undefined, null, false, {}, [1, 2], 5n, NaN, -0, { [Symbol.toPrimitive]: (hint) => hint }, { toString: () => 'own' }];
  assert.deepStrictEqual(values.map(set), ['5', 'undefined', 'null', 'false', '[object Object]', '1,2', '5', 'NaN', '0', 'string', 'own']);
  assert.strictEqual((env.T = 4), 4);
});

test('a symbol, or a value that throws, throws and changes nothing', () => {
  const message = 'Cannot convert a Symbol value to a string';
  set('kept');
  assert.throws(() => set(KEY), { name: 'TypeError', message });
  assert.throws(() => { env[KEY] = 'x'; }, { name: 'TypeError', message });
  assert.throws(() => Object.defineProperty(env, KEY, { value: 'x', configurable: true, writable: true, enumerable: true }), { name: 'TypeError', message });
  assert.throws(() => set({ toString() { throw new Error('mine'); } }), { message: 'mine' });
  assert.strictEqual(env.T, 'kept');
  assert.deepStrictEqual([env[KEY], KEY in env, delete env[KEY]], [undefined, false, true]);
});

test('operators and Object.assign', () => {
  Object.assign(env, { A1: 1, A2: undefined, A3: null });
  assert.deepStrictEqual([env.A1, env.A2, env.A3], ['1', 'undefined', 'null']);
  env.A1 += 1;
  env.A3 = 1;
  env.A3++;
  delete env.A2;
  env.A2 ??= 4;
  assert.deepStrictEqual([env.A1, env.A2, env.A3], ['11', '4', '2']);
  assert.deepStrictEqual([Reflect.set(env, 'A1', 7), env.A1], [true, '7']);
});

test('names that are numbers, and names the system refuses', () => {
  env[1] = 2;
  // Node 24 keeps the number here, and Node 26 does not
  assert.deepStrictEqual([`${env[1]}`, `${env['1']}`, Object.keys(env).includes('1')], ['2', '2', true]);
  assert.strictEqual(execFileSync('/usr/bin/env', { encoding: 'utf8' }).split('\n').includes('1=2'), true);
  delete env[1];
  env[''] = 'x';
  env['A=B'] = 'x';
  assert.deepStrictEqual(['' in env, 'A=B' in env], [false, false]);
  assert.deepStrictEqual([set('a\0b'), set('\ud800')], ['a', '\ufffd']);
});

test('delete, in and the list of names', () => {
  'use strict';
  env.D = 'x';
  assert.deepStrictEqual(['D' in env, Object.hasOwn(env, 'D'), Object.keys(env).includes('D')], [true, true, true]);
  assert.deepStrictEqual(Object.getOwnPropertyDescriptor(env, 'D'), { value: 'x', writable: true, enumerable: true, configurable: true });
  assert.deepStrictEqual([delete env.D, delete env.D, 'D' in env, env.D], [true, true, false, undefined]);
  assert.strictEqual(typeof env.hasOwnProperty, 'function');
});

test('defineProperty takes only a plain value', () => {
  const plain = { configurable: true, writable: true, enumerable: true };
  Object.defineProperty(env, 'P', { ...plain, value: 5 });
  assert.strictEqual(env.P, '5');
  const code = 'ERR_INVALID_OBJECT_DEFINE_PROPERTY';
  const only = "'process.env' only accepts a configurable, writable, and enumerable data descriptor";
  for (const wrong of [{}, plain, { value: 'x' }, { ...plain, value: 'x', writable: false }]) {
    assert.throws(() => Object.defineProperty(env, 'P', wrong), { name: 'TypeError', code, message: only });
  }
  assert.throws(() => Object.defineProperty(env, 'P', { get: () => 1, configurable: true, enumerable: true }), {
    name: 'TypeError', code, message: "'process.env' does not accept an accessor(getter/setter) descriptor",
  });
  assert.strictEqual(env.P, '5');
});

test('an object that inherits from it keeps its own values', () => {
  delete env.O;
  const own = Object.create(env);
  own.O = 5;
  assert.deepStrictEqual([own.O, env.O], [5, undefined]);
});

test('copies', () => {
  env.C = 1;
  assert.deepStrictEqual([{ ...env }.C, JSON.parse(JSON.stringify(env)).C, structuredClone(env).C, structuredClone({ env }).env.C], ['1', '1', '1', '1']);
  assert.strictEqual(require('node:util').types.isProxy(env), false);
  assert.strictEqual(require('node:process').env, env);
});

test('child processes get the strings', async () => {
  Object.assign(env, { N: 5, U: undefined, B: true });
  const args = ['-c', 'echo "$N $U $B"'];
  assert.strictEqual(execFileSync('/bin/sh', args, { encoding: 'utf8' }), '5 undefined true\n');
  assert.strictEqual(spawnSync('/bin/sh', args, { env, encoding: 'utf8' }).stdout, '5 undefined true\n');
  const child = spawn('/bin/sh', args);
  let text = '';
  child.stdout.on('data', (part) => { text += part; });
  await new Promise((resolve) => child.on('close', resolve));
  assert.strictEqual(text, '5 undefined true\n');
});
