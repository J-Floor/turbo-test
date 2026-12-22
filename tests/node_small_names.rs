//! Names of Node that few files use: fs.watchFile, Readable's operators, CustomEvent, punycode,
//! process.stdin as a stream, resetAndDestroy, the `lookup` of a request and others. Node is the
//! control on the same files, and every way a project is loaded runs them.
#![cfg(unix)]
mod common;
use common::{command, json_report, node_passes, repo_root, turbo_test, Project};
use std::fs::File;

const MODES: [&[(&str, &str)]; 3] = [
    &[],
    &[("TURBO_VITE_HOST", "1")],
    &[("TURBO_VITE_MODULES", "1")],
];
const ARGS: [&str; 5] = ["--jobs", "1", "--globals", "--reporter", "json"];

/// The fixture, with the repo's installed packages: the Vite host loads vitest from the project.
fn project(file: &str, source: &str) -> Project {
    let p = Project::new("small-names");
    p.file("package.json", r#"{"name":"small-names"}"#);
    p.file(
        "certificate.json",
        include_str!("data/node-small-names/certificate.json"),
    );
    p.file(file, source);
    std::os::unix::fs::symlink(repo_root().join("node_modules"), p.path("node_modules")).unwrap();
    p
}

fn passes(file: &str, source: &str, tests: u64) {
    for env in MODES {
        let p = project(file, source);
        let run = turbo_test(&p.dir, &ARGS, env);
        let report = json_report(&run);
        assert_eq!(report["numPassedTests"], tests, "{env:?} {}", run.all());
        assert_eq!(report["numFailedTests"], 0, "{env:?} {}", run.all());
    }
}

fn matches_node(file: &str, source: &str, tests: u64) {
    node_passes(&project(file, source), file);
    passes(file, source, tests);
}

#[test]
fn files_events_priorities_and_performance_match_node() {
    let source = include_str!("data/node-small-names/names.test.cjs");
    matches_node("names.test.cjs", source, 13);
}

#[test]
fn the_operators_of_a_readable_match_node() {
    let source = include_str!("data/node-small-names/operators.test.cjs");
    matches_node("operators.test.cjs", source, 6);
}

#[test]
fn http_and_net_names_match_node() {
    let source = include_str!("data/node-small-names/net.test.cjs");
    matches_node("net.test.cjs", source, 7);
}

#[test]
fn what_ends_the_run_is_refused_and_can_be_mocked() {
    let source = include_str!("data/node-small-names/refusals.test.js");
    passes("refusals.test.js", source, 3);
}

/// Runs `command` on the fixture with an input and gives what it wrote.
fn with_input(p: &Project, mut command: std::process::Command) -> String {
    let input = p.file("input.txt", "one\ntwo \u{e9}\nthree");
    let output = p.path("output.txt");
    let status = command
        .stdin(File::open(input).unwrap())
        .stdout(File::create(&output).unwrap())
        .stderr(File::create(p.path("errors.txt")).unwrap())
        .status()
        .unwrap();
    let written = ["output.txt", "errors.txt"].map(|name| std::fs::read_to_string(p.path(name)));
    let written = written.map(Result::unwrap).concat();
    assert!(status.success(), "{written}");
    written
}

fn wrote_everything(written: &str) {
    for name in ["stdout", "stderr"] {
        let expected = format!("[{name} text]\n[caf\u{e9} \u{e9}]\n[hex]\n");
        assert!(written.contains(&expected), "{written}");
    }
    let lines = ["[piped]\n", "[pipeline]\n", "[ended]\n", "[after]\n"];
    assert!(lines.iter().all(|line| written.contains(line)), "{written}");
}

#[test]
fn the_standard_streams_match_node() {
    let source = include_str!("data/node-small-names/stdio.test.cjs");
    let p = project("stdio.test.cjs", source);
    let mut node = std::process::Command::new("node");
    node.arg("stdio.test.cjs").current_dir(&p.dir);
    wrote_everything(&with_input(&p, node));
    for env in MODES {
        let p = project("stdio.test.cjs", source);
        let args = ["--jobs", "1", "--globals"];
        let exe = env!("CARGO_BIN_EXE_turbo-test");
        let written = with_input(&p, command(exe, &p.dir, &args, env, &[]));
        wrote_everything(&written);
    }
}

/// Input that arrives while the test waits, over a pipe that stays open.
#[test]
fn stdin_waits_for_what_has_not_arrived() {
    use std::io::Write;
    let source = "test('waits', async () => {\n\
        \u{20} process.stdout.write('[ready]\\n');\n\
        \u{20} const chunk = await new Promise((resolve) => process.stdin.once('data', resolve));\n\
        \u{20} process.stdin.pause();\n\
        \u{20} expect(String(chunk)).toBe('typed later');\n\
        });\n";
    let p = project("waits.test.js", source);
    let exe = env!("CARGO_BIN_EXE_turbo-test");
    let mut child = command(exe, &p.dir, &["--jobs", "1", "--globals"], &[], &[])
        .stdin(std::process::Stdio::piped())
        .stdout(File::create(p.path("output.txt")).unwrap())
        .spawn()
        .unwrap();
    let written = || std::fs::read_to_string(p.path("output.txt")).unwrap();
    let mut input = child.stdin.take().unwrap();
    for _ in 0..500 {
        if written().contains("[ready]") {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    std::thread::sleep(std::time::Duration::from_millis(300));
    input.write_all(b"typed later").unwrap();
    let status = child.wait().unwrap();
    drop(input);
    assert!(status.success(), "{}", written());
}
