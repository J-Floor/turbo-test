//! The node environment's global `navigator`; a DOM environment keeps its own. It is in Node 22
//! (21.0), so it is not gated by `--node-features`.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

const NODE_CASE: &str = r#"
import os from 'node:os';
const codeOf = (f) => { try { f(); } catch (e) { return e.name + ' ' + e.code; } return 'returned'; };
test('the node environment has Node\'s navigator', () => {
  expect(typeof navigator).toBe('object');
  expect(navigator.userAgent).toBe('Node.js/' + process.version.slice(1).split('.')[0]);
  expect(navigator.userAgent).toMatch(/^Node\.js\/\d+$/);
  const locale = new Intl.DateTimeFormat().resolvedOptions().locale;
  expect(navigator.language).toBe(locale);
  expect(navigator.languages).toEqual([locale]);
  expect(navigator.languages).toBe(navigator.languages);
  expect(Object.isFrozen(navigator.languages)).toBe(true);
  expect(Object.keys(Navigator.prototype)).toEqual(expect.arrayContaining(['hardwareConcurrency', 'language', 'languages', 'platform', 'userAgent']));
  expect(navigator.hardwareConcurrency).toBe(os.availableParallelism());
  expect(navigator.hardwareConcurrency).toBeGreaterThan(0);
  expect(navigator.platform).toBe({ linux: 'Linux ' + ({ x64: 'x86_64' }[process.arch] || process.arch), darwin: 'MacIntel' }[process.platform]);
  expect(Object.prototype.toString.call(navigator)).toBe('[object Object]');
  expect(navigator).toBeInstanceOf(Navigator);
  expect(codeOf(() => new Navigator())).toBe('TypeError ERR_ILLEGAL_CONSTRUCTOR');
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  expect([typeof descriptor.get, descriptor.set, descriptor.enumerable]).toEqual(['function', undefined, true]);
  expect(Object.keys(globalThis)).toContain('navigator');
});
"#;

const DOM_CASE: &str = r#"// @vitest-environment jsdom
test('a DOM environment keeps its own navigator', () => {
  expect(navigator.userAgent).toBe('turbo-test');
  // no class of Node's behind the DOM's back
  expect(typeof Navigator !== 'undefined').toBe(Object.hasOwn(globalThis, 'Navigator'));
  expect(navigator.platform).toBe('rust');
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
fn node_environment_navigator_matches_node() {
    run(
        "node-navigator",
        &[("navigator.test.js", NODE_CASE)],
        &[],
        &[],
        1,
    );
}

#[test]
fn dom_environment_keeps_its_own_navigator() {
    for reuse in ["TURBO_NO_REUSE", "TURBO_REUSE_ISOLATE"] {
        let files = [("a_node.test.js", NODE_CASE), ("b_dom.test.js", DOM_CASE)];
        let env = [(reuse, "1")];
        run(
            &format!("dom-navigator-{reuse}"),
            &files,
            &["--jobs", "1"],
            &env,
            2,
        );
    }
}

/// A run with enough DOM files builds the window snapshot, whose DOM is made before the file's
/// own setup: every file still sees the DOM's navigator, and a node file the node one.
#[test]
fn window_snapshot_dom_keeps_its_own_navigator() {
    let names: Vec<String> = (0..8).map(|i| format!("b_dom{i}.test.js")).collect();
    let mut files = vec![("a_node.test.js", NODE_CASE)];
    files.extend(names.iter().map(|name| (name.as_str(), DOM_CASE)));
    for reuse in ["TURBO_NO_REUSE", "TURBO_REUSE_ISOLATE"] {
        let env = [(reuse, "1")];
        run(
            &format!("window-snapshot-navigator-{reuse}"),
            &files,
            &["--jobs", "1"],
            &env,
            9,
        );
    }
}
