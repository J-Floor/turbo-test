//! What a listener of fs.watch throws is an uncaught exception, as in Node: no event is lost, the
//! watcher stays open, and the run fails when nobody handles it.
#![cfg(unix)]
mod common;
mod modes;
use common::{turbo_test, Project};

#[test]
fn a_throwing_listener_is_an_uncaught_exception() {
    let source = include_str!("data/fs-watch-throws/watch.test.cjs");
    modes::matches_node("fs-watch-throws", &[("watch.test.cjs", source)], 2);
}

const LEAVES: &str = "const fs = require('node:fs');\n\
    test('watches', async () => {\n\
    \u{20} fs.watch('.', () => { if (process.env.THROWS) throw new Error('from the listener'); });\n\
    \u{20} fs.writeFileSync('made.txt', '');\n\
    \u{20} await new Promise((resolve) => setTimeout(resolve, 100));\n\
    });\n";

#[test]
fn an_error_nobody_handles_fails_the_run() {
    let p = Project::new("fs-watch-unhandled");
    p.file("package.json", "{}");
    p.file("a.test.cjs", LEAVES);
    let args = ["--jobs", "1", "--globals"];
    let run = turbo_test(&p.dir, &args, &[("THROWS", "1")]);
    assert_ne!(run.code, Some(0), "{}", run.all());
    assert!(run.all().contains("from the listener"), "{}", run.all());
    let run = turbo_test(&p.dir, &args, &[]);
    assert_eq!(run.code, Some(0), "{}", run.all());
}

/// A worker that keeps its isolate starts each file without the watchers of the one before.
#[test]
fn a_watcher_left_open_ends_with_its_file() {
    let p = Project::new("fs-watch-left");
    p.file("package.json", "{}");
    p.file("a.test.cjs", LEAVES);
    p.file(
        "b.test.cjs",
        "test('none is left', () => {\n\
         \u{20} expect(process.getActiveResourcesInfo()).not.toContain('FSEventWrap');\n\
         });\n",
    );
    let args = ["--jobs", "1", "--globals", "--no-isolate"];
    let run = turbo_test(&p.dir, &args, &[]);
    assert_eq!(run.code, Some(0), "{}", run.all());
}
