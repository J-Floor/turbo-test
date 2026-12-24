// The names of `process` that few files use: a part (see runtime_parts.rs).
(() => {
  // What the Node that process.execPath names says about itself, asked once in a run.
  const facts = JSON.parse(globalThis.__ttNodeFacts?.() ?? '{}');
  const { versions = {}, release = { name: 'node' }, config = {} } = facts;
  const frozen = (value) => {
    if (value !== null && typeof value === 'object') Object.values(Object.freeze(value)).forEach(frozen);
    return value;
  };

  // The options NODE_OPTIONS may hold. As in Node nothing changes the set, and `has` takes a flag
  // without its dashes, with underscores and with a value.
  const flags = facts.flags ?? [];
  const bare = new Set(flags.map((flag) => flag.replace(/^--?/, '')));
  class NodeEnvironmentFlagsSet extends Set {
    add() { return this; }
    delete() { return false; }
    clear() {}
    has(key) {
      if (typeof key !== 'string') return false;
      const flag = key.replace(/_/g, '-');
      return /^--?/.test(flag) ? flags.includes(flag.replace(/=.*$/, '')) : bare.has(flag);
    }
    entries() { return new Set(flags).entries(); }
    values() { return new Set(flags).values(); }
    forEach(callback, thisArg = undefined) { for (const flag of flags) callback.call(thisArg, flag, flag, this); }
    get size() { return flags.length; }
  }
  const fixed = { value: NodeEnvironmentFlagsSet.prototype.values };
  Object.defineProperties(NodeEnvironmentFlagsSet.prototype, { [Symbol.iterator]: fixed, keys: fixed });
  Object.freeze(NodeEnvironmentFlagsSet);
  Object.freeze(NodeEnvironmentFlagsSet.prototype);

  // process.set*id: a user without rights gets Node's error. The rest would change what the whole
  // run may do, so it is refused.
  const CREDENTIALS = { user: ['/etc/passwd', 'User'], group: ['/etc/group', 'Group'] };
  function credential(kind, name, value) {
    if (typeof value === 'number') return __integerWithin(name, value, 0, 4294967295);
    if (typeof value !== 'string') throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" argument must be one of type number or string.${__usageReceived(value)}`);
    const [file, title] = CREDENTIALS[kind];
    const line = __fs.readFileSync(file, 'utf8').split('\n').find((one) => one.startsWith(`${value}:`));
    if (line === undefined) throw __codecError(Error, 'ERR_UNKNOWN_CREDENTIAL', `${title} identifier does not exist: ${value}`);
    return Number(line.split(':')[2]);
  }
  function refuseIdentity(syscall) {
    if (process.geteuid() !== 0) throw Object.assign(new Error('EPERM, Operation not permitted'), { errno: 1, code: 'EPERM', syscall });
    throw __codecError(Error, 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM', `turbo-test: process.${syscall}() would change the user of the test run itself`);
  }
  const setsId = (syscall, kind, getters) => (id) => {
    const wanted = credential(kind, 'id', id);
    if (!getters.some((getter) => process[getter]() === wanted)) refuseIdentity(syscall);
  };
  const identity = {
    setuid: setsId('setuid', 'user', ['getuid', 'geteuid']), seteuid: setsId('seteuid', 'user', ['getuid', 'geteuid']),
    setgid: setsId('setgid', 'group', ['getgid', 'getegid']), setegid: setsId('setegid', 'group', ['getgid', 'getegid']),
    setgroups(groups) {
      if (!Array.isArray(groups)) throw __argTypeError('groups', 'an instance of Array', groups);
      groups.forEach((group, at) => credential('group', `groups[${at}]`, group));
      refuseIdentity('setgroups');
    },
    initgroups(user, extraGroup) {
      credential('user', 'user', user);
      credential('group', 'extraGroup', extraGroup);
      refuseIdentity('initgroups');
    },
  };

  // process.finalization: what is registered and still alive is given to its function at the end
  const registered = { exit: [], beforeExit: [] };
  const watch = (event) => {
    if (registered[event].length > 0) return;
    process.on(event, () => {
      for (const { ref, fn } of registered[event].splice(0)) if (ref.deref() !== undefined) fn(ref.deref(), event);
    });
  };
  const register = (event) => (object, fn) => {
    if ((typeof object !== 'object' && typeof object !== 'function') || object === null) throw __usageTypeError('obj', 'argument', 'object', object);
    __operatorFunction('fn', fn);
    watch(event);
    registered[event].push({ ref: new WeakRef(object), fn });
  };
  const finalization = {
    register: register('exit'),
    registerBeforeExit: register('beforeExit'),
    unregister(object) { for (const event of Object.keys(registered)) registered[event] = registered[event].filter(({ ref }) => ref.deref() !== object); },
  };

  return {
    versions, release, config: frozen({ target_defaults: {}, variables: {}, ...config }), finalization, ...identity,
    allowedNodeEnvironmentFlags: Object.freeze(new NodeEnvironmentFlagsSet()),
  };
})()
