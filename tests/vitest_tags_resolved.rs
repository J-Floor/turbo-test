//! Vitest's test tags under the Vite-resolved configuration (`TURBO_VITE_HOST=1`): the project's
//! own Vitest evaluates the config, so tags that are not literals work, and the config's
//! `tagsFilter`, tag definitions and `strictTags` reach the run as in the static path.
#![cfg(unix)]

mod common;
use common::{json_report, repo_root, turbo_test, Project};
use serde_json::Value;

const TESTS: &str = "import { it } from 'vitest'
it('plain', () => {})
it('fast one', { tags: ['fast'] }, () => {})
it('slow one', { tags: ['slow'] }, () => {})
it('undeclared', { tags: ['nope'] }, () => {})
";

/// A project whose config is `config`, with the repo's `node_modules` (vitest and its host).
fn project(name: &str, config: &str) -> Project {
    let p = Project::new(name);
    std::os::unix::fs::symlink(repo_root().join("node_modules"), p.dir.join("node_modules"))
        .unwrap();
    p.file("package.json", "{ \"type\": \"module\" }\n");
    p.file("vitest.config.ts", config);
    p.file("tags.test.ts", TESTS);
    p
}

fn passed(p: &Project, flags: &[&str]) -> (Option<i32>, Vec<String>, String) {
    let mut args = vec!["--reporter", "json"];
    args.extend_from_slice(flags);
    let run = turbo_test(&p.dir, &args, &[("TURBO_VITE_HOST", "1")]);
    let report = json_report(&run);
    let names = report["testResults"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|file| file["assertionResults"].as_array().unwrap())
        .filter(|test| test["status"] == "passed")
        .map(|test| test["fullName"].as_str().unwrap().to_string())
        .collect();
    (run.code, names, run.all())
}

#[test]
fn the_resolved_configs_tags_filter_selects_tests() {
    let config = "export default { test: { tags: [{ name: 'fast' }, { name: 'slow' }], \
        strictTags: false, tagsFilter: ['fast'] } }\n";
    let p = project("tags-resolved-filter", config);
    let (code, names, all) = passed(&p, &[]);
    assert_eq!(code, Some(0), "{all}");
    assert_eq!(names, ["fast one"], "{all}");
}

#[test]
fn tags_that_are_not_literals_are_read_from_the_evaluated_config() {
    let config = "const names = ['fast', 'slow']\n\
        export default { test: { tags: names.map((name) => ({ name })), tagsFilter: [names[1]] } }\n";
    let p = project("tags-resolved-computed", config);
    let (_, names, all) = passed(&p, &["--no-strictTags"]);
    assert_eq!(names, ["slow one"], "{all}");
}

#[test]
fn the_command_line_filter_wins_over_the_resolved_configs() {
    let config = "export default { test: { tags: [{ name: 'fast' }, { name: 'slow' }], \
        strictTags: false, tagsFilter: ['fast'] } }\n";
    let p = project("tags-resolved-flag", config);
    let (_, names, all) = passed(&p, &["--tagsFilter=slow"]);
    assert_eq!(names, ["slow one"], "{all}");
}

#[test]
fn an_undefined_tag_is_an_error_with_strict_tags_on() {
    let config = "export default { test: { tags: [{ name: 'fast' }] } }\n";
    let p = project("tags-resolved-strict", config);
    let run = turbo_test(&p.dir, &["--reporter", "json"], &[("TURBO_VITE_HOST", "1")]);
    let report: Value = json_report(&run);
    assert_eq!(run.code, Some(1), "{}", run.all());
    let message = report["testResults"][0]["message"].as_str().unwrap();
    assert!(
        message.contains(
            "The tag \"nope\" is not defined in the configuration. Available tags are:\n- fast"
        ),
        "{message}"
    );
}
