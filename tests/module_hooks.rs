//! `module.registerHooks`: Node's behaviour, seen where Vitest leaves the loading to Node.
#![cfg(unix)]
mod common;
mod modes;

use common::{json_report, turbo_test, Project};

const LAZY: &str =
    "export { state } from './state.js'; export const later = () => import('./state.js');";
const PACKAGES: &[(&str, &str)] = &[
    ("typed.js", "export {};"),
    ("notes.odd", "a b"),
    ("node_modules/kit/package.json", r#"{"name":"kit"}"#),
    (
        "node_modules/kit/index.js",
        "exports.req = (path) => require(path);
exports.resolve = (path) => require.resolve(path);
exports.load = (path, options) => import(path, options);
",
    ),
    ("node_modules/kit/data.json", r#"{"n":1}"#),
    (
        "node_modules/kit/parts.js",
        "exports.part = require('./c5.js').n; exports.os = require('os').EOL;",
    ),
    (
        "node_modules/kit/late.mjs",
        "import { req } from 'kit';
export { req };
export const url = import.meta.url;
",
    ),
    (
        "node_modules/kit-esm/package.json",
        r#"{"name":"kit-esm","type":"module"}"#,
    ),
    (
        "node_modules/kit-esm/index.js",
        "export const load = (path, options) => import(path, options);
export const resolve = (path) => import.meta.resolve(path);
",
    ),
    (
        "node_modules/kit-esm/entry.js",
        "import { dep } from './dep.js';
import { sep } from 'node:path';
export const entry = [dep, sep];
export const url = import.meta.url;
",
    ),
    ("node_modules/kit-esm/dep.js", "export * from './deep.js';"),
    ("node_modules/kit-esm/deep.js", "export const dep = 'deep';"),
    (
        "node_modules/dual/package.json",
        r#"{"name":"dual","exports":{"special":"./special.js","import":"./import.mjs","require":"./require.js"}}"#,
    ),
    ("node_modules/dual/special.js", "exports.kind = 'special';"),
    (
        "node_modules/dual/import.mjs",
        "export const kind = 'import';",
    ),
    ("node_modules/dual/require.js", "exports.kind = 'require';"),
    (
        "node_modules/named/package.json",
        r##"{"name":"named","imports":{"#kind":{"node":"./node.js","default":"./default.js"},"#only":{"require":"./node.js","import":"./default.js"}}}"##,
    ),
    (
        "node_modules/named/index.js",
        "exports.kind = () => require('#kind'); exports.load = () => import('#kind');
exports.only = () => import('#only'); exports.requireOnly = () => require('#only');",
    ),
    ("node_modules/named/node.js", "exports.name = 'node';"),
    ("node_modules/named/default.js", "exports.name = 'default';"),
    ("app.js", "export const app = 1;"),
    ("uses.js", "export { n } from 'kit-esm/n6.js';"),
    ("seen.js", "export { url } from 'kit/late.mjs?static';"),
    ("state.js", "export const state = { n: 0 };"),
    ("lazy.js", LAZY),
    (
        "node_modules/kit-esm/state.js",
        "export const state = { n: 0 };",
    ),
    ("node_modules/kit-esm/lazy.js", LAZY),
    ("other.js", "export { deep } from './deep.js';"),
    ("deep.js", "export const deep = 1;"),
    ("common.cjs", "module.exports = require('./common2.cjs');"),
    ("common2.cjs", "module.exports = 2;"),
];

fn fill(p: &Project, manifest: &str) {
    for (path, source) in PACKAGES {
        p.file(path, source);
    }
    p.file("package.json", manifest);
    for n in 1..=6 {
        p.file(
            &format!("node_modules/kit-esm/n{n}.js"),
            &format!("export const n = {n}; export const url = import.meta.url;"),
        );
        let common = format!("exports.n = {n}; exports.file = __filename;");
        p.file(&format!("node_modules/kit/c{n}.js"), &common);
        p.file(&format!("node_modules/kit/n{n}.js"), &common);
    }
}

fn project(name: &str, manifest: &str, test: (&str, &str)) -> Project {
    let p = modes::project(name, &[test]);
    fill(&p, manifest);
    p
}

/// The same without the installed packages, so without esbuild.
fn passes_without_esbuild(name: &str, manifest: &str, test: (&str, &str), tests: u64) {
    let p = Project::new(name);
    p.file(test.0, test.1);
    fill(&p, manifest);
    let args = [
        "--jobs",
        "1",
        "--globals",
        "--node-features",
        "24",
        "--reporter",
        "json",
    ];
    let run = turbo_test(&p.dir, &args, &[]);
    assert_eq!(json_report(&run)["numPassedTests"], tests, "{}", run.all());
    assert_eq!(run.code, Some(0), "{}", run.all());
}

#[test]
fn hooks_follow_node() {
    let test = (
        "hooks.test.cjs",
        include_str!("data/module-hooks/hooks.test.cjs"),
    );
    let manifest = r#"{"name":"hooked"}"#;
    common::node_passes(&project("module-hooks", manifest, test), test.0);
    for mode in modes::MODES {
        modes::passes_in(&project("module-hooks", manifest, test), mode, 19);
    }
    passes_without_esbuild("module-hooks-plain", manifest, test, 19);
}

/// Expected values are Vitest's.
#[test]
fn hooks_see_what_vitest_leaves_to_node() {
    let test = (
        "seen.test.js",
        include_str!("data/module-hooks/seen.test.js"),
    );
    let manifest = r#"{"name":"hooked","type":"module"}"#;
    for mode in modes::MODES {
        modes::passes_in(&project("module-hooks-seen", manifest, test), mode, 7);
    }
    passes_without_esbuild("module-hooks-seen-plain", manifest, test, 7);
}

/// What a hook changed ends with it, once the modules are reset. Expected values are Vitest's.
#[test]
fn a_reset_forgets_the_hooks() {
    let test = (
        "reset.test.js",
        include_str!("data/module-hooks/reset.test.js"),
    );
    let manifest = r#"{"name":"hooked","type":"module"}"#;
    for mode in modes::MODES {
        modes::passes_in(&project("module-hooks-reset", manifest, test), mode, 8);
    }
    passes_without_esbuild("module-hooks-reset-plain", manifest, test, 8);
}

/// With `isolate: false` the hooks of a setup file, which runs once, serve every test file.
#[test]
fn a_setup_file_registers_hooks_for_all_test_files() {
    let file = "import { expect, it } from 'vitest';
import { load } from 'kit-esm';
it('hooked', async () => { expect((await load('./n5.js?' + import.meta.url)).n).toBe('hooked'); });";
    let setup = "import { registerHooks } from 'node:module';
registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  return url.includes('/n5.js') ? { ...loaded, source: String(loaded.source).replace('n = 5', \"n = 'hooked'\") } : loaded;
} });";
    let config = "export default { test: { setupFiles: ['./setup.js'], isolate: false } };";
    let more = [
        ("setup.js", setup),
        ("vitest.config.mjs", config),
        ("two.test.js", file),
    ];
    for mode in modes::MODES {
        let manifest = r#"{"name":"hooked","type":"module"}"#;
        let p = project("module-hooks-setup", manifest, ("one.test.js", file));
        for (name, text) in more {
            p.file(name, text);
        }
        modes::passes_in(&p, mode, 2);
    }
}

/// Vite's `native` config loader tracks what the config imports with a resolve hook, and runs the
/// config again for each load.
#[test]
fn vite_loads_a_config_in_a_test() {
    let source = r#"import { expect, it } from 'vitest';
import { createServer, loadConfigFromFile } from 'vite';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('./site', import.meta.url));
const load = () => loadConfigFromFile({ command: 'serve', mode: 'test' }, root + '/vite.config.js', root, 'silent', undefined, 'native');
it('loadConfigFromFile', async () => {
  const first = await load();
  expect(first.config.base).toBe('/deep/');
  expect(first.dependencies.map((path) => path.slice(root.length)).sort()).toEqual(['/deep.js', '/settings.js']);
  expect([first.config.define.RUN, (await load()).config.define.RUN]).toEqual(['1', '2']);
});
it('createServer', async () => {
  const server = await createServer({ root, configLoader: 'native', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  expect([server.config.base, server.config.define.N]).toEqual(['/deep/', '7']);
  expect((await server.transformRequest('/main.js')).code).toContain('hello');
  await server.close();
});
"#;
    let files = [
        ("site.test.js", source),
        (
            "site/vite.config.js",
            "import { defineConfig } from 'vite';
import { base, box } from './settings.js';
box.n = 7;
const lazy = { name: 'lazy', config: async () => ({ define: { N: String((await import('./settings.js')).box.n) } }) };
globalThis.configs = (globalThis.configs ?? 0) + 1;
export default defineConfig({ base, plugins: [lazy], logLevel: 'silent', define: { RUN: String(globalThis.configs) } });
",
        ),
        ("site/settings.js", "export { base } from './deep.js'; export const box = { n: 0 };"),
        ("site/deep.js", "export const base = '/deep/';"),
        ("site/main.js", "export const hello = 1;"),
        ("package.json", r#"{"name":"site","type":"module"}"#),
    ];
    for mode in modes::MODES {
        modes::passes_in(&modes::project("module-hooks-vite", &files), mode, 2);
    }
}
