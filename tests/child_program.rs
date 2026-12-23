//! Which program a child runs, and what it starts with.
#![cfg(target_os = "linux")]
mod common;
mod modes;

#[test]
fn the_program_and_its_start_match_node() {
    let source = include_str!("data/child-program/program.test.cjs");
    modes::matches_node("child-program", &[("program.test.cjs", source)], 10);
}

/// The parent here ignores a signal, which a child would take over.
#[test]
fn a_child_of_a_parent_that_ignores_a_signal_does_not() {
    let source = include_str!("data/child-program/program.test.cjs");
    let p = modes::project("child-program-signals", &[("program.test.cjs", source)]);
    let command = "trap '' USR1 HUP; exec \"$0\" \"$@\"";
    let program = env!("CARGO_BIN_EXE_turbo-test");
    let args = ["-c", command, program, "--jobs", "1", "--globals"];
    let run = common::run_exe("/bin/sh", &p.dir, &args, &[]);
    assert_eq!(run.code, Some(0), "{}", run.all());
}
