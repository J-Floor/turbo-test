//! `import()` of a module whose synchronous body is still running (itself, or an ancestor in an
//! import cycle) settles like Node's: after the module (or its cycle's top-level await) has
//! finished, and rejects when the body throws after the `import()` call. It must not abort V8.
#![cfg(unix)]

mod common;
use common::{json_report, turbo_test, Project};

fn project(name: &str, files: &[(&str, &str)], test: &str) -> Project {
    // TURBO_NO_MR: ES modules load through the native module graph, never as a CommonJS transform
    let p = Project::new(name);
    p.file("package.json", r#"{"name":"evaluating-import"}"#);
    p.file(
        "vitest.config.mjs",
        "export default { test: { include: ['t/**/*.test.mjs'] } };\n",
    );
    p.file(
        "node_modules/pkg-esm/package.json",
        r#"{"name":"pkg-esm","version":"1.0.0","type":"module","exports":{".":"./index.js","./*":"./*"}}"#,
    );
    for (rel, contents) in files {
        p.file(&format!("node_modules/pkg-esm/{rel}"), contents);
    }
    p.file("t/a.test.mjs", test);
    p
}

fn passes(p: &Project) {
    let r = turbo_test(&p.dir, &["--reporter", "json"], &[("TURBO_NO_MR", "1")]);
    assert_eq!(r.code, Some(0), "{}", r.all());
    assert_eq!(json_report(&r)["numPassedTests"], 1, "{}", r.all());
}

const LOG: &str = "const log = (globalThis.__events ??= []);\n";

#[test]
fn a_module_importing_itself_settles_once_its_body_has_returned() {
    let body = format!(
        "{LOG}export let x = 0;\nexport const p = import('./index.js');\n\
         p.then((ns) => log.push('then x=' + ns.x + ' y=' + ns.y));\nx = 1;\nexport const y = 2;\n"
    );
    let test = "import { test, expect } from 'vitest';\nimport { p } from 'pkg-esm';\n\
        test('self import', async () => { await p; expect(globalThis.__events).toEqual(['then x=1 y=2']); });\n";
    passes(&project(
        "evaluating-self-import",
        &[("index.js", &body)],
        test,
    ));
}

#[test]
fn a_dependency_importing_its_importer_settles_with_the_importer_namespace() {
    let index = "import './b.js';\nexport const a = 1;\n";
    let b = format!(
        "{LOG}globalThis.p2 = import('./index.js').then((ns) => log.push('then a=' + ns.a));\n"
    );
    let test = "import { test, expect } from 'vitest';\nimport 'pkg-esm';\n\
        test('ancestor import', async () => { await globalThis.p2; expect(globalThis.__events).toEqual(['then a=1']); });\n";
    passes(&project(
        "evaluating-ancestor-import",
        &[("index.js", index), ("b.js", &b)],
        test,
    ));
}

#[test]
fn imports_from_a_two_level_cycle_wait_for_the_root_body() {
    let index = format!("import './b.js';\n{LOG}export const a = 1;\nlog.push('body done');\n");
    let b = "import './c.js';\n";
    let c = format!(
        "{LOG}globalThis.ps = [\n\
         import('./index.js').then((ns) => log.push('index then ' + ns.a)),\n\
         import('./b.js').then(() => log.push('b then')),\n];\n"
    );
    let test = "import { test, expect } from 'vitest';\nimport 'pkg-esm';\n\
        test('two level cycle', async () => {\n\
          await Promise.all(globalThis.ps);\n\
          expect(globalThis.__events[0]).toBe('body done');\n\
          expect(globalThis.__events.slice(1).sort()).toEqual(['b then', 'index then 1']);\n\
        });\n";
    passes(&project(
        "evaluating-two-level-cycle",
        &[("index.js", &index), ("b.js", b), ("c.js", &c)],
        test,
    ));
}

#[test]
fn an_import_from_a_dependency_with_top_level_await_waits_for_the_importer() {
    let index = format!("import './b.js';\n{LOG}log.push('index body');\nexport const a = 1;\n");
    let b = format!(
        "{LOG}globalThis.p4 = import('./index.js').then((ns) => log.push('index then a=' + ns.a));\n\
         await null;\nlog.push('b tla done');\n"
    );
    let test = "import { test, expect } from 'vitest';\nimport 'pkg-esm';\n\
        test('tla cycle', async () => {\n\
          await globalThis.p4;\n\
          expect(globalThis.__events).toEqual(['b tla done', 'index body', 'index then a=1']);\n\
        });\n";
    passes(&project(
        "evaluating-tla-cycle",
        &[("index.js", &index), ("b.js", &b)],
        test,
    ));
}

#[test]
fn a_module_importing_itself_before_its_top_level_await_waits_for_it() {
    let body = format!(
        "{LOG}export const x = 1;\nexport const p = import('./index.js').then((ns) => \
         log.push('then ' + ns.x + ' done=' + globalThis.done));\n\
         await null;\nglobalThis.done = true;\n\
         log.push('tla done');\n"
    );
    let test = "import { test, expect } from 'vitest';\nimport { p } from 'pkg-esm';\n\
        test('self tla', async () => { await p; expect(globalThis.__events).toEqual(['tla done', 'then 1 done=true']); });\n";
    passes(&project(
        "evaluating-self-tla",
        &[("index.js", &body)],
        test,
    ));
}

#[test]
fn an_import_of_a_module_that_throws_after_importing_itself_rejects() {
    let thrower = format!(
        "{LOG}export const p = import('./thrower.js');\n\
         p.then(() => log.push('resolved'), (e) => log.push('rejected ' + e.message));\n\
         throw new Error('boom');\n"
    );
    let test = "import { test, expect } from 'vitest';\n\
        test('throwing self import', async () => {\n\
          const outcome = await import('pkg-esm/thrower.js').then(() => 'ok', (e) => e.message);\n\
          expect(outcome).toBe('boom');\n\
          await new Promise((resolve) => setTimeout(resolve, 20));\n\
          expect(globalThis.__events).toEqual(['rejected boom']);\n\
        });\n";
    passes(&project(
        "evaluating-throwing-import",
        &[("thrower.js", &thrower)],
        test,
    ));
}

#[test]
fn an_import_waits_when_a_synchronous_require_runs_microtasks_inside_the_body() {
    let body = format!(
        "import {{ createRequire }} from 'node:module';\n{LOG}export const x = 1;\n\
         export const p = import('./index.js').then(() => log.push('then ' + globalThis.__bodyDone));\n\
         createRequire(import.meta.url)('./other.js');\nglobalThis.__bodyDone = true;\n"
    );
    let test = "import { test, expect } from 'vitest';\nimport { p } from 'pkg-esm';\n\
        test('require inside the body', async () => { await p; expect(globalThis.__events).toEqual(['then true']); });\n";
    passes(&project(
        "evaluating-require-checkpoint",
        &[
            ("index.js", &body),
            ("other.js", "export const other = 1;\n"),
        ],
        test,
    ));
}

/// Under the Vite module runner (`TURBO_VITE_MODULES=1`) a package of node_modules still loads
/// through the native ES module graph, and its `import()` of itself from its own body takes the
/// same route: it settles after the body, as under the native loader, and does not abort V8.
#[test]
fn a_package_importing_itself_under_the_vite_module_runner_settles_after_its_body() {
    let body = format!(
        "{LOG}export let x = 0;\nexport const p = import('./index.js');\n\
         p.then((ns) => log.push('then x=' + ns.x + ' y=' + ns.y));\nx = 1;\nexport const y = 2;\n"
    );
    let test = "import { test, expect } from 'vitest';\nimport { p } from 'pkg-esm';\n\
        test('self import', async () => { await p; expect(globalThis.__events).toEqual(['then x=1 y=2']); });\n";
    let p = project("evaluating-vite-modules", &[("index.js", &body)], test);
    // the Vite host loads vitest from the project: link the repo's installed packages beside
    // the fixture package
    let installed = common::repo_root().join("node_modules");
    for entry in std::fs::read_dir(&installed).unwrap() {
        let entry = entry.unwrap();
        let link = p.path("node_modules").join(entry.file_name());
        if !link.exists() {
            std::os::unix::fs::symlink(entry.path(), link).unwrap();
        }
    }
    let r = turbo_test(
        &p.dir,
        &["--reporter", "json"],
        &[("TURBO_VITE_MODULES", "1")],
    );
    assert_eq!(r.code, Some(0), "{}", r.all());
    assert_eq!(json_report(&r)["numPassedTests"], 1, "{}", r.all());
}
