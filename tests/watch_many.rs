//! `fs.watch` on hundreds of files at once.
#![cfg(target_os = "linux")]
mod common;
mod modes;

#[test]
fn hundreds_of_watchers_are_cheap() {
    let source = include_str!("data/watch-many/many.test.cjs");
    modes::matches_node("watch-many", &[("many.test.cjs", source)], 4);
}
