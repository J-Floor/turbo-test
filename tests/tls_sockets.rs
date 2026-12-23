//! `tls.connect` and `tls.createServer`, with Node as the control on the same files.
#![cfg(unix)]
mod common;
use common::{json_report, node_passes, turbo_test, Project};

const CERTIFICATES: (&str, &str) = (
    "certificates.json",
    include_str!("data/tls-chains/certificates.json"),
);
fn project(name: &str, source: &str) -> Project {
    let p = Project::new(name);
    p.with_esbuild();
    p.file("package.json", r#"{"name":"tls-sockets"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    p.file("tls.test.cjs", source);
    p
}
fn passes(p: &Project, count: u64) {
    let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], count, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}
fn as_in_node(name: &str, source: &str, count: u64) {
    let p = project(name, source);
    node_passes(&p, "tls.test.cjs");
    passes(&p, count);
}

#[test]
fn tls_sockets_behave_as_nodes() {
    let source = include_str!("data/tls-sockets/sockets.test.cjs");
    as_in_node("tls-sockets", source, 3);
}

#[test]
fn trust_is_nodes() {
    let source = include_str!("data/tls-sockets/trust.test.cjs");
    as_in_node("tls-trust", source, 7);
}

#[test]
fn bytes_ends_errors_and_options_are_nodes() {
    let source = include_str!("data/tls-sockets/transport.test.cjs");
    as_in_node("tls-transport", source, 16);
}

#[test]
fn tls_runs_over_any_stream() {
    let source = include_str!("data/tls-sockets/streams.test.cjs");
    let p = project("tls-streams", source);
    p.file(CERTIFICATES.0, CERTIFICATES.1);
    node_passes(&p, "tls.test.cjs");
    passes(&p, 14);
}

#[test]
fn options_without_a_meaning_here_are_refused_by_name() {
    let source = include_str!("data/tls-sockets/refused.test.cjs");
    let p = project("tls-refused", source);
    p.file(CERTIFICATES.0, CERTIFICATES.1);
    passes(&p, 3);
}

/// Many chains, each with the verdict that Node gave when `make-certificates.sh` ran.
#[test]
fn chains_get_nodes_verdict_from_clients_and_servers() {
    let p = project(
        "tls-chains",
        include_str!("data/tls-chains/chains.test.cjs"),
    );
    p.file("cases.json", include_str!("data/tls-chains/cases.json"));
    p.file(CERTIFICATES.0, CERTIFICATES.1);
    node_passes(&p, "tls.test.cjs");
    passes(&p, 8);
}
