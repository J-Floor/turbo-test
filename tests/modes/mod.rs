//! One test file, with Node as the control, in every way a project is loaded.
use crate::common::{json_report, node_passes, repo_root, turbo_test, Project};

pub const MODES: [&[(&str, &str)]; 3] = [
    &[],
    &[("TURBO_VITE_HOST", "1")],
    &[("TURBO_VITE_MODULES", "1")],
];
const ARGS: [&str; 7] = [
    "--jobs",
    "1",
    "--globals",
    "--node-features",
    "24",
    "--reporter",
    "json",
];

/// A project of `files` with the repo's installed packages: the Vite host loads vitest from it.
/// `node_modules/` paths among the files are packages of the project's own.
pub fn project(name: &str, files: &[(&str, &str)]) -> Project {
    let p = Project::new(name);
    p.file("package.json", &format!(r#"{{"name":"{name}"}}"#));
    std::fs::create_dir_all(p.path("node_modules")).unwrap();
    for entry in std::fs::read_dir(repo_root().join("node_modules")).unwrap() {
        let entry = entry.unwrap();
        // (what other runs keep there is not the project's)
        let name = entry.file_name();
        if name.to_string_lossy().starts_with('.') && name != ".bin" {
            continue;
        }
        let link = p.path("node_modules").join(entry.file_name());
        std::os::unix::fs::symlink(entry.path(), link).unwrap();
    }
    for (path, source) in files {
        p.file(path, source);
    }
    p
}

pub fn passes_in(p: &Project, env: &[(&str, &str)], tests: u64) {
    let run = turbo_test(&p.dir, &ARGS, env);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], tests, "{env:?} {}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{env:?} {}", run.all());
}

#[allow(dead_code)] // some targets have no control in Node
/// `file` is the first of `files`; it has `tests` tests, and passes in Node and in every mode.
pub fn matches_node(name: &str, files: &[(&str, &str)], tests: u64) {
    node_passes(&project(name, files), files[0].0);
    for env in MODES {
        passes_in(&project(name, files), env, tests);
    }
}
