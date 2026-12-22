//! Collection waits until the test file's graph has evaluated, top-level awaits included, as in
//! Vitest.
#![cfg(unix)]

mod common;
use common::{json_report, turbo_test, Project};

// without and with the project's esbuild: the ES module graph, and the CommonJS module runner
fn run(name: &str, files: &[(&str, &str)], env: &[(&str, &str)]) -> (Option<i32>, String) {
    run_in(Project::new(name), files, env)
}

fn run_bundled(name: &str, files: &[(&str, &str)]) -> (Option<i32>, String) {
    let p = Project::new(name);
    p.with_esbuild();
    run_in(p, files, &[("TURBO_TEST_TIMEOUT", "20")])
}

fn run_in(p: Project, files: &[(&str, &str)], env: &[(&str, &str)]) -> (Option<i32>, String) {
    p.file("package.json", r#"{"name":"tla","type":"module"}"#);
    p.file("vitest.config.mjs", "export default {};\n");
    for (rel, contents) in files {
        p.file(rel, contents);
    }
    let r = turbo_test(&p.dir, &["--reporter", "json"], env);
    let passed = json_report(&r)["numPassedTests"].clone();
    (r.code, format!("passed={passed} {}", r.all()))
}

/// Both loaders, in every environment (a file's docblock picks it).
fn passes(name: &str, files: &[(&str, &str)]) {
    for environment in ["node", "jsdom", "happy-dom"] {
        let files: Vec<(&str, String)> = files
            .iter()
            .map(|&(rel, contents)| match rel.ends_with(".test.ts") {
                true => (
                    rel,
                    format!("// @vitest-environment {environment}\n{contents}"),
                ),
                false => (rel, contents.to_string()),
            })
            .collect();
        let files: Vec<(&str, &str)> = files.iter().map(|(rel, c)| (*rel, c.as_str())).collect();
        for env in [&[][..], &[("TURBO_NO_MR", "1")][..]] {
            let (code, all) = run(name, &files, env);
            assert_eq!(code, Some(0), "{environment} {env:?} {all}");
            assert!(all.starts_with("passed=1 "), "{environment} {env:?} {all}");
        }
        let (code, all) = run_bundled(name, &files);
        assert_eq!(code, Some(0), "{environment} esbuild {all}");
        assert!(all.starts_with("passed=1 "), "{environment} esbuild {all}");
    }
}

// a describe block and hooks registered after the awaited import
const TEST: &str = "import { describe, it, expect, beforeAll, beforeEach } from 'vitest';\n\
    import { a } from './a';\n\
    let n = 0;\n\
    beforeAll(() => { n++ });\n\
    describe('d', () => {\n\
      beforeEach(() => { n++ });\n\
      it('t', () => { expect([a, n]).toEqual([1, 2]) });\n\
    });\n";

#[test]
fn a_static_import_waits_for_a_timer() {
    passes(
        "tla-timer",
        &[
            (
                "a.ts",
                "export const a = await new Promise((r) => setTimeout(() => r(1), 20));\n",
            ),
            ("t.test.ts", TEST),
        ],
    );
}

#[test]
fn nested_modules_wait_for_files_fetches_and_dynamic_imports() {
    let a = "import { readFile } from 'node:fs/promises';\n\
        await readFile(new URL('./package.json', import.meta.url));\n\
        const m = await import('./c');\n\
        export const a = m.c;\n";
    let c = "await new Promise((r) => setTimeout(r, 20));\n\
        await fetch('data:text/plain,x');\n\
        export const c = 1;\n";
    passes("tla-io", &[("a.ts", a), ("c.ts", c), ("t.test.ts", TEST)]);
}

#[test]
fn a_test_file_with_its_own_await_collects_what_follows() {
    let test = "import { describe, it, expect } from 'vitest';\n\
        const v = await new Promise((r) => setTimeout(() => r(1), 20));\n\
        describe('d', () => { it('t', () => expect(v).toBe(1)) });\n";
    passes("tla-test-file", &[("t.test.ts", test)]);
}

const SETUP_TEST: &str =
    "import { it, expect } from 'vitest';\nit('t', () => expect(globalThis.ready).toBe(1));\n";
const WAIT: &str = "await new Promise((r) => setTimeout(r, 20));\n";

#[test]
fn a_setup_file_waits_for_its_modules() {
    let dep = format!("{WAIT}globalThis.ready = 1;\n");
    passes(
        "tla-setup",
        &[
            ("dep.ts", &dep),
            ("setup.ts", "import './dep';\n"),
            (
                "vitest.config.mjs",
                "export default { test: { setupFiles: ['./setup.ts'] } };\n",
            ),
            ("t.test.ts", SETUP_TEST),
        ],
    );
}

// only under the module runner: without it an ES module global setup does not load at all
#[test]
fn a_global_setup_waits() {
    let global = format!("{WAIT}export default function () {{}}\n");
    let files = [
        ("global.ts", global.as_str()),
        (
            "vitest.config.mjs",
            "export default { test: { globalSetup: ['./global.ts'] } };\n",
        ),
        (
            "t.test.ts",
            "import { it } from 'vitest';\nit('t', () => {});\n",
        ),
    ];
    let (code, all) = run("tla-global", &files, &[]);
    assert_eq!(code, Some(0), "{all}");
}

// an interval keeps the loop alive: the backstop, a hundred test timeouts, ends the wait
#[test]
fn an_await_that_never_settles_names_the_file() {
    for (name, keep_alive, why) in [
        (
            "tla-stuck",
            "setInterval(() => {}, 10);\n",
            "did not settle within 2000ms",
        ),
        ("tla-dead", "", "can never settle"),
    ] {
        let a = format!("{keep_alive}export const a = await new Promise(() => {{}});\n");
        let files = [("a.ts", a.as_str()), ("t.test.ts", TEST)];
        for env in [&[][..], &[("TURBO_NO_MR", "1")][..]] {
            let env = [env, &[("TURBO_TEST_TIMEOUT", "20")][..]].concat();
            let (code, all) = run(name, &files, &env);
            assert_eq!(code, Some(1), "{env:?} {all}");
            assert!(all.contains("the top-level await of"), "{env:?} {all}");
            assert!(all.contains(why), "{env:?} {all}");
        }
        let (code, all) = run_bundled(name, &files);
        assert_eq!(code, Some(1), "esbuild {all}");
        assert!(all.contains("a.ts") && all.contains(why), "esbuild {all}");
    }
}

#[test]
fn a_setup_file_that_never_settles_names_it() {
    let files = [
        ("setup.ts", "await new Promise(() => {});\nexport {};\n"),
        (
            "vitest.config.mjs",
            "export default { test: { setupFiles: ['./setup.ts'] } };\n",
        ),
        (
            "t.test.ts",
            "import { it } from 'vitest';\nit('t', () => {});\n",
        ),
    ];
    for env in [&[][..], &[("TURBO_NO_MR", "1")][..]] {
        let (code, all) = run("tla-stuck-setup", &files, env);
        assert_eq!(code, Some(1), "{env:?} {all}");
    }
}

#[test]
fn a_wait_longer_than_the_test_timeout_is_no_failure() {
    let files = [
        (
            "a.ts",
            "export const a = await new Promise((r) => setTimeout(() => r(1), 800));\n",
        ),
        ("t.test.ts", TEST),
    ];
    // 0 is Vitest's "no limit", not a cap of nothing
    for timeout in ["300", "0"] {
        let (code, all) = run("tla-long", &files, &[("TURBO_TEST_TIMEOUT", timeout)]);
        assert_eq!(code, Some(0), "{timeout}: {all}");
    }
}

#[test]
fn a_rejected_await_fails_with_its_error() {
    let files = [
        ("a.ts", "await new Promise((_, reject) => setTimeout(() => reject(new Error('boom-tla')), 10));\nexport const a = 1;\n"),
        ("t.test.ts", TEST),
    ];
    for env in [&[][..], &[("TURBO_NO_MR", "1")][..]] {
        let (code, all) = run("tla-rejected", &files, env);
        assert_eq!(code, Some(1), "{env:?} {all}");
        assert!(all.contains("boom-tla"), "{env:?} {all}");
    }
    let (code, all) = run_bundled("tla-rejected", &files);
    assert_eq!(code, Some(1), "esbuild {all}");
    assert!(all.contains("boom-tla"), "esbuild {all}");
}
