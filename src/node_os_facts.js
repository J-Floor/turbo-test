// ---- os: the facts of this machine and user, from the native side (process_facts.rs) ----
// A platform without the native part keeps the runtime's fixed values.
const __osFixed = { ...__os };
function __osFacts(kind) {
  const native = globalThis.__ttOsFacts;
  return typeof native === 'function' ? JSON.parse(native(kind)) : null;
}
const __osFact = (kind, name) => () => {
  const facts = __osFacts(kind);
  return facts ? facts[name] : __osFixed[name]();
};
const __osEncoded = (user, encoding) => (encoding !== 'buffer' ? user
  : Object.assign(user, Object.fromEntries(['username', 'homedir', 'shell'].map((name) => [name, user[name] === null ? null : Buffer.from(user[name])]))));
function __osUserInfo(options) {
  const user = __osFacts('user');
  if (!user) return __osFixed.userInfo();
  return __osEncoded(Object.assign(Object.create(null), user), options?.encoding);
}
// As in Node both follow process.env as it is at the call, so that a test can set them.
const __osPosix = (name) => globalThis.__ttPlatform !== 'win32' && process.env[name];
function __osTmpdir() {
  if (globalThis.__ttPlatform === 'win32') return __osFixed.tmpdir();
  const folder = ['TMPDIR', 'TMP', 'TEMP'].map(__osPosix).find(Boolean) || '/tmp';
  return folder.length > 1 && folder.endsWith('/') ? folder.slice(0, -1) : folder;
}
function __osHomedir() {
  const home = __osPosix('HOME');
  return typeof home === 'string' ? home : __osFacts('user')?.homedir ?? __osFixed.homedir();
}
Object.assign(__os, {
  tmpdir: __osTmpdir,
  homedir: __osHomedir,
  release: __osFact('system', 'release'),
  version: __osFact('system', 'version'),
  hostname: __osFact('system', 'hostname'),
  uptime: __osFact('load', 'uptime'),
  loadavg: __osFact('load', 'loadavg'),
  totalmem: __osFact('load', 'totalmem'),
  freemem: __osFact('load', 'freemem'),
  availableParallelism: __osFact('load', 'availableParallelism'),
  cpus: () => __osFacts('cpus') || __osFixed.cpus(),
  userInfo: __osUserInfo,
});
for (const name of ['tmpdir', 'homedir', 'release', 'version', 'hostname', 'uptime', 'loadavg', 'totalmem', 'freemem', 'availableParallelism', 'cpus', 'userInfo']) Object.defineProperty(__os[name], 'name', { value: name, configurable: true });
