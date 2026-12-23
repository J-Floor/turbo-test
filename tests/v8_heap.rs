//! `node:v8`: the heap statistics, and `gc` with --expose-gc.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn heap_numbers_and_gc_match_node() {
    let source = include_str!("data/v8-heap/heap.test.cjs");
    modes::matches_node("v8-heap", &[("heap.test.cjs", source)], 2);
}
