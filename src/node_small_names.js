// ---- names few files use: os priorities, process.execve and its neighbours ----
const __priorityFailures = { ESRCH: 'no such process', EPERM: 'operation not permitted', EACCES: 'permission denied', EINVAL: 'invalid argument' };
function __systemError(syscall, [code, errno]) {
  const info = { errno: -errno, code, message: __priorityFailures[code] || 'unknown error', syscall };
  const error = Object.assign(new Error(`A system error occurred: ${syscall} returned ${code} (${info.message})`), { code: 'ERR_SYSTEM_ERROR', info, errno: info.errno, syscall });
  return Object.defineProperty(error, 'name', { value: 'SystemError', writable: true, configurable: true });
}
const __pidWithin = (pid) => __integerWithin('pid', pid, -2147483648, 2147483647);
function __osPriority(syscall, ...args) {
  const result = __usageNative('__ttPriority', 'os.' + syscall.slice(6))(...args);
  if (Array.isArray(result)) throw __systemError(syscall, result);
  return result;
}
Object.assign(__os, {
  getPriority(pid = 0) { return __osPriority('uv_os_getpriority', __pidWithin(pid)); },
  // As in Node this is the priority of the running process. The files that follow in the same
  // run keep it, where Node ends the process with the file.
  setPriority(pid, priority) {
    if (priority === undefined) { priority = pid; pid = 0; }
    __osPriority('uv_os_setpriority', __pidWithin(pid), __integerWithin('priority', priority, -20, 19));
  },
});

// The tests share the runner's process: what would end or replace it is refused.
function __refuseEnd(call) {
  throw Object.assign(new Error(`turbo-test: ${call} would end the test run itself`), { code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' });
}
const __argValueError = (name, reason, value) => __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument '${name}' ${reason}. Received ${__util.inspect(value)}`);
const __plainText = (value) => typeof value === 'string' && !value.includes('\0');
function __execveArguments(args) {
  if (!Array.isArray(args)) throw __argTypeError('args', 'an instance of Array', args);
  args.forEach((arg, at) => { if (!__plainText(arg)) throw __argValueError(`args[${at}]`, 'must be a string without null bytes', arg); });
}
function __execveEnvironment(env) {
  if (env === null || typeof env !== 'object' || Array.isArray(env)) throw __usageTypeError('env', 'argument', 'object', env);
  if (!Object.entries(env).every((pair) => pair.every(__plainText))) throw __argValueError('env', 'must be an object with string keys and values without null bytes', env);
}
const __refCall = (name) => (target) => {
  const call = target?.[Symbol.for('nodejs.' + name)] || target?.[name];
  if (typeof call === 'function') call.call(target);
};
function __loadEnvFile(path = '.env') {
  const values = __util.parseEnv(__fs.readFileSync(path, 'utf8'));
  for (const [name, value] of Object.entries(values)) if (process.env[name] === undefined) process.env[name] = value;
}
function __threadCpuUsage(previous) {
  const [user, system] = __usageNative('__ttThreadCpuUsage', 'threadCpuUsage')();
  if (previous === undefined || previous === null) return { user, system };
  if (typeof previous !== 'object') throw __usageTypeError('prevValue', 'argument', 'object', previous);
  return { user: user - __cpuPrevious(previous, 'user'), system: system - __cpuPrevious(previous, 'system') };
}
Object.assign(process, {
  execve(execPath, args = [], env = process.env) {
    if (typeof execPath !== 'string') throw __usageTypeError('execPath', 'argument', 'string', execPath);
    __execveArguments(args);
    __execveEnvironment(env);
    __refuseEnd(`process.execve('${execPath}')`);
  },
  abort() { __refuseEnd('process.abort()'); },
  availableMemory() { return __usageNative('__ttMemory', 'availableMemory')()[0]; },
  constrainedMemory() { return __usageNative('__ttMemory', 'constrainedMemory')()[1]; },
  loadEnvFile: __loadEnvFile,
  threadCpuUsage: __threadCpuUsage,
  ref: __refCall('ref'),
  unref: __refCall('unref'),
});

// crypto.randomFill(buffer[, offset[, size]], callback)
__crypto.randomFill = function randomFill(buffer, ...rest) {
  const callback = rest.pop();
  __operatorFunction('callback', callback);
  __randomFillSync(buffer, ...rest);
  __whenFinished(() => callback(null, buffer), 'RANDOMBYTESREQUEST');
};

// crypto.randomInt([min, ]max[, callback]): 48 random bits, drawn again when they would favour the
// low numbers.
const __RANDOM_INT_RANGE = 2 ** 48 - 1;
function __randomIntArguments(min, max, callback) {
  return max === undefined || typeof max === 'function' ? [0, min, max, 'max'] : [min, max, callback, 'max - min'];
}
function __randomIntBounds(min, max, name) {
  for (const [bound, value] of [['min', min], ['max', max]]) if (!Number.isSafeInteger(value)) throw __argTypeError(bound, 'a safe integer', value);
  if (max <= min) throw __randomIntRange('max', `greater than the value of "min" (${min})`, max);
  if (max - min > __RANDOM_INT_RANGE) throw __randomIntRange(name, `<= ${__RANDOM_INT_RANGE}`, max - min);
}
function __randomIntRange(name, range, value) {
  const digits = Math.abs(value) > 2 ** 32 ? String(value).replace(/\B(?=(\d{3})+$)/g, '_') : value;
  return Object.assign(new RangeError(`The value of "${name}" is out of range. It must be ${range}. Received ${digits}`), { code: 'ERR_OUT_OF_RANGE' });
}
function __randomIntBelow(range) {
  const limit = __RANDOM_INT_RANGE - (__RANDOM_INT_RANGE % range);
  for (;;) {
    const drawn = __secureRandomBytes(6).readUIntBE(0, 6);
    if (drawn < limit) return drawn % range;
  }
}
// Node draws 1024 numbers at once: the callback waits for a turn only when none is left.
let __randomIntsLeft = 0;
function __randomIntDrawn() {
  const ready = __randomIntsLeft > 0;
  __randomIntsLeft = (__randomIntsLeft || 1024) - 1;
  return ready;
}
__crypto.randomInt = function randomInt(from, to, done) {
  const [min, max, callback, name] = __randomIntArguments(from, to, done);
  if (callback !== undefined) __operatorFunction('callback', callback);
  __randomIntBounds(min, max, name);
  const drawn = min + __randomIntBelow(max - min);
  const ready = __randomIntDrawn();
  if (callback === undefined) return drawn;
  if (ready) __realJobs.nextTick(() => callback(undefined, drawn));
  else __whenFinished(() => callback(undefined, drawn), 'RANDOMBYTESREQUEST');
};
