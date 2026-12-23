// What Vitest's workers get for an import, made with the public API of the project's Vite
// environment only, so that it does not depend on the version of Vitest.
import { existsSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, extname, isAbsolute, join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { compileFunction } from "node:vm";
import { moduleCache } from "./vite-module-cache.mjs";

const cleanUrl = (id) => id.replace(/[?#].*$/, "");
const NETWORK_URL = /^(?:[a-z]+:)?\/\//;

// ---- Which modules Node loads itself: `server.deps` and `deps.moduleDirectories` of Vitest ----

const ASSETS =
  /\.(apng|bmp|png|jpe?g|jfif|pjpeg|pjp|gif|svg|ico|webp|avif|mp4|webm|ogg|mp3|wav|flac|aac|woff2?|eot|ttf|otf|webmanifest|pdf|txt)$/;
const INLINE_BY_DEFAULT = [
  /virtual:/,
  /\.[mc]?ts$/,
  /[?&](init|raw|url|inline)\b/,
  ASSETS,
  /^(?!.*node_modules).*\.mjs$/,
  /^(?!.*node_modules).*\.cjs\.js$/,
  /vite\w*\/dist\/client\/env.mjs/,
];
const EXTERNAL_BY_DEFAULT = [/\/node_modules\/.*\.cjs\.js$/, /\/node_modules\/.*\.mjs$/];
const NODE_EXTENSIONS = new Set([".mjs", ".cjs", ".node", ".wasm"]);

const typeOf = (manifest) => {
  try {
    return JSON.parse(readFileSync(manifest, "utf8").replace(/^\uFEFF/, "")).type;
  } catch {
    return undefined;
  }
};

const packageTypes = new Map();
// `type` of the package that holds the folder
function packageType(folder) {
  if (packageTypes.has(folder)) return packageTypes.get(folder);
  const manifest = join(folder, "package.json");
  const parent = dirname(folder);
  let type;
  if (basename(folder) === "node_modules") type = undefined;
  else if (existsSync(manifest)) type = typeOf(manifest);
  else if (parent !== folder) type = packageType(parent);
  packageTypes.set(folder, type);
  return type;
}

// Import and export statements and `import.meta` do not compile in the function that Node puts
// around a CommonJS module.
function isCommonJs(file) {
  try {
    compileFunction(readFileSync(file, "utf8"), ["exports", "require", "module", "__filename", "__dirname"]);
    return true;
  } catch {
    return false;
  }
}

// Some packages ship ES modules in .js files without `type: "module"`: Node cannot load those.
function nodeCanLoad(id) {
  const file = cleanUrl(id);
  const extension = extname(file);
  if (NODE_EXTENSIONS.has(extension)) return true;
  if (extension !== ".js") return false;
  if (packageType(dirname(file)) === "module") return true;
  if (/\.(?:\w+-)?esm?(?:-\w+)?\.js$|\/esm?\//.test(file)) return false;
  return isCommonJs(file);
}

const pathAndUrl = (file) => (file.startsWith("file://") ? [file] : [file, pathToFileURL(file).href]);

/** `(id) => boolean`: does Node load the module itself, without Vite? */
export function externalRules(config, cacheDir) {
  const { inline, external } = config.server?.deps ?? {};
  const folders = config.deps?.moduleDirectories ?? ["/node_modules/"];
  const setupFiles = new Set((config.setupFiles ?? []).flatMap(pathAndUrl));
  // a string is the name of a package, or a path inside one
  const matches = (id, pattern) =>
    typeof pattern === "string" ? folders.some((folder) => id.includes(posix.join(folder, pattern))) : pattern.test(id);
  const matchesAny = (id, patterns) => patterns === true || (patterns ?? []).some((pattern) => matches(id, pattern));
  // the first rule that matches decides
  const rules = [
    [(id) => isBuiltin(id) || id.startsWith("data:") || /^(?:https?:)?\/\//.test(id), true],
    [(id) => matchesAny(id, inline) || setupFiles.has(id), false],
    [(id) => matchesAny(id, external) || Boolean(cacheDir && id.includes(cacheDir)), true],
    [(id) => matchesAny(id, INLINE_BY_DEFAULT), false],
    [(id) => matchesAny(id, EXTERNAL_BY_DEFAULT), true],
    [(id) => folders.some((folder) => id.includes(folder)) && nodeCanLoad(id), true],
  ];
  const known = new Map();
  return (id) => {
    if (!known.has(id)) known.set(id, rules.find(([applies]) => applies(id))?.[1] ?? false);
    return known.get(id);
  };
}

// ---- Fetching ----

const ID_PREFIX = "/@id/";
const wrapId = (id) => (id.startsWith(ID_PREFIX) ? id : ID_PREFIX + id.replace("\0", "__x00__"));
const unwrapId = (url) => (url.startsWith(ID_PREFIX) ? url.slice(ID_PREFIX.length).replace("__x00__", "\0") : url);
const withoutFs = (id) => (id.startsWith("/@fs/") ? id.slice(process.platform === "win32" ? 5 : 4) : id);

const isFile = (environment, id) =>
  environment.depsOptimizer?.isOptimizedDepFile(id) ||
  (id !== "/@react-refresh" && isAbsolute(id) && existsSync(cleanUrl(id)));

// the URL that Vite's import analysis writes for a resolved id
function urlOf(environment, id) {
  const root = environment.config.root.replace(/\/?$/, "/");
  let url = id;
  if (id.startsWith(root)) url = id.slice(root.length - 1);
  else if (isFile(environment, id)) url = posix.join("/@fs/", id);
  return /^[./]/.test(url) ? url : wrapId(id);
}

// In a DOM environment Vite puts a stub in the place of each of Node's modules. The tests run in Node.
const BROWSER_STUB = "__vite-browser-external:";
/** The id of the module of Node that a stub stands for, or the id itself. */
export const withoutStub = (id) => (id?.startsWith(BROWSER_STUB) ? `node:${id.slice(BROWSER_STUB.length).replace(/^node:/, "")}` : id);

function externalUrl(url) {
  if (url.startsWith("data:")) return { externalize: url, type: "builtin" };
  if (/^\/?@vite\/client$/.test(url)) return { externalize: "/@vite/client", type: "module" };
  if (NETWORK_URL.test(url) && !url.startsWith("file://")) return { externalize: url, type: "network" };
}

// Vite's import analysis leaves an import() with a computed name as it is.
async function resolved(environment, url, importer) {
  if (url[0] === "/") return url;
  const found = await environment.pluginContainer.resolveId(url, importer);
  return found ? urlOf(environment, found.id) : url;
}

// The source map goes beside the code: one that a package has in its own code is not of this code.
const INLINE_MAP = /\/\/# sourceMappingURL=data:application\/json[^,]+base64,[A-Za-z0-9+/=]+$/gm;
const hasMap = (result) => Boolean(result?.map && "version" in result.map);
const codeOf = (code, result) => (hasMap(result) ? code.replace(INLINE_MAP, "") : code);

// A worker gets these three of an error that a plugin or the parser raised.
function workerError(error) {
  if (!(error instanceof Error && ["plugin", "frame", "id"].some((key) => key in error))) return error;
  return { name: error.name, message: error.message, stack: error.stack };
}

const transformResult = (environment, id) => environment.moduleGraph.getModuleById(id)?.transformResult;

/** The map that V8 coverage reads for a fetched module: the one Vite's transform gave. */
export async function transformMap(environment, { id, url, mapText }) {
  if (mapText !== undefined) return mapText ? JSON.parse(mapText) : null;
  const result = transformResult(environment, id) ?? (await environment.transformRequest(url));
  return hasMap(result) ? result.map : null;
}

// what a module runner outside Vite's process calls
const transform = (environment, url, importer) =>
  environment.fetchModule(url, importer, { inlineSourceMap: false }).catch((error) => {
    throw workerError(error);
  });

async function transformed(environment, cache, node, url, importer) {
  const isNew = !node.transformResult;
  const fetched = await transform(environment, url, importer);
  if (!("code" in fetched)) return fetched;
  const result = transformResult(environment, fetched.id);
  const code = codeOf(fetched.code, result);
  if (isNew) cache?.set(environment, node, code, hasMap(result) ? result.map : null);
  return { id: fetched.id, file: fetched.file, url: fetched.url, code };
}

async function kept(environment, cache, node, url) {
  const entry = node.transformResult ? undefined : await cache?.get(environment, node, url);
  return entry && { id: node.id, file: node.file, url: node.url, code: entry.code, mapText: entry.mapText };
}

// Vite leaves the timestamp of an import out of the URL of a module, but not out of its id, when that
// import is the first one it sees. Then it does not find the module by the id, and calls it outdated.
const TIMESTAMP = /(\?|&)t=\d{13}(?:&|$)/;
async function entryOf({ moduleGraph }, url) {
  const node = await moduleGraph.ensureEntryFromUrl(url);
  if (moduleGraph.getModuleById(node.id)) return node;
  node.id = node.id.replace(TIMESTAMP, "$1").replace(/[?&]$/, "");
  moduleGraph.idToModuleMap.set(node.id, node);
  return node;
}

// Vitest is what runs the tests, whatever the rules say.
const isVitest = (file, folder) => file.startsWith(`${folder}/`) || file.includes("/node_modules/vitest/dist/");

/**
 * What the modules of a project become: `{ externalize, type }` for one that Node loads itself, else
 * `{ id, file, url, code }`. `vitestFolder` holds the files of Vitest itself.
 */
export function moduleFetcher(project, vitestFolder) {
  const isExternal = externalRules(project.config, project.vite.config.cacheDir);
  const cache = moduleCache(project);
  return async (environment, requested, importer) => {
    const outside = externalUrl(requested);
    if (outside) return outside;
    const url = await resolved(environment, requested, importer);
    const id = unwrapId(url);
    if (withoutStub(id) !== id) return { externalize: withoutStub(id), type: "builtin" };
    const node = await entryOf(environment, id);
    const file = withoutFs(node.id);
    if (isVitest(file, vitestFolder) || isExternal(file)) return { externalize: file, type: "module" };
    return (await kept(environment, cache, node, url)) ?? transformed(environment, cache, node, url, importer);
  };
}

const NEEDED = ["fetchModule", "transformRequest", "pluginContainer.resolveId", "moduleGraph.ensureEntryFromUrl", "moduleGraph.getModuleById"];
const lacks = (environment, name) => typeof name.split(".").reduce((from, key) => from?.[key], environment) !== "function";

/** Why these projects' modules cannot be fetched, in one sentence; undefined when they can. */
export function missingApi(projects, versions) {
  const environments = projects?.flatMap((project) => Object.values(project.vite?.environments ?? {})) ?? [];
  const missing = environments.length ? NEEDED.filter((name) => environments.some((one) => lacks(one, name))) : ["environments"];
  if (!missing.length) return undefined;
  const found = versions();
  return `TURBO_VITE_MODULES=1 needs Vite 6 and Vitest 3 or later: this project has Vite ${found.vite} and Vitest ${found.vitest} (missing: ${missing.join(", ")})`;
}
