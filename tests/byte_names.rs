//! File names that are not UTF-8, in every form of `node:fs` and in the output of child processes.
#![cfg(target_os = "linux")] // (macOS takes no such name)
mod common;
mod modes;

#[test]
fn names_keep_their_bytes() {
    let files = [(
        "byte-names.test.cjs",
        include_str!("data/byte-names.test.cjs"),
    )];
    modes::matches_node("byte-names", &files, 11);
}
