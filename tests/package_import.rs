//! `import()` in a CommonJS package asks for its module as an import, not as a `require`.
#![cfg(unix)]
mod common;
mod modes;

const DUAL: &str = r#"{"exports":{"import":"./i.mjs","require":"./r.js"}}"#;

/// What esbuild makes of `import()`s of CommonJS modules in a CommonJS build with static imports.
const BUILT: &str = "var __create = Object.create; var __defProp = Object.defineProperty;
var __copyProps = (to, from) => { for (const key of Object.getOwnPropertyNames(from)) if (!(key in to)) __defProp(to, key, { get: () => from[key], enumerable: true }); return to; };
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(Object.getPrototypeOf(mod)) : {}, __copyProps(isNodeMode || !mod || !mod.__esModule ? __defProp(target, 'default', { value: mod, enumerable: true }) : target, mod));
var import_path = __toESM(require('path'));
exports.sep = import_path.default.sep;
exports.call = async () => { const { default: f } = await import('called'); return f(); };
exports.events = async () => (await import('events')).default;
exports.own = async () => (await import('./own.js')).default();";

fn packages() -> Vec<(String, &'static str)> {
    let mut files = vec![
        (
            "node_modules/both/package.json".to_string(),
            r##"{"name":"both","imports":{"#own":{"import":"./own.mjs","require":"./own.js"}}}"##,
        ),
        (
            "node_modules/both/index.js".to_string(),
            "exports.load = () => import('two'); exports.get = () => require('two');
exports.loadAny = (name) => import(name); exports.getAny = (name) => require(name);
exports.deep = require('./deep/index.js');
exports.shadowed = (require, Promise) => import('two');",
        ),
        (
            "node_modules/both/deep/index.js".to_string(),
            "exports.load = () => import('#own'); exports.get = () => require('#own');
exports.near = () => import('./near.js');",
        ),
        (
            "node_modules/both/deep/near.js".to_string(),
            "module.exports = 'near';",
        ),
        (
            "node_modules/both/compiled.js".to_string(),
            "Object.defineProperty(exports, '__esModule', { value: true }); exports.default = 'inner';",
        ),
        (
            "node_modules/both/waits.mjs".to_string(),
            "export const value = await new Promise((resolve) => setTimeout(resolve, 5, 'waited'));",
        ),
        (
            "node_modules/both/ordered.js".to_string(),
            "globalThis.packageOrder.push('module');",
        ),
        (
            "node_modules/both/promise.js".to_string(),
            "module.exports = Promise.resolve('kept');",
        ),
        (
            "node_modules/cycle/index.js".to_string(),
            "globalThis.cycleRuns = (globalThis.cycleRuns ?? 0) + 1;
exports.names = []; exports.register = (name) => exports.names.push(name);
exports.self = import('./index.js'); exports.plug = import('./plug.js');
globalThis.cycleReady = 5;",
        ),
        (
            "node_modules/cycle/plug.js".to_string(),
            "const index = require('./index.js'); index.register('plug');
exports.index = index; exports.ready = globalThis.cycleReady;",
        ),
        (
            "node_modules/chunks/package.json".to_string(),
            r#"{"name":"chunks","type":"module","exports":"./index.js"}"#,
        ),
        (
            "node_modules/chunks/index.js".to_string(),
            "export const o = {}; export const a = import('./a.js');",
        ),
        (
            "node_modules/chunks/a.js".to_string(),
            "import { o } from './index.js'; export { o };",
        ),
        ("node_modules/built/index.js".to_string(), BUILT),
        (
            "node_modules/built/own.js".to_string(),
            "module.exports = () => 'own';",
        ),
        (
            "node_modules/called/index.js".to_string(),
            "module.exports = () => 'called';",
        ),
        (
            "node_modules/es/package.json".to_string(),
            r#"{"name":"es","type":"module","exports":"./index.js"}"#,
        ),
        (
            "node_modules/es/index.js".to_string(),
            "import { dep } from './dep.js'; export { dep }; export const state = {};
export const again = () => import('es'); export const near = () => import('./dep.js');
export const compiled = () => import('./compiled.cjs');",
        ),
        (
            "node_modules/es/dep.js".to_string(),
            "export const dep = {};",
        ),
        (
            "node_modules/es/compiled.cjs".to_string(),
            "Object.defineProperty(exports, '__esModule', { value: true }); exports.default = 'inner';",
        ),
        ("node_modules/both/plain.js".to_string(), "exports.a = 1;"),
        (
            "node_modules/both/own.mjs".to_string(),
            "export const kind = 'own import';",
        ),
        (
            "node_modules/both/own.js".to_string(),
            "exports.kind = 'own require';",
        ),
    ];
    for name in ["two", "three"] {
        let package = |file: &str| format!("node_modules/{name}/{file}");
        files.push((package("package.json"), DUAL));
        files.push((package("i.mjs"), "export const kind = 'import';"));
        files.push((package("r.js"), "exports.kind = 'require';"));
    }
    files
}

fn passes(name: &str, test: (&str, &str), run: impl Fn(&str, &[(&str, &str)])) {
    let packages = packages();
    let mut files = vec![test];
    files.extend(packages.iter().map(|(path, text)| (&**path, *text)));
    run(name, &files);
}

#[test]
fn import_in_a_commonjs_package_follows_node() {
    let test = include_str!("data/package-import/import.test.cjs");
    passes(
        "package-import",
        ("import.test.cjs", test),
        |name, files| modes::matches_node(name, files, 14),
    );
}

/// Expected values are Vitest's.
#[test]
fn import_in_a_package_sees_no_mock() {
    let test = include_str!("data/package-import/mocked.test.mjs");
    passes(
        "package-import-mocked",
        ("mocked.test.mjs", test),
        |name, files| {
            for mode in modes::MODES {
                modes::passes_in(&modes::project(name, files), mode, 1);
            }
        },
    );
}
