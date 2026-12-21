//! Headers, Request, Response, FormData and fetch as Node 22's: the fixtures under
//! tests/data/fetch-parity are the checked behaviour of Node's own fetch.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

fn run_fixture(name: &str, source: &str, tests: u64) {
    let p = Project::new(name);
    p.with_esbuild();
    p.file(
        "package.json",
        &format!(r#"{{"name":"{name}","type":"module"}}"#),
    );
    p.file(
        "vitest.config.ts",
        "export default {test:{environment:'node'}};",
    );
    p.file("fixture.test.ts", source);
    let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], tests, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}

#[test]
fn headers_order_validate_and_guard_like_nodes() {
    run_fixture(
        "fetch-parity-headers",
        include_str!("data/fetch-parity/headers.test.ts"),
        4,
    );
}

#[test]
fn requests_validate_copy_and_follow_signals_like_nodes() {
    run_fixture(
        "fetch-parity-requests",
        include_str!("data/fetch-parity/requests.test.ts"),
        5,
    );
}

#[test]
fn bodies_of_every_kind_read_and_encode_like_nodes() {
    run_fixture(
        "fetch-parity-bodies",
        include_str!("data/fetch-parity/bodies.test.ts"),
        6,
    );
}

#[test]
fn responses_error_redirect_and_clone_like_nodes() {
    run_fixture(
        "fetch-parity-responses",
        include_str!("data/fetch-parity/responses.test.ts"),
        4,
    );
}

#[test]
fn fetch_redirects_fails_and_serves_many_requests_like_nodes() {
    run_fixture(
        "fetch-parity-network",
        include_str!("data/fetch-parity/network.test.ts"),
        16,
    );
}

// Not one of Node's behaviours, which are the fixtures': Node adds a listener per request and
// drops it when the request is collected.
#[test]
fn a_followed_signal_gets_one_listener_however_many_requests_follow_it() {
    run_fixture(
        "fetch-parity-signal-listeners",
        "import { expect, it, vi } from 'vitest';
it('listens once', () => {
  const controller = new AbortController();
  const listen = vi.spyOn(controller.signal, 'addEventListener');
  const url = 'http://example.com/';
  const requests = Array.from({ length: 20 }, () => new Request(url, { signal: controller.signal }));
  expect(listen).toHaveBeenCalledTimes(1);
  controller.abort('done');
  expect(requests.every((request) => request.signal.aborted && request.signal.reason === 'done')).toBe(true);
});
",
        1,
    );
}
