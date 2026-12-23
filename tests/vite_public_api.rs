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

/// Every file passes, in the first run and in the one that finds the kept modules.
fn passes_twice(name: &str, files: &[(&str, &str)], tests: u64) {
    let mut files = files.to_vec();
    // where the modules are kept
    files.push(("node_modules/.package-lock.json", "{}"));
    let p = project(name, &files);
    for turn in ["first", "second"] {
        let run = turbo_test(&p.dir, &["--reporter", "json"], MODULES);
        let passed = &json_report(&run)["numPassedTests"];
        assert_eq!(passed, tests, "{turn} run: {}", run.all());
        assert_eq!(run.code, Some(0), "{turn} run: {}", run.all());
    }
}

const ONE_TEST: &str = "import { expect, it } from 'vitest'\nit('runs', () => expect(1).toBe(1))\n";

#[test]
fn vitest_stays_the_runners_when_every_package_is_inlined() {
    for (name, option) in [
        ("inline-all", "test: { server: { deps: { inline: true } } }"),
        ("no-external", "ssr: { noExternal: true }"),
    ] {
        let config = format!("export default {{ {option} }}\n");
        let files = [
            ("vitest.config.mjs", config.as_str()),
            ("a.test.js", ONE_TEST),
        ];
        passes_twice(name, &files, 1);
    }
}

#[test]
fn optimized_dependencies_load_in_every_run() {
    let config = "export default { test: { environment: 'jsdom', deps: { optimizer: { \
                  client: { enabled: true, include: ['shapes'] } } } } }\n";
    let test = "import { expect, it } from 'vitest'\nimport { sides } from './sides.js'\n\
                it('has it', () => expect(sides).toBe(4))\n";
    passes_twice(
        "optimized",
        &[
            ("vitest.config.mjs", config),
            ("a.test.js", test),
            ("sides.js", "export { sides } from 'shapes'\n"),
            (
                "node_modules/shapes/package.json",
                "{ \"type\": \"module\", \"main\": \"index.js\" }",
            ),
            ("node_modules/shapes/index.js", "export const sides = 4\n"),
        ],
        1,
    );
}

#[test]
fn defines_and_env_files_reach_the_modules() {
    let config = "process.env.FROM_CONFIG = 'here'
export default { define: { __NAME__: '\"box\"', __SIZE__: { side: 2 }, __CODE__: 'process.env.FROM_CONFIG',
  'import.meta.kind': '\"square\"', 'import.meta.env.DEFINED': '\"yes\"', 'outer.inner': '3' }, test: { env: { OWN: 'own' } } }
";
    let test = "import { expect, it } from 'vitest'
import * as seen from './seen.ts'
it('sees them', () => expect({ ...seen }).toEqual({
  constants: ['box', 2, 'here', 'square', 3],
  env: ['blue', 'test', 'yes', 'own', undefined], flags: [true, false, '/', 'test'] }))
";
    let seen = "declare const __NAME__: string, __SIZE__: { side: number }, __CODE__: string, outer: any
export const constants = [__NAME__, __SIZE__.side, __CODE__, (import.meta as any).kind, outer.inner]
const { VITE_COLOUR, VITE_MODE, DEFINED, OWN, SECRET } = import.meta.env
export const env = [VITE_COLOUR, VITE_MODE, DEFINED, OWN, SECRET]
export const flags = [import.meta.env.DEV, import.meta.env.PROD, import.meta.env.BASE_URL, import.meta.env.MODE]
";
    passes_twice(
        "defines",
        &[
            ("vitest.config.mjs", config),
            ("a.test.ts", test),
            ("seen.ts", seen),
            (".env", "VITE_COLOUR=blue\nSECRET=1\n"),
            (".env.test", "VITE_MODE=test\n"),
        ],
        1,
    );
}

#[test]
fn each_project_gets_the_output_of_its_own_plugin_options() {
    let config = "const mark = (value) => ({ name: 'mark', transform: (code) => code.replace('__MARK__', value) })
const project = (name) => ({ extends: true, plugins: [mark(name)], test: { name, include: [`${name}.test.js`] } })
export default { test: { projects: [project('one'), project('two')] } }
";
    let test = |name: &str| {
        format!("import {{ expect, it }} from 'vitest'\nimport {{ mark }} from './mark.js'\nit('is its own', () => expect(mark).toBe('{name}'))\n")
    };
    passes_twice(
        "own-options",
        &[
            ("vitest.config.mjs", config),
            ("mark.js", "export const mark = '__MARK__'\n"),
            ("one.test.js", &test("one")),
            ("two.test.js", &test("two")),
        ],
        2,
    );
}

#[test]
fn a_module_in_a_data_url_loads_in_every_mode() {
    let test = "import { expect, it } from 'vitest'
const load = (url) => import(url)
it('loads', async () => {
  const url = 'data:text/javascript,import { sep } from \"node:path\"; export default typeof sep; export const url = import.meta.url'
  const module = await load(url)
  expect([module.default, module.url]).toEqual(['string', url])
  expect(await load(url)).toBe(module)
  expect((await load('data:text/javascript;base64,ZXhwb3J0IGNvbnN0IG49MQ==')).n).toBe(1)
})
it('rejects with what the module throws', async () => {
  await expect(load('data:text/javascript,throw new Error(\"thrown\")')).rejects.toThrow('thrown')
})
";
    for mode in modes::MODES {
        let p = project(
            "data-url",
            &[
                ("vitest.config.mjs", "export default {}\n"),
                ("a.test.js", test),
            ],
        );
        modes::passes_in(&p, mode, 2);
    }
}

#[test]
fn clear_cache_removes_the_kept_modules_and_runs_nothing() {
    let p = project(
        "clear-cache",
        &[
            ("node_modules/.package-lock.json", "{}"),
            ("a.test.js", ONE_TEST),
        ],
    );
    let kept = p.path("node_modules/.turbo-test-modules");
    turbo_test(&p.dir, &[], MODULES);
    assert!(kept.is_dir());
    let run = turbo_test(&p.dir, &["--clearCache"], MODULES);
    assert_eq!(run.code, Some(0), "{}", run.all());
    assert!(!kept.exists(), "{}", run.all());
    assert!(!run.all().contains("passed"), "{}", run.all());
}

#[test]
fn defines_that_json_cannot_hold_are_what_they_were() {
    let config = "export default { define: { __UNSET__: JSON.stringify(process.env.NOT_SET_ANYWHERE), __MOST__: Infinity,
  __LEAST__: -0, __NONE__: { inner: undefined, list: [NaN] } } }
";
    let test = "import { expect, it } from 'vitest'
it('has them', () => {
  expect(__UNSET__).toBe(undefined)
  expect([__MOST__, __LEAST__]).toEqual([Infinity, -0])
  expect(__NONE__).toStrictEqual({ inner: undefined, list: [NaN] })
})
";
    passes_twice(
        "defines-no-json",
        &[("vitest.config.mjs", config), ("a.test.js", test)],
        1,
    );
}

#[test]
fn the_mode_of_the_command_line_reaches_the_config_the_env_files_and_the_tests() {
    let config = "export default ({ mode }) => ({ define: { __MODE__: JSON.stringify(mode) } })\n";
    let test = "import { expect, it } from 'vitest'
it('has the mode', () => expect(import.meta.env.MODE).toBe('staging'))
it('has what depends on it', () => {
  expect(process.env.TURBO_MODE).toBeUndefined()
  if (process.env.WITHOUT_VITE) return
  expect(import.meta.env.VITE_PLACE).toBe('stage')
  if (process.env.TURBO_VITE_MODULES) expect(__MODE__).toBe('staging')
})
";
    let p = project(
        "cli-mode",
        &[
            ("vitest.config.mjs", config),
            ("a.test.js", test),
            (".env", "VITE_PLACE=anywhere\n"),
            (".env.staging", "VITE_PLACE=stage\n"),
        ],
    );
    let modes = [
        ("WITHOUT_VITE", "1"),
        ("TURBO_VITE_HOST", "1"),
        ("TURBO_VITE_MODULES", "1"),
    ];
    for env in modes {
        for flags in [&["--mode", "staging"][..], &["--mode=staging"]] {
            let args = [flags, &["--reporter", "json"]].concat();
            let run = turbo_test(&p.dir, &args, &[env]);
            assert_eq!(
                json_report(&run)["numPassedTests"],
                2,
                "{env:?} {flags:?} {}",
                run.all()
            );
        }
    }
}

#[test]
fn clear_cache_can_be_off_and_says_in_one_line_why_it_failed() {
    use std::os::unix::fs::PermissionsExt;
    let p = project(
        "clear-cache-off",
        &[
            ("node_modules/.package-lock.json", "{}"),
            ("a.test.js", ONE_TEST),
        ],
    );
    let run = turbo_test(&p.dir, &["--clearCache=false"], MODULES);
    assert_eq!(run.code, Some(0), "{}", run.all());
    assert!(run.all().contains("1 passed"), "{}", run.all());
    let kept = p.path("node_modules/.turbo-test-modules");
    let lock = |mode| {
        std::fs::set_permissions(&kept, std::fs::Permissions::from_mode(mode)).unwrap();
    };
    lock(0o555);
    if std::fs::write(kept.join("probe"), "").is_ok() {
        return; // the superuser writes everywhere
    }
    let run = turbo_test(&p.dir, &["--clearCache"], MODULES);
    lock(0o755);
    assert_eq!(run.code, Some(1), "{}", run.all());
    let told: Vec<_> = run.stderr.lines().collect();
    assert_eq!(told.len(), 1, "{}", run.all());
    assert!(
        told[0].starts_with("turbo-test: the cache could not be cleared: EACCES"),
        "{}",
        told[0]
    );
}
