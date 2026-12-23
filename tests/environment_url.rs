//! The `url` option of a DOM environment: in the file (`@vitest-environment-options`, or jest's)
//! and in the config (`test.environmentOptions.jsdom` / `.happyDOM`). Vitest with jsdom passes
//! the same files.
#![cfg(unix)]

mod common;
use common::{json_report, turbo_test, Project};

/// Every place that names the page's address says `$URL`, before and after the page moves on.
const PAGE: &str = r##"import { expect, it } from 'vitest';
it('the page is at its address', () => {
  const page = new URL($URL);
  expect(location.href).toBe(page.href);
  expect([document.URL, document.documentURI, document.baseURI]).toEqual([page.href, page.href, page.href]);
  expect(document.location).toBe(window.location);
  expect([location.origin, window.origin, location.pathname, location.search, location.hash])
    .toEqual([page.origin, page.origin, page.pathname, page.search, page.hash]);
  const a = document.createElement('a');
  for (const href of ['next', '/top']) { a.href = href; expect(a.href).toBe(new URL(href, page).href); }
  const state = [history.length, history.state];
  history.pushState({ moved: true }, '', '/moved');
  expect([location.pathname, new URL(document.URL).pathname]).toEqual(['/moved', '/moved']);
  expect(state).toEqual([1, null]);
});
"##;

const MODES: [&[(&str, &str)]; 3] = [
    &[],
    &[("TURBO_VITE_HOST", "1")],
    &[("TURBO_VITE_MODULES", "1")],
];

fn page(pragma: &str, url: &str) -> String {
    format!("{pragma}\n{}", PAGE.replace("$URL", url))
}

fn project(name: &str, config: &str) -> Project {
    let p = Project::new(name);
    p.with_esbuild();
    p.file("package.json", r#"{"name":"fixture","type":"module"}"#);
    p.file(
        "vitest.config.mjs",
        &format!("export default {{ test: {{ {config} }} }};\n"),
    );
    p
}

fn assert_all_pass(p: &Project, count: u64) {
    for mode in MODES {
        let r = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], mode);
        let report = json_report(&r);
        assert_eq!(report["numPassedTests"], count, "{mode:?}: {}", r.all());
        assert_eq!(r.code, Some(0), "{mode:?}: {}", r.all());
    }
}

#[test]
fn the_files_url_wins_over_the_configs() {
    for (environment, key) in [("jsdom", "jsdom"), ("happy-dom", "happyDOM")] {
        for isolate in [true, false] {
            let p = project(
                "environment-url-config",
                &format!(
                    "environment: '{environment}', isolate: {isolate}, \
                     environmentOptions: {{ {key}: {{ url: 'https://config.example/dir/page?q=1' }} }}"
                ),
            );
            let config = "'https://config.example/dir/page?q=1'";
            p.file("a.test.js", &page("", config));
            p.file(
                "b.test.js",
                &page(
                    r#"// @vitest-environment-options {"url": "https://file.example/thread#x"}"#,
                    "'https://file.example/thread#x'",
                ),
            );
            p.file(
                "c.test.js",
                &page(
                    r#"/** @jest-environment-options {"url": "http://other.example:81"} */"#,
                    "'http://other.example:81/'",
                ),
            );
            assert_all_pass(&p, 3);
        }
    }
}

/// One isolate runs all files: each starts at its own address, whatever the file before it did.
#[test]
fn the_next_file_of_a_kept_page_gets_its_own_url() {
    let p = project(
        "environment-url-kept",
        "environment: 'jsdom', isolate: false",
    );
    let default = "/^http:\\/\\/localhost(:3000)?\\/$/.exec(location.href)[0]";
    for (name, pragma, url) in [
        ("a", "", default),
        (
            "b",
            r#"// @vitest-environment-options {"url": "https://file.example/b"}"#,
            "'https://file.example/b'",
        ),
        ("c", "", default),
        (
            "d",
            r#"// @vitest-environment-options {"url": "https://other.example/d"}"#,
            "'https://other.example/d'",
        ),
        ("e", "", default),
    ] {
        p.file(&format!("{name}.test.js"), &page(pragma, url));
    }
    assert_all_pass(&p, 5);
}

#[test]
fn a_url_no_page_can_have_fails_the_file() {
    let p = project("environment-url-invalid", "environment: 'jsdom'");
    p.file(
        "a.test.js",
        &page(
            r#"// @vitest-environment-options {"url": "not a url"}"#,
            "location.href",
        ),
    );
    for mode in MODES {
        let r = turbo_test(&p.dir, &["--jobs", "1"], mode);
        assert_ne!(r.code, Some(0), "{mode:?}: {}", r.all());
        assert!(r.all().contains("not a url"), "{mode:?}: {}", r.all());
    }
}
