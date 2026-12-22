//! The Buffer class: what alloc and fill repeat, slices that share memory, the old constructor and
//! the argument checks.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn alloc_and_fill_match_node() {
    let source = include_str!("data/buffer-class/fill.test.cjs");
    modes::matches_node("buffer-fill", &[("fill.test.cjs", source)], 4);
}

#[test]
fn the_class_matches_node() {
    let source = include_str!("data/buffer-class/class.test.cjs");
    modes::matches_node("buffer-class", &[("class.test.cjs", source)], 7);
}
