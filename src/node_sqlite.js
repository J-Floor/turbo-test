// node:sqlite (DatabaseSync, StatementSync, constants), over the engine in node_sqlite.rs. Every
// call is one JSON request and one JSON response (`__ttSqlite`); a function that SQLite is to call,
// and the object that a new statement belongs to, go beside the request.
const __sqlite = (() => {
  const OPTION_DEFAULTS = {
    open: true,
    readOnly: false,
    enableForeignKeyConstraints: true,
    enableDoubleQuotedStringLiterals: false,
    allowExtension: false,
    readBigInts: false,
    returnArrays: false,
    allowBareNamedParameters: true,
    allowUnknownNamedParameters: false,
    get defensive() { return nodeAtLeast(24); },
  };
  const UNBINDABLE = { unbindable: true };
  const CONSTRUCT = Symbol('construct');
  const states = new WeakMap();

  function fail(type, code, message) {
    throw makeError({ type, code, message });
  }
  function makeError({ type, code, message, errcode, errstr }) {
    const error = new globalThis[type](message);
    error.code = code;
    if (errcode !== undefined) Object.assign(error, { errcode, errstr });
    return error;
  }
  // Throws what a function that SQLite called has thrown, as the same object.
  function nativeCall(request, ...values) {
    const reply = JSON.parse(globalThis.__ttSqlite(__nativeJson(request), ...values));
    if (reply.error) throw makeError(reply.error);
    return reply.ok;
  }
  // Booleans and ArrayBuffers bind from Node 24.21 / 26.8, `undefined` from Node 26.10; Node 22
  // refuses them all. `--node-features` is read at each use (turbo-test#453).
  const nodeAtLeast = (version) => (globalThis.__ttNodeFeatures || 22) >= version;
  const invalidState = (message) => fail('Error', 'ERR_INVALID_STATE', message);
  const argumentType = (message) => fail('TypeError', 'ERR_INVALID_ARG_TYPE', message);

  // ---- JavaScript values to the engine's cells, and back ----
  function blobCell(buffer, offset, length) {
    return { blob: globalThis.Buffer.from(buffer, offset, length).toString('base64') };
  }
  function encodeObject(value) {
    if (value === null) return null;
    if (ArrayBuffer.isView(value)) return blobCell(value.buffer, value.byteOffset, value.byteLength);
    if (nodeAtLeast(24) && value instanceof ArrayBuffer) return blobCell(value, 0, value.byteLength);
    return UNBINDABLE;
  }
  const ENCODERS = {
    number: (value) => ({ real: Object.is(value, -0) ? '-0' : String(value) }),
    bigint: (value) => ({ int: String(value) }),
    string: (value) => value,
    boolean: (value) => (nodeAtLeast(24) ? { int: value ? '1' : '0' } : UNBINDABLE),
    undefined: () => (nodeAtLeast(26) ? null : UNBINDABLE),
    object: encodeObject,
  };
  const encode = (value) => (ENCODERS[typeof value] || (() => UNBINDABLE))(value);

  const REVIVERS = {
    int: BigInt,
    real: Number,
    blob: (base64) => Uint8Array.from(globalThis.Buffer.from(base64, 'base64')),
  };
  function revive(cell) {
    if (cell === null || typeof cell !== 'object') return cell;
    const [[tag, text]] = Object.entries(cell);
    return REVIVERS[tag](text);
  }
  function shapeRow(columns, cells, asArray) {
    const values = cells.map(revive);
    if (asArray) return values;
    const row = Object.create(null);
    columns.forEach((name, index) => { row[name] = values[index]; });
    return row;
  }

  // The first argument is the named-parameter object unless it is a value that binds as a blob.
  function isNamedObject(value) {
    if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value)) return false;
    return !(nodeAtLeast(24) && value instanceof ArrayBuffer);
  }
  function splitArguments(args) {
    if (!isNamedObject(args[0])) return { positional: args.map(encode) };
    const named = Object.keys(args[0]).map((key) => [key, encode(args[0][key])]);
    return { named, positional: args.slice(1).map(encode) };
  }

  // ---- DatabaseSync options and arguments ----
  function timeoutOption(options) {
    if (options.timeout === undefined) return 0;
    if (!Number.isInteger(options.timeout)) argumentType('The "options.timeout" argument must be an integer.');
    return options.timeout;
  }
  // Like Node, an `options` that is passed at all must be an object, `undefined` included.
  function readOptions(passed, options) {
    if (passed) requireObject(options, 'options');
    const source = passed ? options : {};
    return { timeout: timeoutOption(source), ...booleanOptions(source, OPTION_DEFAULTS) };
  }
  const isObject = (value) => (typeof value === 'object' && value !== null) || typeof value === 'function';
  function requireObject(value, name) {
    if (!isObject(value)) argumentType(`The "${name}" argument must be an object.`);
  }
  // The named boolean options, in the order Node reads them; the ones not given are `defaults`.
  function booleanOptions(options, defaults) {
    const chosen = { ...defaults };
    for (const key of Object.keys(defaults)) {
      const value = options[key];
      if (value === undefined) continue;
      chosen[key] = requireBoolean(value, `options.${key}`);
    }
    return chosen;
  }
  function locationOf(path) {
    let text = null;
    if (typeof path === 'string') text = path;
    else if (path instanceof URL) text = globalThis.__fileURLToPath(path);
    else if (ArrayBuffer.isView(path)) text = globalThis.Buffer.from(path.buffer, path.byteOffset, path.byteLength).toString();
    if (text === null || text.includes('\0')) {
      argumentType('The "path" argument must be a string, Uint8Array, or URL without null bytes.');
    }
    return text;
  }
  function requireSql(sql) {
    if (typeof sql !== 'string') argumentType('The "sql" argument must be a string.');
  }
  function requireBoolean(value, name) {
    if (typeof value !== 'boolean') argumentType(`The "${name}" argument must be a boolean.`);
    return value;
  }
  function openState(database) {
    const state = states.get(database);
    if (!state.id) invalidState('database is not open');
    return state;
  }

  function statementFlags({ returnArrays, readBigInts, allowBareNamedParameters, allowUnknownNamedParameters }, options) {
    const flags = { returnArrays, readBigInts, allowBareNamedParameters, allowUnknownNamedParameters };
    if (options === undefined) return flags;
    requireObject(options, 'options');
    return booleanOptions(options, flags);
  }
  // `DatabaseSync.function(name[, options], fn)`: the options are there only with three arguments.
  const FUNCTION_DEFAULTS = { useBigIntArguments: false, varargs: false, deterministic: false, directOnly: false };
  function functionOptions(args) {
    if (args.length < 3) return FUNCTION_DEFAULTS;
    requireObject(args[1], 'options');
    return booleanOptions(args[1], FUNCTION_DEFAULTS);
  }
  function requireFunction(value, name) {
    if (typeof value !== 'function') argumentType(`The "${name}" argument must be a function.`);
    return value;
  }

  // The engine keeps the statement until `close()`, or until this object is collected.
  class StatementSync {
    #id;
    #flags;

    constructor(token, id, sql, flags) {
      if (token !== CONSTRUCT) fail('Error', 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor');
      this.#flags = flags;
      this.#id = nativeCall({ op: 'prepare', id, sql }, this);
    }
    #call(op, request) {
      return nativeCall({ op, statement: this.#id, bigints: this.#flags.readBigInts, ...request });
    }
    #execute(op, args) {
      const { allowBareNamedParameters: bare, allowUnknownNamedParameters: unknown } = this.#flags;
      return this.#call(op, { ...splitArguments(args), bare, unknown });
    }
    #counter(text) {
      return this.#flags.readBigInts ? BigInt(text) : Number(text);
    }
    #setFlag(flag, enabled, name = flag) {
      this.#call('source');
      this.#flags[flag] = requireBoolean(enabled, name);
    }
    get sourceSQL() {
      return this.#call('source');
    }
    get expandedSQL() {
      const sql = this.#call('expanded');
      if (sql === null) fail('Error', 'ERR_SQLITE_ERROR', 'Expanded SQL text would exceed configured limits');
      return sql;
    }
    setAllowBareNamedParameters(enabled) {
      this.#setFlag('allowBareNamedParameters', enabled);
    }
    setAllowUnknownNamedParameters(enabled) {
      this.#setFlag('allowUnknownNamedParameters', enabled, 'enabled');
    }
    setReadBigInts(enabled) {
      this.#setFlag('readBigInts', enabled);
    }
    setReturnArrays(enabled) {
      this.#setFlag('returnArrays', enabled);
    }
    columns() {
      return this.#call('columns').map((column) => Object.assign(Object.create(null), {
        column: column.column, database: column.database, name: column.name, table: column.table, type: column.type,
      }));
    }
    run(...args) {
      const reply = this.#execute('run', args);
      return { changes: this.#counter(reply.changes), lastInsertRowid: this.#counter(reply.rowid) };
    }
    get(...args) {
      const { columns, rows } = this.#execute('get', args);
      return rows.length ? shapeRow(columns, rows[0], this.#flags.returnArrays) : undefined;
    }
    all(...args) {
      const { columns, rows } = this.#execute('all', args);
      return rows.map((cells) => shapeRow(columns, cells, this.#flags.returnArrays));
    }
    iterate(...args) {
      const generation = this.#execute('iterate', args);
      return new StatementSyncIterator(CONSTRUCT, (op) => this.#call(op, { generation }), this.#flags);
    }
    close() {
      this.#call('finalize');
    }
    [Symbol.dispose]() {
      try { this.#call('source'); } catch { return; }
      this.close();
    }
  }

  // Node's iterator results have no prototype.
  const iteratorResult = (value, done) => Object.assign(Object.create(null), { done, value });
  // Rows are stepped one `next()` at a time, with the flags the statement has then.
  const IteratorBase = globalThis.Iterator || Object;
  class StatementSyncIterator extends IteratorBase {
    #call;
    #flags;
    #columns;
    #finished = false;

    constructor(token, call, flags) {
      super();
      if (token !== CONSTRUCT) fail('Error', 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor');
      this.#call = call;
      this.#flags = flags;
    }
    next() {
      if (this.#finished) return this.return();
      const reply = this.#call('next');
      if (reply.done) {
        this.#finished = true;
        return iteratorResult(null, true);
      }
      if (reply.columns) this.#columns = reply.columns;
      return iteratorResult(shapeRow(this.#columns, reply.row, this.#flags.returnArrays), false);
    }
    // After the end it only asks whether the statement is still there.
    return() {
      this.#call(this.#finished ? 'source' : 'finish');
      this.#finished = true;
      return iteratorResult(null, true);
    }
    [Symbol.iterator]() {
      return this;
    }
  }

  class DatabaseSync {
    constructor(path, options) {
      const location = locationOf(path);
      const settings = readOptions(arguments.length > 1, options);
      states.set(this, { id: 0, location, ...settings });
      if (settings.open) this.open();
    }
    get isOpen() {
      return states.get(this).id !== 0;
    }
    get isTransaction() {
      return nativeCall({ op: 'transaction', id: openState(this).id });
    }
    location() {
      const { location } = openState(this);
      return location === ':memory:' ? null : location;
    }
    open() {
      const state = states.get(this);
      if (state.id) invalidState('database is already open');
      state.id = nativeCall({
        op: 'open', location: state.location, defensive: state.defensive, readOnly: state.readOnly, timeout: state.timeout,
        foreignKeys: state.enableForeignKeyConstraints, doubleQuotes: state.enableDoubleQuotedStringLiterals,
      });
    }
    close() {
      const state = openState(this);
      nativeCall({ op: 'close', id: state.id });
      state.id = 0;
    }
    exec(sql) {
      const { id } = openState(this);
      requireSql(sql);
      nativeCall({ op: 'exec', id, sql });
    }
    enableDefensive(active) {
      const { id } = openState(this);
      nativeCall({ op: 'defensive', id, active: requireBoolean(active, 'active') });
    }
    prepare(sql, options) {
      const state = openState(this);
      requireSql(sql);
      return new StatementSync(CONSTRUCT, state.id, sql, statementFlags(state, options));
    }
    function(...args) {
      const { id } = openState(this);
      const [name] = args;
      if (typeof name !== 'string') argumentType('The "name" argument must be a string.');
      const { varargs, ...options } = functionOptions(args);
      const callback = requireFunction(args[args.length < 3 ? 1 : 2], 'function');
      nativeCall({ op: 'function', id, name, count: varargs ? -1 : callback.length, ...options }, undefined, callback);
    }
    // As in Node, this says nothing when the database is closed, or cannot close inside a callback.
    [Symbol.dispose]() {
      try { this.close(); } catch { /* it stays as it is */ }
    }
  }

  const constants = {
    SQLITE_CHANGESET_OMIT: 0,
    SQLITE_CHANGESET_REPLACE: 1,
    SQLITE_CHANGESET_ABORT: 2,
    SQLITE_CHANGESET_DATA: 1,
    SQLITE_CHANGESET_NOTFOUND: 2,
    SQLITE_CHANGESET_CONFLICT: 3,
    SQLITE_CHANGESET_CONSTRAINT: 4,
    SQLITE_CHANGESET_FOREIGN_KEY: 5,
  };
  return { DatabaseSync, StatementSync, constants };
})();
// What `require('node:sqlite')` returns: Node prints its ExperimentalWarning on each load,
// here once per file (a file's loads share one `__loop.gen`).
const __sqliteWarned = { generation: -1 };
function __sqliteLoad() {
  if (__sqliteWarned.generation !== __loop.gen) {
    __sqliteWarned.generation = __loop.gen;
    process.emitWarning('SQLite is an experimental feature and might change at any time', 'ExperimentalWarning');
  }
  return __sqlite;
}
