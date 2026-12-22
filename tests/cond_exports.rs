//! Conditional `exports` resolution (turbo-test#200): an ES import, `import()` and
//! `import.meta.resolve` match a package's `exports` keys in the package's own order against the
//! import conditions (never `require`), and `require()` against the require conditions. The
//! project in `tests/data/cond-exports` holds `require`-before-`default`, `require`-before-
//! `import`, `default`-first, nested-condition and subpath / pattern exports; `cases/cond.test.ts`
//! passes under vitest 4.1.12 (environment node and happy-dom).
#![cfg(unix)]

mod common;
use common::{json_report, repo_root, turbo_test, Project};
use std::path::Path;

fn copy_tree(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let dst = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_tree(&e.path(), &dst);
        } else {
            std::fs::copy(e.path(), &dst).unwrap();
        }
    }
}

#[test]
fn conditional_exports_follow_key_order_like_vitest() {
    let data = repo_root().join("tests/data/cond-exports");
    for esbuild in [true, false] {
        for env in ["node", "happy-dom"] {
            let p = Project::new(&format!("cond-exports-{esbuild}-{env}"));
            p.file("package.json", "{\"type\":\"module\"}\n");
            copy_tree(&data.join("cases"), &p.path("cases"));
            copy_tree(&data.join("pkgs"), &p.path("node_modules"));
            if esbuild {
                p.with_esbuild();
            }
            p.file(
                "vitest.config.mjs",
                &format!("export default {{ test: {{ globals: true, environment: '{env}', include: ['cases/**/*.test.ts'] }} }}\n"),
            );
            let r = turbo_test(&p.dir, &["--reporter", "json"], &[]);
            let j = json_report(&r);
            assert_eq!(
                (j["numPassedTests"].as_u64(), j["numFailedTests"].as_u64()),
                (Some(4), Some(0)),
                "esbuild={esbuild} env={env}\n{}",
                r.all()
            );
        }
    }
}

/// turbo-test#211: vitest resolves a package's `development` export condition (it runs in
/// development mode), so @emotion/sheet loads its development build and appends text nodes to
/// its `<style>` (ui-design-components' ArticleCard reads them). vitest 4.1.12: 1 passed under
/// node and jsdom; turbo-test took the production build.
#[test]
fn the_development_condition_is_matched_like_vitest() {
    for esbuild in [true, false] {
        let p = Project::new(&format!("cond-development-{esbuild}"));
        p.file("package.json", "{\"type\":\"module\"}\n");
        if esbuild {
            p.with_esbuild();
        }
        p.file(
            "node_modules/devpkg/package.json",
            r#"{"name":"devpkg","exports":{".":{"development":{"import":"./dev.mjs","default":"./dev.cjs"},"import":"./prod.mjs","default":"./prod.cjs"}}}"#,
        );
        for (f, v) in [
            ("dev.mjs", "export const build = 'development';\n"),
            ("prod.mjs", "export const build = 'production';\n"),
            ("dev.cjs", "exports.build = 'development-cjs';\n"),
            ("prod.cjs", "exports.build = 'production-cjs';\n"),
        ] {
            p.file(&format!("node_modules/devpkg/{f}"), v);
        }
        p.file(
            "a.test.ts",
            "import { expect, it } from 'vitest';\nimport { build } from 'devpkg';\nimport { createRequire } from 'node:module';\n\
             it('dev', () => { expect([build, createRequire(import.meta.url)('devpkg').build]).toEqual(['development', 'development-cjs']); });\n",
        );
        let r = turbo_test(&p.dir, &[], &[]);
        assert!(
            r.stdout.contains("Tests  1 passed (1)"),
            "esbuild={esbuild}\n{}",
            r.all()
        );
    }
}

/// turbo-test#213: two installs of a package whose entry file is identical but whose inner
/// modules differ (user-event 14.6.1 vs 14.6.8) each load their own bundle from a shared cache.
#[test]
fn a_package_bundle_is_cached_per_install() {
    let cache = Project::new("dep-cache-shared");
    for (name, inner) in [("dep-cache-a", "old"), ("dep-cache-b", "new")] {
        let p = Project::new(name);
        p.with_esbuild();
        p.file("package.json", "{\"type\":\"module\"}\n");
        p.file(
            "node_modules/samepkg/package.json",
            &format!("{{\"name\":\"samepkg\",\"version\":\"1.0.{}\",\"exports\":{{\".\":{{\"require\":\"./cjs.js\",\"default\":\"./index.js\"}}}}}}", inner.len()),
        );
        p.file(
            "node_modules/samepkg/index.js",
            "export { v } from './inner.js';\n",
        );
        p.file(
            "node_modules/samepkg/inner.js",
            &format!("export const v = '{inner}';\n"),
        );
        p.file(
            "a.test.ts",
            &format!("import {{ expect, it }} from 'vitest';\nimport {{ v }} from 'samepkg';\nit('own', () => {{ expect(v).toBe('{inner}'); }});\n"),
        );
        let r = turbo_test(
            &p.dir,
            &[],
            &[("TURBO_CACHE_DIR", cache.dir.to_str().unwrap())],
        );
        assert!(
            r.stdout.contains("Tests  1 passed (1)"),
            "{name}\n{}",
            r.all()
        );
    }
}

/// The export conditions follow the environment a file runs in, per file in one run: a node
/// environment and a DOM one both leave `browser` out by default (a `{ browser, default }` package
/// loads `default` in node, pragma or no environment at all, and in jsdom), as vitest 5.1.2 does
/// (3 passed); the DOM one reads the config's `resolve.conditions`, the node one
/// `ssr.resolve.conditions` (see `dom_package_conditions.rs`).
#[test]
fn export_conditions_follow_the_file_environment() {
    for esbuild in [true, false] {
        let p = Project::new(&format!("cond-file-env-{esbuild}"));
        write_env_packages(&p, esbuild);
        for (name, header, want) in [
            ("node", "// @vitest-environment node\n", "default"),
            ("dom", "// @vitest-environment jsdom\n", "default"),
            ("unset", "", "default"),
        ] {
            p.file(
                &format!("{name}.test.ts"),
                &format!(
                    "{header}import {{ expect, it }} from 'vitest';\nimport {{ kind }} from 'envpkg';\n\
                     it('{name}', () => {{ expect(kind).toBe('{want}'); }});\n"
                ),
            );
        }
        let r = turbo_test(&p.dir, &["--jobs", "1"], &[]);
        assert!(
            r.stdout.contains("Tests  3 passed (3)"),
            "esbuild={esbuild}\n{}",
            r.all()
        );
    }
}

/// On a reused isolate a package a file loaded under one condition set is not served to a file
/// of the other environment: node, then DOM, then node again on one worker, each through a
/// package that imports a `{ browser, default }` dependency. The config's `resolve.conditions`
/// (`browser`) is the DOM file's alone, so the two sets differ. It reaches the dependency through
/// the inlined `wrap` only: inside `ext`, which vitest leaves to Node, the DOM file gets the
/// default build too (vitest 5.1.2).
#[test]
fn reused_isolate_does_not_share_packages_across_condition_sets() {
    let p = Project::new("cond-reuse-env");
    write_env_packages(&p, false);
    p.file(
        "node_modules/wrap/package.json",
        r#"{"name":"wrap","type":"module","exports":"./index.js"}"#,
    );
    p.file(
        "node_modules/wrap/index.js",
        "export { kind } from 'envpkg';\n",
    );
    p.file(
        "node_modules/ext/package.json",
        r#"{"name":"ext","type":"module","exports":"./index.js"}"#,
    );
    p.file(
        "node_modules/ext/index.js",
        "export { kind } from 'envpkg';\n",
    );
    p.file(
        "vitest.config.mjs",
        "export default { resolve: { conditions: ['browser'] }, test: { server: { deps: { inline: ['wrap'] } } } };\n",
    );
    for (name, env, want) in [
        ("a-node", "node", "default"),
        ("b-dom", "jsdom", "browser"),
        ("c-node", "node", "default"),
    ] {
        p.file(
            &format!("{name}.test.ts"),
            &format!(
                "// @vitest-environment {env}\nimport {{ expect, it }} from 'vitest';\nimport {{ kind }} from 'wrap';\n\
                 it('{name}', () => {{ expect(kind).toBe('{want}'); }});\n"
            ),
        );
    }
    p.file(
        "d-ext.test.ts",
        "// @vitest-environment jsdom\nimport { expect, it } from 'vitest';\nimport { kind } from 'ext';\n\
         it('d', () => { expect(kind).toBe('default'); });\n",
    );
    let r = turbo_test(&p.dir, &["--jobs", "1"], &[("TURBO_REUSE_ISOLATE", "1")]);
    assert!(r.stdout.contains("Tests  4 passed (4)"), "{}", r.all());
}

/// `envpkg` is `{ browser, default }`; each build exports the name of the condition that picked it. The `browser` build needs a DOM to load.
fn write_env_packages(p: &Project, esbuild: bool) {
    p.file("package.json", "{\"type\":\"module\"}\n");
    if esbuild {
        p.with_esbuild();
    }
    p.file(
        "node_modules/envpkg/package.json",
        r#"{"name":"envpkg","type":"module","exports":{".":{"browser":"./dom.js","default":"./default.js"}}}"#,
    );
    p.file(
        "node_modules/envpkg/dom.js",
        "export const kind = 'browser';\nexport const el = document.createElement('i');\n",
    );
    p.file(
        "node_modules/envpkg/default.js",
        "export const kind = 'default';\n",
    );
}

/// A file in the node environment takes a package's `node` condition (vitest hands node_modules
/// to Node, whose conditions are `node`, `import` / `require`, `default`), before `default`; a
/// package's `module` key is no condition. A DOM file resolves as a browser-like one, as before.
#[test]
fn the_node_condition_is_matched_in_the_node_environment() {
    for esbuild in [true, false] {
        for (env, want) in [("node", "node"), ("jsdom", "default")] {
            let p = Project::new(&format!("cond-node-{esbuild}-{env}"));
            p.file("package.json", "{\"type\":\"module\"}\n");
            if esbuild {
                p.with_esbuild();
            }
            p.file(
                "vitest.config.mjs",
                &format!("export default {{ test: {{ environment: '{env}' }} }}\n"),
            );
            p.file(
                "node_modules/nodepkg/package.json",
                r#"{"name":"nodepkg","exports":{".":{"module":"./module.mjs","node":{"import":"./node.mjs","default":"./node.cjs"},"default":"./default.mjs"}}}"#,
            );
            for (f, v) in [
                ("node.mjs", "export const build = 'node';\n"),
                ("node.cjs", "exports.build = 'node';\n"),
                ("module.mjs", "export const build = 'module';\n"),
                ("default.mjs", "export const build = 'default';\n"),
            ] {
                p.file(&format!("node_modules/nodepkg/{f}"), v);
            }
            p.file(
                "a.test.ts",
                &format!(
                    "import {{ expect, it }} from 'vitest';\nimport {{ build }} from 'nodepkg';\n\
                 it('condition', () => {{ expect(build).toBe('{want}'); }});\n"
                ),
            );
            let r = turbo_test(&p.dir, &[], &[]);
            assert_eq!(r.code, Some(0), "esbuild={esbuild} env={env}\n{}", r.all());
        }
    }
}
