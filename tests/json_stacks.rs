//! The JSON report's stacks name the lines of the source files, in every mode.
mod common;
use common::{json_report, repo_root, turbo_test, Project};

const HELPER: &str = "interface Shape {\n  side: number\n}\n\nexport const area = (shape: Shape): number => {\n  throw new Error(`side ${shape.side}`)\n}\n";
const TEST: &str = "import { expect, it } from 'vitest'\nimport { area } from './helper'\n\ntype Named = {\n  name: string\n}\nconst name = (x: Named): string => x.name\n\nit('fails here', () => {\n  expect(name({ name: 'a' })).toBe('b')\n})\nit('fails in a helper', async () => {\n  area({ side: 2 })\n})\n";

#[test]
fn stacks_name_source_lines_and_no_runtime_scripts() {
    let p = Project::new("json-stacks");
    p.with_esbuild();
    p.file("package.json", r#"{"type":"module"}"#);
    p.file("a.test.ts", TEST);
    p.file("helper.ts", HELPER);
    #[cfg(unix)]
    {
        std::fs::remove_dir_all(p.path("node_modules")).unwrap();
        std::os::unix::fs::symlink(repo_root().join("node_modules"), p.path("node_modules"))
            .unwrap();
    }
    for mode in [
        "TURBO_DEFAULT_MODE",
        "TURBO_VITE_HOST",
        "TURBO_VITE_MODULES",
    ] {
        let run = turbo_test(&p.dir, &["--reporter", "json"], &[(mode, "1")]);
        let report = json_report(&run);
        let tests = report["testResults"][0]["assertionResults"]
            .as_array()
            .unwrap();
        let stacks: Vec<&str> = tests
            .iter()
            .map(|t| t["failureMessages"][0].as_str().unwrap())
            .collect();
        assert!(
            stacks[0].contains("/a.test.ts:10:31"),
            "{mode}: {}",
            stacks[0]
        );
        assert!(
            stacks[1].contains("/helper.ts:6:9)"),
            "{mode}: {}",
            stacks[1]
        );
        assert!(
            stacks[1].contains("/a.test.ts:13:3"),
            "{mode}: {}",
            stacks[1]
        );
        for stack in stacks {
            assert!(!stack.contains("<anonymous>:"), "{mode}: {stack}");
        }
    }
}

#[test]
fn a_message_that_looks_like_a_stack_stays_as_it_is() {
    let p = Project::new("json-stack-message");
    p.with_esbuild();
    p.file("package.json", r#"{"type":"module"}"#);
    let test = "interface Unused { a: 1 }\n\nit('tells', () => {\n  throw new Error(`first\n    at made (${__filename}:3:4)\n    at <anonymous>:1:2\nlast`)\n})\n";
    let file = p.file("a.test.ts", test);
    let run = turbo_test(&p.dir, &["--globals", "--reporter", "json"], &[]);
    let report = json_report(&run);
    let told = &report["testResults"][0]["assertionResults"][0]["failureMessages"][0];
    let told = told.as_str().unwrap();
    let message = format!(
        "Error: first\n    at made ({}:3:4)\n    at <anonymous>:1:2\nlast\n",
        file.canonicalize().unwrap().display()
    );
    assert!(told.starts_with(&message), "{told}");
    assert!(told.contains("a.test.ts:4:9"), "{told}");
}
