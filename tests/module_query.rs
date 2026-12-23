//! A module imported with a query is a module of its own. Expected values are Vitest's, and Node's
//! for a package that Vitest leaves to Node.
#![cfg(unix)]
mod common;
mod modes;

use common::{json_report, turbo_test, Project};

const COUNTER: &str = "globalThis.runs = (globalThis.runs ?? 0) + 1;
export const run = globalThis.runs;
export const url = import.meta.url;
export const file = import.meta.filename;
export function fail() { throw new Error('boom'); }
";
const APP: &str = r#"import { expect, it, vi } from 'vitest';
import * as plain from './counter.js';
import * as queried from './counter.js?a';
import { nested, plainRun } from './nested.js';
const run = async (path) => (await import(path)).run;
it('static imports', () => { expect([plain.run, queried.run, nested, plainRun]).toEqual([1, 2, 3, 1]); });
it('import() has one module for each query', async () => {
  expect(await run('./counter.js?a')).toBe(2);
  expect(await run('./counter.js?b')).toBe(4);
  expect(await run('./counter.js?b')).toBe(4);
  expect(await run('./counter')).toBe(1);
  expect(await run('./counter?b')).toBe(4);
  expect(await run('./counter.js?a=x/y')).toBe(5);
  expect(await run('./counter.js#b')).toBe(6);
  expect(await run(new URL('./counter.js?b', import.meta.url).href)).toBe(4);
});
it('what Vite removes from an id', async () => {
  expect(await run('./counter.js?t=1234567890123')).toBe(1);
  expect(await run('./counter.js?b&t=1234567890123')).toBe(4);
  expect(await run('./counter.js?')).toBe(1);
  expect(await run('./counter.js?t=123456789012')).toBe(7);
});
it('names the file', async () => {
  expect(queried.url).toBe(plain.url);
  expect(queried.file).toBe(plain.file);
  expect(() => queried.fail()).toThrow('boom');
  try { queried.fail(); } catch (error) { expect(error.stack).toContain('/counter.js'); }
});
it('importActual', async () => {
  expect((await vi.importActual('./counter.js?c')).run).toBe(8);
  expect((await vi.importActual('./counter.js?c')).run).toBe(8);
});
it('assets stay assets', async () => {
  expect((await import('./counter.js?raw')).default).toContain('globalThis.runs');
  expect((await import('./counter.js?url')).default).toBe('/counter.js');
});
it('resetModules', async () => {
  vi.resetModules();
  expect([await run('./counter.js'), await run('./counter.js?a'), await run('./counter.js?a')]).toEqual([9, 10, 10]);
});
it('a mock has one id', async () => {
  vi.resetModules();
  vi.doMock('./counter.js', () => ({ run: 'mock' }));
  expect([await run('./counter.js'), await run('./counter.js?a')]).toEqual(['mock', 11]);
  vi.doUnmock('./counter.js');
  vi.resetModules();
  vi.doMock('./counter.js?a', () => ({ run: 'mock a' }));
  expect([await run('./counter.js'), await run('./counter.js?a'), await run('./counter.js?b')]).toEqual([12, 'mock a', 13]);
  expect((await vi.importActual('./counter.js?a')).run).toBe(14);
});
"#;
const NESTED: &str = "export { run as nested } from './counter.js?nested';
export { run as plainRun } from './counter.js';
";

const PACKAGE: &str = r#"import { expect, it, vi } from 'vitest';
import { all, load, main } from 'kit';
import * as plain from 'kit/part.js';
const from = (path) => new URL(path, new URL('./node_modules/kit/', import.meta.url)).href;
it('the imports of a package', () => {
  const part = from('part.js');
  expect(all).toEqual([1, part + '?a', 2, part, 3, part + '?t=1234567890123']);
  expect(plain.url).toBe(part);
});
it('import() in a package', async () => {
  expect((await load('./part.js?a')).run).toBe(1);
  const own = await load('./part.js?b c');
  expect([own.run, own.url, own.file]).toEqual([4, from('part.js?b%20c'), plain.file]);
  expect((await load('./old.cjs?a')).default).toBe((await load('./old.cjs')).default);
});
it('import() of the app', async () => {
  expect((await import('./node_modules/kit/part.js?a')).run).toBe(1);
  expect((await import('kit/part.js?t=1234567890123')).run).toBe(2);
  vi.resetModules();
  expect((await import('kit/part.js?a')).run).toBe(1);
});
it('a file of the app that a package imports', async () => {
  const own = await load('../../app.js?t=1234567890123');
  expect([own.url.endsWith('/app.js?t=1234567890123'), own.runs]).toEqual([true, 1]);
  expect(await main('../../app.js?main')).toBe('app');
  await expect(load('../../bad.js?a')).rejects.toThrow('bad module');
  await expect(load('../../bad.js?a')).rejects.toThrow('bad module');
});
"#;
const KIT: [(&str, &str); 7] = [
    (
        "node_modules/kit/package.json",
        r#"{"name":"kit","type":"module","exports":{".":"./index.js","./part.js":"./part.js"}}"#,
    ),
    (
        "node_modules/kit/index.js",
        "import * as a from './part.js?a';
import * as b from './part.js';
import * as t from './part.js?t=1234567890123';
export const all = [a.run, a.url, b.run, b.url, t.run, t.url];
export const load = (path) => import(path);
// a bundler's helper, by the name that a lowered import() uses
var __toESM = (mod) => (mod && mod.__esModule ? mod : { default: mod });
export const main = async (path) => (await import(path)).default;
export const wrapped = __toESM(1);
",
    ),
    (
        "node_modules/kit/part.js",
        "globalThis.parts = (globalThis.parts ?? 0) + 1;
export const run = globalThis.parts;
export const url = import.meta.url;
export const file = import.meta.filename;
",
    ),
    ("node_modules/kit/old.cjs", "module.exports = {};"),
    (
        "app.js",
        "globalThis.apps = (globalThis.apps ?? 0) + 1;
export const runs = globalThis.apps;
export const url = import.meta.url;
export default 'app';
",
    ),
    ("bad.js", "throw new Error('bad module');"),
    ("package.json", r#"{"name":"module-query","type":"module"}"#),
];

fn without_esbuild(p: &Project, tests: u64) {
    let run = turbo_test(
        &p.dir,
        &["--jobs", "1", "--node-features", "24", "--reporter", "json"],
        &[],
    );
    assert_eq!(json_report(&run)["numPassedTests"], tests, "{}", run.all());
    assert_eq!(run.code, Some(0), "{}", run.all());
}

/// In every mode, and in a project without esbuild.
fn passes_everywhere(name: &str, files: &[(&str, &str)], tests: u64) {
    for mode in modes::MODES {
        modes::passes_in(&modes::project(name, files), mode, tests);
    }
    let p = Project::new(&format!("{name}-plain"));
    for (path, text) in files {
        p.file(path, text);
    }
    without_esbuild(&p, tests);
}

fn files<'a>(
    name: &'a str,
    source: &'a str,
    more: &[(&'a str, &'a str)],
) -> Vec<(&'a str, &'a str)> {
    let mut files = vec![(name, source)];
    files.extend(more);
    files
}

#[test]
fn an_app_module_with_a_query() {
    let files = files(
        "app.test.js",
        APP,
        &[
            ("counter.js", COUNTER),
            ("nested.js", NESTED),
            ("package.json", r#"{"name":"module-query","type":"module"}"#),
        ],
    );
    for mode in modes::MODES {
        modes::passes_in(&modes::project("module-query", &files), mode, 8);
    }
}

/// A project without esbuild loads its modules as ES modules.
#[test]
fn without_a_transformer() {
    let p = Project::new("module-query-plain");
    p.file("package.json", r#"{"name":"module-query","type":"module"}"#);
    p.file("counter.js", COUNTER);
    p.file(
        "a.test.js",
        "import { expect, it, vi } from 'vitest';
import * as plain from './counter.js';
import * as queried from './counter.js?a';
it('one for each', async () => {
  expect([plain.run, queried.run, (await import('./counter.js?a')).run]).toEqual([1, 2, 2]);
  expect((await import('./counter.js?b')).run).toBe(3);
  expect(queried.url).toBe(plain.url);
});
it('spyOn reaches the queried module alone', () => {
  const spy = vi.spyOn(queried, 'fail').mockReturnValue('spied');
  expect(queried.fail()).toBe('spied');
  expect(() => plain.fail()).toThrow('boom');
  spy.mockRestore();
});",
    );
    without_esbuild(&p, 2);
}

/// The first import of a file can be the one with the query: the file does not run without it.
#[test]
fn a_query_runs_the_file_once() {
    let source = "import { expect, it } from 'vitest';
it('once', async () => {
  expect((await import('./counter.js?a')).run).toBe(1);
  expect((await import('./counter.js')).run).toBe(2);
});";
    let manifest = ("package.json", r#"{"name":"module-query","type":"module"}"#);
    let files = files("once.test.js", source, &[("counter.js", COUNTER), manifest]);
    for mode in modes::MODES {
        modes::passes_in(&modes::project("module-query-once", &files), mode, 1);
    }
    let p = Project::new("module-query-once-plain");
    for (name, text) in files {
        p.file(name, text);
    }
    without_esbuild(&p, 1);
}

#[test]
fn a_package_that_node_loads() {
    let files = files("kit.test.js", PACKAGE, &KIT);
    for mode in modes::MODES {
        modes::passes_in(&modes::project("module-query-kit", &files), mode, 4);
    }
    let p = Project::new("module-query-kit-plain");
    for (name, text) in files {
        p.file(name, text);
    }
    without_esbuild(&p, 4);
}

/// Vitest runs the sources of a module in the order of its statements, also those of `export *`.
#[test]
fn export_star_keeps_its_place() {
    let step = |name: &'static str| format!("(globalThis.steps ??= []).push('{name}');\n");
    let (one, two) = (
        step("one") + "export const one = 1;",
        step("two") + "export const two = 2;",
    );
    let (three, main) = (step("three") + "export const three = 3;", step("main"));
    let app =
        format!("import './one.js';\nexport * from './two.js';\nimport './three.js';\n{main}");
    let kit = app
        .replace("two.js", "two.js?q")
        .replace("three.js", "three.js?q");
    let test = "import { expect, it } from 'vitest';
it('order', async () => {
  for (const path of ['./index.js', 'kit']) {
    globalThis.steps = [];
    expect((await import(path)).two).toBe(2);
    expect(globalThis.steps).toEqual(['one', 'two', 'three', 'main']);
  }
});";
    let files = [
        ("order.test.js", test),
        ("package.json", r#"{"name":"order","type":"module"}"#),
        ("index.js", &app),
        ("one.js", &one),
        ("two.js", &two),
        ("three.js", &three),
        (
            "node_modules/kit/package.json",
            r#"{"name":"kit","type":"module"}"#,
        ),
        ("node_modules/kit/index.js", &kit),
        ("node_modules/kit/one.js", &one),
        ("node_modules/kit/two.js", &two),
        ("node_modules/kit/three.js", &three),
    ];
    passes_everywhere("module-query-order", &files, 1);
}

/// `kit` reads a constant that its queried part imports back, `ring` a cycle of two files.
#[test]
fn a_query_in_a_cycle_of_a_package() {
    let test = "import { expect, it } from 'vitest';
import * as kit from 'kit';
import * as ring from 'ring';
it('static imports', () => { expect([kit.get(), ring.get()]).toEqual(['v', 'x']); });
it('import()', async () => {
  expect([(await import('late')).get(), (await import('late/part.js?q')).get()]).toEqual(['v', 'v']);
  expect((await import('late/part.js?q')).url).toMatch(/\\/late\\/part\\.js\\?q$/);
  expect((await import('late/part.js?other')).get()).toBe('v');
  expect(globalThis.lateRuns).toBe(1);
});";
    let index = "export const v = 'v'; export { get } from './part.js?q';";
    let part = "import { v } from './index.js'; export const get = () => v; export const url = import.meta.url;";
    let late = format!("globalThis.lateRuns = (globalThis.lateRuns ?? 0) + 1; {index}");
    let files = [
        ("cycle.test.js", test),
        ("package.json", r#"{"name":"cycle","type":"module"}"#),
        (
            "node_modules/kit/package.json",
            r#"{"name":"kit","type":"module"}"#,
        ),
        ("node_modules/kit/index.js", index),
        ("node_modules/kit/part.js", part),
        (
            "node_modules/late/package.json",
            r#"{"name":"late","type":"module"}"#,
        ),
        ("node_modules/late/index.js", &late),
        ("node_modules/late/part.js", part),
        (
            "node_modules/ring/package.json",
            r#"{"name":"ring","type":"module"}"#,
        ),
        ("node_modules/ring/index.js", "export * from './x.js';"),
        (
            "node_modules/ring/x.js",
            "import { y } from './y.js?q'; export const x = 'x'; export const get = () => y();",
        ),
        (
            "node_modules/ring/y.js",
            "import { x } from './x.js'; export const y = () => x;",
        ),
    ];
    passes_everywhere("module-query-cycle", &files, 2);
}

/// Vitest keeps a mock for each id as it is written, also where Node has one module for them.
#[test]
fn the_mock_of_a_query() {
    let test = "import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';
it('a CommonJS file of a package', async () => {
  vi.doMock('kit/part.js?x', () => ({ v: 'mock' }));
  expect([(await import('kit/part.js?x')).v, (await import('kit/part.js')).v]).toEqual(['mock', 'real']);
  expect((await vi.importActual('kit/part.js?x')).v).toBe('real');
});
it('a timestamp', async () => {
  vi.doMock('./m.js', () => ({ v: 'mock' }));
  vi.doMock('./m.js?t=1234567890123', () => ({ v: 'other' }));
  expect((await import('./m.js')).v).toBe('mock');
  // (the Vite runner gets the id from Vite, without the timestamp)
  // (not a literal: Vite fails to load such an id before the file itself, and an import is fetched early)
  const stamped = './m.js?t=1234567890123';
  if (!process.env.TURBO_VITE_MODULES) expect((await import(stamped)).v).toBe('other');
  vi.doUnmock('./m.js?t=1234567890123');
  expect((await import('./m.js')).v).toBe('mock');
});
it('createRequire', () => {
  const require = createRequire(import.meta.url);
  const once = require('./old.cjs');
  try { require('./old.cjs?x'); } catch { /* Node finds no such file */ }
  expect([once.run, globalThis.runs]).toEqual([1, 1]);
});";
    let files = [
        ("mock.test.js", test),
        ("package.json", r#"{"name":"mock","type":"module"}"#),
        ("m.js", "export const v = 'real';"),
        (
            "old.cjs",
            "globalThis.runs = (globalThis.runs ?? 0) + 1; exports.run = globalThis.runs;",
        ),
        ("node_modules/kit/package.json", r#"{"name":"kit"}"#),
        ("node_modules/kit/part.js", "exports.v = 'real';"),
    ];
    passes_everywhere("module-query-mock", &files, 3);
}

/// Coverage counts what each of the modules ran under the name of the file.
#[test]
fn coverage_names_the_file() {
    let source = "import { expect, it } from 'vitest';
import { pick } from './pick.js';
import { pick as again } from './pick.js?a';
it('both', () => { expect([pick(true), again(false)]).toEqual(['yes', 'no']); });";
    let pick = "export function pick(flag) {
  if (flag) {
    return 'yes';
  }
  return 'no';
}
";
    let manifest = ("package.json", r#"{"name":"module-query","type":"module"}"#);
    let files = files("cover.test.js", source, &[("pick.js", pick), manifest]);
    let p = modes::project("module-query-coverage", &files);
    let args = [
        "--jobs",
        "1",
        "--coverage",
        "--coverage-reporter",
        "json-summary",
        "--coverage-include",
        "pick.js",
    ];
    let run = turbo_test(&p.dir, &args, &[]);
    assert_eq!(run.code, Some(0), "{}", run.all());
    let summary = std::fs::read_to_string(p.path("coverage/coverage-summary.json")).unwrap();
    let summary: serde_json::Value = serde_json::from_str(&summary).unwrap();
    let files: Vec<&String> = summary.as_object().unwrap().keys().collect();
    assert_eq!(files.len(), 2, "{files:?}"); // with the total
    assert_eq!(summary["total"]["lines"]["pct"], 100.0, "{summary}");
}
