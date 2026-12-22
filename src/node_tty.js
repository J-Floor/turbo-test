// ---- node:tty: terminals of this process, as sockets over their descriptors ----
const __ttyIsFd = (fd) => Number.isInteger(fd) && fd >= 0 && fd <= 2147483647;
// The run's own stdin, stdout and stderr are the runner's: a vitest worker has pipes there.
const __ttyIs = (fd) => __ttyIsFd(fd) && fd > 2 && globalThis.__ttTtyIs?.(fd) === true;
function __ttyOptions(fd, options) {
  if (!__ttyIsFd(fd)) throw __codecError(RangeError, 'ERR_INVALID_FD', `"fd" must be a positive integer: ${fd}`);
  if (__ttyIs(fd)) return { ...options, fd };
  const failed = { errno: -22, code: 'EINVAL', message: 'invalid argument', syscall: 'uv_tty_init' };
  const error = __codecError(Error, 'ERR_TTY_INIT_FAILED', 'TTY initialization failed: uv_tty_init returned EINVAL (invalid argument)');
  Object.defineProperty(error, 'name', { value: 'SystemError', writable: true, configurable: true });
  throw Object.assign(error, { info: failed, errno: failed.errno, syscall: failed.syscall });
}
class __TtyReadStream extends __TcpSocket {
  constructor(fd, options) {
    super(__ttyOptions(fd, options));
    this._ttyFd = fd;
    this.isRaw = false;
    this.isTTY = true;
  }
  setRawMode(flag) {
    const raw = Boolean(flag);
    if (raw === this.isRaw) return this;
    const errno = this.destroyed ? 9 : globalThis.__ttTtyRaw(this._ttyFd, raw);
    if (errno) this.emit('error', Object.assign(new Error('setRawMode failed'), { code: errno === 9 ? 'EBADF' : 'EIO', errno: -errno, syscall: 'setRawMode' }));
    else this.isRaw = raw;
    return this;
  }
  // The last program on the terminal has gone: Linux reports that as a failed read.
  _destroy(error, callback) {
    if (error?.code === 'EIO') Object.assign(error, { message: 'read EIO', errno: -5, syscall: 'read' });
    super._destroy(error, callback);
  }
}
class __TtyWriteStream extends __TcpSocket {
  constructor(fd) {
    super(__ttyOptions(fd, { readable: false, writable: true }));
    this._ttyFd = fd;
    this._type = 'tty';
    this._isStdio = true;
    [this.columns, this.rows] = this.getWindowSize();
  }
  getWindowSize() { return this.destroyed ? [this.columns, this.rows] : globalThis.__ttTtySize(this._ttyFd) || [0, 0]; }
  _refreshSize() {
    const [columns, rows] = this.getWindowSize();
    if (columns === this.columns && rows === this.rows) return;
    Object.assign(this, { columns, rows });
    this.emit('resize');
  }
  getColorDepth(env = process.env) { return __ttyColorDepth(env); }
  hasColors(count, env) {
    const onlyEnv = env === undefined && (count === undefined || (typeof count === 'object' && count !== null));
    if (onlyEnv) return 16 <= 2 ** this.getColorDepth(count);
    return __ttyColorCount(count) <= 2 ** this.getColorDepth(env);
  }
  cursorTo(x, y, callback) { return __readline.cursorTo(this, x, y, callback); }
  moveCursor(dx, dy, callback) { return __readline.moveCursor(this, dx, dy, callback); }
  clearLine(direction, callback) { return __readline.clearLine(this, direction, callback); }
  clearScreenDown(callback) { return __readline.clearScreenDown(this, callback); }
}
__TtyWriteStream.prototype.isTTY = true;
function __ttyColorCount(count) {
  if (typeof count !== 'number') throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "count" argument must be of type number. Received ${__bufferReceived(count)}`);
  if (Number.isInteger(count) && count >= 2) return count;
  const range = Number.isInteger(count) ? '>= 2 && <= 9007199254740991' : 'an integer';
  throw __codecError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "count" is out of range. It must be ${range}. Received ${count}`);
}

// The color bits of a terminal, from the environment: the first rule that answers decides.
const __ttyForced = { '': 4, 1: 4, true: 4, 2: 8, 3: 24 };
const __ttyCi = { APPVEYOR: 8, BUILDKITE: 8, CIRCLECI: 8, DRONE: 8, GITEA_ACTIONS: 24, GITHUB_ACTIONS: 24, GITLAB_CI: 8, TRAVIS: 8 };
const __ttyPrograms = { HyperTerm: 24, MacTerm: 24, Apple_Terminal: 8 };
const __ttyTerms = { mosh: 24, 'rxvt-unicode-24bit': 24, terminator: 24, 'xterm-kitty': 24 };
const __ttyTermsOf16 = /ansi|color|linux|direct|^con[0-9]*x[0-9]|^rxvt|^screen|^xterm|^vt100|^vt220|^(?:eterm|cons25|console|cygwin|dtterm|gnome|hurd|jfbterm|konsole|kterm|mlterm|putty|st)$/;
const __ttyRules = [
  (env) => (env.FORCE_COLOR === undefined ? 0 : __ttyForced[env.FORCE_COLOR] || 1),
  (env) => (env.NODE_DISABLE_COLORS || env.NO_COLOR || env.TERM === 'dumb' ? 1 : 0),
  (env) => (env.TMUX ? 24 : 0),
  (env) => ('TF_BUILD' in env && 'AGENT_NAME' in env ? 4 : 0),
  (env) => ('CI' in env ? __ttyCiDepth(env) : 0),
  (env) => ('TEAMCITY_VERSION' in env ? (/^(9\.(0*[1-9]\d*)\.|\d{2,}\.)/.test(env.TEAMCITY_VERSION) ? 4 : 1) : 0),
  (env) => __ttyProgramDepth(env),
  (env) => (env.COLORTERM === 'truecolor' || env.COLORTERM === '24bit' ? 24 : 0),
  (env) => (env.TERM ? __ttyTermDepth(env.TERM) : 0),
  (env) => (env.COLORTERM ? 4 : 0),
];
function __ttyCiDepth(env) {
  const known = Object.keys(__ttyCi).find((name) => name in env);
  return __ttyCi[known] || (env.CI_NAME === 'codeship' ? 8 : 1);
}
function __ttyProgramDepth(env) {
  if (env.TERM_PROGRAM !== 'iTerm.app') return __ttyPrograms[env.TERM_PROGRAM] || 0;
  return !env.TERM_PROGRAM_VERSION || /^[0-2]\./.test(env.TERM_PROGRAM_VERSION) ? 8 : 24;
}
function __ttyTermDepth(term) {
  if (/truecolor/.test(term)) return 24;
  if (/^xterm-256/.test(term)) return 8;
  const name = term.toLowerCase();
  return __ttyTerms[name] || (__ttyTermsOf16.test(name) ? 4 : 0);
}
function __ttyColorDepth(env) {
  for (const rule of __ttyRules) { const depth = rule(env); if (depth) return depth; }
  return 1;
}
// Node's classes are functions: code calls them without `new` too.
Object.assign(__tty, { isatty: __ttyIs, ReadStream: __readlineCallable(__TtyReadStream), WriteStream: __readlineCallable(__TtyWriteStream) });
