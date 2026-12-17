// Vite module runner (TURBO_VITE_MODULES): app modules are fetched from the project's own Vite
// host exactly as Vitest's worker fetches them (`project._transformService.fetch`), and evaluated
// with Vitest 5.1.2's evaluator wrapper and CJS globals (module-evaluator.js, MIT), so V8 runs the
// same code Vitest runs. Externalized modules load through the runner's native loader; `vitest`
// is the runtime's own API. Mocks follow Vitest's mocker for factory mocks, importOriginal /
// importActual, doMock / doUnmock and resetModules; automocking fails explicitly.
const __viteRunner = (() => {
  const CODE_DEFINITION = "'use strict';async (__vite_ssr_exports__,__vite_ssr_import_meta__,__vite_ssr_import__,__vite_ssr_dynamic_import__,__vite_ssr_exportAll__,__vite_ssr_exportName__,__filename,__dirname,module,exports,require)=>{{";
  const state = { project: '', env: 'ssr', entry: '', stack: [] };
  // id -> { exports, promise, evaluated, file, url }
  let modules = new Map();
  // resolved id -> { raw, factory } (factory undefined: automock)
  const mocks = new Map();
  const mockExports = new Map();

  function request(message) {
    const raw = globalThis.__ttViteRequest(JSON.stringify({ project: state.project, env: state.env, ...message }));
    let reply;
    try { reply = JSON.parse(raw); } catch (error) {
      throw new Error(`[turbo-test] unreadable Vite host reply to ${message.op} ${message.url ?? message.id}: ${error.message}: ${String(raw).slice(0, 200)}`);
    }
    if (reply.error) {
      const error = new Error(reply.error.message);
      if (reply.error.name) error.name = reply.error.name;
      if (reply.error.stack) error.stack = reply.error.stack;
      if (reply.error.code) error.code = reply.error.code;
      if (reply.error.frame) error.frame = reply.error.frame;
      throw error;
    }
    return reply;
  }
  const fetchModule = (url, importer) => {
    if (globalThis.process.env.TURBO_VITE_DEBUG) globalThis.log?.(`[vite] fetch ${url} from ${importer}`);
    return request({ op: 'fetch', url, importer });
  };
  const resolveId = (raw, importer) => request({ op: 'resolve', id: raw, importer });

  const toPath = (value) => (String(value).startsWith('file://') ? globalThis.__fileURLToPath(value) : String(value));
  const isPrimitive = (v) => v === null || (typeof v !== 'object' && typeof v !== 'function');

  function defineExport(exports, key, getter) {
    Object.defineProperty(exports, key, { enumerable: true, configurable: true, get: getter });
  }
  function exportAll(exports, sourceModule) {
    if (exports === sourceModule) return;
    if (isPrimitive(sourceModule) || Array.isArray(sourceModule) || sourceModule instanceof Promise) return;
    for (const key in sourceModule) {
      if (key !== 'default' && !(key in exports)) {
        try { defineExport(exports, key, () => sourceModule[key]); } catch {}
      }
    }
  }

  // Vitest's interopModule + external Proxy (module-evaluator.js): a non-.mjs namespace with a
  // default export reads missing named exports from the default.
  function interopExternal(file, namespace) {
    if (file.endsWith('.mjs') || !('default' in namespace)) return namespace;
    let mod = namespace, defaultExport = 'default' in mod ? mod.default : mod;
    if (!isPrimitive(defaultExport) && '__esModule' in defaultExport) {
      mod = defaultExport;
      if ('default' in defaultExport) defaultExport = defaultExport.default;
    }
    return new Proxy(mod, {
      get(target, prop) { return prop === 'default' ? defaultExport : (target[prop] ?? defaultExport?.[prop]); },
      has(target, prop) { return prop === 'default' ? defaultExport !== undefined : (prop in target || (defaultExport && prop in defaultExport)); },
      getOwnPropertyDescriptor(target, prop) {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, prop);
        if (descriptor) return descriptor;
        if (prop === 'default' && defaultExport !== undefined) return { value: defaultExport, enumerable: true, configurable: true };
      },
    });
  }

  async function importExternal(reply) {
    const target = reply.externalize;
    if (reply.type === 'builtin' || reply.type === 'network') return import(target);
    const file = toPath(target);
    if (/[\\/]node_modules[\\/]vitest[\\/]dist[\\/]index\.js$/.test(file)) return import('vitest');
    if (/[\\/]node_modules[\\/](vitest|@vitest[\\/][^\\/]+)[\\/]/.test(file)) {
      throw new Error(`[turbo-test] Vitest internal module ${file} is not available in the native runner`);
    }
    return interopExternal(file, await import(file));
  }

  function envProxy() {
    const booleanKeys = ['DEV', 'PROD', 'SSR'];
    return new Proxy(globalThis.process.env, {
      get(_, key) { if (typeof key !== 'string') return; return booleanKeys.includes(key) ? !!globalThis.process.env[key] : globalThis.process.env[key]; },
      set(_, key, value) { if (typeof key !== 'string') return true; globalThis.process.env[key] = booleanKeys.includes(key) ? (value ? '1' : '') : value; return true; },
    });
  }

  function importMeta(file) {
    const url = globalThis.__pathToFileURL(file).href;
    const meta = { url, filename: file, dirname: globalThis.__dirnameOf(file), env: envProxy() };
    meta.resolve = () => { throw new Error('[module runner] "import.meta.resolve" is not supported.'); };
    return meta;
  }

  // module-evaluator.js _createCJSGlobals
  function cjsGlobals(exportsObject, file) {
    const NOT_DEFINED = Symbol('not defined');
    let moduleExports = NOT_DEFINED;
    const shouldInterop = (value) => !file.endsWith('.mjs') && 'default' in value;
    const cjsExports = new Proxy(exportsObject, {
      get: (target, p, receiver) => (Reflect.has(target, p) ? Reflect.get(target, p, receiver) : Reflect.get(Object.prototype, p, receiver)),
      getPrototypeOf: () => Object.prototype,
      set: (_, p, value) => {
        if (p === 'default' && shouldInterop({ default: value }) && cjsExports !== value) {
          exportAll(cjsExports, value);
          exportsObject.default = value;
          return true;
        }
        if (!Reflect.has(exportsObject, 'default')) exportsObject.default = {};
        if (moduleExports !== NOT_DEFINED && isPrimitive(moduleExports)) {
          defineExport(exportsObject, p, () => undefined);
          return true;
        }
        if (!isPrimitive(exportsObject.default)) exportsObject.default[p] = value;
        if (p !== 'default') defineExport(exportsObject, p, () => value);
        return true;
      },
    });
    return {
      exports: cjsExports,
      module: {
        set exports(value) { exportAll(cjsExports, value); exportsObject.default = value; moduleExports = value; },
        get exports() { return cjsExports; },
      },
      require: globalThis.__mkRequire(globalThis.__dirnameOf(file), false),
    };
  }

  function newExports() {
    const exports = Object.create(null);
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module', enumerable: false, configurable: false });
    return exports;
  }

  async function evaluate(node, reply, callstack) {
    const file = reply.file || reply.id;
    const meta = importMeta(file);
    if (file === state.entry) Object.defineProperty(meta, 'vitest', { get: () => globalThis.__vitest_index__ });
    const exports = node.exports;
    const ssrImport = (url) => runImport(url, reply.id, [...callstack, reply.id]);
    const ssrDynamicImport = (url) => runImport(url, reply.id, [...callstack, reply.id]);
    const ssrExportAll = (source) => exportAll(exports, source);
    const ssrExportName = (name, getter) => defineExport(exports, name, getter);
    const cjs = cjsGlobals(exports, file);
    const fn = globalThis.__ttViteCompile(CODE_DEFINITION + reply.code + '\n}}', reply.id.startsWith('mock:') ? reply.id.slice(5) : reply.id, file, CODE_DEFINITION.length, reply.coverageMap ? JSON.stringify(reply.coverageMap) : '');
    state.stack.push(file);
    try {
      await fn(exports, meta, ssrImport, ssrDynamicImport, ssrExportAll, ssrExportName, file, meta.dirname, cjs.module, cjs.exports, cjs.require);
    } finally {
      state.stack.pop();
    }
  }

  async function inlined(reply, callstack) {
    let node = modules.get(reply.id);
    if (node) {
      if (node.evaluated) return node.exports;
      if (callstack.includes(reply.id)) return node.exports;
      return node.promise.then(() => node.exports);
    }
    node = { exports: newExports(), evaluated: false, promise: null, file: reply.file, url: reply.url };
    modules.set(reply.id, node);
    node.promise = evaluate(node, reply, callstack).then(() => { node.evaluated = true; }, (error) => { modules.delete(reply.id); throw error; });
    await node.promise;
    return node.exports;
  }

  function mockKey(reply) {
    return reply.externalize ? toPath(reply.externalize) : reply.id;
  }

  function manualMockFile(targetPath) {
    if (!targetPath || typeof globalThis.__fs_existsSync !== 'function') return null;
    const clean = toPath(targetPath);
    const slash = clean.lastIndexOf('/');
    if (slash < 0) return null;
    const dir = clean.slice(0, slash);
    const base = clean.slice(slash + 1);
    const exact = dir + '/__mocks__/' + base;
    if (globalThis.__fs_existsSync(exact)) return exact;
    const dot = base.lastIndexOf('.');
    if (dot > 0) {
      const stem = base.slice(0, dot);
      for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs', '.cts', '.cjs']) {
        const candidate = dir + '/__mocks__/' + stem + ext;
        if (globalThis.__fs_existsSync(candidate)) return candidate;
      }
    }
    return null;
  }

  async function resolveMock(key, mock, reply, callstack) {
    if (mockExports.has(key)) return mockExports.get(key);
    if (typeof mock.factory !== 'function') {
      const mockFile = manualMockFile(reply.file || key);
      if (mockFile) {
        const pending = (async () => {
          const mockReply = fetchModule(mockFile, mock.importer || state.entry);
          if (mockReply.externalize) return importExternal(mockReply);
          return inlined(mockReply, callstack.concat(key));
        })();
        mockExports.set(key, pending);
        return pending;
      }
      throw new Error(`[turbo-test] vi.mock("${mock.raw}") without a factory (automock / __mocks__) is not supported by the native runner`);
    }
    const pending = (async () => {
      const exports = await mock.factory(() => importActualReply(reply, callstack));
      if (isPrimitive(exports)) {
        throw new Error(`[vitest] vi.mock("${mock.raw}", factory?) is not returning an object. Did you mean to return an object with a "default" key?`);
      }
      return new Proxy(exports, {
        get(target, prop) {
          const value = target[prop];
          if (prop === 'then') { if (target instanceof Promise) return target.then.bind(target); }
          else if (!(prop in target)) {
            if (['__esModule', Symbol.asyncIterator, Symbol.iterator, Symbol.toStringTag, Symbol.toPrimitive].includes(prop)) return;
            const error = new Error(`[vitest] No "${String(prop)}" export is defined on the "${mock.raw}" mock. Did you forget to return it from "vi.mock"?\nIf you need to partially mock a module, you can use "importOriginal" helper inside:\n`);
            error.name = 'Error';
            throw error;
          }
          return value;
        },
      });
    })();
    mockExports.set(key, pending);
    return pending;
  }

  async function importActualReply(reply, callstack) {
    if (reply.externalize) return importExternal(reply);
    return inlined(reply, callstack);
  }

  async function runImport(url, importer, callstack) {
    const reply = fetchModule(url, importer);
    const key = mockKey(reply);
    const mock = mocks.get(key);
    if (mock && !callstack.includes(key)) return resolveMock(key, mock, reply, callstack);
    if (reply.externalize) return importExternal(reply);
    return inlined(reply, callstack);
  }

  function callerFile() {
    return state.stack[state.stack.length - 1] || state.entry;
  }

  function resolveMockKey(raw, importer) {
    const resolved = resolveId(String(raw), importer);
    return resolved.id ? toPath(resolved.id) : String(raw);
  }

  function mock(raw, factoryOrOptions) {
    const importer = callerFile();
    const key = resolveMockKey(raw, importer);
    const factory = typeof factoryOrOptions === 'function' ? factoryOrOptions : undefined;
    mocks.set(key, { raw: String(raw), factory, importer });
    mockExports.delete(key);
  }
  function unmock(raw) {
    const key = resolveMockKey(raw, callerFile());
    mocks.delete(key);
    mockExports.delete(key);
  }
  async function importActual(raw) {
    const importer = callerFile();
    const reply = fetchModule(String(raw), importer);
    return importActualReply(reply, [importer]);
  }
  async function importMock(raw) {
    const importer = callerFile();
    const reply = fetchModule(String(raw), importer);
    const key = mockKey(reply);
    const found = mocks.get(key);
    if (!found) throw new Error(`[turbo-test] vi.importMock("${raw}") of an unmocked module (automock) is not supported by the native runner`);
    return resolveMock(key, found, reply, [importer]);
  }
  function resetModules() {
    const skip = [/\/vitest\/dist\//, /vitest-virtual-\w+\/dist/, /@vitest\/dist/];
    for (const [id] of modules) if (!skip.some((re) => re.test(id))) modules.delete(id);
    mockExports.clear();
  }

  function install(vi) {
    vi.mock = (raw, factory) => { mock(raw, factory); };
    vi.doMock = (raw, factory) => { mock(raw, factory); };
    vi.unmock = (raw) => { unmock(raw); };
    vi.doUnmock = (raw) => { unmock(raw); };
    vi.hoisted = (factory) => factory();
    vi.importActual = (raw) => importActual(raw);
    vi.importMock = (raw) => importMock(raw);
    vi.resetModules = () => { resetModules(); return vi; };
  }

  function prepareRunner(project, env, entry) {
    state.project = project;
    state.env = env;
    state.entry = entry;
    install(globalThis.vi);
    // Vitest's transform reads `globalThis.__vitest_worker__?.metaEnv ?? import.meta.env`
    // (its worker state's import.meta.env proxy over process.env).
    const worker = globalThis.__vitest_worker__ || (globalThis.__vitest_worker__ = {});
    worker.metaEnv = envProxy();
  }

  // Run one test file: its setup files, then the file itself, each through the module runner.
  async function runFile(entry, project, env, setupFiles) {
    prepareRunner(project, env, entry);
    for (const file of setupFiles) await runImport(file, undefined, []);
    await runImport(entry, undefined, []);
  }

  // Reused isolate: setup files run once per worker; each test file runs against the kept cache.
  async function runSetup(project, env, setupFiles) {
    prepareRunner(project, env, '');
    for (const file of setupFiles) await runImport(file, undefined, []);
  }

  async function runEntry(entry, project, env) {
    prepareRunner(project, env, entry);
    await runImport(entry, undefined, []);
  }

  function reset() { modules = new Map(); mocks.clear(); mockExports.clear(); state.stack = []; }

  return { runFile, runSetup, runEntry, reset, CODE_DEFINITION };
})();
globalThis.__viteRunner = __viteRunner;
