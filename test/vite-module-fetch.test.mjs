// scripts/vite-module-fetch.mjs: which modules Node loads itself, and what a module becomes, with the
// repository's own Vitest as the control.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVitest } from 'vitest/node';
import { globCalls, globNames } from '../scripts/vite-glob-folders.mjs';
import { cacheKeyListener, clearModuleCache, moduleCache } from '../scripts/vite-module-cache.mjs';
import { externalRules, missingApi, moduleFetcher, transformMap } from '../scripts/vite-module-fetch.mjs';

const FILES = {
  'package.json': '{ "type": "module" }',
  'setup.js': '',
  'src/typed.ts': 'const size: number = 2\nexport { size }\n',
  'src/plain.js': 'export const plain = 1\n',
  'src/tool.js': '#!/usr/bin/env node\nexport const tool = 1\n',
  'src/stamped.js': 'export * from "./once.js?t=1234567890123"\n',
  'src/once.js': 'export const once = 1\n',
  'src/broken.ts': 'export const = 1\n',
  'node_modules/oldpkg/package.json': '{ "main": "index.js" }',
  'node_modules/oldpkg/index.js': 'exports.old = 1\n',
  'node_modules/oldpkg/meta.js': 'module.exports = import.meta.url\n',
  'node_modules/oldpkg/late.js': 'exports.late = () => import("./index.js")\n',
  'node_modules/oldpkg/mixed.js': 'export const mixed = 1\n',
  'node_modules/oldpkg/esm/index.js': 'exports.named = 1\n',
  'node_modules/oldpkg/index.esm.js': 'exports.named = 1\n',
  'node_modules/oldpkg/nested/package.json': '\uFEFF{ "type": "module" }',
  'node_modules/oldpkg/nested/deep/index.js': 'export const deep = 1\n',
  'node_modules/oldpkg/unreadable/package.json': '{',
  'node_modules/oldpkg/unreadable/index.js': 'export const lost = 1\n',
  'node_modules/untyped/index.js': 'exports.untyped = 1\n',
  'node_modules/mapped/package.json': '{ "main": "index.js" }',
  'node_modules/mapped/index.js':
    'export const mapped = 1\n//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImEuanMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUEifQ==\n',
};
let root;
let cache;
const open = [];

before(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vite-module-fetch-')));
  for (const [name, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
});
after(async () => {
  await Promise.all(open.map((vitest) => vitest.close()));
  fs.rmSync(root, { recursive: true, force: true });
});

async function projectWith(options = {}, plugins = []) {
  const vitest = await createVitest(
    'test',
    { root, config: false, watch: false, run: true, reporters: [], ...options },
    { plugins, server: { watch: null } },
  );
  open.push(vitest);
  const project = vitest.projects[0];
  cache = project.vite.config.cacheDir;
  return { project, isExternal: externalRules(project.config, project.vite.config.cacheDir) };
}

const NODE_LOADS = {
  'node:fs': true,
  fs: true,
  'data:text/javascript,1': true,
  'https://example.com/a.js': true,
  '//example.com/a.js': true,
  'virtual:made-up': false,
  '\0virtual:made-up': false,
  '<root>/src/typed.ts': false,
  '<root>/src/plain.js': false,
  '<root>/src/own.mjs': false,
  '<root>/src/own.cjs.js': false,
  '<root>/logo.svg': false,
  '<cache>/deps/chunk.ts': true,
  '<modules>/oldpkg/index.js': true,
  '<modules>/oldpkg/index.js?v=1': true,
  '<modules>/oldpkg/index.js?raw': false,
  '<modules>/oldpkg/late.js': true,
  '<modules>/oldpkg/meta.js': false,
  '<modules>/oldpkg/mixed.js': false,
  '<modules>/oldpkg/esm/index.js': false,
  '<modules>/oldpkg/index.esm.js': false,
  '<modules>/oldpkg/missing.js': false,
  '<modules>/oldpkg/nested/deep/index.js': true,
  '<modules>/oldpkg/unreadable/index.js': false,
  '<modules>/oldpkg/a.mjs': true,
  '<modules>/oldpkg/a.cjs': true,
  '<modules>/oldpkg/a.cjs.js': true,
  '<modules>/oldpkg/a.node': true,
  '<modules>/oldpkg/a.wasm': true,
  '<modules>/oldpkg/a.json': false,
  '<modules>/oldpkg/a.css': false,
  '<modules>/oldpkg/a.woff2': false,
  '<modules>/oldpkg/a.ts': false,
  '<modules>/oldpkg/a.jsx': false,
  '<modules>/untyped/index.js': true,
  '<modules>/vite/dist/client/env.mjs': false,
};
const full = (id) => id.replace('<root>', root).replace('<modules>', `${root}/node_modules`).replace('<cache>', cache);

async function check(options, expected) {
  const { project, isExternal } = await projectWith(options);
  for (const [id, external] of Object.entries(expected)) {
    assert.equal(isExternal(full(id)), external, id);
    // Vitest's own answer; it has no public name
    assert.equal(Boolean(await project._resolver.shouldExternalize(full(id))), external, `Vitest: ${id}`);
  }
  await project.vitest.close();
}

test('without options, Node loads the packages that it can load', () => check({}, NODE_LOADS));

test('server.deps.inline comes before external, and external before what Node can load', () =>
  check(
    { server: { deps: { inline: ['oldpkg', /both\.js$/], external: [/both\.js$/, 'typedpkg', /outside/] } } },
    {
      'node:fs': true,
      '<modules>/oldpkg/index.js': false,
      '<modules>/oldpkg-more/a.mjs': false,
      '<modules>/typedpkg/both.js': false,
      '<modules>/typedpkg/a.ts': true,
      '<root>/typedpkg/a.ts': false,
      '<root>/outside.ts': true,
    },
  ));

test('server.deps.inline: true leaves Node only what is no file', () =>
  check({ server: { deps: { inline: true } } }, { fs: true, '<modules>/oldpkg/a.mjs': false }));

test('deps.moduleDirectories names more folders of packages', () =>
  check(
    { deps: { moduleDirectories: ['vendored'] }, server: { deps: { external: ['lib'] } } },
    { '<root>/vendored/lib/a.ts': true, '<root>/vendored/other/a.cjs': true, '<modules>/oldpkg/index.js': true },
  ));

test('a setup file is never left to Node', () =>
  check(
    { setupFiles: ['./setup.js'], server: { deps: { external: [/setup|plain/] } } },
    { '<root>/setup.js': false, '<root>/src/plain.js': true },
  ));

const fetcher = (project) => {
  const fetch = moduleFetcher(project, vitestFolder);
  const environment = project.vite.environments.ssr;
  return async (url, importer) => ({ reply: await fetch(environment, full(url), importer && full(importer)), environment });
};
let shared;
const vitestFolder = path.dirname(fileURLToPath(import.meta.resolve('vitest/node')));
const fetched = async (url, importer) => {
  shared ??= fetcher((await projectWith({ fsModuleCache: false })).project);
  return shared(url, importer);
};

test('an import that is no file stays as it is', async () => {
  const outside = async (url) => (await fetched(url, '<root>/src/plain.js')).reply;
  assert.deepEqual(await outside('data:text/javascript,1'), { externalize: 'data:text/javascript,1', type: 'builtin' });
  assert.deepEqual(await outside('https://example.com/a.js'), { externalize: 'https://example.com/a.js', type: 'network' });
  assert.deepEqual(await outside('@vite/client'), { externalize: '/@vite/client', type: 'module' });
  assert.deepEqual(await outside('node:fs'), { externalize: 'node:fs', type: 'module' });
});

test('a module of Node that Vite replaces for a browser is loaded by Node', async () => {
  const { project } = await projectWith({ environment: 'jsdom' });
  const fetch = moduleFetcher(project, '/none');
  for (const name of ['node:os', 'os']) {
    const url = `/@id/__vite-browser-external:${name}`;
    assert.deepEqual(await fetch(project.vite.environments.client, url), { externalize: 'node:os', type: 'builtin' });
  }
});

test('an import that Vite has not resolved is resolved from its importer', async () => {
  const { reply } = await fetched('./typed', '<root>/src/plain.js');
  assert.deepEqual([reply.id, reply.file, reply.url], [`${root}/src/typed.ts`, `${root}/src/typed.ts`, '/src/typed.ts']);
  const { reply: external } = await fetched('oldpkg', '<root>/src/plain.js');
  assert.deepEqual(external, { externalize: `${root}/node_modules/oldpkg/index.js`, type: 'module' });
});

test('a module that is first imported with a timestamp is found without it', async () => {
  await fetched('/src/stamped.js');
  const { reply } = await fetched('/src/once.js');
  assert.deepEqual([reply.id, reply.url], [`${root}/src/once.js`, '/src/once.js']);
});

test('a module has the code and the map of the transform, and no other map', async () => {
  const { reply, environment } = await fetched('/src/typed.ts');
  assert.match(reply.code, /__vite_ssr_exportName__/);
  assert.doesNotMatch(reply.code, /sourceMappingURL|: number/);
  assert.deepEqual((await transformMap(environment, reply)).sourcesContent, [FILES['src/typed.ts']]);
  assert.doesNotMatch((await fetched('/node_modules/mapped/index.js')).reply.code, /sourceMappingURL/);
  assert.match((await fetched('/src/tool.js')).reply.code, /^ +\n/);
});

test('an error of the transform has its name, message and stack', async () => {
  await assert.rejects(fetched('/src/broken.ts'), (error) => {
    assert.deepEqual(Object.keys(error), ['name', 'message', 'stack']);
    return error.message.includes('broken.ts');
  });
  await assert.rejects(fetched('no-such-package', '<root>/src/plain.js'), { code: 'ERR_MODULE_NOT_FOUND' });
});

test('one sentence names what is there and what is needed', async () => {
  const found = () => ({ vite: '5.4.0', vitest: '2.1.9' });
  const start = 'TURBO_VITE_MODULES=1 needs Vite 6 and Vitest 3 or later: this project has Vite 5.4.0 and Vitest 2.1.9';
  assert.equal(missingApi(undefined, found), `${start} (missing: environments)`);
  assert.equal(missingApi([{ vite: {} }], found), `${start} (missing: environments)`);
  const { project } = await projectWith();
  assert.equal(missingApi([project], found), undefined);
  const { ssr } = project.vite.environments;
  const partial = { transformRequest: ssr.transformRequest, moduleGraph: ssr.moduleGraph, pluginContainer: {} };
  assert.equal(
    missingApi([{ vite: { environments: { ssr: partial } } }], found),
    `${start} (missing: fetchModule, pluginContainer.resolveId)`,
  );
});

// `transforms` lists the files that Vite transformed: another start of Vitest is another run.
async function run({ url = '/src/typed.ts', key, configure, options, during, more = [] } = {}) {
  const transforms = [];
  const plugin = {
    name: 'counts',
    transform(code, id) {
      transforms.push(path.basename(id));
      during?.();
    },
    ...(key || configure ? { configureVitest: configure ?? ((context) => context.defineCacheKeyGenerator(() => key())) } : {}),
  };
  const { project } = await projectWith({ fsModuleCache: true, ...options }, [cacheKeyListener, plugin, ...more]);
  const { reply, environment } = await fetcher(project)(url);
  const map = JSON.stringify(await transformMap(environment, reply));
  await project.vitest.close();
  return { transforms, reply: { ...reply, mapText: undefined }, map };
}
const write = (name, text) => fs.writeFileSync(path.join(root, name), text);

test('a later run takes a module from the disk, as it was', async () => {
  write('package-lock.json', '1');
  const first = await run();
  const second = await run();
  assert.deepEqual([first.transforms, second.transforms], [['typed.ts'], []]);
  assert.deepEqual([second.reply, second.map], [first.reply, first.map]);
  assert.match(second.map, /"version":3/);
});

test('a module is transformed again after a change of the file, an import or the packages', async () => {
  write('src/uses.js', "import './size'\n");
  write('src/size.ts', '');
  const again = async (url, change) => {
    await run({ url });
    assert.deepEqual((await run({ url })).transforms, [], url);
    change();
    return (await run({ url })).transforms;
  };
  assert.deepEqual(await again('/src/typed.ts', () => write('src/typed.ts', 'export const size = 3\n')), ['typed.ts']);
  assert.deepEqual(await again('/src/uses.js', () => fs.renameSync(path.join(root, 'src/size.ts'), path.join(root, 'src/size.js'))), ['uses.js']);
  const installed = () => write('node_modules/.package-lock.json', '2');
  assert.deepEqual(await again('/src/typed.ts', installed), ['typed.ts']);
  const patched = () => fs.mkdirSync(path.join(root, 'patches'));
  assert.deepEqual(await again('/src/typed.ts', patched), ['typed.ts']);
});

test('an import outside the root that has moved is found again', async () => {
  const beside = (name) => path.join(root, 'packages', name);
  for (const folder of ['app/node_modules', 'shared/size']) fs.mkdirSync(beside(folder), { recursive: true });
  fs.writeFileSync(beside('app/index.js'), "import '../shared/size'\n");
  fs.writeFileSync(beside('shared/size.ts'), '');
  const inApp = { url: '/index.js', options: { root: beside('app') } };
  await run(inApp);
  assert.deepEqual((await run(inApp)).transforms, []);
  write('node_modules/.package-lock.json', 'other plugins');
  assert.deepEqual((await run(inApp)).transforms, ['index.js'], 'the workspace is installed as one');
  fs.renameSync(beside('shared/size.ts'), beside('shared/size/index.ts'));
  assert.match((await run(inApp)).reply.code, /shared\/size\/index\.ts/);
});

test('an import through a link is found again when the link has changed', async () => {
  for (const name of ['v1', 'v2']) {
    fs.mkdirSync(path.join(root, 'versions', name), { recursive: true });
    write(`versions/${name}/a.js`, '');
  }
  write('versions/uses.js', "import './cur/a'\n");
  const link = path.join(root, 'versions/cur');
  fs.symlinkSync(path.join(root, 'versions/v1'), link);
  const uses = { url: '/versions/uses.js' };
  await run(uses);
  assert.deepEqual((await run(uses)).transforms, []);
  fs.unlinkSync(link);
  fs.symlinkSync(path.join(root, 'versions/v2'), link);
  assert.match((await run(uses)).reply.code, /versions\/v2\/a\.js/);
});

const cacheRoot = () => path.join(root, 'node_modules/.turbo-test-modules');
const entries = () =>
  fs.readdirSync(cacheRoot(), { recursive: true }).map((name) => path.join(cacheRoot(), name)).filter((file) => /[0-9a-f]{40}$/.test(file) && fs.statSync(file).isFile());

test('a damaged entry is transformed again', async () => {
  await run();
  const whole = entries().map((file) => [file, fs.readFileSync(file, 'utf8')]);
  const damages = [(text) => text.slice(0, -9), (text) => text.slice(0, 9), () => '', () => '{"code":"1"}\n'];
  for (const damage of damages) {
    for (const [file, text] of whole) fs.writeFileSync(file, damage(text));
    const { transforms, map } = await run();
    assert.deepEqual([transforms, JSON.parse(map).version], [['typed.ts'], 3]);
  }
});

test('the folder is tagged as a cache, loses old entries and goes with --clearCache', async () => {
  await run();
  const tag = path.join(cacheRoot(), 'CACHEDIR.TAG');
  assert.match(fs.readFileSync(tag, 'utf8'), /^Signature: 8a477f597d28d172789f06886806bc55\n/);
  const [old, young] = entries();
  const longAgo = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
  fs.utimesSync(old, longAgo, longAgo);
  await run();
  assert.equal(fs.existsSync(old), true, 'it looks once a day');
  fs.utimesSync(tag, longAgo, longAgo);
  await run({ url: '/src/plain.js' });
  assert.deepEqual([fs.existsSync(old), fs.existsSync(young)], [false, true]);
  clearModuleCache([{ config: { root } }]);
  assert.equal(fs.existsSync(cacheRoot()), false);
});

test('the clean-up leaves the folder of the run, also when it is old and empty', async () => {
  await run();
  const [entry] = entries();
  const folder = path.dirname(entry);
  for (const one of entries()) fs.rmSync(one);
  const longAgo = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
  for (const one of [folder, path.join(cacheRoot(), 'CACHEDIR.TAG')]) fs.utimesSync(one, longAgo, longAgo);
  await run();
  assert.equal(entries().length > 0, true);
  clearModuleCache([{ config: { root } }]);
});

test('the option is read where Vitest 4 has it', async () => {
  const { project } = await projectWith({ fsModuleCache: false });
  const { fsModuleCache, ...config } = project.config;
  const own = path.join(root, 'own-cache');
  const kept = { vite: project.vite, config: { ...config, experimental: { fsModuleCache: true, fsModuleCachePath: own } } };
  assert.ok(moduleCache(kept));
  assert.deepEqual(fs.readdirSync(own), ['.turbo-test-modules']);
  assert.equal(moduleCache({ vite: project.vite, config }), undefined);
});

test('Vitest itself is never inlined', async () => {
  const { project } = await projectWith({ server: { deps: { inline: true } } });
  const { reply } = await fetcher(project)('vitest', '<root>/src/plain.js');
  assert.deepEqual(reply, { externalize: path.join(vitestFolder, 'index.js'), type: 'module' });
});

test('what a plugin adds to the key of the Vitest cache counts here too', async () => {
  const blue = { key: () => 'blue' };
  await run(blue);
  assert.deepEqual((await run(blue)).transforms, []);
  assert.deepEqual((await run({ key: () => 'yellow' })).transforms, ['typed.ts']);
  const never = { key: () => false };
  await run(never);
  assert.deepEqual((await run(never)).transforms, ['typed.ts']);
});

test('a module is not kept when the config, its source or an unheard plugin is against it', async () => {
  const off = { options: { fsModuleCache: false } };
  await run(off);
  assert.deepEqual((await run(off)).transforms, ['typed.ts']);
  write('src/any.js', 'export const any = (name) => import(`./${name}.ts`)\n');
  await run({ url: '/src/any.js' });
  assert.deepEqual((await run({ url: '/src/any.js' })).transforms, ['any.js']);
  const { project } = await projectWith({ fsModuleCache: true }, [{ name: 'unheard', configureVitest() {} }]);
  const { reply } = await fetcher(project)('/src/typed.ts');
  assert.equal(reply.mapText, undefined);
});

// A folder of its own for each test, with `asks.ts`, which holds the globs
function globFolder(name, source, files) {
  const add = (file, text = 'export default 1\n') => {
    fs.mkdirSync(path.dirname(path.join(root, name, file)), { recursive: true });
    write(`${name}/${file}`, text);
  };
  for (const file of files) add(file);
  add('asks.ts', source);
  const at = (file) => path.join(root, name, file);
  return { add, at, url: `/${name}/asks.ts`, asks: (text) => add('asks.ts', text) };
}
// Did the module come from the cache? What comes is always what Vite makes of it now.
async function fromCache({ url, more }) {
  const { transforms, reply } = await run({ url, more });
  const control = await run({ url, more, options: { fsModuleCache: false } });
  assert.equal(reply.code, control.reply.code);
  return !transforms.length;
}
async function kept(folder) {
  await run(folder);
  assert.equal(await fromCache(folder), true, 'a second run has it from the cache');
}

for (const options of ['', ', { eager: true }']) {
  test(`a module with import.meta.glob${options} is kept until the names of the files change`, async () => {
    const source = `export const all = import.meta.glob('./**/*.ts'${options})\n`;
    const folder = globFolder(`names${options.length}`, source, ['one.ts', 'deep/two.ts']);
    const { add, at } = folder;
    const changes = {
      'a file more': () => add('three.ts'),
      'a file less': () => fs.rmSync(at('one.ts')),
      'another name': () => fs.renameSync(at('three.ts'), at('four.ts')),
      'a file in a new folder': () => add('new/folder/five.ts'),
    };
    for (const [name, change] of Object.entries(changes)) {
      await kept(folder);
      change();
      assert.equal(await fromCache(folder), false, name);
    }
    await kept(folder);
    add('four.ts', 'export default 2\nexport const more = 1\n');
    assert.equal(await fromCache(folder), true, 'only what is in a file has changed');
    fs.mkdirSync(at('empty'));
    for (const name of ['node_modules/pkg/six.ts', '.hidden/seven.ts', '.eight.ts']) add(name);
    assert.equal(await fromCache(folder), true, 'Vite looks at none of these');
  });
}

test('every import.meta.glob of a module counts, with its options', async () => {
  const two = "export const a = import.meta.glob('./a/*.ts'), b = import.meta.glob<{ x: 1 }>(['../both/b/*.js', './d/*.js', '!**/no.js'], { import: 'default', query: { raw: true }, },)\n";
  const folder = globFolder('both', two, ['a/1.ts', 'b/1.js', 'c/1.ts', 'c/b/1.js']);
  for (const file of ['a/2.ts', 'b/2.js', 'b/no.js', 'd/1.js']) {
    await kept(folder);
    folder.add(file);
    await fromCache(folder);
  }
  await kept(folder);
  for (const file of ['c/2.ts', 'a/deep/1.ts']) folder.add(file);
  assert.equal(await fromCache(folder), true, 'no pattern gets there');
  const based = (options) => folder.asks(`export const all = import.meta.glob('./b/*.js', ${options})\n`);
  for (const options of ["{ base: './c' }", "{ base: '/both/c' }", "{ base: './c', eager: true }"]) {
    based(options);
    assert.equal(await fromCache(folder), false, options);
    await kept(folder);
    folder.add(`c/b/${options.length}.js`);
    assert.equal(await fromCache(folder), false, options);
  }
});

test('an exhaustive import.meta.glob, and one that names a dot, count what others leave out', async () => {
  const sources = {
    exhaustive: "export const all = import.meta.glob('./**/*.ts', { 'exhaustive': true })\n",
    dots: "export const all = import.meta.glob(`./**/.*.ts`)\n",
    folders: "export const all = import.meta.glob('./*/.hidden/*.ts')\n",
    fixed: "export const all = import.meta.glob('./.hidden/*.ts')\n",
  };
  for (const [name, source] of Object.entries(sources)) {
    const folder = globFolder(name, source, ['node/1.ts', 'node/.hidden/1.ts', '.hidden/1.ts', '.hidden/deep/1.ts', 'node_modules/pkg/1.ts']);
    for (const file of ['.hidden/2.ts', '.hidden/.3.ts', 'node/.4.ts', 'node/.hidden/2.ts', '.hidden/deep/2.ts', 'node_modules/pkg/2.ts']) {
      await kept(folder);
      folder.add(file);
      await fromCache(folder);
    }
  }
});

test('a module with an import.meta.glob that is not certain is not kept', async () => {
  const folder = globFolder('unsure', '', ['one.ts', 'deep/two.ts']);
  const options = { url: folder.url, options: { alias: { '~': path.join(root, 'unsure') } } };
  const sources = [
    "import.meta.glob('~/*.ts')",
    "import.meta.glob(['./*.ts', '!~/one.ts'])",
    "import.meta.glob('./*/../*.ts')",
    "import.meta.glob('./\\x6fne.ts')",
    "import.meta.glob('./*.ts', { eager: !0 })",
    "import.meta.glob('./*.ts' /* all */)",
    "import.meta.glob('./DEEP/*.ts', { caseSensitive: false })",
    ...['{*,x}.ts', '{**/*,x}.ts', '!(*.test).ts', '(x|.x).ts', '?ne.ts', '[o]ne.ts', '"deep"/*.ts', 'one.ts/', 'a**/*.ts', '*.{t*,js}', '*{.ts,.js}', '*.t{s,sx}', '*.{.ts,js}', '{one,two}.ts', '+(o)ne.ts'].map(
      (form) => `import.meta.glob('./${form}')`,
    ),
  ];
  const transforms = async () => (await run(options)).transforms;
  for (const source of sources) {
    folder.asks(`export const all = ${source}\n`);
    await transforms();
    assert.deepEqual(await transforms(), ['asks.ts'], source);
  }
  folder.asks("export const all = import.meta.glob('./**/*.ts')\n");
  await transforms();
  assert.deepEqual(await transforms(), [], 'the control');
  fs.symlinkSync(folder.at('deep'), folder.at('link'));
  await transforms();
  assert.deepEqual(await transforms(), ['asks.ts'], 'a link');
});

test('a module with import.meta.glob is not kept when a file goes while Vite transforms it', async () => {
  const folder = globFolder('racing', "export const all = import.meta.glob('./*.ts')\n", ['one.ts', 'two.ts']);
  const { reply } = await run({ url: folder.url, during: () => fs.rmSync(folder.at('two.ts')) });
  assert.doesNotMatch(reply.code, /two\.ts/);
  folder.add('two.ts');
  assert.equal(await fromCache(folder), false);
});

test('a module is not kept when another plugin has changed its globs, added one or taken one away', async () => {
  const changes = {
    changed: (code) => code.replace('__LANG__', 'en'),
    removed: (code) => code.replace(/import\.meta\.glob\([^)]*\)/, '{}'),
    added: (code) => `${code}\nexport const more = import.meta.glob('./en/*.ts')`,
    unclear: (code) => `${code}\nexport const more = import.meta.glob('./en/*.ts' /* all */)`,
  };
  const sources = ["export const all = import.meta.glob('./__LANG__/*.ts')\n", "export const all = import.meta.glob('./*.ts')\n", 'export const all = 1\n'];
  for (const [name, change] of Object.entries(changes)) {
    for (const [index, source] of sources.entries()) {
      const folder = globFolder(`plugin-${name}${index}`, source, ['one.ts', 'en/two.ts']);
      folder.more = [{ name: 'changes', transform: (code, id) => (id.endsWith('asks.ts') ? change(code) : undefined) }];
      await run(folder);
      const same = change(source) === source;
      assert.equal(await fromCache(folder), same, `${name}: ${source}`);
      folder.add('en/three.ts');
      await fromCache(folder);
    }
  }
});

test('a module is not kept when a file was away only while Vite looked for it', async () => {
  const folder = globFolder('away', "export const all = import.meta.glob('./*.ts')\n", ['one.ts', 'two.ts']);
  const at = (enforce, transform) => ({ name: enforce, enforce, transform: (code, id) => void (id.endsWith('asks.ts') && transform()) });
  const away = [at('pre', () => fs.rmSync(folder.at('two.ts'))), at('post', () => folder.add('two.ts'))];
  const { reply } = await run({ url: folder.url, more: away });
  assert.doesNotMatch(reply.code, /two\.ts/);
  folder.more = [at('pre', () => {}), at('post', () => {})];
  assert.equal(await fromCache(folder), false);
});

// `twin` has the name of Vite's plugin: what it gets counts too
const twin = (transform) => ({ name: 'vite:import-glob', transform });
test('every plugin with the name of the one for globs is heard, also without an environment', async () => {
  const source = "export const all = import.meta.glob('./*.ts')\n";
  const changed = (code) => code.replace('./*.ts', './en/*.ts');
  const heard = {
    alike: [true, [twin(() => undefined)]],
    // the first one gets a glob that is not in the source, the second one the source
    changed: [false, [{ name: 'changes', transform: changed }, twin((code) => code.replace('./en/*.ts', './*.ts'))]],
    alone: [false, [{ name: 'calls', transform: (code, id) => void (id.endsWith('asks.ts') && twins.transform(code, id)) }]],
  };
  const twins = twin(() => undefined);
  heard.alone[1].push(twins);
  for (const [name, [isKept, more]] of Object.entries(heard)) {
    const folder = globFolder(`twin-${name}`, source, ['one.ts', 'en/two.ts']);
    folder.more = more;
    await run(folder);
    assert.equal(await fromCache(folder), isKept, name);
  }
});

test('a folder on the way of a pattern can be a link to another one', async () => {
  const folder = globFolder('linked', "export const all = import.meta.glob('./cur/*.ts', { eager: true })\n", ['v1/a.ts', 'v2/a.ts']);
  fs.symlinkSync(folder.at('v1'), folder.at('cur'));
  await kept(folder);
  fs.unlinkSync(folder.at('cur'));
  fs.symlinkSync(folder.at('v2'), folder.at('cur'));
  assert.equal(await fromCache(folder), false);
});

// Two requests, with a change after Vite has made the code for the first and before both are done
async function askTwice(folder, change) {
  const held = Promise.withResolvers();
  const reached = Promise.withResolvers();
  const hold = async (code, id) => {
    if (!id.endsWith('asks.ts')) return;
    reached.resolve();
    await held.promise;
  };
  const slow = (transform) => ({ name: 'slow', enforce: 'post', transform });
  const counts = { name: 'counts', transform() {} };
  const { project } = await projectWith({ fsModuleCache: true }, [cacheKeyListener, counts, slow(hold)]);
  const first = fetcher(project)(folder.url);
  await reached.promise;
  change();
  const second = fetcher(project)(folder.url);
  await new Promise((resolve) => setTimeout(resolve, 100)); // it waits for the same transform
  held.resolve();
  await Promise.all([first, second]);
  await project.vitest.close();
  folder.more = [slow(() => undefined)];
  assert.equal(await fromCache(folder), false);
}
test('a second request does not put the code of the first where its own belongs', async () => {
  const folder = globFolder('twice', "export const all = import.meta.glob('./*.ts')\n", ['one.ts']);
  await askTwice(folder, () => folder.add('two.ts'));
  folder.asks("export const all = import.meta.glob('./*.ts')\n// another\n");
  await askTwice(folder, () => folder.asks("export const all = import.meta.glob('./one.ts')\n"));
});

test('the cache is not kept for a glob that reaches the cache', async () => {
  const folder = globFolder('exhaustive-all', "export const all = import.meta.glob('/node_modules/**/*.ts', { exhaustive: true })\n", ['one.ts']);
  const before = fs.existsSync(cacheRoot()) ? entries().length : 0;
  for (let runs = 0; runs < 3; runs++) assert.deepEqual((await run({ url: folder.url })).transforms, ['asks.ts']);
  assert.equal(entries().length, before);
});

// The same patterns in each run. GLOB_PATTERNS=100000 tries more of them.
function patternsFrom(seed) {
  let state = seed;
  const random = () => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    return ((state ^ (state >>> 13)) >>> 0) / 2 ** 32;
  };
  const pick = (all) => all[Math.floor(random() * all.length)];
  const starts = ['./', './', './', '/', '../', './a/', './a/../', '../src/', '/src/', '/x/x/', '../../'];
  const folders = ['*', '**', '**', 'a', 'b', 'x', 'src', '.h', '.*', 'a*', '*a', '*a*', 'A', 'c.d', '*.d', 'node_modules', 'a b', '.', '@s', 'a-*', '~'];
  const files = ['*.ts', '*', 'x.ts', '.*', '.*.ts', '**', '*.{ts,js}', 'x.{ts}', '*.*s', '*.test.{ts,d.ts}', 'a.b*', '*x*', '\u00e9.ts', 'a b.ts', '*..ts', '.x.ts', '*.{b.ts,ts}'];
  const pattern = () => pick(starts) + [...Array.from({ length: Math.floor(random() * 4) }, () => pick(folders)), pick(files)].join('/');
  const options = () => ({
    ...(random() < 0.25 && { exhaustive: true }),
    ...(random() < 0.2 && { base: pick(['./a', '../src', '/src', './', '/', './x/', '../']) }),
    ...(random() < 0.2 && { eager: true }),
  });
  const odd = ['!./{*,x}.ts', '!../**', '!**/x.ts', '!./!(x).ts', '!/a/**/*'];
  return () => {
    const patterns = Array.from({ length: random() < 0.2 ? 2 : 1 }, pattern);
    if (random() < 0.2) patterns.push(random() < 0.5 ? `!${pattern()}` : pick(odd));
    return { patterns, options: options(), importer: pick(['src/asks.js', 'asks.js', 'a/b/asks.js']) };
  };
}
test('no file that Vite finds is missing from the names', async (context) => {
  const tree = path.join(root, 'tree');
  const folders = ['', 'a', 'b', 'a/b', 'a/b/a', '.h', 'a/.h', '.h/a', 'A', 'x', 'x/x', 'x/x/x', 'node_modules/p', 'a/node_modules/p', 'src', 'src/a', 'src/.h', 'src/x/x', 'c.d', 'a b', '@s/a', 'a-b', '~'];
  const files = ['x.ts', 'y.ts', 'a.ts', '.x.ts', 'X.ts', 'a.b.ts', '.a', 'bb', '\u00e9.ts', 'a b.ts', 'z.test.ts', 'z.test.d.ts', 'z.js', 'q..ts'];
  for (const folder of folders) {
    fs.mkdirSync(path.join(tree, folder), { recursive: true });
    for (const file of files) fs.writeFileSync(path.join(tree, folder, file), '');
  }
  const { project } = await projectWith({ root: tree, fsModuleCache: false });
  const environment = project.vite.environments.ssr;
  const { transform } = environment.plugins.find(({ name }) => name === 'vite:import-glob');
  const expand = async (code, file) => String((await (transform.handler ?? transform).call({ environment, resolve: async () => null }, code, file)).code);
  const next = patternsFrom(Number(process.env.GLOB_SEED ?? 1));
  const count = Number(process.env.GLOB_PATTERNS ?? 1500);
  const total = { known: 0, found: 0 };
  for (let index = 0; index < count; index++) {
    const { patterns, options, importer } = next();
    const code = `export const all = import.meta.glob(${JSON.stringify(patterns)}, ${JSON.stringify(options)})`;
    const file = path.join(tree, importer);
    const names = globNames(globCalls(code), file, tree, '.own-cache')?.split('\0');
    if (!names) continue;
    total.known++;
    // the paths of the imports are from the folder of the module, whatever the base is
    const paths = [...(await expand(code, file)).matchAll(/(?:import\(| from )("(?:[^"\\]|\\.)*")/g)].map(([, text]) => path.join(path.dirname(file), JSON.parse(text)));
    if (paths.length) total.found++;
    const listed = new Set(names);
    assert.deepEqual(paths.filter((name) => !listed.has(name)), [], `${code} in ${importer}`);
  }
  context.diagnostic(`${count} globs, ${total.known} with names, ${total.found} find a file`);
  assert.ok(total.known > count * 0.7 && total.found > count * 0.3, JSON.stringify(total));
});
