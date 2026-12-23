// Filesystem copy and glob use the native fs seam, retaining per-isolate cwd.
const __cpFlags = ['dereference', 'errorOnExist', 'force', 'preserveTimestamps', 'recursive', 'verbatimSymlinks'];
function __cpOptionType(name, type, value) {
  return __fsArgumentError('ERR_INVALID_ARG_TYPE', `The "${name}" ${name.includes('.') ? 'property' : 'argument'} must be of type ${type}.` + __usageReceived(value));
}
function __cpCheckedFlags(options) {
  for (const key of __cpFlags) {
    if (options[key] !== undefined && typeof options[key] !== 'boolean') throw __cpOptionType('options.' + key, 'boolean', options[key]);
  }
  if (options.dereference && options.verbatimSymlinks) throw __fsArgumentError('ERR_INCOMPATIBLE_OPTION_PAIR', 'Option "dereference" cannot be used in combination with option "verbatimSymlinks"');
}
// Node's validateCpOptions: an object of booleans and a filter function
function __cpOptions(options) {
  if (options === undefined) return {};
  if (options === null || typeof options !== 'object') throw __cpOptionType('options', 'object', options);
  __cpCheckedFlags(options);
  if (options.filter !== undefined && typeof options.filter !== 'function') throw __cpOptionType('options.filter', 'function', options.filter);
  return options;
}
function __cpPath(value, name) {
  if (typeof value !== 'string' && !__fsIsBytes(value) && !(value instanceof URL)) {
    throw __fsArgumentError('ERR_INVALID_ARG_TYPE', `The "${name}" argument must be of type string or an instance of Buffer or URL.` + __usageReceived(value));
  }
  return __fsCheckedPath(value, name);
}
// the options and both paths, checked in Node's order (before anything runs)
function __cpArguments(source, destination, options) {
  const opts = __cpOptions(options);
  return { opts, src: __cpPath(source, 'src'), dest: __cpPath(destination, 'dest') };
}
function __cpSameFile(source, destination) {
  const target = __fs.statSync(destination, { throwIfNoEntry: false });
  if (!target) return false;
  const from = __fs.statSync(source);
  return from.dev === target.dev && from.ino === target.ino;
}
// Node's cp errors are SystemErrors: `<prefix>: cp returned <code> (<detail>) <path>`
const __cpKinds = {
  ERR_FS_CP_EINVAL: ['Invalid src or dest', 'EINVAL', 22],
  ERR_FS_CP_DIR_TO_NON_DIR: ['Cannot overwrite non-directory with directory', 'EISDIR', 21],
  ERR_FS_CP_NON_DIR_TO_DIR: ['Cannot overwrite directory with non-directory', 'ENOTDIR', 20],
  ERR_FS_CP_EEXIST: ['Target already exists', 'EEXIST', 17],
  ERR_FS_CP_SOCKET: ['Cannot copy a socket file', 'EINVAL', 22],
  ERR_FS_CP_FIFO_PIPE: ['Cannot copy a FIFO pipe', 'EINVAL', 22],
  ERR_FS_CP_UNKNOWN: ['Cannot copy an unknown file type', 'EINVAL', 22],
  ERR_FS_EISDIR: ['Path is a directory', 'EISDIR', 21],
};
function __cpError(code, detail, path) {
  const [prefix, name, errno] = __cpKinds[code];
  detail = __fsText(detail); path = __fsText(path);
  const error = new Error(`${prefix}: cp returned ${name} (${detail}) ${path}`);
  Object.assign(error, { code, errno, syscall: 'cp', path, info: { message: detail, path, syscall: 'cp', errno, code: name } });
  return Object.defineProperty(error, 'name', { value: 'SystemError', writable: true, configurable: true });
}
const __cpIdentical = (from, to) => !!to.ino && !!to.dev && from.ino === to.ino && from.dev === to.dev;
// absolute and parent of a path on either kind of host (the runtime's path module is POSIX-only,
// which cannot read `C:\dir`)
const __cpAbsolute = (path) => (/^[A-Za-z]:[\\/]/.test(path) ? path : __path.resolve(path));
function __cpParent(path) {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  if (cut < 0) return path;
  const parent = path.slice(0, cut);
  return parent === '' || /^[A-Za-z]:$/.test(parent) ? path.slice(0, cut + 1) : parent;
}
// Node's isSrcSubdir: every component of src starts dest's path (the paths are only compared)
function __cpSubdir(source, destination) {
  const parts = (path) => __cpAbsolute(path).split(/[\\/]+/).filter(Boolean);
  const to = parts(destination);
  return parts(source).every((part, index) => to[index] === part);
}
function __cpCheckDestination(source, destination, srcStat, destStat) {
  if (__cpIdentical(srcStat, destStat)) throw __cpError('ERR_FS_CP_EINVAL', 'src and dest cannot be the same', destination);
  if (srcStat.isDirectory() && !destStat.isDirectory()) throw __cpError('ERR_FS_CP_DIR_TO_NON_DIR', `cannot overwrite non-directory ${destination} with directory ${source}`, destination);
  if (!srcStat.isDirectory() && destStat.isDirectory()) throw __cpError('ERR_FS_CP_NON_DIR_TO_DIR', `cannot overwrite directory ${destination} with non-directory ${source}`, destination);
}
// a link that leads back to the source is the source itself
function __cpCheckLinkBack(source, destination, destStat) {
  if (destStat.isSymbolicLink() && __cpSameFile(source, destination)) throw __cpError('ERR_FS_CP_EINVAL', 'src and dest cannot be the same', destination);
}
// Node's checkPaths, after the filter: the stats of both ends, and what may not be copied onto what
function __cpCheckPaths(source, destination, options) {
  const stat = options.dereference ? __fs.statSync : __fs.lstatSync;
  const srcStat = stat(source);
  const destStat = stat(destination, { throwIfNoEntry: false });
  if (destStat) {
    __cpCheckDestination(source, destination, srcStat, destStat);
    __cpCheckLinkBack(source, destination, destStat);
  }
  if (srcStat.isDirectory() && __cpSubdir(source, destination)) throw __cpError('ERR_FS_CP_EINVAL', `cannot copy ${source} to a subdirectory of self ${destination}`, destination);
  return { srcStat, destStat };
}
// Node's checkParentPaths: no parent of the destination is the source itself (by inode)
function __cpCheckParents(source, srcStat, destination) {
  const srcParent = __cpParent(__cpAbsolute(source));
  for (let parent = __cpParent(__cpAbsolute(destination)); parent !== srcParent && parent !== __cpParent(parent); parent = __cpParent(parent)) {
    const stat = __fs.statSync(parent, { throwIfNoEntry: false });
    if (!stat) return;
    if (__cpIdentical(srcStat, stat)) throw __cpError('ERR_FS_CP_EINVAL', `cannot copy ${source} to a subdirectory of self ${destination}`, destination);
  }
}
// the mode of a copy is the source's, exactly (no native chmod on Windows: it stays as made)
function __cpSetMode(destination, mode) {
  if (typeof globalThis.__fs_chmod === 'function') __chmodSync(destination, mode & 0o7777);
}
// Node's handleTimestamps: the source may be unwritable, and its times are read again after the
// copy, because reading it moved its atime
function __cpStamp(srcMode, source, destination) {
  if ((srcMode & 0o200) === 0) __cpSetMode(destination, srcMode | 0o200);
  const updated = __fs.statSync(source);
  __fs.utimesSync(destination, updated.atime, updated.mtime);
}
// Node's onFile / mayCopyFile: an existing destination is unlinked first (a read-only file is
// replaced, a hard link is not written through) unless force is off
function __cpOnFile(srcStat, destStat, source, destination, options) {
  if (destStat) {
    if (options.force === false) {
      if (options.errorOnExist) throw __cpError('ERR_FS_CP_EEXIST', `${destination} already exists`, destination);
      return;
    }
    __fs.unlinkSync(destination);
  }
  __mkdir(__path.dirname(destination), { recursive: true });
  __copyFileSync(source, destination, options.mode);
  if (options.preserveTimestamps) __cpStamp(srcStat.mode, source, destination);
  __cpSetMode(destination, srcStat.mode);
}
// the destination directory of a directory copy (made with the default mode, which the source's
// replaces once the directory is filled); a directory needs recursive. True when it is new
function __cpPrepareDirectory(source, destination, options, destStat) {
  if (!options.recursive) throw __cpError('ERR_FS_EISDIR', `${source} is a directory (not copied)`, source);
  if (!destStat) __mkdir(destination, { recursive: true });
  return !destStat;
}
function __cpFinishDirectory(destination, srcStat, created) {
  if (created) __cpSetMode(destination, srcStat.mode);
}
function __cpDirectory(source, destination, options, ancestors, stats) {
  const created = __cpPrepareDirectory(source, destination, options, stats.destStat);
  for (const name of __readdirNames(source)) __cpEntry(__path.join(source, name), __path.join(destination, name), options, ancestors, false);
  __cpFinishDirectory(destination, stats.srcStat, created);
}
function __cpPrepareLink(source, destination) {
  const existing = __fs.lstatSync(destination, { throwIfNoEntry: false });
  if (!existing) return;
  if (!existing.isSymbolicLink()) throw __fsArgumentError('EEXIST', 'Destination already exists: ' + __fsText(destination), Error);
  if (__cpSameFile(source, destination)) throw __cpError('ERR_FS_CP_EINVAL', 'src and dest cannot be the same', destination);
  __fs.unlinkSync(destination);
}
function __cpLink(source, destination, options) {
  __cpPrepareLink(source, destination);
  const target = globalThis.__fs_readlink(__fsPath(source));
  __mkdir(__path.dirname(destination), { recursive: true });
  __fs.symlinkSync(options.verbatimSymlinks ? target : __path.resolve(__path.dirname(__path.resolve(source)), target), destination);
}
function __cpResolvedDestination(destination) {
  let parent = __path.resolve(destination);
  const missing = [];
  while (!__fs.existsSync(parent)) {
    missing.unshift(__path.basename(parent));
    const next = __path.dirname(parent);
    if (next === parent) break;
    parent = next;
  }
  return __path.join(globalThis.__fs_realpath(__fsPath(parent)), ...missing);
}
function __cpValidateDirectoryDestination(real, destination) {
  const relative = __path.relative(real, __cpResolvedDestination(destination));
  if (!relative || (!__path.isAbsolute(relative) && relative.split(/[\\/]/)[0] !== '..')) {
    throw __cpError('ERR_FS_CP_EINVAL', 'cannot copy a directory into itself', destination);
  }
}
// the real directory being entered: a cycle or a destination inside it is an error
function __cpEnter(source, destination, ancestors) {
  const real = globalThis.__fs_realpath(__fsPath(source));
  if (ancestors.has(real)) throw __cpError('ERR_FS_CP_EINVAL', 'cannot copy a cyclic directory', destination);
  __cpValidateDirectoryDestination(real, destination);
  ancestors.add(real);
  return real;
}
function __cpCheckedDirectory(source, destination, options, ancestors, stats) {
  const real = __cpEnter(source, destination, ancestors);
  try { __cpDirectory(source, destination, options, ancestors, stats); } finally { ancestors.delete(real); }
}
function __cpFilterAllowed(source, destination, options) {
  if (options.filter === undefined) return true;
  const result = options.filter(__fsText(source), __fsText(destination));
  if (globalThis.__ttIsPromise(result)) throw __fsArgumentError('ERR_INVALID_RETURN_VALUE', 'The filter function must not return a Promise');
  return !!result;
}
function __cpUnsupported(srcStat, destination) {
  if (srcStat.isSocket()) return __cpError('ERR_FS_CP_SOCKET', `cannot copy a socket file: ${destination}`, destination);
  if (srcStat.isFIFO()) return __cpError('ERR_FS_CP_FIFO_PIPE', `cannot copy a FIFO pipe: ${destination}`, destination);
  return __cpError('ERR_FS_CP_UNKNOWN', `cannot copy an unknown file type: ${destination}`, destination);
}
// copy one entry that passed the checks; a directory goes to `onDirectory` (the sync or async walk)
function __cpDispatch(source, destination, options, ancestors, stats, onDirectory) {
  const { srcStat, destStat } = stats;
  if (srcStat.isDirectory()) return onDirectory(source, destination, options, ancestors, stats);
  if (srcStat.isSymbolicLink()) return __cpLink(source, destination, options);
  if (srcStat.isFile() || srcStat.isCharacterDevice() || srcStat.isBlockDevice()) return __cpOnFile(srcStat, destStat, source, destination, options);
  throw __cpUnsupported(srcStat, destination);
}
// the filter first, then the checks (and, for the top entry, the parents), then the copy
function __cpEntry(source, destination, options, ancestors, top) {
  if (!__cpFilterAllowed(source, destination, options)) return;
  const stats = __cpCheckPaths(source, destination, options);
  if (top) __cpCheckParents(source, stats.srcStat, destination);
  __cpDispatch(source, destination, options, ancestors, stats, __cpCheckedDirectory);
}
function __cpSync(source, destination, options) {
  const { src, dest, opts } = __cpArguments(source, destination, options);
  __cpEntry(src, dest, opts, new Set(), true);
}
function __globPrefix(pattern) {
  const index = pattern.search(/[?*{[]/);
  if (index < 0) return __path.dirname(pattern);
  const head = pattern.slice(0, index), slash = head.lastIndexOf('/');
  return slash < 0 ? '.' : head.slice(0, slash) || '/';
}
function __globMatch(pattern, relative) {
  return globalThis.__ttFsGlobMatch(pattern.replaceAll('[.]', '.'), relative);
}
function __globVisible(pattern, relative) {
  const parts = pattern.split('/');
  // Brace alternatives spanning separators need the full matcher, not prefix pruning.
  if (parts.some(part => part.split('{').length !== part.split('}').length)) return true;
  return !relative.split('/').some(part => part.startsWith('.') && !parts.some(pattern => __globMatch(pattern, part)));
}
function __globExcluded(relative, entry, options) {
  const excluded = options.exclude;
  if (typeof excluded === 'function') return !!excluded(options.withFileTypes ? __globEntry(entry) : __fsText(relative));
  return Array.isArray(excluded) && excluded.some(glob => __globMatch(String(glob), relative));
}
function __globReadDirectory(dir) {
  try { return globalThis.__fs_readdir(dir).map(([name, type]) => new Dirent(name, type, dir)); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []; throw error; }
}
function __globCanDescend(pattern, path) {
  if (pattern.includes('**') || pattern.includes('{')) return true;
  return path.split('/').filter(Boolean).length < pattern.split('/').filter(Boolean).length;
}
function __globRelative(pattern, base, full) {
  return pattern.startsWith('/') ? full : __path.relative(base, full);
}
function __globSkipEntry(pattern, relative, entry, options) {
  return !__globVisible(pattern, relative) || __globExcluded(relative, entry, options);
}
// what a test file sees of an entry
const __globEntry = ({ name, parentPath, [__kType]: type }) => new Dirent(__fsText(name), type, __fsText(parentPath));
function __globDirectory(base, dir, pattern, options, out) {
  for (const entry of __globReadDirectory(dir)) {
    const full = __path.join(dir, entry.name), relative = __globRelative(pattern, base, full);
    if (__globSkipEntry(pattern, relative, entry, options)) continue;
    if (__globMatch(pattern, relative)) out.set(relative, options.withFileTypes ? __globEntry(entry) : __fsText(relative));
    if (entry.isDirectory() && __globCanDescend(pattern, relative)) __globDirectory(base, full, pattern, options, out);
  }
}
function __globPrefixDirectories(base, start) {
  const directories = [];
  while (start !== base) {
    directories.unshift(start);
    const parent = __path.dirname(start);
    if (parent === start) break;
    start = parent;
  }
  return directories;
}
function __globPrefixExcluded(base, start, pattern, options) {
  if (typeof options.exclude !== 'function' && !Array.isArray(options.exclude)) return false;
  for (const full of __globPrefixDirectories(base, start)) {
    const entry = __globReadDirectory(__path.dirname(full)).find(item => item.name === __path.basename(full));
    const relative = __globRelative(pattern, base, full);
    if (entry && __globExcluded(relative, entry, options)) return true;
  }
  return false;
}
function __globAddPattern(value, base, options, out) {
  if (typeof value !== 'string') throw __fsArgumentError('ERR_INVALID_ARG_TYPE', 'pattern must be a string');
  if (/[!+@?*]\(/.test(value)) throw __fsArgumentError('ERR_TURBO_UNSUPPORTED_FS_GLOB', 'Extglobs are not supported', Error);
  const start = __path.resolve(base, __globPrefix(value));
  if (!__globPrefixExcluded(base, start, value, options)) __globDirectory(base, start, value, options, out);
}
function __globSync(pattern, options = {}) {
  if (options == null || typeof options !== 'object') throw __fsArgumentError('ERR_INVALID_ARG_TYPE', 'options must be an object');
  const patterns = Array.isArray(pattern) ? pattern : [pattern], out = new Map(), base = __path.resolve(options.cwd || '.');
  for (const value of patterns) __globAddPattern(value, base, options, out);
  return [...out.values()];
}
Object.assign(__fs, { cpSync: __cpSync, globSync: __globSync });
