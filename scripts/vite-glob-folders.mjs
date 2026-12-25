// What a module with `import.meta.glob` depends on besides its own source: the names of the files in the
// folders that its patterns can reach. Vite writes names into the module, never what is in the files.
// Vite alone decides which names match, so this lists every name that could: a file more costs a new
// transform, and a pattern of any other form than those below gives no answer.
import { readdirSync, realpathSync } from "node:fs";
import { posix } from "node:path";

const GLOB = /\bimport\s*\.\s*meta\s*\.\s*glob/g;

// One call with literals only, as Vite takes it. It has no escapes, comments, spreads or names.
const TEXT = String.raw`(?:'[^'\\\n]*'|"[^"\\\n]*"|${"`[^`\\\\$]*`"})`;
const list = (item) => String.raw`(?:${item}\s*(?:,\s*${item}\s*)*(?:,\s*)?)?`;
const record = (value) => String.raw`\{\s*${list(String.raw`(?:[a-zA-Z]\w*|${TEXT})\s*:\s*${value}`)}\}`;
const VALUE = String.raw`(?:${TEXT}|true|false|\d+)`;
const PATTERNS = String.raw`(?:${TEXT}|\[\s*${list(TEXT)}\])`;
const OPTIONS = record(`(?:${VALUE}|${record(VALUE)})`);
const TYPES = "(?:<[^()'\"`]*>)?"; // of TypeScript, which are gone when Vite reads the call
const CALL = new RegExp(String.raw`import\.meta\.glob${TYPES}\s*\((\s*${PATTERNS}\s*(?:,\s*${OPTIONS}\s*)?(?:,\s*)?)\)`, "y");

/** Does the module ask for files by a pattern? */
export const hasGlob = (source) => source.search(GLOB) !== -1;

// `[patterns, options]` of the call at the index, undefined for one that is not all literals
function callAt(source, index) {
  CALL.lastIndex = index;
  const call = CALL.exec(source);
  return call && new Function(`return [${call[1]}]`)(); // only literals get here
}

/** The arguments of each glob in the code, undefined when one is not all literals. */
export function globCalls(code) {
  const calls = [...code.matchAll(GLOB)].map(({ index }) => callAt(code, index));
  return calls.every(Boolean) ? calls : undefined;
}

// The forms of a folder or a file name in a pattern: `**`, or plain characters and `*`, with a group
// of plain endings at the most: `name`, `*.ts`, `a*.test.{ts,tsx}`
const PLAIN = String.raw`[\p{L}\p{N}_ .@~-]`;
const ENDING = `(?!\\.)${PLAIN}+`;
const PART = new RegExp(String.raw`^(?:\*\*|(?!.*\*\*)(?:${PLAIN}|\*)+(?:(?<=\.)\{${ENDING}(?:,${ENDING})*\})?)$`, "u");
const START = /^(?:\/|(?:\.\.?\/)+)/;
// Vite resolves any pattern without a start as an import: an alias, a package or `#name`. What one
// with `!` takes away was on the list, whatever its form.
const isKnown = (pattern) =>
  pattern.startsWith("!") ? /^!(?:\/|\.\.?\/|\*\*)/.test(pattern) : START.test(pattern) && pattern.replace(START, "").split("/").every((part) => PART.test(part));

// The folder that holds what a pattern finds, and how many levels below it to look
function reachOf(pattern, base, exhaustive, { root, folder }) {
  const from = base.startsWith("/") ? posix.join(root, base) : posix.join(folder, base);
  const parts = pattern.split("/");
  const fixed = parts.findIndex((part, at) => /[*{]/.test(part) || at === parts.length - 1);
  const rest = parts.slice(fixed);
  if (rest.includes("..")) return undefined; // out of the folder again
  return {
    top: posix.join(pattern.startsWith("/") ? root : from, ...parts.slice(0, fixed)),
    levels: rest.includes("**") ? Infinity : rest.length,
    every: exhaustive || rest.some((part) => part.startsWith(".")), // `*` leaves out what begins with a dot
  };
}

const isBase = (base) => /^(?:$|(?:\/|\.\.?\/)[\p{L}\p{N}_ .@~/-]*$)/u.test(base);
// What each pattern of a call reaches, undefined when that is not certain. (Without the case of the
// letters, a pattern also finds folders beside the one that it names.)
function reachesOf([patterns, { base = "", exhaustive, caseSensitive } = {}], place) {
  const all = [patterns].flat();
  const found = all.filter((pattern) => !pattern.startsWith("!"));
  if (!found.length || !all.every(isKnown) || !isBase(base) || caseSensitive === false) return undefined;
  return found.map((pattern) => reachOf(pattern, String(base), exhaustive === true, place));
}

class Uncertain extends Error {}

function look(folder, read) {
  try {
    return read(folder);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw new Uncertain();
  }
}
const entriesOf = (folder) => readdirSync(folder, { withFileTypes: true });

const isHidden = ({ name }) => name.startsWith(".") || name === "node_modules";

// A list with this run's own cache in it would be another one after each run, and a link can lead
// anywhere, also back.
const isUncertain = (entry, ownFolder) => entry.isSymbolicLink() || entry.name === ownFolder;

function addNames(names, folder, levels, { every, ownFolder }) {
  for (const entry of look(folder, entriesOf)) {
    if (!every && isHidden(entry)) continue;
    if (isUncertain(entry, ownFolder)) throw new Uncertain();
    const path = `${folder}/${entry.name}`;
    if (!entry.isDirectory()) names.push(path);
    else if (levels > 1) addNames(names, path, levels - 1, { every, ownFolder });
  }
}

/**
 * The names of all files that the globs of a module could find now, as one text; undefined when that
 * is not certain. `file` is the module and `root` that of Vite's config, both with forward slashes;
 * `ownFolder` is the name of the folder that holds the cache.
 */
export function globNames(calls, file, root, ownFolder) {
  const place = { root, folder: posix.dirname(file) };
  const reaches = calls.flatMap((call) => reachesOf(call, place));
  if (!reaches.every(Boolean)) return undefined;
  const names = [];
  try {
    for (const { top, levels, every } of reaches) {
      names.push(`${top}/ is ${look(top, realpathSync.native)}`); // a link on the way there can change
      addNames(names, top, levels, { every, ownFolder });
    }
  } catch (error) {
    if (error instanceof Uncertain) return undefined;
    throw error;
  }
  return names.sort().join("\0");
}

// ---- The globs that Vite got: another plugin can have changed the code before ----

const NOWHERE = {}; // a plugin that calls the hook itself can leave the environment out
const notes = new WeakMap(); // environment -> Map of module id -> what the hooks of its transform got

function noteFor(environment, id) {
  if (!notes.has(environment)) notes.set(environment, new Map());
  const modules = notes.get(environment);
  if (!modules.has(id)) modules.set(id, { calls: [], names: [] });
  return modules.get(id);
}

const textsOf = (calls) => calls.map((call) => JSON.stringify(call));

// The files are listed before and after, as one can be away only while Vite looks.
const listening = (handler, namesNow) =>
  async function (code, id, ...rest) {
    if (!hasGlob(code)) return handler.call(this, code, id, ...rest);
    const environment = this?.environment;
    const note = noteFor(environment ?? NOWHERE, id);
    const list = () => note.names.push(environment && namesNow(environment, id));
    note.calls.push(globCalls(code));
    list();
    const result = await handler.call(this, code, id, ...rest);
    list();
    return result;
  };

const listened = new WeakSet(); // plugins
const isUnheard = (plugin) => plugin.name === "vite:import-glob" && plugin.transform && !listened.has(plugin);

/**
 * Hear what the plugin that expands globs gets. Without it no module with a glob is kept.
 * `namesNow(environment, id)` lists the files that the globs in the source of a module could find.
 */
export function listenToGlobs(environments, namesNow) {
  for (const plugin of environments.flatMap(({ plugins }) => plugins ?? [])) {
    if (!isUnheard(plugin)) continue;
    const hook = plugin.transform;
    const heard = typeof hook === "function" ? listening(hook, namesNow) : { ...hook, handler: listening(hook.handler, namesNow) };
    if (Reflect.set(plugin, "transform", heard)) listened.add(plugin);
  }
}

/** Forget what the hooks got for a module: its next transform is another one. */
export const forgetGlobs = (environment, id) => notes.get(environment)?.delete(id);

/** Were all globs that Vite expanded in the module in its source, and the files the same all the time? */
export function globsAreOwn(environment, id, source, names) {
  if (notes.get(NOWHERE)?.has(id)) return false;
  const note = notes.get(environment)?.get(id);
  if (!note) return !hasGlob(source);
  const own = new Set(textsOf(globCalls(source) ?? []));
  return note.names.every((list) => list === names) && note.calls.every((calls) => calls && textsOf(calls).every((call) => own.has(call)));
}
