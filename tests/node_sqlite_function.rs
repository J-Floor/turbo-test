//! `DatabaseSync.function()`: SQLite calls JavaScript in the middle of a query, and the
//! JavaScript uses the same database. Node is the control.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn functions_match_node() {
    let source = include_str!("data/node-sqlite/function.test.cjs");
    modes::matches_node("sqlite-function", &[("function.test.cjs", source)], 17);
}

#[test]
fn a_file_can_leave_a_query_with_a_function_open() {
    let body = include_str!("data/node-sqlite/function-left-open.cjs");
    let p = modes::project(
        "sqlite-function-open",
        &[("a.test.cjs", body), ("b.test.cjs", body)],
    );
    for reuse in ["TURBO_NO_REUSE", "TURBO_REUSE_ISOLATE"] {
        modes::passes_in(&p, &[(reuse, "1")], 2);
    }
}
