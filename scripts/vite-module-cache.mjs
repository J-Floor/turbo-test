// Transformed modules on disk, for the hosts of a run and for later runs: Vitest's documented option
// `fsModuleCache`. Vitest has no public way to its own cache, so this one is beside it, with the same
// rules: a plugin that reads other files for a module says so with `defineCacheKeyGenerator`.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const FORMAT = "1"; // of the files
const LOCK_FILES = ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"];

const digest = (...parts) => parts.reduce((hash, part) => hash.update(part).update("\0"), createHash("sha1")).digest("hex");

// The cache only saves time: what cannot be read or written is transformed again.
function attempt(run) {
  try {
    return run();
  } catch {
    return undefined;
  }
}
const read = (file) => attempt(() => readFileSync(file, "utf8"));

// It changes with the versions of the plugins, which no one can ask a plugin for.
function lockFile(folder) {
  const found = LOCK_FILES.map((name) => join(folder, name)).find((file) => existsSync(file));
  const parent = dirname(folder);
  return found || parent === folder ? found : lockFile(parent);
}

// One folder for each state of the dependencies; those of earlier states go.
function folderFor(config, lock) {
  const parent = join(config.fsModuleCachePath || join(dirname(lock), "node_modules"), ".turbo-test-modules");
  const name = digest(readFileSync(lock));
  mkdirSync(join(parent, name), { recursive: true });
  for (const other of readdirSync(parent)) if (other !== name) rmSync(join(parent, other), { recursive: true, force: true });
  return join(parent, name);
}

const listened = new WeakSet(); // plugins
const generators = new WeakMap(); // of the keys of a project

function listenTo(plugin) {
  const hook = plugin.configureVitest;
  const configure = typeof hook === "function" ? hook : hook.handler;
  const listening = (context) => {
    const own = generators.get(context.project) ?? [];
    generators.set(context.project, own);
    const heard = (define) => (generator) => {
      own.push(generator);
      define(generator);
    };
    return configure({
      ...context,
      defineCacheKeyGenerator: heard(context.defineCacheKeyGenerator),
      experimental_defineCacheKeyGenerator: heard(context.experimental_defineCacheKeyGenerator),
    });
  };
  const heard = typeof hook === "function" ? listening : { ...hook, handler: listening };
  if (Reflect.set(plugin, "configureVitest", heard)) listened.add(plugin);
}

/**
 * For the root project. A plugin tells Vitest in `configureVitest` what its transforms depend on
 * (`defineCacheKeyGenerator`); this hears it too, for every project. It runs before those hooks.
 */
export const cacheKeyListener = {
  name: "turbo-test:cache-keys",
  api: { vitest: { ignoreFsModuleCache: true } },
  configureServer(server) {
    const plugins = (server.config.test?.resolvedProjects ?? []).flatMap((entry) => entry.viteConfig.plugins);
    for (const plugin of new Set(plugins)) if (plugin.configureVitest && !listened.has(plugin)) listenTo(plugin);
  },
};

const isHeard = (plugin) => !plugin.configureVitest || listened.has(plugin);
const isPartOfKey = (plugin) => plugin.api?.vitest?.ignoreFsModuleCache !== true;

// What the transforms of an environment depend on, besides the module
function settingsOf(environment, project) {
  const { root, base, mode, consumer, resolve, define, esbuild, oxc, plugins, configFileDependencies } = environment.config;
  const settings = {
    name: environment.name,
    ...{ root, base, mode, consumer, resolve, define, esbuild, oxc },
    plugins: plugins.filter(isPartOfKey).map((plugin) => plugin.name),
    configFiles: configFileDependencies.map((file) => digest(read(file) ?? "")),
    css: project.config.css,
    nodeEnv: process.env.NODE_ENV,
  };
  const text = (_, value) => (typeof value === "function" || value instanceof RegExp ? String(value) : value);
  return digest(FORMAT, JSON.stringify(settings, text));
}

// Vite expands these to files that can come and go.
const dependsOnFolders = (source) => source.includes("import.meta.glob") || /\b(?:import|new\s+URL)\s*\(\s*`[^`]*\$\{/.test(source);

const isInside = (folder, file) => file === folder || file.startsWith(folder.replace(/\/?$/, "/"));

// Vite serves a file outside `server.fs.allow` only after it has analysed a module that imports it.
function needsAnalysis(environment, { url, file }) {
  const { strict, allow } = environment.config.server.fs;
  return strict && url.startsWith("/@fs/") && Boolean(file) && !allow.some((folder) => isInside(folder, file));
}

// The code names its imports as they resolved.
async function isCurrent(environment, { imports }) {
  const same = async ([url, id]) => (await environment.moduleGraph.ensureEntryFromUrl(url).catch(() => null))?.id === id;
  return (await Promise.all(imports.map(same))).every(Boolean);
}

// A file of two lines: the module, and its source map, which few runs need
function parseEntry(text) {
  const end = text.indexOf("\n");
  return { ...JSON.parse(text.slice(0, end)), mapText: text.slice(end + 1) };
}

function writeEntry(path, entry, map) {
  const own = `${path}.${process.pid}`; // other hosts write the same module
  writeFileSync(own, `${JSON.stringify(entry)}\n${map ? JSON.stringify(map) : ""}`);
  renameSync(own, path);
}

// `(environment, module, url) => key`, undefined for a module that must not be kept
function keysOf(project) {
  const settings = new Map();
  const settingsFor = (environment) => {
    if (!settings.has(environment)) settings.set(environment, settingsOf(environment, project));
    return settings.get(environment);
  };
  return (environment, { id, file }, url) => {
    const sourceCode = file ? read(file) : undefined;
    if (sourceCode == null || dependsOnFolders(sourceCode)) return undefined;
    const added = (generators.get(project) ?? []).map((generate) => generate({ environment, id, sourceCode }));
    if (added.includes(false)) return undefined;
    // the code of an importer names the version of Vite's optimized packages, and a map the URL
    // of the first request
    const optimized = environment.depsOptimizer?.metadata.browserHash;
    return digest(settingsFor(environment), id, url, sourceCode, ...[optimized, ...added].map(String));
  };
}

const isKept = ({ config, vite }) => config.fsModuleCache === true && vite.config.plugins.every(isHeard);

/** `{ get, set }` for the modules of a project, or undefined when they must not be kept. */
export function moduleCache(project) {
  const lock = isKept(project) ? lockFile(project.config.root) : undefined;
  const folder = lock && attempt(() => folderFor(project.config, lock));
  if (!folder) return undefined;
  const keyOf = keysOf(project);
  const asked = new Map(); // module -> the URL of its first request
  const missing = new Map(); // module -> where it goes once it is transformed
  return {
    async get(environment, node, url) {
      if (!asked.has(node)) asked.set(node, url);
      const key = keyOf(environment, node, asked.get(node));
      if (!key) return undefined;
      const path = join(folder, key);
      const entry = attempt(() => parseEntry(readFileSync(path, "utf8")));
      if (entry && (await isCurrent(environment, entry))) return entry;
      missing.set(node, path);
    },
    set(environment, node, code, map) {
      const path = missing.get(node);
      const nodes = [...node.importedModules];
      if (!path || nodes.some((imported) => needsAnalysis(environment, imported))) return;
      const imports = nodes.filter((imported) => imported.id != null).map(({ url, id }) => [url, id]);
      attempt(() => writeEntry(path, { code, imports }, map));
    },
  };
}
