// Resolve a Vitest project's executable configuration through the project's own Vite/Vitest
// host and print it as JSON for the native runner. Nothing here runs tests: it loads the
// config file (plugins' config hooks included), resolves every project, globs its test files
// and serialises the fields the runner executes. Unknown inputs fail; nothing is guessed.
//
// Usage: node vite-config-host.mjs <root> [--config <file>] [vitest CLI filters...]
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";

const [root, ...rest] = process.argv.slice(2);
if (!root) throw new Error("vite-config-host: missing <root>");
const cwd = resolve(root);
const require = createRequire(resolve(cwd, "package.json"));
const vitestNode = await import(pathToFileURL(require.resolve("vitest/node")).href);

const serve = rest.includes("--serve");
// In serve mode every protocol line carries this prefix; anything else Vite or Vitest prints on
// stdout is passed through by the runner to stderr.
const PROTOCOL = "\u0001jos ";
const args = rest.filter((arg) => arg !== "--serve");
const configIndex = args.indexOf("--config");
const configFile = configIndex >= 0 ? args[configIndex + 1] : undefined;
const filters = args.filter((_, i) => configIndex < 0 || (i !== configIndex && i !== configIndex + 1));

const toPattern = (value) =>
  value instanceof RegExp ? { regex: value.source, flags: value.flags } : String(value);

const serialiseAlias = (alias) =>
  (Array.isArray(alias) ? alias : Object.entries(alias ?? {}).map(([find, replacement]) => ({ find, replacement })))
    .map(({ find, replacement }) => ({ find: toPattern(find), replacement }));

function serialiseProject(project, files) {
  const test = project.config;
  const vite = project.vite.config;
  return {
    name: project.name,
    root: test.root,
    include: test.include,
    exclude: test.exclude,
    environment: test.environment,
    environmentOptions: test.environmentOptions ?? {},
    isolate: test.isolate,
    globals: test.globals,
    setupFiles: test.setupFiles,
    globalSetup: test.globalSetup,
    testTimeout: test.testTimeout,
    hookTimeout: test.hookTimeout,
    teardownTimeout: test.teardownTimeout,
    env: test.env,
    unstubEnvs: test.unstubEnvs,
    unstubGlobals: test.unstubGlobals,
    restoreMocks: test.restoreMocks,
    clearMocks: test.clearMocks,
    mockReset: test.mockReset,
    fakeTimers: test.fakeTimers,
    sequence: { shuffle: test.sequence?.shuffle, concurrent: test.sequence?.concurrent, hooks: test.sequence?.hooks, setupFiles: test.sequence?.setupFiles },
    maxConcurrency: test.maxConcurrency,
    retry: test.retry,
    bail: test.bail,
    passWithNoTests: test.passWithNoTests,
    dangerouslyIgnoreUnhandledErrors: test.dangerouslyIgnoreUnhandledErrors,
    deps: {
      inline: (test.server?.deps?.inline === true ? true : (test.server?.deps?.inline ?? []).map(toPattern)),
      external: (test.server?.deps?.external ?? []).map(toPattern),
    },
    coverage: { include: test.coverage?.include, exclude: test.coverage?.exclude, enabled: test.coverage?.enabled, provider: test.coverage?.provider },
    resolve: {
      alias: serialiseAlias(vite.resolve?.alias),
      conditions: vite.resolve?.conditions,
      ssrConditions: vite.ssr?.resolve?.conditions,
      mainFields: vite.resolve?.mainFields,
      extensions: vite.resolve?.extensions,
    },
    define: vite.define ?? {},
    mode: vite.mode,
    envPrefix: vite.envPrefix,
    plugins: vite.plugins.map((plugin) => plugin.name),
    files: files.map((spec) => spec.moduleId ?? spec.filepath ?? spec[1] ?? spec),
  };
}

// A config may set process.env while it loads (apps/tv pins TZ); Vitest's workers inherit it.
const envBefore = { ...process.env };
// What `vitest run` sets before it loads the config (prepareVitest).
process.env.TEST = "true";
process.env.VITEST = "true";
process.env.NODE_ENV ??= "test";
const vitest = await vitestNode.createVitest("test", {
  root: cwd,
  config: configFile,
  watch: false,
  run: true,
  reporters: [],
  coverage: { enabled: false },
}, { server: { watch: null } });
try {
  const specs = await vitest.globTestSpecifications(filters.length ? filters : undefined);
  const byProject = new Map();
  for (const spec of specs) {
    const name = spec.project.name;
    if (!byProject.has(name)) byProject.set(name, []);
    byProject.get(name).push(spec);
  }
  const projects = vitest.projects.map((project) => serialiseProject(project, byProject.get(project.name) ?? []));
  const processEnv = {};
  for (const key of new Set([...Object.keys(envBefore), ...Object.keys(process.env)])) {
    if (envBefore[key] !== process.env[key]) processEnv[key] = process.env[key] ?? null;
  }
  const config = { schema: "jos-vitest-config/1", vitest: vitestNode.version ?? null, vite: vitestNode.viteVersion, root: cwd, processEnv, projects };
  if (!serve) {
    process.stdout.write(JSON.stringify(config, null, 1));
  } else {
    process.stdout.write(PROTOCOL + JSON.stringify(config) + "\n");
    await serveTransforms(vitest);
  }
} finally {
  await vitest.close();
}

// Transform service for the native module runner: one JSON request per stdin line, one JSON reply
// per stdout line, in order. `fetch` is exactly what a Vitest worker gets for a module
// (`project._transformService.fetch`, the processed result with the source map Vitest keeps);
// `resolve` is the mocker's id resolution (the environment's plugin container).
async function serveTransforms(vitest) {
  const { createInterface } = await import("node:readline");
  const byName = new Map(vitest.projects.map((project) => [project.name, project]));
  const environmentOf = (message) => {
    const project = byName.get(message.project);
    if (!project) throw new Error(`unknown project ${JSON.stringify(message.project)}`);
    const environment = project.vite.environments[message.env];
    if (!environment) throw new Error(`unknown environment ${JSON.stringify(message.env)}`);
    return { project, environment };
  };
  const handlers = {
    async fetch(message) {
      const { project, environment } = environmentOf(message);
      const result = await project._transformService.fetch(message.url, message.importer, environment, false);
      if ("externalize" in result) return { externalize: result.externalize, type: result.type };
      // the map coverage-v8 reads for this module (its `onTransform`: the transform result)
      const transformed = await project._transformService.transform(result.id, environment);
      const coverageMap = transformed?.map && "version" in transformed.map ? transformed.map : null;
      if ("tmp" in result) {
        // Vitest's cached result file: the code, then its cache record and source map comments
        // (cli-api `cacheComment`, moduleSourceMap `SOURCE_MAP_SEPARATOR`), read as its worker does.
        const text = readFileSync(result.tmp, "utf8");
        const cacheAt = text.indexOf("\n//# vitestCache=");
        const mapAt = text.indexOf("\n//# vitestSourceMap=");
        if (cacheAt < 0) throw new Error(`unreadable Vitest cache file ${result.tmp}`);
        const mapText = mapAt >= 0 ? text.slice(mapAt + "\n//# vitestSourceMap=".length).trim() : "";
        const map = mapText ? JSON.parse(mapText) : null;
        return { id: result.id, file: result.file, url: result.url, code: text.slice(0, cacheAt), map, coverageMap, invalidate: result.invalidate };
      }
      if (!("code" in result)) throw new Error(`no code for ${message.url}: ${JSON.stringify(result)}`);
      return { id: result.id, file: result.file, url: result.url, code: result.code, map: result.sourceMap ?? null, coverageMap, invalidate: result.invalidate };
    },
    // Every coverage.include file under the coverage roots, transformed as Vitest's
    // createUncoveredFileTransformer does (first project whose root holds it, `client` for
    // jsdom/happy-dom, else `ssr`, `transformRequest` of its file:// URL). The consumer drops the
    // files a test loaded and the ones its isIncluded rejects.
    async uncovered(message) {
      const vitestRequire = createRequire(require.resolve("vitest/package.json"));
      const { glob } = await import(pathToFileURL(vitestRequire.resolve("tinyglobby")).href);
      const coverage = vitest.config.coverage;
      if (!coverage.include) return { files: [] };
      const loaded = new Set(Array.isArray(message?.loaded) ? message.loaded : []);
      const roots = vitest.config.project?.length ? [...new Set(vitest.projects.map((p) => p.config.root))] : [vitest.config.root];
      const rootProject = vitest.getRootProject();
      const projects = [...new Set([...vitest.projects, rootProject])];
      const files = [];
      for (const root of roots) {
        const found = await glob(coverage.include, { cwd: root, ignore: coverage.exclude, absolute: true, dot: true, onlyFiles: true });
        for (const filename of found.sort()) {
          if (loaded.has(filename)) continue;
          let lastError;
          let done = false;
          for (const project of projects) {
            const projectRoot = project.config.root.endsWith("/") ? project.config.root : `${project.config.root}/`;
            if (!filename.startsWith(projectRoot) && !filename.startsWith(`/${projectRoot}`) && project !== rootProject) continue;
            const env = project.config.environment;
            const viteEnvironment = env === "jsdom" || env === "happy-dom" || project.isBrowserEnabled() ? "client" : "ssr";
            try {
              const result = await project.vite.environments[viteEnvironment].transformRequest(`file://${filename[0] === "/" ? "" : "/"}${filename}`);
              files.push({ file: filename, project: project.name, environment: viteEnvironment, code: result?.code ?? null, map: result?.map ?? null });
              done = true;
              break;
            } catch (error) {
              lastError = error;
            }
          }
          if (!done) files.push({ file: filename, error: String(lastError?.message ?? "no project") });
        }
      }
      return { files };
    },
    async resolve(message) {
      const { environment } = environmentOf(message);
      const resolved = await environment.pluginContainer.resolveId(message.id, message.importer);
      return { id: resolved?.id ?? null, external: resolved?.external ?? null };
    },
  };
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line) continue;
    let reply;
    try {
      const message = JSON.parse(line);
      const handler = handlers[message.op];
      if (!handler) throw new Error(`unknown op ${message.op}`);
      reply = await handler(message);
    } catch (error) {
      reply = { error: { name: error?.name, message: String(error?.message ?? error), stack: error?.stack, code: error?.code, frame: error?.frame } };
    }
    process.stdout.write(PROTOCOL + JSON.stringify(reply) + "\n");
  }
}
