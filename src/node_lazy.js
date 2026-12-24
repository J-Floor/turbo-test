// ---- names whose code loads when they are first used (runtime_parts.rs) ----
const __parts = Object.create(null);
const __part = (name) => (__parts[name] ??= globalThis.__ttRuntimePart(name));
const __enumerableValue = (value) => ({ value, writable: true, enumerable: true, configurable: true });
// Names that a getter replaces with the value of the part, as Node's defineLazyProperties does.
function __lazyNames(target, part, names) {
  for (const name of names.split(' ')) {
    const set = (value) => Object.defineProperty(target, name, __enumerableValue(value));
    const get = () => {
      const value = __part(part)[name];
      set(value);
      return value;
    };
    Object.defineProperty(target, name, { get, set, enumerable: true, configurable: true });
  }
}
// Functions that load their part with the first call: { name: its length }.
function __lazyCalls(target, part, lengths) {
  for (const [name, length] of Object.entries(lengths)) {
    const call = function (...args) { return __part(part)[name].apply(this, args); };
    Object.defineProperties(call, { name: { value: name, configurable: true }, length: { value: length, configurable: true } });
    Object.defineProperty(target, name, __enumerableValue(call));
  }
}
