//! `?1` in node:sqlite: used twice, alone, and bound by position or by an object.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn numbered_parameters_match_node() {
    let source = include_str!("data/node-sqlite/numbered.test.cjs");
    modes::matches_node("sqlite-numbered", &[("numbered.test.cjs", source)], 3);
}
