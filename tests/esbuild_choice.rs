//! The binary without its npm launcher uses the esbuild that a pnpm project brought.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};
use std::os::unix::fs::PermissionsExt;

/// Two projects side by side, each with an esbuild that writes the project's name when it runs.
fn projects() -> Project {
    let p = Project::new("esbuild-choice");
    for name in ["one", "two"] {
        let bin = format!("{name}/node_modules/.pnpm/node_modules/.bin/esbuild");
        let log = p.path("log");
        p.file(
            &bin,
            &format!("#!/bin/sh\necho {name} >> '{}'\nexit 1\n", log.display()),
        );
        let mode = std::fs::Permissions::from_mode(0o755);
        std::fs::set_permissions(p.path(&bin), mode).unwrap();
        p.file(&format!("{name}/a.test.js"), "import { sep } from 'node:path';\nvi.mock('node:path', () => ({ sep: 'mock' }));\nit('runs', () => { expect(sep).toBe('mock'); });\n");
        p.file(&format!("{name}/package.json"), r#"{"type":"module"}"#);
    }
    p
}

#[test]
fn the_esbuild_is_the_one_of_the_project_that_runs() {
    let p = projects();
    let used = |cwd: &str, args: &[&str], env: &[(&str, &str)]| {
        let _ = std::fs::remove_file(p.path("log"));
        let mut all = vec!["--reporter", "json"];
        all.extend(args);
        let run = turbo_test(&p.path(cwd), &all, env);
        assert_eq!(json_report(&run)["numTotalTests"], 1, "{}", run.all());
        let text = std::fs::read_to_string(p.path("log")).unwrap_or_default();
        text.lines().next().unwrap_or("none").to_string()
    };
    assert_eq!(used("one", &[], &[]), "one");
    assert_eq!(used("one", &["--root", "../two"], &[]), "two");
    assert_eq!(used("one", &["--dir=../two"], &[]), "two");
    assert_eq!(used("one", &[], &[("TURBO_ESBUILD", "")]), "one");
    let two = p.path("two/node_modules/.pnpm/node_modules/.bin/esbuild");
    let named = [("TURBO_ESBUILD", two.to_str().unwrap())];
    assert_eq!(used("one", &[], &named), "two");
}
