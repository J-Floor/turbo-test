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
