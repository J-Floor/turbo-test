//! `TURBO_VITE_MODULES=1` takes the project's modules through Vite's public API: it does not matter
//! what Vitest calls its own services, and a project that is too old is told so in one sentence.
#![cfg(unix)]

mod common;
use common::{json_report, turbo_test};
#[allow(dead_code)]
mod modes;
use modes::project;

const MODULES: &[(&str, &str)] = &[("TURBO_VITE_MODULES", "1")];
/// Vitest without the services that its own workers use.
const CONFIG: &str = "const hidden = {
  name: 'hidden-services',
  configureVitest({ vitest, project }) {
    for (const owner of [vitest, project]) {
      for (const name of ['_transformService', '_fetcher', '_resolver']) {
        Object.defineProperty(owner, name, { get: () => undefined, set() {} })
      }
    }
  },
}
const virtual = {
  name: 'virtual-colour',
  resolveId: (id) => (id === 'virtual:colour' ? '\\0virtual:colour' : undefined),
  load: (id) => (id === '\\0virtual:colour' ? \"export const colour = 'green'\" : undefined),
}
export default { plugins: [hidden, virtual], test: { server: { deps: { inline: ['shapes'] } } } }
";
const TEST: &str = "import { expect, it, vi } from 'vitest'
import { area } from './lib/area.ts'
import { colour } from 'virtual:colour'
import { sides } from 'shapes'
import plain from 'plainpkg'
vi.mock('./lib/unit.ts', () => ({ unit: 'cm' }))
it('loads modules of the project, of plugins and of packages', () => {
  expect([area(2), colour, sides, plain.kind]).toEqual(['4 cm', 'green', 4, 'commonjs'])
})
it('loads a module by a computed name', async () => {
  const name = 'area'
  expect((await import(`./lib/${name}.ts`)).area).toBe(area)
})
";

#[test]
fn modules_load_without_vitests_own_services() {
    let p = project(
        "vite-public-api",
        &[
            ("vitest.config.mjs", CONFIG),
            ("shapes.test.ts", TEST),
            (
                "lib/area.ts",
                "import { unit } from './unit.ts'\nexport const area = (side: number): string => `${side * side} ${unit}`\n",
            ),
            ("lib/unit.ts", "export const unit: string = 'm'\n"),
            ("node_modules/shapes/package.json", "{ \"main\": \"index.js\" }"),
            ("node_modules/shapes/index.js", "export const sides = 4\n"),
            ("node_modules/plainpkg/package.json", "{ \"main\": \"index.js\" }"),
            ("node_modules/plainpkg/index.js", "module.exports = { kind: 'commonjs' }\n"),
        ],
    );
    let run = turbo_test(&p.dir, &["--reporter", "json"], MODULES);
    assert_eq!(json_report(&run)["numPassedTests"], 2, "{}", run.all());
    assert_eq!(run.code, Some(0), "{}", run.all());
}

#[test]
fn a_project_without_vites_environments_is_told_what_it_needs() {
    let p = common::Project::new("vite-too-old");
    p.file("package.json", "{ \"type\": \"module\" }");
    p.file(
        "node_modules/vitest/package.json",
        "{ \"version\": \"2.1.9\", \"type\": \"module\" }",
    );
    p.file(
        "node_modules/vitest/node_modules/vite/package.json",
        "{ \"version\": \"5.4.0\" }",
    );
    p.file(
        "node_modules/vitest/node/index.js",
        "export const createVitest = async () => ({ projects: [{ vite: { config: {} } }], close() {} })\n",
    );
    p.file("a.test.js", "");
    let run = turbo_test(&p.dir, &[], MODULES);
    let sentence = "TURBO_VITE_MODULES=1 needs Vite 6 and Vitest 3 or later: this project has \
                    Vite 5.4.0 and Vitest 2.1.9 (missing: environments)";
    assert!(run.all().contains(sentence), "{}", run.all());
    assert!(!run.all().contains("TypeError"), "{}", run.all());
    assert_ne!(run.code, Some(0), "{}", run.all());
}
