//! Package conditions from the evaluated config (`TURBO_VITE_HOST=1`, `TURBO_VITE_MODULES=1`):
//! what plugins add per Vite environment decides, and the config's text is not read. Every
//! expectation is what Vitest loads: inlined code resolves with its environment's conditions,
//! Node's own imports with `ssr.resolve.conditions`.
#![cfg(unix)]

mod common;
use common::{json_report, repo_root, turbo_test, Project};

/// A package whose `exports` take the first of `conditions` that applies, each naming itself.
fn package(p: &Project, name: &str, conditions: &[&str]) {
    let entries: Vec<String> = conditions
        .iter()
        .map(|c| format!("\"{c}\":\"./{c}.js\""))
        .collect();
    p.file(
        &format!("node_modules/{name}/package.json"),
        &format!(
            "{{\"name\":\"{name}\",\"version\":\"1.0.0\",\"type\":\"module\",\"exports\":{{{}}}}}\n",
            entries.join(",")
        ),
    );
    for c in conditions {
        p.file(
            &format!("node_modules/{name}/{c}.js"),
            &format!("export default '{c}'\n"),
        );
    }
}

/// A package that passes on what its own import of `dependency` resolves to.
fn passing_on(p: &Project, name: &str, dependency: &str) {
    p.file(
        &format!("node_modules/{name}/package.json"),
        &format!("{{\"name\":\"{name}\",\"version\":\"1.0.0\",\"type\":\"module\",\"main\":\"index.js\"}}\n"),
    );
    p.file(
        &format!("node_modules/{name}/index.js"),
        &format!("export {{ default }} from '{dependency}'\n"),
    );
}

/// A test file in `environment` expecting `[inlined, external, order]`: what the import inside
/// the inlined package, the one inside the externalised package and the file's own resolve to.
fn expecting(p: &Project, file: &str, environment: &str, expected: [&str; 3]) {
    let [inlined, external, order] = expected;
    p.file(
        file,
        &format!(
            "// @vitest-environment {environment}\n\
             import {{ expect, it }} from 'vitest'\n\
             import inlined from 'inlinedpkg'\n\
             import external from 'externalpkg'\n\
             import order from 'orderpkg'\n\
             it('resolves as Vitest does', () => {{\n\
               expect([inlined, external, order]).toEqual(['{inlined}', '{external}', '{order}'])\n\
             }})\n"
        ),
    );
}

/// The repo's installed packages (Vitest and its host) beside the fixture's own.
fn project(name: &str) -> Project {
    let p = Project::new(name);
    p.file("package.json", "{ \"type\": \"module\" }\n");
    passing_on(&p, "inlinedpkg", "threeway");
    passing_on(&p, "externalpkg", "threeway");
    package(&p, "threeway", &["from-client", "from-ssr", "default"]);
    package(&p, "orderpkg", &["node", "browser", "default"]);
    for entry in std::fs::read_dir(repo_root().join("node_modules")).unwrap() {
        let entry = entry.unwrap();
        let link = p.path("node_modules").join(entry.file_name());
        if !link.exists() {
            std::os::unix::fs::symlink(entry.path(), link).unwrap();
        }
    }
    p
}

fn passes_in_both_modes(p: &Project, tests: u64) {
    for variable in ["TURBO_VITE_HOST", "TURBO_VITE_MODULES"] {
        let run = turbo_test(
            &p.dir,
            &["--jobs", "1", "--reporter", "json"],
            &[(variable, "1")],
        );
        let report = json_report(&run);
        assert_eq!(
            (
                report["numPassedTests"].as_u64(),
                report["numFailedTests"].as_u64()
            ),
            (Some(tests), Some(0)),
            "{variable}\n{}",
            run.all()
        );
    }
}

const PER_ENVIRONMENT: &str = "const added = (label) => ({ name: 'per-environment', \
    configEnvironment: (name) => ({ resolve: { conditions: [label + name] } }) })\n";

#[test]
fn a_plugins_conditions_per_environment_decide_for_a_dom_and_a_node_file() {
    let p = project("conditions-evaluated");
    p.file(
        "vitest.config.mjs",
        &format!(
            "{PER_ENVIRONMENT}export default {{ plugins: [added('from-')], \
             test: {{ server: {{ deps: {{ inline: ['inlinedpkg', 'orderpkg'] }} }} }} }}\n"
        ),
    );
    expecting(
        &p,
        "dom.test.js",
        "jsdom",
        ["from-client", "from-ssr", "node"],
    );
    expecting(&p, "node.test.js", "node", ["from-ssr", "from-ssr", "node"]);
    passes_in_both_modes(&p, 2);
}

#[test]
fn each_projects_own_conditions_apply_to_its_files() {
    let p = project("conditions-evaluated-projects");
    let entry = |name: &str, plugins: &str| {
        format!(
            "{{ extends: false, plugins: [{plugins}], test: {{ name: '{name}', \
             include: ['{name}.test.js'], server: {{ deps: {{ inline: ['inlinedpkg'] }} }} }} }}"
        )
    };
    p.file(
        "vitest.config.mjs",
        &format!(
            "{PER_ENVIRONMENT}export default {{ test: {{ projects: [{}, {}, {}] }} }}\n",
            entry("a", "added('from-')"),
            entry("b", ""),
            entry("c", "added('from-')"),
        ),
    );
    expecting(&p, "a.test.js", "node", ["from-ssr", "from-ssr", "node"]);
    expecting(&p, "b.test.js", "node", ["default", "default", "node"]);
    expecting(
        &p,
        "c.test.js",
        "jsdom",
        ["from-client", "from-ssr", "node"],
    );
    passes_in_both_modes(&p, 3);
}

/// Workers share resolutions: files that import the same package from the same directory, whose
/// projects or environments differ, must each get their own.
#[test]
fn shared_resolutions_are_kept_apart_by_conditions_across_workers() {
    let p = project("conditions-evaluated-shared");
    let entry = |name: &str, label: &str| {
        format!(
            "{{ extends: false, plugins: [added('{label}')], test: {{ name: '{name}', \
             include: ['{name}*.test.js'] }} }}"
        )
    };
    package(
        &p,
        "sharedpkg",
        &[
            "from-client",
            "from-ssr",
            "other-client",
            "other-ssr",
            "default",
        ],
    );
    p.file(
        "vitest.config.mjs",
        &format!(
            "{PER_ENVIRONMENT}export default {{ test: {{ projects: [{}, {}] }} }}\n",
            entry("a", "from-"),
            entry("b", "other-"),
        ),
    );
    let cases = [
        ("a", "node", "from-ssr"),
        ("b", "node", "other-ssr"),
        ("a-dom", "jsdom", "from-client"),
        ("b-dom", "jsdom", "other-client"),
    ];
    for (name, environment, want) in cases {
        for i in 0..3 {
            p.file(
                &format!("{name}{i}.test.js"),
                &format!(
                    "// @vitest-environment {environment}\n\
                     import {{ expect, it }} from 'vitest'\n\
                     import got from 'sharedpkg'\n\
                     it('gets its own', () => expect(got).toBe('{want}'))\n"
                ),
            );
        }
    }
    for variable in ["TURBO_VITE_HOST", "TURBO_VITE_MODULES"] {
        let run = turbo_test(
            &p.dir,
            &["--jobs", "4", "--reporter", "json"],
            &[(variable, "1")],
        );
        let report = json_report(&run);
        assert_eq!(report["numPassedTests"], 12, "{variable}\n{}", run.all());
    }
}

/// Vitest runs Node with `--conditions development`: an externalised package's own import takes
/// the development export, under the Vite module runner too.
#[test]
fn an_externalised_packages_imports_take_the_development_export() {
    let p = project("conditions-evaluated-development");
    passing_on(&p, "devouter", "devinner");
    package(&p, "devinner", &["development", "default"]);
    p.file("vitest.config.mjs", "export default {}\n");
    p.file(
        "dev.test.js",
        "import { expect, it } from 'vitest'\n\
         import got from 'devouter'\n\
         it('develops', () => expect(got).toBe('development'))\n",
    );
    passes_in_both_modes(&p, 1);
}
