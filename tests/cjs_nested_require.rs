//! A CommonJS package's own `require` parameter (a bundle's module table calls
//! `function (require, module, exports)`) is not the module's `require`: the native dependency
//! bundler must not resolve its relative specifiers against the package's files. The table's
//! module `1` and the sibling file `other.js` differ, so a wrong resolution is visible. Passes
//! under vitest 5.1.2 (the package is externalised and Node runs it as written).
#![cfg(unix)]

mod common;
use common::{json_report, turbo_test, Project};

const MAIN: &str = r#"(function (f) {
  if (typeof exports === "object" && typeof module !== "undefined") { module.exports = f(); }
  else { globalThis.Pkg = f(); }
})(function () {
  var define, module, exports;
  return (function () {
    function load(table, cache, entry) {
      function req(id) {
        if (!cache[id]) {
          var m = cache[id] = { exports: {} };
          table[id][0].call(m.exports, function (name) { return req(table[id][1][name]); }, m, m.exports);
        }
        return cache[id].exports;
      }
      return req(entry);
    }
    return load;
  })()({
    1: [function (require, module, exports) {
      "use strict";
      Object.defineProperty(exports, "__esModule", { value: true });
      exports["default"] = { which: "table" };
    }, {}],
    2: [function (require, module, exports) {
      "use strict";
      var dep = require("./other.js");
      module.exports = { which: dep["default"].which };
    }, { "./other.js": 1 }]
  }, {}, 2);
});
"#;

/// The fixture project; `vite` links the repo's installed packages beside the fixture's, as the
/// Vite config host loads vitest from the project.
fn table_project(name: &str, vite: bool) -> Project {
    let p = Project::new(name);
    p.with_esbuild();
    p.file("package.json", "{\"type\":\"module\"}\n");
    p.file(
        "node_modules/tablepkg/package.json",
        "{\"name\":\"tablepkg\",\"version\":\"1.0.0\",\"main\":\"main.js\"}\n",
    );
    p.file("node_modules/tablepkg/main.js", MAIN);
    p.file(
        "node_modules/tablepkg/other.js",
        "Object.defineProperty(exports, \"__esModule\", { value: true });\nexports.default = { which: \"file\" };\n",
    );
    p.file(
        "table.test.ts",
        "import { test, expect } from 'vitest';\n\
         import pkg from 'tablepkg';\n\
         test('the table resolves its own modules', () => {\n\
           expect(pkg.which).toBe('table');\n\
         });\n",
    );
    if vite {
        let installed = common::repo_root().join("node_modules");
        for entry in std::fs::read_dir(&installed).unwrap() {
            let entry = entry.unwrap();
            let link = p.path("node_modules").join(entry.file_name());
            if !link.exists() {
                std::os::unix::fs::symlink(entry.path(), link).unwrap();
            }
        }
    }
    p
}

fn passes(p: &Project, env: &[(&str, &str)]) {
    let r = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], env);
    let j = json_report(&r);
    assert_eq!(
        (j["numPassedTests"].as_u64(), j["numFailedTests"].as_u64()),
        (Some(1), Some(0)),
        "{}",
        r.all()
    );
}

#[test]
fn a_bundle_tables_own_require_is_not_resolved_against_the_package_files() {
    passes(&table_project("cjs-nested-require", false), &[]);
}

#[test]
fn the_same_table_works_under_the_vite_module_runner() {
    passes(
        &table_project("cjs-nested-require-vite", true),
        &[("TURBO_VITE_MODULES", "1")],
    );
}

#[test]
fn module_require_in_a_package_resolves_like_require_from_its_own_file() {
    for env in ["node", "jsdom"] {
        let p = Project::new(&format!("cjs-module-require-{env}"));
        p.with_esbuild();
        p.file("package.json", "{\"type\":\"module\"}\n");
        p.file(
            "node_modules/modpkg/package.json",
            "{\"name\":\"modpkg\",\"version\":\"1.0.0\",\"main\":\"index.js\"}\n",
        );
        p.file(
            "node_modules/modpkg/index.js",
            "exports.top = module.require('./up.js').v;\nexports.sub = module.require('./sub/inner.js').v;\nexports.bare = typeof module.require('node:path').join;\n",
        );
        p.file("node_modules/modpkg/up.js", "exports.v = 'up';\n");
        p.file(
            "node_modules/modpkg/sub/inner.js",
            "exports.v = module.require('../up.js').v + '+inner';\n",
        );
        p.file(
            "mod.test.ts",
            "import { test, expect } from 'vitest';\n\
             import { top, sub, bare } from 'modpkg';\n\
             test('module.require is require', () => {\n\
               expect([top, sub, bare]).toEqual(['up', 'up+inner', 'function']);\n\
             });\n",
        );
        p.file(
            "vitest.config.mjs",
            &format!("export default {{ test: {{ environment: '{env}' }} }};\n"),
        );
        let r = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
        let j = json_report(&r);
        assert_eq!(
            (j["numPassedTests"].as_u64(), j["numFailedTests"].as_u64()),
            (Some(1), Some(0)),
            "env={env}\n{}",
            r.all()
        );
    }
}

/// Run `import pkg from 'edgepkg'` over `files` (its `index.js` is the entry) and expect
/// `pkg.v === expected`.
fn package_exports_v(name: &str, files: &[(&str, &str)], expected: &str) {
    let p = Project::new(name);
    p.with_esbuild();
    p.file("package.json", "{\"type\":\"module\"}\n");
    p.file(
        "node_modules/edgepkg/package.json",
        "{\"name\":\"edgepkg\",\"version\":\"1.0.0\",\"main\":\"index.js\"}\n",
    );
    for (path, source) in files {
        p.file(&format!("node_modules/edgepkg/{path}"), source);
    }
    p.file(
        "edge.test.ts",
        &format!(
            "import {{ test, expect }} from 'vitest';\n\
             import pkg from 'edgepkg';\n\
             test('v', () => {{\n  expect(pkg.v).toBe('{expected}');\n}});\n"
        ),
    );
    let r = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
    let j = json_report(&r);
    assert_eq!(
        (j["numPassedTests"].as_u64(), j["numFailedTests"].as_u64()),
        (Some(1), Some(0)),
        "{}",
        r.all()
    );
}

#[test]
fn a_umd_factory_handed_require_resolves_from_its_own_file() {
    // TypeScript's UMD output
    let umd = "(function (factory) {\n\
      if (typeof module === \"object\" && typeof module.exports === \"object\") {\n\
        var v = factory(require, exports); if (v !== undefined) module.exports = v;\n\
      }\n\
    })(function (require, exports) { exports.v = require(\"./scanner\").v; });\n";
    package_exports_v(
        "cjs-umd-require",
        &[
            ("index.js", "exports.v = require('./impl/format.js').v;\n"),
            ("impl/format.js", umd),
            ("impl/scanner.js", "exports.v = 'inner';\n"),
            ("scanner.js", "exports.v = 'root';\n"),
        ],
        "inner",
    );
}

#[test]
fn module_require_in_a_bundled_file_resolves_from_that_file() {
    package_exports_v(
        "cjs-module-require-nested",
        &[
            ("index.js", "exports.v = require('./sub/x.js').v;\n"),
            ("sub/x.js", "exports.v = module.require('./y.js').v;\n"),
            ("sub/y.js", "exports.v = 'inner';\n"),
            ("y.js", "exports.v = 'root';\n"),
        ],
        "inner",
    );
}

#[test]
fn module_require_under_a_require_parameter_is_still_the_modules() {
    package_exports_v(
        "cjs-module-require-shadowed",
        &[(
            "index.js",
            "function f(require) { return module.require('node:path'); }\n\
             exports.v = typeof f(null).join;\n",
        )],
        "function",
    );
}

#[test]
fn a_var_require_without_a_value_is_the_modules_require() {
    package_exports_v(
        "cjs-var-require",
        &[
            ("index.js", "exports.v = require('./sub/a.js').v;\n"),
            (
                "sub/a.js",
                "var require;\nexports.v = require('./b.js').v;\n",
            ),
            ("sub/b.js", "exports.v = 'inner';\n"),
            ("b.js", "exports.v = 'root';\n"),
        ],
        "inner",
    );
}
