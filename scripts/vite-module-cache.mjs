// Transformed modules on disk, for the hosts of a run and for later runs: Vitest's documented option
// `fsModuleCache`. Vitest has no public way to its own cache, so this one is beside it, with the same
// rules: a plugin that reads other files for a module says so with `defineCacheKeyGenerator`.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { forgetGlobs, globCalls, globNames, globsAreOwn, hasGlob, listenToGlobs } from "./vite-glob-folders.mjs";

const FORMAT = "2"; // of the files
const FOLDER = ".turbo-test-modules";
// What is installed, then what should be: a package manager writes the first ones when it is done.
const LOCK_FILES = [
  "node_modules/.package-lock.json",
  "node_modules/.yarn-state.yml",
  "node_modules/.yarn-integrity",
  "node_modules/.pnpm/lock.yaml",
  ".pnp.cjs",
  ".pnp.js",
  ".rush/temp/shrinkwrap-deps.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
];
const PATCHES = ["patches", ".yarn/patches"];
const DAY = 24 * 60 * 60 * 1000;
const TAG = `Signature: 8a477f597d28d172789f06886806bc55
# This file is a cache directory tag created by turbo-test.
# For information about cache directory tags see https://bford.info/cachedir/
`;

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

const nearest = (folder, names) => {
  if (names.some((name) => existsSync(join(folder, name)))) return folder;
  return dirname(folder) === folder ? undefined : nearest(dirname(folder), names);
};
// The folder that was installed: a package of a workspace has a node_modules of its own, but no lock file.
const installFolder = (root) => nearest(root, LOCK_FILES) ?? nearest(root, ["node_modules"]);

// It changes with the versions of the plugins, which no one can ask a plugin for, and with patches.
function installState(folder) {
  const patched = PATCHES.map((name) => attempt(() => statSync(join(folder, name)).mtimeMs) ?? "");
  return digest(...LOCK_FILES.map((name) => read(join(folder, name)) ?? ""), ...patched.map(String));
}

const option = ({ config }, name) => config[name] ?? config.experimental?.[name]; // Vitest 4 has them in `experimental`

function cacheFolder(project, installed) {
  return join(option(project, "fsModuleCachePath") || join(installed, "node_modules"), FOLDER);
}

const age = (path) => Date.now() - statSync(path).mtimeMs;
const isOld = (path) => age(path) > 14 * DAY;

// Once a day, what is two weeks old goes. It may be in use: then it is written again. The folder
// of this run stays, also when it is empty.
function sweep(parent, current) {
  const tag = join(parent, "CACHEDIR.TAG");
  if (existsSync(tag) && age(tag) < DAY) return;
  writeFileSync(tag, TAG);
  for (const state of readdirSync(parent, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    const folder = join(parent, state.name);
    const old = readdirSync(folder).map((name) => join(folder, name)).filter(isOld);
    old.forEach((file) => rmSync(file, { force: true }));
    if (folder !== current && isOld(folder)) attempt(() => rmdirSync(folder)); // when it is empty
  }
}

// One folder for each state of the dependencies
function folderFor(project, installed) {
  const parent = cacheFolder(project, installed);
  const folder = join(parent, installState(installed));
  mkdirSync(folder, { recursive: true });
  attempt(() => sweep(parent, folder));
  return folder;
}

/** What `--clearCache` removes. */
export function clearModuleCache(projects) {
  for (const project of projects) {
    const installed = installFolder(project.config.root);
    if (installed) rmSync(cacheFolder(project, installed), { recursive: true, force: true });
  }
}

/** Has the project plugins besides those of its config file? */
export const hasOwnPlugins = ({ vite }) =>
  [vite.config.inlineConfig?.plugins ?? []]
    .flat(Infinity)
    .some((plugin) => plugin && !plugin.name?.startsWith("vitest:") && plugin.name !== "vitest" && plugin !== cacheKeyListener);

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
    const names = ["defineCacheKeyGenerator", "experimental_defineCacheKeyGenerator"].filter((name) => context[name]);
    return configure({ ...context, ...Object.fromEntries(names.map((name) => [name, heard(context[name])])) });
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
const isPartOfKey = ({ api }) => (api?.vitest?.ignoreFsModuleCache ?? api?.vitest?.experimental?.ignoreFsModuleCache) !== true;

// What the transforms of an environment depend on, besides the module
function settingsOf(environment, project) {
  const { root, base, mode, consumer, resolve, define, esbuild, oxc, plugins, configFileDependencies, experimental } = environment.config;
  const settings = {
    name: environment.name,
    ...{ root, base, mode, consumer, resolve, define, esbuild, oxc },
    plugins: plugins.filter(isPartOfKey).map((plugin) => plugin.name),
    configFiles: configFileDependencies.map((file) => digest(read(file) ?? "")),
    // two projects can give the same plugin other options
    project: hasOwnPlugins(project) ? project.name : undefined,
    css: project.config.css,
    globQueries: experimental?.importGlobRestoreExtension,
    nodeEnv: process.env.NODE_ENV,
  };
  const text = (_, value) => (typeof value === "function" || value instanceof RegExp ? String(value) : value);
  return digest(FORMAT, JSON.stringify(settings, text));
}

// Vite expands an import() or a URL with a computed part to files that can come and go.
const isComputed = (source) => /\b(?:import|new\s+URL)\s*\(\s*`[^`]*\$\{/.test(source);

// The names of the files that the source can ask for by a pattern, undefined when no one can tell
function namesFor(source, { id, file }, root) {
  if (isComputed(source)) return undefined;
  if (!hasGlob(source)) return "";
  const calls = id === file ? globCalls(source) : undefined;
  return calls && globNames(calls, file, root, FOLDER);
}

// Are the globs of the module, as Vite has just expanded them, those that its key stands for?
function areGlobsKnown(environment, { id, file }) {
  const source = read(file) ?? "";
  const known = globsAreOwn(environment, id, source, namesFor(source, { id, file }, environment.config.root));
  forgetGlobs(environment, id);
  return known;
}

// Where the folders of its relative imports are: one on the way there can be a link, which can change
function placesFor(source, file) {
  const folders = new Set([...source.matchAll(/["'`](\.\.?\/[^"'`\n]*)["'`]/g)].map(([, path]) => dirname(join(dirname(file), path))));
  return [...folders].map((folder) => attempt(() => realpathSync.native(folder))).join("\0");
}

const isInside = (folder, file) => file === folder || file.startsWith(folder.replace(/\/?$/, "/"));

// Vite serves a file outside `server.fs.allow` only after it has analysed a module that imports it.
function needsAnalysis(environment, { url, file }) {
  const { strict, allow } = environment.config.server.fs;
  return strict && url.startsWith("/@fs/") && Boolean(file) && !allow.some((folder) => isInside(folder, file));
}

// The code names its imports as they resolved.
async function isCurrent(environment, { imports }) {
  const same = async ([url, id]) => {
    const node = await environment.moduleGraph.ensureEntryFromUrl(url).catch(() => null);
    // Vite takes a path outside the root as it is, also when the file has gone
    return node?.id === id && !(url.startsWith("/@fs/") && node.file && !existsSync(node.file));
  };
  return (await Promise.all(imports.map(same))).every(Boolean);
}

// A file of two lines: the module, and its source map, which few runs need
function parseEntry(text) {
  const end = text.indexOf("\n");
  const entry = { ...JSON.parse(text.slice(0, end)), mapText: text.slice(end + 1) };
  if (entry.length !== entry.mapText.length) throw new Error("a part is missing");
  return entry;
}

function writeEntry(path, entry, map) {
  const own = `${path}.${process.pid}`; // other hosts write the same module
  const mapText = map ? JSON.stringify(map) : "";
  writeFileSync(own, `${JSON.stringify({ ...entry, length: mapText.length })}\n${mapText}`);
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
    const names = sourceCode == null ? undefined : namesFor(sourceCode, { id, file }, environment.config.root);
    if (names === undefined) return undefined;
    const added = (generators.get(project) ?? []).map((generate) => generate({ environment, id, sourceCode }));
    if (added.includes(false)) return undefined;
    // the code of an importer names the version of Vite's optimized packages, and a map the URL
    // of the first request
    const optimized = environment.depsOptimizer?.metadata.browserHash;
    return digest(settingsFor(environment), id, url, sourceCode, names, placesFor(sourceCode, file), ...[optimized, ...added].map(String));
  };
}

const isKept = (project) => option(project, "fsModuleCache") === true && project.vite.config.plugins.every(isHeard);

// module -> where it goes once it is transformed, or undefined: that of the request that began it
const missing = new WeakMap();

/** `{ get, set }` for the modules of a project, or undefined when they must not be kept. */
export function moduleCache(project) {
  const installed = isKept(project) ? installFolder(project.config.root) : undefined;
  const folder = installed && attempt(() => folderFor(project, installed));
  if (!folder) return undefined;
  const keyOf = keysOf(project);
  const asked = new Map(); // module -> the URL of its first request
  listenToGlobs(Object.values(project.vite.environments ?? {}), (environment, id) => namesFor(read(id) ?? "", { id, file: id }, environment.config.root));
  const pathOf = (environment, node) => {
    const key = keyOf(environment, node, asked.get(node));
    return key && join(folder, key);
  };
  return {
    async get(environment, node, url) {
      if (!asked.has(node)) asked.set(node, url);
      const path = pathOf(environment, node);
      const entry = path && attempt(() => parseEntry(readFileSync(path, "utf8")));
      if (entry && (await isCurrent(environment, entry))) return entry;
      if (!missing.has(node)) missing.set(node, path);
    },
    set(environment, node, code, map) {
      const path = missing.get(node);
      missing.delete(node);
      const nodes = [...node.importedModules];
      const known = areGlobsKnown(environment, node);
      // (a file can have come, gone or changed since)
      if (!known || !path || path !== pathOf(environment, node)) return;
      if (nodes.some((imported) => needsAnalysis(environment, imported))) return;
      const imports = nodes.filter((imported) => imported.id != null).map(({ url, id }) => [url, id]);
      attempt(() => writeEntry(path, { code, imports }, map));
    },
  };
}
