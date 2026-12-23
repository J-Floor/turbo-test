//! File calls with a `signal`, and promised writes of an iterable, compared with Node.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn file_calls_with_a_signal_match_node() {
    let source = include_str!("data/fs-abort/abort.test.cjs");
    modes::matches_node("fs-abort", &[("abort.test.cjs", source)], 6);
}
