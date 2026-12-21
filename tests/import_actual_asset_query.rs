//! `vi.importActual` / `vi.importMock` of a vite asset import (`./a.txt?raw`, `?url`, `?inline`,
//! an asset with a query) return the module a static import of the same id gets: the same object
//! every time, and the one `import()` returns. `?inline` is a base64 `data:` URL. An id whose
//! file is gone rejects. A mock of an id never reaches `importActual`. The test files in
//! `tests/data/import-actual-asset` pass under vitest 5.1.2 (8 tests); `?worker` has no
//! support here and is not covered.
#![cfg(unix)]

mod common;
use common::Project;
use common::{repo_root, turbo_test};

fn run(file: &str, passed: usize) {
    let data = repo_root().join("tests/data/import-actual-asset");
    for reuse in [false, true] {
        let p = Project::new(&format!("import-actual-asset-{reuse}"));
        p.file("package.json", "{\"type\":\"module\"}\n");
        p.file("cases/sample.txt", "hello raw\n");
        p.file("cases/pic.png", "not really a png");
        p.file(
            &format!("cases/{file}"),
            &std::fs::read_to_string(data.join(file)).unwrap(),
        );
        let env: &[(&str, &str)] = if reuse {
            &[("TURBO_REUSE_ISOLATE", "1")]
        } else {
            &[]
        };
        let r = turbo_test(&p.dir, &["--jobs", "1"], env);
        let want = format!("Tests  {passed} passed ({passed})");
        assert!(r.stdout.contains(&want), "reuse={reuse}\n{}", r.all());
    }
}

#[test]
fn each_asset_suffix_matches_a_static_import() {
    run("suffixes.test.ts", 5);
}

#[test]
fn importing_an_asset_twice_gives_one_namespace_and_a_missing_file_rejects() {
    run("identity.test.ts", 2);
}

#[test]
fn a_mock_of_an_asset_id_never_reaches_import_actual() {
    run("mocked.test.ts", 1);
}
