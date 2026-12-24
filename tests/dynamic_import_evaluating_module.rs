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

#[test]
fn an_import_of_a_new_module_that_imports_a_running_one_waits_for_its_body() {
    // direct.js imports index.js, via.js reaches it through far.js; the require() runs microtasks
    // while the body is still running
    let index = format!(
        "import {{ createRequire }} from 'node:module';\n{LOG}\
         export const ps = [import('./direct.js'), import('./via.js')];\n\
         export const failed = import('./late.js').catch((e) => e.message);\n\
         createRequire(import.meta.url)('./other.js');\nexport const x = 1;\nlog.push('body done');\n"
    );
    let test = "import { test, expect } from 'vitest';\nimport { ps, failed } from 'pkg-esm';\n\
        test('new importers of a running module', async () => {\n\
          const [direct, via] = await Promise.all(ps);\n\
          expect([direct.y, via.y]).toEqual([2, 3]);\n\
          expect(globalThis.__events).toEqual(['body done']);\n\
          expect(await failed).toContain('nope');\n\
        });\n";
    passes(&project(
        "evaluating-new-importer",
        &[
            ("index.js", &index),
            (
                "direct.js",
                "import { x } from './index.js';\nexport const y = x + 1;\n",
            ),
            ("via.js", "export { y } from './far.js';\n"),
            (
                "far.js",
                "import { x } from './index.js';\nexport const y = x + 2;\n",
            ),
            (
                "late.js",
                "import { nope } from './index.js';\nexport default nope;\n",
            ),
            ("other.js", "export const other = 1;\n"),
        ],
        test,
    ));
}

#[test]
fn a_require_of_a_module_that_imports_a_running_one_throws_the_cycle_error() {
    let index = "import { createRequire } from 'node:module';\nexport let code, message;\n\
        try { createRequire(import.meta.url)('./b.js'); } catch (e) { code = e.code; message = e.message; }\n\
        export let other;\n\
        try { createRequire(import.meta.url)('./bad.js'); } catch (e) { other = e.message; }\n\
        export const x = 1;\n";
    let test =
        "import { test, expect } from 'vitest';\nimport { code, message, other } from 'pkg-esm';\n\
        test('require in a cycle', async () => {\n\
          expect(other).toContain(\"does not provide an export named 'nope'\");\n\
          await expect(import('pkg-esm/bad.js')).rejects.toThrow(/nope/);\n\
          expect(code).toBe('ERR_REQUIRE_CYCLE_MODULE');\n\
          expect(message).toMatch(/'\\.\\/index\\.js' imported from .*b\\.js is .*index\\.js/);\n\
        });\n";
    passes(&project(
        "evaluating-require-cycle",
        &[
            ("index.js", index),
            (
                "b.js",
                "import { x } from './index.js';\nexport const y = x;\n",
            ),
            (
                "bad.js",
                "import { nope } from './empty.js';\nexport default nope;\n",
            ),
            ("empty.js", "export {};\n"),
        ],
        test,
    ));
}

#[test]
fn a_dependency_that_loads_its_importer_while_it_links_cannot_abort_the_run() {
    // dep.cjs runs while index.js links: its require() fails as Node's does, its import() waits
    let index = "import code from './dep.cjs';\nexport const x = 1;\nexport { code };\n";
    let dep = "let code = 'loaded';\ntry { require('./index.js'); } catch (e) { code = e.code; }\n\
        globalThis.later = import('./index.js');\nmodule.exports = code;\n";
    let test = "import { test, expect } from 'vitest';\nimport { code } from 'pkg-esm';\n\
        test('load while linking', async () => {\n\
          expect(code).toBe('ERR_REQUIRE_CYCLE_MODULE');\n\
          expect((await globalThis.later).x).toBe(1);\n\
        });\n";
    passes(&project(
        "evaluating-load-while-linking",
        &[("index.js", index), ("dep.cjs", dep)],
        test,
    ));
}

// The application's own TypeScript modules, in the default mode. The expected values and order
// constraints are those of Node on the same graph.

const ORDER: &[(&str, &str)] = &[
    (
        "t/a.ts",
        r#"const log = (globalThis.__events ??= []);
log.push('a start');
export const value = 42;
export const chain = import('./b').then((m) => (log.push('then chain'), m.y));
export const star = import('./star').then((m) => (log.push('then star'), m.value));
const lazyView = (load) => load();
export const lazy = lazyView(() => import('./lazy')).then((m) => (log.push('then lazy'), m.y));
export const other = import('./other').then((m) => (log.push('then other'), m.y));
log.push('a end');
"#,
    ),
    (
        "t/b.ts",
        r#"globalThis.__events.push('b body'); export { y } from './c';
"#,
    ),
    (
        "t/c.ts",
        r#"export { y } from './d'; globalThis.__events.push('c body');
"#,
    ),
    (
        "t/d.ts",
        r#"import { value } from './a'; export const y = value + 1; globalThis.__events.push('d body');
"#,
    ),
    (
        "t/star.ts",
        r#"export * from './a'; globalThis.__events.push('star body');
"#,
    ),
    (
        "t/lazy.ts",
        r#"import { value } from './a'; globalThis.__events.push('lazy body');
export const y = import('./nested').then((m) => m.y);
"#,
    ),
    (
        "t/nested.ts",
        r#"import { value } from './lazy-dep'; export const y = value; globalThis.__events.push('nested body');
"#,
    ),
    (
        "t/lazy-dep.ts",
        r#"export { value } from './a';
"#,
    ),
    (
        "t/other.ts",
        r#"export const y = 'other'; globalThis.__events.push('other body');
"#,
    ),
    (
        "t/throws.ts",
        r#"export const late = import('./uses').then(() => 'resolved', (e) => 'rejected ' + e.message);
export const free = import('./free').then((m) => 'free ' + m.y, (e) => 'rejected ' + e.message);
globalThis.kept = { late, free };
throw new Error('boom');
"#,
    ),
    (
        "t/uses.ts",
        r#"import './throws'; export const z = 1;
"#,
    ),
    (
        "t/free.ts",
        r#"export const y = 1;
"#,
    ),
    (
        "t/tla.ts",
        r#"export const value = 1;
export const before = import('./before').then((m) => m.y);
await null;
globalThis.__events.push('tla resumed');
export const after = import('./after').then((m) => m.y);
"#,
    ),
    (
        "t/before.ts",
        r#"import { value } from './tla'; export const y = value + 1; globalThis.__events.push('before body');
"#,
    ),
    (
        "t/after.ts",
        r#"import { value } from './tla'; export const y = value + 2; globalThis.__events.push('after body');
"#,
    ),
];

const ORDER_TEST: &str = r#"import { it, expect } from 'vitest';
const g = globalThis as any;
it('order', async () => {
  const a = await import('./a');
  expect(await Promise.all([a.chain, a.star, a.lazy, a.other])).toEqual([43, 42, 42, 'other']);
  expect(g.__events.slice(0, 2)).toEqual(['a start', 'a end']);
});
it('throws', async () => {
  await expect(import('./throws')).rejects.toThrow('boom');
  expect(await g.kept.late).toBe('rejected boom');
  expect(await g.kept.free).toBe('free 1');
});
it('tla', async () => {
  g.__events.length = 0;
  const t = await import('./tla');
  expect([await t.before, await t.after]).toEqual([2, 3]);
  expect(g.__events).toEqual(['tla resumed', 'before body', 'after body']);
});
"#;

fn app(name: &str, files: &[(&str, &str)]) -> Project {
    let p = Project::new(name);
    p.file(
        "package.json",
        r#"{"name":"evaluating-app","type":"module"}"#,
    );
    p.file("vitest.config.mjs", "export default {};\n");
    for (rel, contents) in files {
        p.file(rel, contents);
    }
    p
}

fn run_app(p: &Project) -> (Option<i32>, serde_json::Value, String) {
    let r = turbo_test(&p.dir, &["--reporter", "json", "--jobs", "1"], &[]);
    (r.code, json_report(&r), r.all())
}

#[test]
fn imports_made_by_a_running_body_run_after_it_and_settle_as_in_node() {
    let mut files = ORDER.to_vec();
    files.push(("t/order.test.ts", ORDER_TEST));
    let (code, report, all) = run_app(&app("evaluating-order", &files));
    assert_eq!(code, Some(0), "{all}");
    assert_eq!(report["numPassedTests"], 3, "{all}");
}

#[test]
fn an_import_of_a_linked_module_waits_for_the_running_one() {
    // e.ts links a.ts and b.ts together: b.ts must still not read `x` before a.ts sets it
    let files = [
        (
            "a.ts",
            "export const p = import('./b');\nexport const x = 1;\n",
        ),
        (
            "b.ts",
            "import { x } from './a';\nexport const y = x + 1;\n",
        ),
        (
            "e.ts",
            "import './a';\nimport { y } from './b';\nexport { y };\n",
        ),
        (
            "linked.test.ts",
            "import { it, expect } from 'vitest';\n\
             it('linked', async () => {\n\
               const e = await import('./e');\n\
               const a = await import('./a');\n\
               expect([(await a.p).y, e.y]).toEqual([2, 2]);\n\
             });\n",
        ),
    ];
    let (code, report, all) = run_app(&app("evaluating-linked", &files));
    assert_eq!(code, Some(0), "{all}");
    assert_eq!(report["numPassedTests"], 1, "{all}");
}

#[test]
fn a_setup_file_that_reaches_the_cycle_does_not_abort() {
    let files = [
        (
            "a.ts",
            "export const p = import('./b');\nexport const x = 1;\n",
        ),
        (
            "b.ts",
            "import { x } from './a';\nexport const y = x + 1;\n",
        ),
        ("setup.ts", "import './a';\n"),
        (
            "vitest.config.mjs",
            "export default { test: { setupFiles: ['./setup.ts'] } };\n",
        ),
        (
            "setup.test.ts",
            "import { it, expect } from 'vitest';\nit('runs', () => expect(1).toBe(1));\n",
        ),
    ];
    let (code, report, all) = run_app(&app("evaluating-setup", &files));
    assert_eq!(code, Some(0), "{all}");
    assert_eq!(report["numPassedTests"], 1, "{all}");
}

#[test]
fn an_import_still_waiting_at_a_timeout_does_not_reach_the_next_file() {
    // a.ts awaits a module that waits for it: Node never settles this, so the test times out
    let stuck =
        "import { it } from 'vitest';\nit('stuck', async () => { await import('./a'); }, 500);\n";
    let files = [
        (
            "a.ts",
            "export const x = 1;\nexport const m = await import('./b');\n",
        ),
        (
            "b.ts",
            "import { x } from './a';\nexport const y = x + 1;\n",
        ),
        ("one.test.ts", stuck),
        ("two.test.ts", stuck),
        (
            "zz.test.ts",
            "import { it, expect } from 'vitest';\nit('runs', () => expect(1).toBe(1));\n",
        ),
    ];
    let (code, report, all) = run_app(&app("evaluating-stuck", &files));
    assert_eq!(code, Some(1), "{all}");
    assert_eq!(report["numFailedTests"], 2, "{all}");
    assert_eq!(report["numPassedTests"], 1, "{all}");
}

#[test]
fn a_waiting_import_settles_under_fake_timers() {
    // the require() runs microtasks inside the body, so the import is retried from a timer
    let index = "import { createRequire } from 'node:module';\nimport { vi } from 'vitest';\n\
        vi.useFakeTimers({ toFake: ['setImmediate'] });\n\
        export const p = import('./dep.js');\n\
        createRequire(import.meta.url)('./other.js');\n";
    let test = "import { test, expect } from 'vitest';\nimport { p } from 'pkg-esm';\n\
        test('fake timers', async () => { expect((await p).value).toBe(1); }, 2000);\n";
    passes(&project(
        "evaluating-fake-timers",
        &[
            ("index.js", index),
            ("dep.js", "export const value = 1;\n"),
            ("other.js", "export const other = 1;\n"),
        ],
        test,
    ));
}
