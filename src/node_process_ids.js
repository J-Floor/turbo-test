// ---- process.getuid, geteuid, getgid, getegid, getgroups and process.kill ----
function __processSignal(signal) {
  if (signal === undefined) return 15;
  const { signals } = __os.constants;
  if (typeof signal === 'string' && Object.hasOwn(signals, signal.toUpperCase())) return signals[signal.toUpperCase()];
  if (signal === 0 || Object.values(signals).includes(signal)) return signal;
  throw Object.assign(new TypeError('Unknown signal: ' + signal), { code: 'ERR_UNKNOWN_SIGNAL' });
}
const __killErrors = { 1: 'EPERM', 3: 'ESRCH', 22: 'EINVAL' };
function __killFailure(errno) {
  const code = __killErrors[errno] || 'UNKNOWN';
  return Object.assign(new Error('kill ' + code), { errno: -errno, code, syscall: 'kill' });
}
// The tests share the runner's process: a signal to it reaches the listeners a test put on
// `process`, and one nobody listens for is refused, as it would end the whole run.
function __killSelf(pid, number) {
  if (number < 0 || number > 64) throw __killFailure(22);
  const name = Object.entries(__os.constants.signals).find(([, value]) => value === number)?.[0];
  if (pid === process.pid && process.listenerCount(name)) {
    __realTimers.setImmediate(() => process.emit(name, name, number));
    return true;
  }
  throw Object.assign(new Error(`turbo-test: process.kill(${pid}, ${name ? `'${name}'` : number}) would end the test run itself`), { code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' });
}
// Node takes any number here, and a string that names a signal
const __killSignal = (signal) => (typeof signal === 'number' ? signal | 0 : __killNamed(signal || 'SIGTERM'));
// unlike a child's kill(), it takes no lower-case name
function __killNamed(signal) {
  if (!Object.hasOwn(__os.constants.signals, signal)) throw Object.assign(new TypeError('Unknown signal: ' + signal), { code: 'ERR_UNKNOWN_SIGNAL' });
  return __os.constants.signals[signal];
}
function __processKill(pid, signal) {
  // eslint-disable-next-line eqeqeq -- Node's own test: '12' is a pid too
  if (pid != (pid | 0)) throw __usageTypeError('pid', 'argument', 'number', pid);
  const number = __killSignal(signal);
  const errno = __usageNative('__ttKill', 'kill')(pid | 0, number);
  if (errno === -1) return __killSelf(pid | 0, number);
  if (errno) throw __killFailure(errno);
  return true;
}
function __installProcessIds() {
  process.kill = __processKill;
  if (process.platform === 'win32') return;
  const read = (name, pick) => { process[name] = { [name]() { return pick(__usageNative('__ttProcessIds', name)()); } }[name]; };
  ['getuid', 'geteuid', 'getgid', 'getegid'].forEach((name, index) => read(name, (ids) => ids[index]));
  read('getgroups', (ids) => ids.slice(4));
}
__installProcessIds();
