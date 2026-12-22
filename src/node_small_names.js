// ---- names few files use: CustomEvent, os priorities, process.execve and its neighbours ----
if (typeof globalThis.CustomEvent === 'undefined') {
  const CustomEvent = class CustomEvent extends globalThis.Event {
    #detail;
    constructor(type, options) {
      if (!arguments.length) throw __codecError(TypeError, 'ERR_MISSING_ARGS', 'The "type" argument must be specified');
      super(type, options);
      this.#detail = options?.detail ?? null;
    }
    get detail() { return this.#detail; }
  };
  Object.defineProperty(CustomEvent.prototype, 'detail', { enumerable: true });
  Object.defineProperty(CustomEvent.prototype, Symbol.toStringTag, { value: 'CustomEvent', configurable: true });
  Object.defineProperty(globalThis, 'CustomEvent', { value: CustomEvent, writable: true, configurable: true });
}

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
  __realTimers.setImmediate(() => callback(null, buffer));
};
