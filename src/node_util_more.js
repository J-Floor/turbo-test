// The names of node:util that few files use: a part (see runtime_parts.rs).
(() => {
  // libuv's errors: the names with their text. The numbers are the host's, but for the last ones.
  const TEXTS = {
    E2BIG: 'argument list too long', EACCES: 'permission denied', EADDRINUSE: 'address already in use', EADDRNOTAVAIL: 'address not available',
    EAFNOSUPPORT: 'address family not supported', EAGAIN: 'resource temporarily unavailable', EAI_ADDRFAMILY: 'address family not supported',
    EAI_AGAIN: 'temporary failure', EAI_BADFLAGS: 'bad ai_flags value', EAI_BADHINTS: 'invalid value for hints', EAI_CANCELED: 'request canceled',
    EAI_FAIL: 'permanent failure', EAI_FAMILY: 'ai_family not supported', EAI_MEMORY: 'out of memory', EAI_NODATA: 'no address',
    EAI_NONAME: 'unknown node or service', EAI_OVERFLOW: 'argument buffer overflow', EAI_PROTOCOL: 'resolved protocol is unknown',
    EAI_SERVICE: 'service not available for socket type', EAI_SOCKTYPE: 'socket type not supported', EALREADY: 'connection already in progress',
    EBADF: 'bad file descriptor', EBUSY: 'resource busy or locked', ECANCELED: 'operation canceled', ECHARSET: 'invalid Unicode character',
    ECONNABORTED: 'software caused connection abort', ECONNREFUSED: 'connection refused', ECONNRESET: 'connection reset by peer',
    EDESTADDRREQ: 'destination address required', EEXIST: 'file already exists', EFAULT: 'bad address in system call argument', EFBIG: 'file too large',
    EHOSTUNREACH: 'host is unreachable', EINTR: 'interrupted system call', EINVAL: 'invalid argument', EIO: 'i/o error', EISCONN: 'socket is already connected',
    EISDIR: 'illegal operation on a directory', ELOOP: 'too many symbolic links encountered', EMFILE: 'too many open files', EMSGSIZE: 'message too long',
    ENAMETOOLONG: 'name too long', ENETDOWN: 'network is down', ENETUNREACH: 'network is unreachable', ENFILE: 'file table overflow',
    ENOBUFS: 'no buffer space available', ENODEV: 'no such device', ENOENT: 'no such file or directory', ENOMEM: 'not enough memory',
    ENONET: 'machine is not on the network', ENOPROTOOPT: 'protocol not available', ENOSPC: 'no space left on device', ENOSYS: 'function not implemented',
    ENOTCONN: 'socket is not connected', ENOTDIR: 'not a directory', ENOTEMPTY: 'directory not empty', ENOTSOCK: 'socket operation on non-socket',
    ENOTSUP: 'operation not supported on socket', EOVERFLOW: 'value too large for defined data type', EPERM: 'operation not permitted', EPIPE: 'broken pipe',
    EPROTO: 'protocol error', EPROTONOSUPPORT: 'protocol not supported', EPROTOTYPE: 'protocol wrong type for socket', ERANGE: 'result too large',
    EROFS: 'read-only file system', ESHUTDOWN: 'cannot send after transport endpoint shutdown', ESPIPE: 'invalid seek', ESRCH: 'no such process',
    ETIMEDOUT: 'connection timed out', ETXTBSY: 'text file is busy', EXDEV: 'cross-device link not permitted', UNKNOWN: 'unknown error', EOF: 'end of file',
    ENXIO: 'no such device or address', EMLINK: 'too many links', EHOSTDOWN: 'host is down', EREMOTEIO: 'remote I/O error', ENOTTY: 'inappropriate ioctl for device',
    EILSEQ: 'illegal byte sequence', ENODATA: 'no data available', EFTYPE: 'inappropriate file type or format', ESOCKTNOSUPPORT: 'socket type not supported', EUNATCH: 'protocol driver not attached',
  };
  const OWN_NUMBERS = {
    EAI_ADDRFAMILY: 3000, EAI_AGAIN: 3001, EAI_BADFLAGS: 3002, EAI_CANCELED: 3003, EAI_FAIL: 3004, EAI_FAMILY: 3005, EAI_MEMORY: 3006, EAI_NODATA: 3007,
    EAI_NONAME: 3008, EAI_OVERFLOW: 3009, EAI_SERVICE: 3010, EAI_SOCKTYPE: 3011, EAI_BADHINTS: 3013, EAI_PROTOCOL: 3014,
    ECHARSET: 4080, UNKNOWN: 4094, EOF: 4095, EFTYPE: 4028,
  };
  // numbers os.constants.errno does not have; libuv has its own where the host has none
  const HOST_NUMBERS = {
    linux: { ENONET: 64, ESHUTDOWN: 108, EHOSTDOWN: 112, EREMOTEIO: 121, ESOCKTNOSUPPORT: 94, EUNATCH: 49 },
    darwin: { ENONET: 4056, ESHUTDOWN: 58, EHOSTDOWN: 64, EREMOTEIO: 4030, ESOCKTNOSUPPORT: 44, EUNATCH: 4023, EFTYPE: 79 },
  };
  const numbers = { ...OWN_NUMBERS, ...__os.constants.errno, ...HOST_NUMBERS[process.platform] };
  const systemErrors = () => new Map(Object.entries(TEXTS).map(([name, text]) => [-numbers[name], [name, text]]));
  let known;
  function systemError(number) {
    if (typeof number !== 'number') throw __usageTypeError('err', 'argument', 'number', number);
    if (number >= 0 || !Number.isSafeInteger(number)) throw __outOfRange('err', 'a negative integer', number);
    known ??= systemErrors();
    return known.get(number) ?? Array(2).fill(`Unknown system error ${number}`);
  }

  // The shortest edit from `expected` to `actual`, after lib/internal/assert/myers_diff.js: a list of
  // [operation, item], where 1 is an item that only `actual` has and -1 one that only `expected` has.
  const further = (row, at, level, diagonal) => diagonal === -level || (diagonal !== level && row[at - 1] < row[at + 1]);
  function sameUntil(actual, expected, x, y) {
    while (x < actual.length && y < expected.length && actual[x] === expected[y]) { x++; y++; }
    return x;
  }
  function reach(state, level) {
    const { actual, expected, row, middle } = state;
    for (let diagonal = -level; diagonal <= level; diagonal += 2) {
      const at = diagonal + middle;
      let x = further(row, at, level, diagonal) ? row[at + 1] : row[at - 1] + 1;
      x = sameUntil(actual, expected, x, x - diagonal);
      row[at] = x;
      if (x >= actual.length && x - diagonal >= expected.length) return true;
    }
    return false;
  }
  function editPath({ actual, expected, middle }, rows) {
    const edits = [];
    let x = actual.length, y = expected.length;
    for (let level = rows.length - 1; level >= 0; level--) {
      const row = rows[level], diagonal = x - y;
      const before = diagonal + (further(row, diagonal + middle, level, diagonal) ? 1 : -1);
      const fromX = row[before + middle], fromY = fromX - before;
      while (x > fromX && y > fromY) { edits.push([0, actual[--x]]); y--; }
      if (level > 0) edits.push(x > fromX ? [1, actual[--x]] : [-1, expected[--y]]);
    }
    return edits.reverse();
  }
  function checkDiffed(name, value) {
    if (!Array.isArray(value)) {
      if (typeof value !== 'string') throw __usageTypeError(name, 'argument', 'string', value);
      return;
    }
    value.forEach((item, at) => { if (typeof item !== 'string') throw __usageTypeError(`${name}[${at}]`, 'argument', 'string', item); });
  }
  function diff(actual, expected) {
    if (actual === expected) return [];
    checkDiffed('actual', actual);
    checkDiffed('expected', expected);
    const middle = actual.length + expected.length;
    const state = { actual, expected, middle, row: new Int32Array(2 * middle + 1) };
    const rows = [];
    do rows.push(state.row.slice()); while (!reach(state, rows.length - 1));
    return editPath(state, rows);
  }

  function checkOptions(options) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) throw __usageTypeError('options', 'argument', 'object', options);
    if (options.sourceMap !== undefined) __checkBoolean('options.sourceMap', options.sourceMap);
  }
  function callSiteOptions(count, options) {
    if (options === undefined && typeof count === 'object') { options = count; count = 10; }
    checkOptions(options === undefined ? {} : options);
    return __integerWithin('frameCount', count, 1, 200);
  }
  const callSite = (site) => ({
    functionName: site.getFunctionName() ?? '', scriptId: String(site.getScriptId?.() ?? ''), scriptName: site.getFileName() ?? site.getScriptNameOrSourceURL() ?? '',
    lineNumber: site.getLineNumber(), columnNumber: site.getColumnNumber(), column: site.getColumnNumber(),
  });
  // `below`: the function whose caller is the first one that is given
  function getCallSites(below, count = 10, options) {
    const limit = callSiteOptions(count, options);
    const { prepareStackTrace, stackTraceLimit } = Error;
    try {
      Error.stackTraceLimit = limit;
      Error.prepareStackTrace = (_, sites) => sites.map(callSite);
      const holder = {};
      Error.captureStackTrace(holder, below);
      return holder.stack;
    } finally {
      Error.stackTraceLimit = stackTraceLimit;
      if (prepareStackTrace === undefined) delete Error.prepareStackTrace;
      else Error.prepareStackTrace = prepareStackTrace;
    }
  }

  const then = Promise.prototype.then;
  function markPromiseAsHandled(promise) {
    if (!(promise instanceof Promise)) throw __argTypeError('promise', 'an instance of Promise', promise);
    then.call(promise, undefined, () => {});
  }
  function convertProcessSignalToExitCode(signal) {
    const { signals } = __os.constants;
    if (Object.hasOwn(signals, signal)) return 128 + signals[signal];
    throw __argValueError('signalCode', `must be one of: ${Object.keys(signals).map((name) => `'${name}'`).join(', ')}`, signal);
  }
  return {
    getSystemErrorMap: systemErrors, diff, getCallSites, markPromiseAsHandled, convertProcessSignalToExitCode,
    getSystemErrorName: (number) => systemError(number)[0],
    getSystemErrorMessage: (number) => systemError(number)[1],
  };
})()
