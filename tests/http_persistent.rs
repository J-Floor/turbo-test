//! Connections that carry many requests, in node:http and node:https, with Node as the control on
//! the same files, in each way a test file can be loaded.
#![cfg(unix)]
mod common;
mod modes;
use common::{json_report, turbo_test, Project};

#[test]
fn a_server_answers_many_requests_on_one_connection() {
    let source = include_str!("data/http-persistent/server.test.cjs");
    modes::matches_node("http-persistent-server", &[("server.test.cjs", source)], 16);
}
#[test]
fn an_agent_gives_its_sockets_to_further_requests() {
    let source = include_str!("data/http-persistent/client.test.cjs");
    modes::matches_node("http-persistent-client", &[("client.test.cjs", source)], 23);
}
#[test]
fn https_keeps_connections_and_takes_the_options_of_tls() {
    let source = include_str!("data/http-persistent/https.test.cjs");
    modes::matches_node("http-persistent-https", &[("https.test.cjs", source)], 11);
}
#[test]
fn what_is_cut_off_is_told_and_what_was_complete_stays_so() {
    let source = include_str!("data/http-persistent/cut.test.cjs");
    modes::matches_node("http-persistent-cut", &[("cut.test.cjs", source)], 10);
}
/// Two files that leave a server, an idle and a busy connection open: neither the end of a file
/// nor the next one in the same worker is held up or sees them.
#[test]
fn what_a_file_leaves_open_ends_with_the_file() {
    let source = include_str!("data/http-persistent/leftovers.test.cjs");
    let files = [("a.test.cjs", source), ("b.test.cjs", source)];
    let p = modes::project("http-persistent-leftovers", &files);
    let node = std::process::Command::new("node")
        .args(["--test", "--test-force-exit", "a.test.cjs"])
        .current_dir(&p.dir)
        .output()
        .expect("Node is required as the control");
    assert!(node.status.success(), "Node: {node:?}");
    for mode in modes::MODES {
        for isolation in ["--isolate", "--no-isolate"] {
            both_files_end(&p, isolation, mode);
        }
    }
}
fn both_files_end(p: &Project, isolation: &str, mode: &[(&str, &str)]) {
    let started = std::time::Instant::now();
    let arguments = ["--jobs", "1", "--globals", isolation, "--reporter", "json"];
    let run = turbo_test(&p.dir, &arguments, mode);
    let report = json_report(&run);
    let shown = || format!("{isolation} {mode:?}: {}", run.all());
    assert_eq!(report["numPassedTests"], 4, "{}", shown());
    assert_eq!(report["numFailedTests"], 0, "{}", shown());
    assert!(started.elapsed().as_secs() < 20, "{}", shown());
}
