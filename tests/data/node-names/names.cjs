// Writes the public names of the built-in modules, of their classes and objects, and of the
// globals to `names.json`: under node as a program, under turbo-test as a test.
const fs = require('node:fs');

// private in Node: a leading underscore, and symbols other than the well-known and `nodejs.*` ones
const isPublic = (name) => !/^(_|Symbol\((?!Symbol\.|nodejs\.))/.test(name);
const ofFunctions = new Set(['length', 'name', 'prototype', 'arguments', 'caller']);
const isClass = (value) => typeof value === 'function' && value.prototype !== null && typeof value.prototype === 'object';
const isNamespace = (value) => value !== null && typeof value === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(value));

const objects = {}; // name of an object -> its names, or the name under which it was listed before
const listed = new Map();
function list(name, value) {
  if (listed.has(value)) { objects[name] = listed.get(value); return false; }
  listed.set(value, name);
  const names = Reflect.ownKeys(value).map(String).filter(isPublic);
  objects[name] = typeof value === 'function' ? names.filter((one) => !ofFunctions.has(one)) : names;
  return true;
}
// every plain function has a prototype too, with nothing in it
const hasMethods = (member) => isClass(member) && Reflect.ownKeys(member.prototype).some((key) => key !== 'constructor');
function listMember(name, member) {
  if (hasMethods(member)) list(`${name}.prototype`, member.prototype);
  if (typeof member === 'function' || isNamespace(member)) list(name, member);
}
function listModule(name, exports) {
  if (!list(name, exports)) return;
  for (const key of Reflect.ownKeys(exports)) {
    if (typeof key === 'string' && isPublic(key) && !ofFunctions.has(key)) listMember(`${name}.${key}`, exports[key]);
  }
}

// `constants` and `sys` are deprecated copies; `test` is the runner of Node, `sea` its packer
const left = /^(_|constants$|sys$|test|sea$)/;
function collect() {
  const { builtinModules } = require('node:module');
  const modules = [...builtinModules.map((name) => name.replace('node:', '')), 'sqlite'];
  for (const name of [...new Set(modules)].filter((one) => !left.test(one)).sort()) listModule(`node:${name}`, require(`node:${name}`));
  list('globalThis', globalThis);
  for (const name of Object.getOwnPropertyNames(globalThis).filter((one) => /^[A-Z]/.test(one))) listMember(name, globalThis[name]);
  for (const name of ['process', 'console']) listModule(name, globalThis[name]);
  for (const name of ['process', 'performance', 'crypto', 'navigator']) list(`(prototype of ${name})`, Object.getPrototypeOf(globalThis[name]));
  fs.writeFileSync('names.json', JSON.stringify(objects));
}
if (globalThis.it) globalThis.it('names', collect); else collect();
