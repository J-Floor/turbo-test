use super::*;
use serde_json::{json, Value};
use std::cell::Cell;
use std::io::Read;

thread_local! {
    /// The forks of this thread: other tests of the binary start processes at the same time.
    static FORKS: Cell<u32> = const { Cell::new(0) };
}
extern "C" fn count_fork() {
    FORKS.set(FORKS.get() + 1);
}

/// What a child that ends writes to stdout.
fn output(request: &Value) -> String {
    let (mut child, _extras) = start(request, None).unwrap();
    let mut text = String::new();
    let mut stdout = child.stdout.take().unwrap();
    stdout.read_to_string(&mut text).unwrap();
    assert!(child.wait().unwrap().success());
    text
}

#[test]
fn no_child_is_a_fork_of_this_process() {
    // SAFETY: the handler only counts.
    assert_eq!(
        unsafe { libc::pthread_atfork(Some(count_fork), None, None) },
        0
    );
    let requests = [
        json!({"file":"sh","args":["-c","printf 1"]}),
        json!({"file":"sh","args":["-c","printf 1"],"env":{"PATH":"/usr/bin:/bin"}}),
        json!({"file":"sh","args":["-c","printf 1"],"detached":true,"cwd":"/"}),
        json!({"file":"sh","args":["-c","printf 1; printf 2 >&3"],"stdio":["ignore","pipe","inherit","pipe"]}),
    ];
    for request in requests {
        assert_eq!(output(&request), "1", "{request}");
    }
    assert_eq!(FORKS.get(), 0);
    // the count does see a fork
    let mut command = std::process::Command::new("true");
    unsafe { std::os::unix::process::CommandExt::pre_exec(&mut command, || Ok(())) };
    assert!(command.status().unwrap().success());
    assert_eq!(FORKS.get(), 1);
}

#[test]
fn a_string_with_a_nul_byte_is_an_invalid_input() {
    for request in [
        json!({"file":"a\0b"}),
        json!({"file":"true","args":["a\0b"]}),
        json!({"file":"true","env":{"A":"a\0b"}}),
        json!({"file":"true","cwd":"a\0b"}),
    ] {
        let Err(error) = start(&request, None) else {
            panic!("{request} started");
        };
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
    }
}
