// module.SourceMap and module.findPackageJSON, after lib/internal/source_map/source_map.js and
// lib/internal/modules/package_json_reader.js: a part (see runtime_parts.rs).
(() => {
  const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  // the numbers of one segment, each in groups of five bits, the lowest first
  function readSegment(segment) {
    const numbers = [];
    let value = 0, shift = 0;
    for (const digit of segment) {
      const bits = DIGITS.indexOf(digit);
      value += (bits & 31) << shift;
      shift += 5;
      if (bits & 32) continue;
      numbers.push(value & 1 ? -(value >>> 1) || -2147483648 : value >>> 1);
      value = shift = 0;
    }
    return numbers;
  }
  // the segments of each line; Node reads on at the end of the text, and takes zeros
  function segmentsOf(text) {
    const lines = text.split(';').map((line) => line.split(',').filter(Boolean).map(readSegment));
    const last = /[;,]$/.test(text) ? undefined : lines.at(-1).at(-1);
    while (last && last.length < 5) last.push(0);
    return lines;
  }
  // [generated line, generated column, source, its line, its column, name] for each segment
  function readMap(map, line, firstColumn, mappings) {
    const at = [0, 0, 0, 0, 0]; // all but the column go on from line to line
    segmentsOf(map.mappings).forEach((segments, index) => {
      at[0] = index === 0 ? firstColumn : 0;
      for (const numbers of segments) {
        numbers.forEach((number, part) => { at[part] += number; });
        const [column, source, sourceLine, sourceColumn, name] = at;
        const original = [map.sources[source], sourceLine, sourceColumn, numbers.length > 4 ? map.names?.[name] : undefined];
        mappings.push([line + index, column, ...(numbers.length > 1 ? original : [])]);
      }
    });
  }
  const copyMap = (payload) => Object.fromEntries(Object.entries(payload).map(([key, value]) => [key, Array.isArray(value) ? value.slice() : value]));
  const checkObject = (name, value) => { if (value === null || typeof value !== 'object' || Array.isArray(value)) throw __usageTypeError(name, 'argument', 'object', value); };
  const byPlace = (a, b) => a[0] - b[0] || a[1] - b[1];
  class SourceMap {
    #payload;
    #lineLengths;
    #mappings = [];
    constructor(payload, { lineLengths } = {}) {
      checkObject('payload', payload);
      this.#payload = copyMap(payload);
      const sections = payload.sections ?? [{ map: payload, offset: { line: 0, column: 0 } }];
      for (const { map, offset } of sections) readMap(map, offset.line, offset.column, this.#mappings);
      this.#mappings.sort(byPlace);
      if (Array.isArray(lineLengths) && lineLengths.length > 0) this.#lineLengths = lineLengths;
    }
    get payload() { return copyMap(this.#payload); }
    get lineLengths() { return this.#lineLengths?.slice(); }
    // the last mapping that begins at or before the place, both from zero
    findEntry(line, column) {
      const entry = this.#mappings.findLast((mapping) => mapping[0] < line || (mapping[0] === line && mapping[1] <= column));
      if (entry === undefined) return {};
      const [generatedLine, generatedColumn, originalSource, originalLine, originalColumn, name] = entry;
      return { generatedLine, generatedColumn, originalSource, originalLine, originalColumn, name };
    }
    // the same for a place counted from one, as in a stack
    findOrigin(line, column) {
      const entry = this.findEntry(line - 1, column - 1);
      if (entry.originalSource === undefined) return {};
      return {
        name: entry.name, fileName: entry.originalSource,
        lineNumber: entry.originalLine + line - entry.generatedLine, columnNumber: entry.originalColumn + column - entry.generatedColumn,
      };
    }
  }

  const readPackage = (path) => { try { return JSON.parse(__fs.readFileSync(path, 'utf8')); } catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined; throw error; } };
  // the folder of `file` and those above it
  function* foldersOf(file) {
    for (let folder = __path.dirname(file), last; folder !== last; last = folder, folder = __path.dirname(folder)) yield folder;
  }
  function nearest(file) {
    for (const folder of foldersOf(file)) {
      if (folder.endsWith(__path.sep + 'node_modules')) return undefined;
      const path = __path.join(folder, 'package.json');
      if (__fs.existsSync(path)) return path;
    }
    return undefined;
  }
  const isFolder = (path) => __fs.statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
  const notFound = (what, base) => __codecError(Error, 'ERR_MODULE_NOT_FOUND', `Cannot find ${what} imported from ${base}`);
  function packageName(specifier, base) {
    const [name] = /^(?:@[^/]*\/)?[^/]*/.exec(specifier);
    if (!/^[^.%\\@][^%\\]*$|^@[^%\\]*\/[^%\\]*$/.test(name)) {
      throw __codecError(TypeError, 'ERR_INVALID_MODULE_SPECIFIER', `Invalid module "${specifier}" is not a valid package name imported from ${base}`);
    }
    return name;
  }
  // the package that `base` is in, when it is the one that is asked for
  function ownPackage(name, base) {
    const own = nearest(base);
    const scope = own && readPackage(own);
    return scope && scope.exports != null && scope.name === name ? own : undefined;
  }
  function ofPackage(specifier, base) {
    const name = packageName(specifier, base);
    const own = ownPackage(name, base);
    if (own !== undefined) return own;
    for (const folder of foldersOf(base)) {
      if (__path.basename(folder) === 'node_modules') continue;
      const found = __path.join(folder, 'node_modules', name);
      if (isFolder(found)) return __path.join(found, 'package.json');
    }
    throw notFound(`package '${name}'`, base);
  }
  function baseUrl(base) {
    if (__isUrlLike(base)) return base;
    if (typeof base !== 'string') throw __usageTypeError('base', 'argument', 'string', base);
    return __path.isAbsolute(base) ? globalThis.__pathToFileURL(base) : new __nodeURL(base);
  }
  const shownUrl = (url) => (url.protocol === 'file:' ? globalThis.__fileURLToPath(url) : url.href);
  function findPackageJSON(specifier, base = 'data:') {
    if (arguments.length === 0) throw __codecError(TypeError, 'ERR_MISSING_ARGS', 'The "specifier" argument must be specified');
    specifier = `${specifier}`;
    const parent = baseUrl(base);
    const shown = shownUrl(parent);
    if (/^[^./]/.test(specifier) && !__nodeURL.canParse(specifier)) return ofPackage(specifier, shown);
    const target = globalThis.__fileURLToPath(new __nodeURL(specifier, parent));
    if (!__fs.existsSync(target)) throw notFound(`module '${target}'`, shown);
    return nearest(isFolder(target) ? __path.join(target, 'package.json') : target);
  }
  return { SourceMap, findPackageJSON };
})()
