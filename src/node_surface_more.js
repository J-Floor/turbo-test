// ---- the second set: the names fewer files import (Node 22; see node_surface.js) ----
// node:process as an ES module has every name of Node's; the global `process` gains none
__addEsmOnly(globalThis.process, { exitCode: undefined, _maxListeners: undefined });
__addUnsupported(globalThis.process, 'process', '_debugEnd _debugProcess _fatalException _getActiveHandles _getActiveRequests _kill _linkedBinding _rawDebug _startProfilerIdleNotifier _stopProfilerIdleNotifier _tickCallback abort assert availableMemory binding constrainedMemory dlopen execve getActiveResourcesInfo getBuiltinModule getegid geteuid getgid getgroups getuid hasUncaughtExceptionCaptureCallback initgroups kill loadEnvFile openStdin reallyExit ref setSourceMapsEnabled setUncaughtExceptionCaptureCallback setegid seteuid setgid setgroups setuid threadCpuUsage unref');

__addUnsupported(__timers, 'timers', '_unrefActive active enroll unenroll');
__addMissing(__path, { _makeLong: (path) => path });
__addUnsupported(__path.win32, 'path.win32', '_makeLong');
// libuv has lchmod on macOS only: elsewhere Node exports the names as undefined
if ((globalThis.__ttPlatform || 'darwin') === 'darwin') __addUnsupported(__fs, 'fs', 'lchmod lchmodSync');
else __addMissing(__fs, { lchmod: undefined, lchmodSync: undefined });
__addUnsupported(__fs, 'fs', '_toUnixTimestamp');
function __utilExtend(target, source) {
  if (source === null || typeof source !== 'object') return target;
  return Object.assign(target, source);
}
__addMissing(__util, { _extend: __utilExtend });
__addUnsupported(__util, 'util', '_errnoException _exceptionWithHostPort');
__addUnsupported(__urlModule, 'url', 'fileURLToPathBuffer');
__addMissing(__events, { init: function init() { __EventEmitter.call(this); } });
__addMissing(__perfHooks, {
  constants: Object.freeze({
    NODE_PERFORMANCE_GC_MAJOR: 4, NODE_PERFORMANCE_GC_MINOR: 1, NODE_PERFORMANCE_GC_INCREMENTAL: 8, NODE_PERFORMANCE_GC_WEAKCB: 16,
    NODE_PERFORMANCE_GC_FLAGS_NO: 0, NODE_PERFORMANCE_GC_FLAGS_CONSTRUCT_RETAINED: 2, NODE_PERFORMANCE_GC_FLAGS_FORCED: 4,
    NODE_PERFORMANCE_GC_FLAGS_SYNCHRONOUS_PHANTOM_PROCESSING: 8, NODE_PERFORMANCE_GC_FLAGS_ALL_AVAILABLE_GARBAGE: 16,
    NODE_PERFORMANCE_GC_FLAGS_ALL_EXTERNAL_MEMORY: 32, NODE_PERFORMANCE_GC_FLAGS_SCHEDULE_IDLE: 64,
  }),
});
// require.cache is declared further down
if (!('_cache' in __module)) Object.defineProperty(__module, '_cache', { get: () => __requireCache, enumerable: true, configurable: true });
__addUnsupported(__module, 'module', '_debug _findPath _initPaths _load _nodeModulePaths _preloadModules _resolveFilename _resolveLookupPaths getSourceMapsSupport setSourceMapsSupport stripTypeScriptTypes');
// node:stream/web's classes without an implementation, where the module is there
const __webStreams = globalThis.__nodeBuiltins['stream/web'];
if (__webStreams) __addUnsupported(__webStreams, 'stream/web', 'ReadableByteStreamController ReadableStreamBYOBReader ReadableStreamBYOBRequest');
