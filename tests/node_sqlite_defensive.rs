//! The defensive flag of node:sqlite, with Node as the control.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn a_database_is_defensive_by_default() {
    let source = include_str!("data/node-sqlite/defensive.test.cjs");
    modes::matches_node(
        "node-sqlite-defensive",
        &[("defensive.test.cjs", source)],
        2,
    );
}
