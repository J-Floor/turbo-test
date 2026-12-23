//! A test that closes a descriptor from 0 to 2, or gives it to a socket or a stream, does not
//! take it from the runner: the report still arrives, and nothing of it in the test's files.
#![cfg(unix)]
mod common;
mod modes;
use common::{command, Project};
use std::io::Read;
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::process::Stdio;

const ARGS: [&str; 3] = ["--jobs", "1", "--globals"];

fn project() -> Project {
    let files = [
        (
            "a-owner.test.cjs",
            include_str!("data/stdio-fds/owner.test.cjs"),
        ),
        (
            "b-next.test.cjs",
            "const fs = require('node:fs');\n\
             test('the next file has them again', () => {\n\
             \u{20} fs.writeSync(1, '[next out]\\n');\n\
             \u{20} fs.writeSync(2, '[next err]\\n');\n\
             });\n",
        ),
    ];
    modes::project("stdio-fds", &files)
}

/// The run's stdout, over a pipe or a socket, and its stderr.
fn output(p: &Project, env: &[(&str, &str)], socket: bool, isolate: &str) -> [String; 2] {
    let exe = env!("CARGO_BIN_EXE_turbo-test");
    let args = [&ARGS[..], &[isolate]].concat();
    let mut command = command(exe, &p.dir, &args, env, &[]);
    let (mut out, theirs) = UnixStream::pair().unwrap();
    let stdout = if socket {
        Stdio::from(OwnedFd::from(theirs))
    } else {
        drop(theirs);
        Stdio::piped()
    };
    let child = command
        .stdout(stdout)
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // the command holds the socket's other end
    drop(command);
    let mut heard = String::new();
    out.read_to_string(&mut heard).unwrap();
    let done = child.wait_with_output().unwrap();
    heard.push_str(&String::from_utf8_lossy(&done.stdout));
    let errors = String::from_utf8_lossy(&done.stderr).into_owned();
    assert!(done.status.success(), "{env:?} {heard}\n{errors}");
    [heard, errors]
}

fn in_order(text: &str, parts: &[&str]) {
    let mut rest = text;
    for part in parts {
        let at = rest.find(part);
        let shown = text.replace("xxxxxxxxxx", "");
        rest = &rest[at.unwrap_or_else(|| panic!("{part}: {shown}"))..];
    }
}

fn the_runner_keeps_them(env: &[(&str, &str)], socket: bool, isolate: &str) {
    let p = project();
    let [out, err] = output(&p, env, socket, isolate);
    in_order(
        &out,
        &[
            "[socket 1]",
            "[between]",
            "[socket 2]",
            "[after]",
            "[stream]",
            "[next out]",
            "6 passed",
        ],
    );
    in_order(&err, &["[socket err]", "[next err]"]);
    for name in ["one", "two", "three", "four"] {
        let written = std::fs::read_to_string(p.path(&format!("{name}.txt"))).unwrap();
        assert_eq!(written, "", "{env:?} {name}");
    }
}

#[test]
fn over_pipes() {
    for env in modes::MODES {
        the_runner_keeps_them(env, false, "--isolate");
    }
}

#[test]
fn over_a_socket() {
    the_runner_keeps_them(&[], true, "--isolate");
}

/// A worker that keeps its isolate gives them back to the next file too.
#[test]
fn over_pipes_in_a_kept_isolate() {
    the_runner_keeps_them(&[], false, "--no-isolate");
}

#[cfg(target_os = "linux")]
#[test]
fn over_a_terminal() {
    let source = "const net = require('node:net');\n\
                  const { once } = require('node:events');\n\
                  test('terminal', async () => {\n\
                  \u{20} const out = new net.Socket({ fd: 1, readable: false });\n\
                  \u{20} out.end('[terminal]\\n');\n\
                  \u{20} await once(out, 'close');\n\
                  \u{20} require('node:fs').openSync('mine.txt', 'w');\n\
                  });\n";
    let p = modes::project("stdio-tty", &[("tty.test.cjs", source)]);
    let run = format!("{} {}", env!("CARGO_BIN_EXE_turbo-test"), ARGS.join(" "));
    let args = ["-qec", &run, "/dev/null"];
    let done = command("script", &p.dir, &args, &[], &[])
        .stdin(Stdio::null())
        .output()
        .unwrap();
    let out = String::from_utf8_lossy(&done.stdout);
    assert!(done.status.success(), "{out}");
    in_order(&out, &["[terminal]", "1 passed"]);
    let written = std::fs::read_to_string(p.path("mine.txt")).unwrap();
    assert_eq!(written, "");
}
