// scripts/vite-module-fetch.mjs: which modules Node loads itself, and what a module becomes, with the
// repository's own Vitest as the control.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVitest } from 'vitest/node';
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
async function run({ url = '/src/typed.ts', key, configure, options } = {}) {
  const transforms = [];
  const plugin = {
    name: 'counts',
    transform: (code, id) => void transforms.push(path.basename(id)),
    ...(key || configure ? { configureVitest: configure ?? ((context) => context.defineCacheKeyGenerator(() => key())) } : {}),
  };
  const { project } = await projectWith({ fsModuleCache: true, ...options }, [cacheKeyListener, plugin]);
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
  write('src/all.js', "export const all = import.meta.glob('./*.ts')\n");
  await run({ url: '/src/all.js' });
  assert.deepEqual((await run({ url: '/src/all.js' })).transforms, ['all.js']);
  const { project } = await projectWith({ fsModuleCache: true }, [{ name: 'unheard', configureVitest() {} }]);
  const { reply } = await fetcher(project)('/src/typed.ts');
  assert.equal(reply.mapText, undefined);
});
