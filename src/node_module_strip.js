// module.stripTypeScriptTypes (Node 22.13.0 and 23.2.0, release candidate; Node 26.0.0 removed the
// transform and sourceMap options, so --node-features 26 gates them): the TypeScript source with its
// types blanked out in place (`mode: 'strip'`) or lowered to JavaScript (`mode: 'transform'`),
// through the oxc-backed native __ttStripTypes. Node 26 dropped the transform mode, so with
// --node-features 26 only 'strip' is accepted, as Node 26 does.
let __stripWarned = false;
function __stripOneOf(value, name, allowed) {
  if (allowed.includes(value)) return;
  const shown = allowed.map((item) => (typeof item === 'string' ? `'${item}'` : String(item))).join(', ');
  throw __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property '${name}' must be one of: ${shown}. Received ${__util.inspect(value)}`);
}
function __stripTypeError(name, type, value) {
  const kind = name.includes('.') ? 'property' : 'argument';
  return __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" ${kind} must be of type ${type}. Received ${__bufferReceived(value)}`);
}
function __stripType(value, name, type) {
  if (typeof value !== type) throw __stripTypeError(name, type, value);
}
const __stripSettings = ({ mode = 'strip', sourceMap = false, sourceUrl = '' }) => ({ mode, sourceMap, sourceUrl });
function __stripValidate({ mode, sourceMap, sourceUrl }) {
  __stripOneOf(mode, 'options.mode', (globalThis.__ttNodeFeatures || 22) >= 26 ? ['strip'] : ['strip', 'transform']);
  __stripType(sourceMap, 'options.sourceMap', 'boolean');
  __stripType(sourceUrl, 'options.sourceUrl', 'string');
  if (mode === 'strip') __stripOneOf(sourceMap, 'options.sourceMap', [false, undefined]);
}
function __stripOptions(options) {
  if (options === null || Array.isArray(options) || typeof options !== 'object') throw __stripTypeError('options', 'object', options);
  const settings = __stripSettings(options);
  __stripValidate(settings);
  return settings;
}
function __stripResult(code, map, sourceMap, sourceUrl) {
  if (sourceMap && map) return `${code}\n\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString('base64')}`;
  return sourceUrl ? `${code}\n\n//# sourceURL=${sourceUrl}` : code;
}
function __stripTypeScriptTypes(code, options = {}) {
  if (!__stripWarned) {
    __stripWarned = true;
    process.emitWarning('stripTypeScriptTypes is an experimental feature and might change at any time', 'ExperimentalWarning');
  }
  __stripType(code, 'code', 'string');
  const { mode, sourceMap, sourceUrl } = __stripOptions(options);
  const [kind, text, map] = globalThis.__ttStripTypes(code, mode, sourceMap);
  if (kind === 'ok') return __stripResult(text, map, sourceMap, sourceUrl);
  throw __codecError(SyntaxError, kind === 'invalid' ? 'ERR_INVALID_TYPESCRIPT_SYNTAX' : 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX', text);
}
Object.defineProperty(__stripTypeScriptTypes, 'name', { value: 'stripTypeScriptTypes', configurable: true });
__module.stripTypeScriptTypes = __stripTypeScriptTypes;
