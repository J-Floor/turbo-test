// Resolve a Vitest project's executable configuration through the project's own Vite/Vitest
// host and print it as JSON for the native runner. Nothing here runs tests: it loads the
// config file (plugins' config hooks included), resolves every project, globs its test files
// and serialises the fields the runner executes. Unknown inputs fail; nothing is guessed.
//
// Usage: node vite-config-host.mjs <root> [--config <file>] [vitest CLI filters...]
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const [root, ...rest] = process.argv.slice(2);
if (!root) throw new Error("vite-config-host: missing <root>");
const cwd = resolve(root);
const require = createRequire(resolve(cwd, "package.json"));
const vitestNode = await import(pathToFileURL(require.resolve("vitest/node")).href);

const configIndex = rest.indexOf("--config");
const configFile = configIndex >= 0 ? rest[configIndex + 1] : undefined;
const filters = rest.filter((_, i) => configIndex < 0 || (i !== configIndex && i !== configIndex + 1));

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
  process.stdout.write(JSON.stringify({ schema: "jos-vitest-config/1", vitest: vitestNode.version ?? null, vite: vitestNode.viteVersion, root: cwd, processEnv, projects }, null, 1));
} finally {
  await vitest.close();
}
