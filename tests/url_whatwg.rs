//! The WHATWG URL parser and its setters on the web-platform-tests cases, with Node as the
//! control on the same file.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn urls_match_the_standard_and_node() {
    let p = Project::new("url-whatwg");
    p.with_esbuild();
    p.file("package.json", r#"{"name":"url-whatwg"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    p.file(
        "urltestdata.json",
        include_str!("data/url-whatwg/urltestdata.json"),
    );
    p.file(
        "setters_tests.json",
        include_str!("data/url-whatwg/setters_tests.json"),
    );
    let fixture = p.file("url.test.cjs", include_str!("data/url-whatwg/url.test.cjs"));
    let node = std::process::Command::new("node")
        .arg("--test")
        .arg(fixture)
        .current_dir(&p.dir)
        .output()
        .unwrap();
    assert!(
        node.status.success(),
        "{}",
        String::from_utf8_lossy(&node.stdout)
    );
    let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 23, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}
