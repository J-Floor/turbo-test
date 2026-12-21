// path.matchesGlob (Node 22.5.0 and 20.17.0, stable since 22.20.0; in 24 and 26) and the
// path/posix and path/win32 specifiers (Node 15.3.0), baseline 22 and no flag: minimatch's matching as Node calls it
// (nonegate, nocomment, windowsPathsNoEscape, dot: false, nocase on macOS and Windows). A glob
// is brace-expanded, split into segments and each segment becomes a literal or a RegExp; `**`
// matches any number of segments but not a dot-file's. Supported: `*` `?` `[...]` (ranges,
// negation, [:classes:]), extglobs `?(a|b)` `*(…)` `+(…)` `@(…)` `!(…)` and `{a,b}` / `{1..3}`.
const __globMagic = /[*?[]|[?*+@!]\(/;
const __globStar = Symbol('globstar');
// the index of the `}` closing the `{` at `open`, or -1
function __globBraceClose(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i;
  }
  return -1;
}
// the first `{` that closes (and is not `${`)
function __globBraceOpen(text) {
  for (let i = text.indexOf('{'); i >= 0; i = text.indexOf('{', i + 1)) {
    if (text[i - 1] !== '$' && __globBraceClose(text, i) > 0) return i;
  }
  return -1;
}
function __globBraceParts(body) {
  const parts = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '{') depth++;
    else if (body[i] === '}') depth--;
    else if (body[i] === ',' && depth === 0) { parts.push(body.slice(from, i)); from = i + 1; }
  }
  parts.push(body.slice(from));
  return parts;
}
// `{1..4}` `{a..e}` `{10..1..3}` `{01..10}`, or null
function __globRangeBounds(first, second) {
  const numbers = /\d/.test(first);
  if (numbers !== /\d/.test(second)) return null;
  const point = (text) => (numbers ? Number(text) : text.charCodeAt(0));
  return { numbers, from: point(first), to: point(second) };
}
function __globRangeItems({ numbers, from, to }, step, pad) {
  const items = [];
  for (let n = from; step > 0 ? n <= to : n >= to; n += step) {
    items.push(numbers ? String(n).padStart(pad, '0') : String.fromCharCode(n));
  }
  return items;
}
function __globBraceRange(body) {
  const match = /^(-?\d+|[a-zA-Z])\.\.(-?\d+|[a-zA-Z])(?:\.\.(-?\d+))?$/.exec(body);
  const bounds = match && __globRangeBounds(match[1], match[2]);
  if (!bounds) return null;
  const step = Math.max(Math.abs(Number(match[3] || 1)), 1) * (bounds.from <= bounds.to ? 1 : -1);
  const padded = bounds.numbers && [match[1], match[2]].some((text) => /^-?0\d/.test(text));
  return __globRangeItems(bounds, step, padded ? Math.max(match[1].length, match[2].length) : 0);
}
function __globBraceItems(body) {
  const parts = __globBraceParts(body);
  if (parts.length > 1) return parts.flatMap(__globExpand);
  return __globBraceRange(body) || __globExpand(body).map((item) => `{${item}}`);
}
function __globExpand(text) {
  const open = __globBraceOpen(text);
  if (open < 0) return [text];
  const close = __globBraceClose(text, open);
  const items = __globBraceItems(text.slice(open + 1, close));
  const tails = __globExpand(text.slice(close + 1));
  return items.flatMap((item) => tails.map((tail) => text.slice(0, open) + item + tail));
}
const __globClasses = {
  alnum: '0-9A-Za-z', alpha: 'A-Za-z', ascii: '\\x00-\\x7f', blank: ' \\t', cntrl: '\\x00-\\x1f\\x7f', digit: '0-9',
  graph: '\\x21-\\x7e', lower: 'a-z', print: '\\x20-\\x7e', punct: '!-\\/:-@\\[-`{-~', space: ' \\t\\r\\n\\v\\f',
  upper: 'A-Z', word: '\\w', xdigit: 'A-Fa-f0-9',
};
const __globEscape = (char) => char.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
// the `[...]` at `at`: [regex source, index after it], or null when it never closes
// one piece of a class body: [regex source, next index]
function __globClassPart(src, i, body) {
  const named = /^\[:(\w+):\]/.exec(src.slice(i));
  if (named && __globClasses[named[1]]) return [__globClasses[named[1]], i + named[0].length];
  if (src[i] === '-' && body !== '' && src[i + 1] !== ']') return ['-', i + 1];
  return [__globEscape(src[i]), i + 1];
}
function __globClassBody(src, from) {
  let body = '';
  let i = from;
  for (let first = true; i < src.length && (src[i] !== ']' || first); first = false) {
    const [piece, next] = __globClassPart(src, i, body);
    body += piece;
    i = next;
  }
  return [body, i];
}
// the `[...]` at `at`: [regex source, index after it], or null when it never closes
function __globClass(src, at) {
  const negate = src[at + 1] === '!' || src[at + 1] === '^';
  const [body, end] = __globClassBody(src, at + (negate ? 2 : 1));
  return end < src.length ? [`[${negate ? '^' : ''}${body}]`, end + 1] : null;
}
// the `)` closing the `(` at `open`
function __globGroupClose(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return i;
  }
  return -1;
}
function __globAlternatives(src, from, close) {
  const body = src.slice(from, close);
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '(') depth++;
    else if (body[i] === ')') depth--;
    else if (body[i] === '|' && depth === 0) { parts.push(body.slice(start, i)); start = i + 1; }
  }
  parts.push(body.slice(start));
  return parts.map((part) => __globRegex(part, 0, false)[0]);
}
// an extglob at `at` (the type character is src[at], `(` follows): [regex source, next index]
function __globExtglob(src, at, nested) {
  const close = __globGroupClose(src, at + 1);
  if (close < 0) return null;
  const alts = __globAlternatives(src, at + 2, close);
  const type = src[at];
  if (type !== '!') return [`(?:${alts.join('|')})${type === '@' ? '' : type}`, close + 1];
  const [tail, next] = __globRegex(src, close + 1, nested);
  const rest = tail.replace(/\[\^\/\]\*\?/g, '[^/]+?');
  return [`(?:(?!(?:${alts.map((alt) => alt + rest).join('|')})$)[^/]*?)${rest}`, next];
}
// one token of a segment: [regex source, next index]
function __globStarToken(src, at) {
  let end = at;
  while (src[end] === '*') end++;
  return [src[end] === '!' && src[end + 1] === '(' ? '[^/]+?' : '[^/]*?', end];
}
function __globExtglobAt(src, at, nested) {
  return '?*+@!'.includes(src[at]) && src[at + 1] === '(' ? __globExtglob(src, at, nested) : null;
}
function __globToken(src, at, nested) {
  const group = __globExtglobAt(src, at, nested);
  if (group) return group;
  if (src[at] === '*') return __globStarToken(src, at);
  if (src[at] === '?') return ['[^/]', at + 1];
  const cls = src[at] === '[' ? __globClass(src, at) : null;
  return cls || [__globEscape(src[at]), at + 1];
}
// the regex source of src[from..] up to the end (or, nested, up to a `|` or `)`)
function __globRegex(src, from, nested) {
  let out = '';
  let at = from;
  while (at < src.length && !(nested && (src[at] === '|' || src[at] === ')'))) {
    const [piece, next] = __globToken(src, at, nested);
    out += piece;
    at = next;
  }
  return [out, at];
}
// a segment as a string (no magic) or a RegExp; a leading dot is matched only by a literal one
function __globSegment(text, nocase) {
  if (text === '**') return __globStar;
  if (/^\*+$/.test(text)) return /^(?!\.).+$/;
  if (!__globMagic.test(text)) return text;
  const guard = text.startsWith('.') ? '(?!\\.{1,2}$)' : '(?!\\.)';
  return new RegExp(`^${guard}${__globRegex(text, 0, false)[0]}$`, nocase ? 'i' : '');
}
// minimatch's optimizations: drop inner `.` and empty segments, fold `**/**`
function __globClean(parts) {
  const inner = (i) => i > 0 && i < parts.length - 1;
  return parts.filter((part, i) => !((part === '.' || part === '') && inner(i)) && !(part === '**' && parts[i - 1] === '**'));
}
// minimatch's file optimizations: `a//b` and `a/./b` become `a/b`, `a/b/../c` becomes `a/c`
function __globDroppable(parts, i) {
  const part = parts[i];
  if (i === 0 || i === parts.length - 1 || (part !== '.' && part !== '')) return false;
  return !(i === 1 && parts[0] === '' && part === '');
}
const __globFoldable = (name) => Boolean(name) && !['.', '..', '**'].includes(name);
function __globCleanFile(file) {
  const parts = [];
  for (const part of file.filter((_, i) => !__globDroppable(file, i))) {
    if (part === '..' && __globFoldable(parts[parts.length - 1])) parts.pop();
    else parts.push(part);
  }
  return parts.length ? parts : [''];
}
const __globDotted = (name) => name === '.' || name === '..' || name.startsWith('.');
function __globEnds(file, from) {
  for (let i = from; i < file.length; i++) if (__globDotted(file[i])) return false;
  return true;
}
// minimatch's matchOne
function __globSegmentHit(part, name, nocase) {
  if (typeof part !== 'string') return part.test(name);
  return nocase ? part.toLowerCase() === name.toLowerCase() : part === name;
}
// a file left with only its trailing slash still matches
const __globTrail = (file, at) => at === file.length || (at === file.length - 1 && file[at] === '');
function __globMatchOne(file, pattern, nocase) {
  let fi = 0;
  let pi = 0;
  for (; fi < file.length && pi < pattern.length; fi++, pi++) {
    if (pattern[pi] === __globStar) return __globStarMatch(file, fi, pattern, pi, nocase);
    if (!__globSegmentHit(pattern[pi], file[fi], nocase)) return false;
  }
  return pi === pattern.length && __globTrail(file, fi);
}
function __globStarMatch(file, fi, pattern, pi, nocase) {
  if (pi + 1 === pattern.length) return __globEnds(file, fi);
  for (; fi < file.length; fi++) {
    if (__globMatchOne(file.slice(fi), pattern.slice(pi + 1), nocase)) return true;
    if (__globDotted(file[fi])) return false;
  }
  return false;
}
function __globArgument(value, name) {
  if (typeof value !== 'string') {
    throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" argument must be of type string. Received ${__bufferReceived(value)}`);
  }
}
// minimatch lets an empty path match what could be empty: a star beside a `!(…)` stops needing a character
const __globNullable = (part) => (part instanceof RegExp ? new RegExp(part.source.replace(/\[\^\/\]\+\?/g, '[^/]*?'), part.flags) : part);
function __matchesGlob(path, pattern, windows) {
  __globArgument(path, 'path');
  __globArgument(pattern, 'pattern');
  const nocase = globalThis.process.platform === 'darwin' || globalThis.process.platform === 'win32';
  const file = __globCleanFile((windows ? path.replace(/\\/g, '/') : path).split('/'));
  return __globExpand(pattern.replace(/\\/g, '/')).some((expanded) => {
    const parts = __globClean(expanded.split('/')).map((part) => __globSegment(part, nocase));
    return __globMatchOne(file, file.length === 1 && file[0] === '' ? parts.map(__globNullable) : parts, nocase);
  });
}
__path.matchesGlob = (path, pattern) => __matchesGlob(path, pattern, false);
__path.win32.matchesGlob = (path, pattern) => __matchesGlob(path, pattern, true);
for (const target of [__path, __path.win32]) Object.defineProperty(target.matchesGlob, 'name', { value: 'matchesGlob', configurable: true });
