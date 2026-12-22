//! A child gets the default SIGXFSZ, also when only the child has a file size limit.
#![cfg(target_os = "linux")]
mod common;
mod modes;

#[test]
fn a_child_past_its_file_size_limit_is_killed() {
    let source = include_str!("data/child-file-limit/limit.test.cjs");
    modes::matches_node("child-file-limit", &[("limit.test.cjs", source)], 2);
}
