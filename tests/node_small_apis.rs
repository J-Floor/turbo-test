//! Small Node APIs the runtime lacked: events.addAbortListener, AbortSignal.any,
//! worker_threads.markAsUncloneable, Buffer swap16/32/64, performance.getEntries*, perf_hooks
//! monitorEventLoopDelay, path.matchesGlob with the node:path/posix and node:path/win32
//! specifiers, module.stripTypeScriptTypes and process.getActiveResourcesInfo. All are in Node 22
//! (turbo-test#453's baseline); module.stripTypeScriptTypes' transform mode is not in Node 26.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

fn run_cases(name: &str, file: &str, source: &str, args: &[&str], passed: u64) {
    let p = Project::new(name);
    p.file("package.json", "{}");
    p.file("jest.config.js", "module.exports={testEnvironment:'node'};");
    p.file(file, source);
    let mut argv = vec!["--reporter", "json"];
    argv.extend_from_slice(args);
    let run = turbo_test(&p.dir, &argv, &[]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], passed, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}

#[test]
fn add_abort_listener_and_abort_signal_any() {
    let source = include_str!("data/node-small-apis/abort.js");
    run_cases("small-abort", "abort.test.js", source, &[], 8);
}

#[test]
fn mark_as_uncloneable_makes_structured_clone_throw() {
    let source = include_str!("data/node-small-apis/uncloneable.js");
    run_cases("small-uncloneable", "clone.test.js", source, &[], 5);
}

#[test]
fn buffer_swaps() {
    let source = include_str!("data/node-small-apis/swap.js");
    run_cases("small-swap", "swap.test.js", source, &[], 3);
}

#[test]
fn performance_timeline() {
    let source = include_str!("data/node-small-apis/perf.js");
    run_cases("small-perf", "perf.test.js", source, &[], 4);
}

#[test]
fn monitor_event_loop_delay() {
    let source = include_str!("data/node-small-apis/eld.js");
    run_cases("small-eld", "eld.test.js", source, &[], 5);
}

#[test]
fn path_matches_glob_and_path_flavour_specifiers() {
    let source = include_str!("data/node-small-apis/glob.js");
    run_cases("small-glob", "glob.test.js", source, &[], 4);
}

#[test]
fn strip_typescript_types() {
    let source = include_str!("data/node-small-apis/strip.js");
    run_cases("small-strip", "strip.test.js", source, &[], 5);
}

#[test]
fn strip_typescript_types_transform_mode() {
    let source = include_str!("data/node-small-apis/strip_transform.js");
    run_cases("small-transform", "transform.test.js", source, &[], 3);
}

#[test]
fn strip_typescript_types_has_no_transform_mode_in_node_26() {
    let source = include_str!("data/node-small-apis/strip_node26.js");
    run_cases(
        "small-strip-26",
        "strip26.test.js",
        source,
        &["--node-features", "26"],
        1,
    );
}

#[test]
fn process_get_active_resources_info() {
    let source = include_str!("data/node-small-apis/process_resources.js");
    run_cases("small-resources", "resources.test.js", source, &[], 2);
}

#[test]
fn a_mark_leaves_dom_node_cloning_as_it_was() {
    let p = Project::new("small-uncloneable-dom");
    p.file("package.json", "{}");
    p.file(
        "dom.test.ts",
        "// @vitest-environment happy-dom\nimport { expect, it } from 'vitest';\nimport { markAsUncloneable } from 'node:worker_threads';\n\
         const attempt = () => { try { return ['cloned', structuredClone(document.createElement('div'))]; } catch (e) { return [e.name, e.message]; } };\n\
         it('clones a DOM node the same before and after a mark', () => {\n\
         \x20 const before = attempt();\n\
         \x20 markAsUncloneable({});\n\
         \x20 expect(attempt()).toEqual(before);\n\
         \x20 expect(structuredClone({ a: [1, { b: 2 }] })).toEqual({ a: [1, { b: 2 }] });\n\
         });\n",
    );
    let run = turbo_test(&p.dir, &["--reporter", "json"], &[]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 1, "{}", run.all());
}

const REUSE_A: &str = r#"
test('file A leaves marks and a running histogram behind', async () => {
 performance.mark('shared', { startTime: 3 });
 performance.measure('span', 'shared');
 expect(performance.getEntries().length).toBe(2);
 const h = require('node:perf_hooks').monitorEventLoopDelay({ resolution: 5 });
 h.enable();
 globalThis.__eldA = h;
 await new Promise((resolve) => setTimeout(resolve, 30));
 expect(h.count).toBeGreaterThan(0);
});
"#;

const REUSE_B: &str = r#"
test('file B starts with an empty timeline and no timer of file A', async () => {
 expect(performance.getEntries()).toEqual([]);
 expect(() => performance.measure('x', 'shared')).toThrow();
 const left = globalThis.__eldA;
 const before = left ? left.count : 0;
 await new Promise((resolve) => setTimeout(resolve, 40));
 expect(left ? left.count : 0).toBe(before);
});
"#;

#[test]
fn timeline_and_loop_delay_do_not_leak_between_files_of_a_reused_isolate() {
    for env in [&[][..], &[("TURBO_REUSE_ISOLATE", "1")][..]] {
        let p = Project::new("small-reuse");
        p.file("package.json", "{}");
        p.file("jest.config.js", "module.exports={testEnvironment:'node'};");
        p.file("a.test.js", REUSE_A);
        p.file("b.test.js", REUSE_B);
        let run = turbo_test(&p.dir, &["--reporter", "json", "--jobs", "1"], env);
        let report = json_report(&run);
        assert_eq!(report["numPassedTests"], 2, "{}", run.all());
        assert_eq!(report["numFailedTests"], 0, "{}", run.all());
    }
}
