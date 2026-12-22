//! An `import()` the application makes while a mock's factory is running gets the mock, as in
//! Vitest, and never the real module. Expected values are Vitest's.
#![cfg(unix)]

mod common;
use common::{json_report, turbo_test, Project};

const ENVIRONMENTS: [&str; 3] = ["node", "jsdom", "happy-dom"];

fn run(
    name: &str,
    environment: &str,
    files: &[(&str, &str)],
) -> (Option<i32>, serde_json::Value, String) {
    run_in(&Project::new(name), environment, files)
}

fn run_in(
    p: &Project,
    environment: &str,
    files: &[(&str, &str)],
) -> (Option<i32>, serde_json::Value, String) {
    p.file("package.json", r#"{"name":"mock-cycle","type":"module"}"#);
    let config = format!("export default {{ test: {{ environment: '{environment}' }} }};\n");
    p.file("vitest.config.mjs", &config);
    for (rel, contents) in files {
        p.file(rel, contents);
    }
    let r = turbo_test(&p.dir, &["--reporter", "json"], &[]);
    (r.code, json_report(&r), r.all())
}

fn passes(name: &str, files: &[(&str, &str)]) {
    for environment in ENVIRONMENTS {
        let (code, report, all) = run(name, environment, files);
        assert_eq!(code, Some(0), "{environment}: {all}");
        assert_eq!(report["numPassedTests"], 1, "{environment}: {all}");
    }
}

const A: &str = r#"export const p = import('./b');
export const x = 1;
"#;
const B: &str = r#"import { x } from './a';
export const y = x + 1;
"#;

#[test]
fn a_partial_mock_applies_when_the_original_imports_its_importer() {
    passes(
        "mock-cycle-partial",
        &[
            ("a.ts", A),
            ("b.ts", B),
            (
                "t.test.ts",
                r#"import { it, expect, vi } from 'vitest';
vi.mock('./b', async (importOriginal) => { const o = await importOriginal<any>(); return { y: o.y * 10 }; });
it('partial', async () => { const a = await import('./a'); expect((await a.p).y).toBe(20); expect(((await import('./b')) as any).y).toBe(20); });
"#,
            ),
        ],
    );
}

#[test]
fn a_factory_without_import_original_is_applied_in_the_cycle() {
    passes(
        "mock-cycle-full",
        &[
            ("a.ts", A),
            ("b.ts", B),
            (
                "t.test.ts",
                r#"import { it, expect, vi } from 'vitest';
vi.mock('./b', async () => { const a: any = await import('./a'); return { y: a.x + 100 }; });
it('full', async () => { const a = await import('./a'); expect(((await a.p) as any).y).toBe(101); });
"#,
            ),
        ],
    );
}

#[test]
fn a_factory_importing_the_cycle_gets_its_own_mock_applied() {
    passes(
        "mock-cycle-third",
        &[
            (
                "a.ts",
                r#"export const x = 1;
export const p = import('./m');
"#,
            ),
            ("b.ts", B),
            (
                "m.ts",
                r#"export const z = 0;
"#,
            ),
            (
                "t.test.ts",
                r#"import { it, expect, vi } from 'vitest';
vi.mock('./m', async () => { const b = await import('./b'); return { z: b.y }; });
it('third', async () => { const a = await import('./a'); expect((await a.p).z).toBe(2); });
"#,
            ),
        ],
    );
}

#[test]
fn a_do_mock_factory_is_applied_in_the_cycle() {
    passes(
        "mock-cycle-domock",
        &[
            ("a.ts", A),
            ("b.ts", B),
            (
                "t.test.ts",
                r#"import { it, expect, vi } from 'vitest';
it('domock', async () => { vi.doMock('./b', async (importOriginal) => ({ y: ((await importOriginal()) as any).y * 10 })); const a = await import('./a'); expect([((await a.p) as any).y, ((await import('./b')) as any).y]).toEqual([20, 20]); });
"#,
            ),
        ],
    );
}

#[test]
fn an_automock_is_applied_in_the_cycle() {
    passes(
        "mock-cycle-auto",
        &[
            ("a.ts", A),
            (
                "b.ts",
                r#"import { x } from './a';
export const f = () => x + 1;
"#,
            ),
            (
                "t.test.ts",
                r#"import { it, expect, vi } from 'vitest';
vi.mock('./b');
it('auto', async () => { const a = await import('./a'); expect(vi.isMockFunction(((await a.p) as any).f)).toBe(true); });
"#,
            ),
        ],
    );
}

#[test]
fn a_factory_waiting_for_an_import_of_its_own_mock_gets_the_original() {
    // the factory awaits a.ts, whose top-level await is an import of the module being mocked
    passes(
        "mock-cycle-stuck",
        &[
            ("a.ts", "export const m = await import('./b');\n"),
            ("b.ts", "export const y = 2;\n"),
            (
                "t.test.ts",
                "import { it, expect, vi } from 'vitest';\n\
                 vi.mock('./b', async () => { const a = await import('./a'); return { y: a.m.y + 1 }; });\n\
                 it('stuck', async () => { expect((await import('./b')).y).toBe(3); });\n",
            ),
        ],
    );
}

// helpers of helpers, a lazy import and vi.importActual, for two factories at once
const HELPER: &str = r#"import { vi } from 'vitest';
import { load } from './deeper';
export const real = () => import('./b');
export const other = async () => { await 0; return load(); };
export const actual = () => vi.importActual('./b');
"#;

const HELPED: &str = r#"import { it, expect, vi } from 'vitest';
vi.mock('./b', async () => {
  const h = await import('./h');
  return { y: ((await h.real()) as any).y * 10, z: ((await h.actual()) as any).y };
});
vi.mock('./c', async () => {
  const h = await import('./h');
  return { y: ((await h.other()) as any).y * 100 };
});
it('helpers', async () => {
  const [b, c]: any[] = await Promise.all([import('./b'), import('./c')]);
  expect([b.y, b.z, c.y]).toEqual([20, 2, 300]);
});
"#;

#[test]
fn a_helper_a_factory_calls_gets_the_original() {
    passes(
        "mock-cycle-helper",
        &[
            ("b.ts", "export const y = 2;\n"),
            ("c.ts", "export const y = 3;\n"),
            ("deeper.ts", "export const load = () => import('./c');\n"),
            ("h.ts", HELPER),
            ("t.test.ts", HELPED),
        ],
    );
}

#[test]
fn a_module_left_unmocked_is_not_waited_for() {
    // b.ts fails to load, so the automock leaves it alone: importing it reports its own error
    passes(
        "mock-cycle-unmocked",
        &[
            ("b.ts", "throw new Error('broken b');\n"),
            (
                "t.test.ts",
                "import { it, expect, vi } from 'vitest';\n\
                 it('unmocked', async () => { vi.doMock('./b'); await expect(import('./b')).rejects.toThrow('broken b'); }, 3000);\n",
            ),
        ],
    );
}

#[test]
fn an_import_of_a_mock_that_never_comes_fails_naming_both_modules() {
    // b's factory never finishes; a.ts, which m's factory loads, is not part of a cycle with it.
    // Factories settle in the order of their calls, so m's comes first.
    let files = [
        ("a.ts", "export const value = await import('./b');\n"),
        ("b.ts", "export const y = 2;\n"),
        ("m.ts", "export const z = 0;\n"),
        (
            "t.test.ts",
            "import { it, vi } from 'vitest';\n\
             vi.mock('./m', async () => { await import('./a'); return { z: 1 }; });\n\
             vi.mock('./b', async () => { await new Promise(() => {}); return { y: 3 }; });\n\
             it('never', async () => { await import('./m'); });\n",
        ),
    ];
    let (code, _, all) = run("mock-cycle-never", "node", &files);
    assert_eq!(code, Some(1), "{all}");
    assert!(all.contains("which never finished"), "{all}");
    assert!(all.contains("b.ts") && all.contains("a.ts"), "{all}");
}

#[test]
fn a_factory_that_never_finishes_holds_up_no_other_mock() {
    let files = [
        ("b.ts", "export const y = 2;\n"),
        ("m.ts", "export const z = 0;\n"),
        (
            "t.test.ts",
            "import { it, expect, vi } from 'vitest';\n\
             vi.mock('./b', async () => { await new Promise(() => {}); return { y: 3 }; });\n\
             vi.mock('./m', async () => ({ z: 1 }));\n\
             it('later', async () => { expect((await import('./m')).z).toBe(1); });\n",
        ),
    ];
    passes("mock-cycle-held-up", &files);
    let test = "import { it, vi } from 'vitest';\n\
                vi.mock('./b', async () => { await new Promise(() => {}); return { y: 3 }; });\n\
                it('stuck', async () => { await import('./b'); });\n";
    let (code, _, all) = run("mock-cycle-held", "node", &[files[0], ("t.test.ts", test)]);
    assert_eq!(code, Some(1), "{all}");
    assert!(all.contains("which never finished"), "{all}");
}

#[test]
fn a_callback_of_the_factory_imports_the_original() {
    let test = r#"import { it, expect, vi } from 'vitest';
vi.mock('./b', async () => {
  const o = await new Promise<any>((done, fail) => { setTimeout(() => { import('./b').then(done, fail); }, 5); });
  return { y: o.y + 1 };
});
it('later', async () => { expect(((await import('./b')) as any).y).toBe(3); });
"#;
    let files = [("b.ts", "export const y = 2;\n"), ("t.test.ts", test)];
    passes("mock-cycle-callback", &files);
}

#[test]
fn a_factory_that_needs_the_files_scope_holds_up_no_import() {
    let test = r#"import { it, expect, vi } from 'vitest';
import { h } from './helper';
vi.mock('./b', () => ({ y: h() }));
vi.mock('./m', async () => { const a = await import('./a'); return { z: a.v }; });
it('loads', async () => { expect(((await import('./m')) as any).z).toBe(1); expect(((await import('./b')) as any).y).toBe(7); });
"#;
    let files = [
        ("helper.ts", "export const h = () => 7;\n"),
        ("b.ts", "export const y = 2;\n"),
        ("a.ts", "await import('./b');\nexport const v = 1;\n"),
        ("m.ts", "export const z = 0;\n"),
        ("t.test.ts", test),
    ];
    // (without esbuild a factory cannot read the file's imports this early: a gap of its own)
    for environment in ENVIRONMENTS {
        let p = Project::new("mock-cycle-scope");
        p.with_esbuild();
        let (code, report, all) = run_in(&p, environment, &files);
        assert_eq!(code, Some(0), "{environment}: {all}");
        assert_eq!(report["numPassedTests"], 1, "{environment}: {all}");
    }
}

#[test]
fn an_unfinished_factory_does_not_reach_the_next_file() {
    let first = "import { it, vi } from 'vitest';\n\
        it('leaves one', () => { vi.doMock('./b', async () => { await new Promise(() => {}); return {}; }); });\n";
    let second = "import { it, expect } from 'vitest';\n\
        it('is not mocked', async () => { expect((await import('./b')).y).toBe(2); });\n";
    for isolate in ["--isolate", "--no-isolate"] {
        let p = Project::new(&format!("mock-cycle-next{isolate}"));
        p.file("package.json", r#"{"name":"mock-cycle","type":"module"}"#);
        p.file("b.ts", "export const y = 2;\n");
        p.file("a.test.ts", first);
        p.file("z.test.ts", second);
        let args = ["--jobs", "1", isolate, "--reporter", "json"];
        let run = turbo_test(&p.dir, &args, &[]);
        assert_eq!(json_report(&run)["numPassedTests"], 2, "{}", run.all());
    }
}

/// Each factory waits for the next one's mock; the last one waits for the first, which is not
/// there yet, and gets the original.
#[test]
fn factories_that_wait_for_each_other_end_with_the_original() {
    passes(
        "mock-ring-two",
        &[
            (
                "m0.ts",
                r#"export const v = 'o0';
"#,
            ),
            (
                "m1.ts",
                r#"export const v = 'o1';
"#,
            ),
            (
                "t.test.ts",
                r#"import { it, expect, vi } from 'vitest';
vi.mock('./m0', async (io) => { const o = await io<any>(); const n: any = await import('./m1'); return { v: 'm0(' + o.v + ',' + n.v + ')' }; });
vi.mock('./m1', async (io) => { const o = await io<any>(); const n: any = await import('./m0'); return { v: 'm1(' + o.v + ',' + n.v + ')' }; });
it('ring', async () => { const all = [];
all.push(((await import('./m0')) as any).v);
all.push(((await import('./m1')) as any).v);
expect(all.join(' ')).toBe('m0(o0,m1(o1,o0)) m1(o1,o0)'); });
"#,
            ),
        ],
    );
    passes(
        "mock-ring-three",
        &[
            (
                "m0.ts",
                r#"export const v = 'o0';
"#,
            ),
            (
                "m1.ts",
                r#"export const v = 'o1';
"#,
            ),
            (
                "m2.ts",
                r#"export const v = 'o2';
"#,
            ),
            (
                "t.test.ts",
                r#"import { it, expect, vi } from 'vitest';
vi.mock('./m0', async (io) => { const o = await io<any>(); const n: any = await import('./m1'); return { v: 'm0(' + o.v + ',' + n.v + ')' }; });
vi.mock('./m1', async (io) => { const o = await io<any>(); const n: any = await import('./m2'); return { v: 'm1(' + o.v + ',' + n.v + ')' }; });
vi.mock('./m2', async (io) => { const o = await io<any>(); const n: any = await import('./m0'); return { v: 'm2(' + o.v + ',' + n.v + ')' }; });
it('ring', async () => { const all = [];
all.push(((await import('./m0')) as any).v);
all.push(((await import('./m1')) as any).v);
all.push(((await import('./m2')) as any).v);
expect(all.join(' ')).toBe('m0(o0,m1(o1,m2(o2,o0))) m1(o1,m2(o2,o0)) m2(o2,o0)'); });
"#,
            ),
        ],
    );
}

#[test]
fn factories_that_wait_for_each_other_through_module_bodies_end_too() {
    passes(
        "mock-ring-bodies",
        &[
            (
                "b.ts",
                r#"export const v = 'b';
"#,
            ),
            (
                "c.ts",
                r#"export const v = 'c';
"#,
            ),
            (
                "usec.ts",
                r#"const c: any = await import('./c'); export const u = 'c:' + c.v;
"#,
            ),
            (
                "useb.ts",
                r#"const b: any = await import('./b'); export const u = 'b:' + b.v;
"#,
            ),
            (
                "t.test.ts",
                r#"import { it, expect, vi } from 'vitest';
vi.mock('./b', async () => { const m = await import('./usec'); return { v: 'mb(' + m.u + ')' }; });
vi.mock('./c', async () => { const m = await import('./useb'); return { v: 'mc(' + m.u + ')' }; });
it('tla', async () => { const b: any = await import('./b'); const c: any = await import('./c'); expect(b.v + ' ' + c.v).toBe('mb(c:mc(b:b)) mc(b:b)'); });
"#,
            ),
        ],
    );
}
