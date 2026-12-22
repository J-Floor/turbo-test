//! `--includeTaskLocation` under the Vite module runner: positions in the authored source.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn a_typescript_test_is_located_in_its_source_under_the_vite_module_runner() {
    let p = Project::new("vite-task-location");
    p.with_esbuild();
    p.file("package.json", r#"{"type":"module"}"#);
    p.file(
        "t.test.ts",
        "import { describe, it } from 'vitest';\n\
         interface Shape {\n\
         \x20 a: number;\n\
         }\n\
         describe('d', () => {\n\
         \x20 it('t', () => {\n\
         \x20   const shape: Shape = { a: 1 };\n\
         \x20   void shape;\n\
         \x20 });\n\
         });\n",
    );
    // the Vite host loads vitest from the project: link the repo's installed packages
    let installed = common::repo_root().join("node_modules");
    for entry in std::fs::read_dir(&installed).unwrap() {
        let entry = entry.unwrap();
        let link = p.path("node_modules").join(entry.file_name());
        if !link.exists() {
            std::os::unix::fs::symlink(entry.path(), link).unwrap();
        }
    }
    let location = |env: &[(&str, &str)]| {
        let args = ["--reporter", "json", "--includeTaskLocation"];
        let run = turbo_test(&p.dir, &args, env);
        json_report(&run)["testResults"][0]["assertionResults"][0]["location"].clone()
    };
    let native = location(&[]);
    assert_eq!(native["line"], 6);
    assert_eq!(location(&[("TURBO_VITE_MODULES", "1")]), native);
}
