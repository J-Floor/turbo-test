//! `fs.readdir` with `encoding: 'buffer'`.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn readdir_gives_names_as_bytes() {
    let source = include_str!("data/readdir-buffer/readdir.test.cjs");
    modes::matches_node("readdir-buffer", &[("readdir.test.cjs", source)], 1);
}
