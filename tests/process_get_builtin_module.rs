//! process.getBuiltinModule, in the node and the DOM environments. It is in Node 22 (22.3 / 20.16),
//! so it is not gated by `--node-features`.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

const BUILTIN_CASES: &str = r#"
import fs from 'node:fs';
import nodePath from 'node:path';
import childProcess from 'node:child_process';
const codeOf = (f) => { try { f(); } catch (e) { return e.name + ' ' + e.code; } return 'returned'; };
test('process.getBuiltinModule returns the builtin with or without node:', () => {
  expect(process.getBuiltinModule('node:fs').readFileSync).toBe(fs.readFileSync);
  expect(process.getBuiltinModule('fs')).toBe(fs);
  expect(process.getBuiltinModule('node:path')).toBe(nodePath);
  expect(process.getBuiltinModule('fs/promises')).toBe(fs.promises);
  expect(process.getBuiltinModule('process')).toBe(process);
  // a backend module comes back as require gives it, not as a throwing slot
  expect(process.getBuiltinModule('node:child_process')).toBe(childProcess);
  expect(process.getBuiltinModule('child_process').spawn).toBe(childProcess.spawn);
});
test('process.getBuiltinModule gives undefined for anything else', () => {
  expect(process.getBuiltinModule('no-such-module')).toBeUndefined();
  expect(process.getBuiltinModule('node:no-such-module')).toBeUndefined();
  expect(process.getBuiltinModule('node:node:fs')).toBeUndefined();
  expect(process.getBuiltinModule('toString')).toBeUndefined();
  expect(process.getBuiltinModule('')).toBeUndefined();
  expect(codeOf(() => process.getBuiltinModule(5))).toBe('TypeError ERR_INVALID_ARG_TYPE');
});
"#;

const DOM_CASE: &str = r#"// @vitest-environment jsdom
import childProcess from 'node:child_process';
test('process.getBuiltinModule returns a backend module in a DOM environment', () => {
  expect(process.getBuiltinModule('node:child_process')).toBe(childProcess);
});
"#;

/// Run the files in a fresh project and assert how many tests pass (and that none fail).
fn run(name: &str, files: &[(&str, &str)], args: &[&str], env: &[(&str, &str)], passed: u64) {
    let p = Project::new(name);
    p.file("package.json", "{}");
    p.file("vitest.config.js", "export default { test: {} };\n");
    for (file, source) in files {
        p.file(file, source);
    }
    let mut all = vec!["--reporter", "json"];
    all.extend_from_slice(args);
    let result = turbo_test(&p.dir, &all, env);
    let report = json_report(&result);
    let counts = (
        report["numPassedTests"].as_u64(),
        report["numFailedTests"].as_u64(),
    );
    assert_eq!(counts, (Some(passed), Some(0)), "{name}:\n{}", result.all());
}

#[test]
fn builtin_module_matches_node() {
    run(
        "builtin-module",
        &[("builtin.test.js", BUILTIN_CASES)],
        &[],
        &[],
        2,
    );
}

#[test]
fn builtin_module_in_a_dom_environment() {
    for reuse in ["TURBO_NO_REUSE", "TURBO_REUSE_ISOLATE"] {
        let files = [
            ("a_node.test.js", BUILTIN_CASES),
            ("b_dom.test.js", DOM_CASE),
        ];
        let env = [(reuse, "1")];
        run(
            &format!("dom-builtin-{reuse}"),
            &files,
            &["--jobs", "1"],
            &env,
            3,
        );
    }
}

/// A run with enough DOM files builds the window snapshot, whose DOM is made before the file's
/// own setup: getBuiltinModule works there too, and in a node file beside them.
#[test]
fn builtin_module_in_a_window_snapshot_dom() {
    let names: Vec<String> = (0..8).map(|i| format!("b_dom{i}.test.js")).collect();
    let mut files = vec![("a_node.test.js", BUILTIN_CASES)];
    files.extend(names.iter().map(|name| (name.as_str(), DOM_CASE)));
    for reuse in ["TURBO_NO_REUSE", "TURBO_REUSE_ISOLATE"] {
        let env = [(reuse, "1")];
        run(
            &format!("window-snapshot-builtin-{reuse}"),
            &files,
            &["--jobs", "1"],
            &env,
            10,
        );
    }
}
