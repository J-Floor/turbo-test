//! process.report names the libraries of the Node a test starts.
#![cfg(all(target_os = "linux", target_env = "gnu"))]
mod common;
mod modes;

#[test]
fn a_report_lists_nodes_own_libraries() {
    let source = include_str!("data/process-report/report.test.cjs");
    modes::matches_node("process-report", &[("report.test.cjs", source)], 1);
}
