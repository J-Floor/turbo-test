const __sqlite = (() => {
  function isNamedParamObject(value) {
    return (
      value !== null &&
      typeof value === 'object' &&
      !ArrayBuffer.isView(value) &&
      !(value instanceof ArrayBuffer) &&
      !Array.isArray(value)
    );
  }

  function splitParams(args) {
    if (args.length === 0) return [null, null];
    if (isNamedParamObject(args[0])) {
      return [args[0], args.length > 1 ? args.slice(1) : null];
    }
    return [null, args];
  }

  function formatLocation(location) {
    if (typeof location === 'string') return location;
    if (location instanceof URL) return globalThis.__fileURLToPath(location);
    if (ArrayBuffer.isView(location)) return globalThis.Buffer.from(location.buffer, location.byteOffset, location.byteLength).toString('utf8');
    throw Object.assign(new TypeError('The "location" argument must be of type string or an instance of Buffer or URL.'), { code: 'ERR_INVALID_ARG_TYPE' });
  }

  class StatementSync {
    constructor(db, sql) {
      this._db = db;
      this._sql = String(sql);
      this._allowBare = true;
      this._allowUnknown = false;
      this._readBigInts = Boolean(db._readBigInts);
      this._returnArrays = Boolean(db._returnArrays);
    }
    get sourceSQL() { return this._sql; }
    get expandedSQL() { return this._sql; }
    setAllowBareNamedParameters(enabled) { this._allowBare = Boolean(enabled); }
    setAllowUnknownNamedParameters(enabled) { this._allowUnknown = Boolean(enabled); }
    setReadBigInts(enabled) { this._readBigInts = Boolean(enabled); }
    setReturnArrays(enabled) { this._returnArrays = Boolean(enabled); }
    columns() {
      this._db._ensureOpen();
      return globalThis.__ttSqliteColumns(this._db._id, this._sql);
    }
    run(...args) {
      this._db._ensureOpen();
      const [named, positional] = splitParams(args);
      return globalThis.__ttSqliteRun(this._db._id, this._sql, named, positional, this._allowBare, this._allowUnknown, this._readBigInts);
    }
    get(...args) {
      this._db._ensureOpen();
      const [named, positional] = splitParams(args);
      return globalThis.__ttSqliteGet(this._db._id, this._sql, named, positional, this._allowBare, this._allowUnknown, this._readBigInts, this._returnArrays);
    }
    all(...args) {
      this._db._ensureOpen();
      const [named, positional] = splitParams(args);
      return globalThis.__ttSqliteAll(this._db._id, this._sql, named, positional, this._allowBare, this._allowUnknown, this._readBigInts, this._returnArrays);
    }
    *iterate(...args) {
      for (const row of this.all(...args)) yield row;
    }
  }

  class DatabaseSync {
    constructor(location, options = {}) {
      this._location = formatLocation(location);
      const opts = options && typeof options === 'object' ? options : {};
      this._readOnly = Boolean(opts.readOnly);
      this._enableForeignKeyConstraints = opts.enableForeignKeyConstraints !== undefined ? Boolean(opts.enableForeignKeyConstraints) : true;
      this._timeout = typeof opts.timeout === 'number' ? opts.timeout : 0;
      this._readBigInts = Boolean(opts.readBigInts);
      this._returnArrays = Boolean(opts.returnArrays);
      this._id = 0;
      if (opts.open !== false) this.open();
    }
    _ensureOpen() {
      if (!this._id) throw Object.assign(new Error('database is not open'), { code: 'ERR_INVALID_STATE' });
    }
    get isOpen() { return this._id !== 0; }
    get isTransaction() { return this._id !== 0 && Boolean(globalThis.__ttSqliteIsTransaction(this._id)); }
    location() {
      this._ensureOpen();
      return this._location === ':memory:' ? null : this._location;
    }
    open() {
      if (this._id) throw Object.assign(new Error('database is already open'), { code: 'ERR_INVALID_STATE' });
      this._id = globalThis.__ttSqliteOpen(this._location, this._readOnly, this._enableForeignKeyConstraints, this._timeout);
    }
    close() {
      this._ensureOpen();
      const id = this._id;
      this._id = 0;
      globalThis.__ttSqliteClose(id);
    }
    exec(sql) {
      this._ensureOpen();
      globalThis.__ttSqliteExec(this._id, String(sql));
    }
    prepare(sql) {
      this._ensureOpen();
      const text = String(sql);
      globalThis.__ttSqlitePrepareCheck(this._id, text);
      return new StatementSync(this, text);
    }
    [Symbol.dispose]() {
      if (this._id) this.close();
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
  const mod = { DatabaseSync, StatementSync, constants };
  mod.default = mod;
  return mod;
})();
