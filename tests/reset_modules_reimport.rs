//! vi.resetModules() drops app modules held by the ES-module graph loader too (projects without
//! esbuild, and modules with a top-level await), as vitest: the next import runs them again.
#![cfg(unix)]

mod common;
use common::{repo_root, turbo_test, Project};

/// A project with `vi`, `test` and friends as globals, with and without esbuild.
fn project(name: &str, esbuild: bool) -> Project {
    let p = Project::new(name);
    if esbuild {
        p.with_esbuild();
    }
    p.file("package.json", r#"{"type":"module"}"#);
    p
}

/// Run with the config read from its text, then as the project's own Vite host evaluates it
/// (`TURBO_VITE_HOST=1`), with the repo's installed Vitest beside the fixture's packages.
fn assert_passes(p: &Project) {
    assert_passes_with(p, &[]);
    std::fs::create_dir_all(p.path("node_modules")).unwrap();
    for entry in std::fs::read_dir(repo_root().join("node_modules")).unwrap() {
        let entry = entry.unwrap();
        let link = p.path("node_modules").join(entry.file_name());
        if !link.exists() {
            std::os::unix::fs::symlink(entry.path(), link).unwrap();
        }
    }
    assert_passes_with(p, &[("TURBO_VITE_HOST", "1")]);
}

fn assert_passes_with(p: &Project, env: &[(&str, &str)]) {
    let r = turbo_test(&p.dir, &["--jobs", "1", "--no-isolate"], env);
    assert_eq!(r.code, Some(0), "{env:?}\n{}", r.all());
}

const GRAPH_TEST: &str = r#"import { leaf } from './leaf';

const g = globalThis as any;
const h = vi.hoisted(() => ({ factories: 0 }));
vi.mock('./dep', () => { h.factories++; return { run: () => 'mock' }; });
beforeEach(() => { vi.resetModules(); g.ran = []; });
const ran = () => g.ran.splice(0).sort().join();

test('a static graph runs again, a package does not', async () => {
  const first: any = await import('./top');
  expect(ran()).toBe('leaf,top');
  vi.resetModules();
  const second: any = await import('./top');
  expect(ran()).toBe('leaf,top');
  expect(second).not.toBe(first);
  expect(second.leaf).not.toBe(first.leaf);
  expect(second.tag).toBe(first.tag);
  // the test file keeps the instance it imported
  expect((await import('./leaf') as any).leaf).not.toBe(leaf);
});

test('a cycle runs again', async () => {
  const first: any = await import('./a');
  vi.resetModules();
  const second: any = await import('./a');
  expect(ran()).toBe('a,a,b,b');
  expect(second.a).not.toBe(first.a);
  expect(second.viaB()).toBe('b');
});

test('a module that threw runs again', async () => {
  g.ok = false;
  await expect(import('./boom')).rejects.toThrow('boom');
  vi.resetModules();
  g.ok = true;
  expect((await import('./boom') as any).fine).toBe(1);
});

test('the mock factory result is kept', async () => {
  const first: any = await import('./user');
  vi.resetModules();
  const second: any = await import('./user');
  expect(second).not.toBe(first);
  expect(second.run).toBe(first.run);
  expect(h.factories).toBe(1);
});
"#;

#[test]
fn a_reset_reruns_the_es_module_graph() {
    let p = project("reset-graph", false);
    p.file("a.ts", "import { b } from './b'; (globalThis as any).ran?.push('a'); export const a = () => 'a'; export const viaB = () => b();\n");
    p.file("b.ts", "import { a } from './a'; (globalThis as any).ran?.push('b'); export const b = () => 'b'; export const viaA = () => a();\n");
    p.file(
        "boom.ts",
        "if (!(globalThis as any).ok) throw new Error('boom'); export const fine = 1;\n",
    );
    p.file("dep.ts", "export const run = () => 'real';\n");
    p.file(
        "leaf.ts",
        "(globalThis as any).ran?.push('leaf'); export const leaf = {};\n",
    );
    p.file("top.ts", "import { leaf } from './leaf'; import { tag } from 'ext'; (globalThis as any).ran?.push('top'); export { leaf, tag };\n");
    p.file("user.ts", "import { run } from './dep'; export { run };\n");
    p.file("node_modules/ext/index.js", "export const tag = {};\n");
    p.file(
        "node_modules/ext/package.json",
        r#"{"name":"ext","type":"module","main":"index.js"}"#,
    );
    // two files sharing one isolate: the second starts from what the first left
    p.file("a.test.ts", GRAPH_TEST);
    p.file("z.test.ts", GRAPH_TEST);
    assert_passes(&p);
}

#[test]
fn an_import_pending_across_a_reset_is_not_reused() {
    for esbuild in [false, true] {
        let p = project("reset-pending", esbuild);
        p.file(
            "p.test.ts",
            r#"test('a pending import is not reused after a reset', async () => {
  const g = globalThis as any;
  g.release = [];
  const first = import('./slow');
  await vi.waitFor(() => expect(g.release).toHaveLength(1));
  vi.resetModules();
  const second = import('./slow');
  await vi.waitFor(() => expect(g.release).toHaveLength(2));
  g.release.forEach((done: () => void) => done());
  expect(((await second) as any).slow).not.toBe(((await first) as any).slow);
});
"#,
        );
        p.file(
            "slow.ts",
            r#"const g = globalThis as any;
await new Promise<void>((done) => g.release.push(done));
export const slow = {};
"#,
        );
        assert_passes(&p);
    }
}

#[test]
fn import_actual_of_a_mocked_module_runs_again_after_a_reset() {
    for esbuild in [false, true] {
        let p = project("reset-actual", esbuild);
        p.file("dep.ts", "export const id = {};\n");
        p.file(
            "x.test.ts",
            r#"vi.mock('./dep', () => ({ id: 'mock' }));

test('importActual runs the real module again after a reset', async () => {
  const first: any = await vi.importActual('./dep');
  expect(((await vi.importActual('./dep')) as any).id).toBe(first.id);
  vi.resetModules();
  expect(((await vi.importActual('./dep')) as any).id).not.toBe(first.id);
  expect(((await import('./dep')) as any).id).toBe('mock');
});
"#,
        );
        assert_passes(&p);
    }
}

/// An `import()` of a module that is still running waits for its body; a reset in between must
/// not leave it unsettled, in this file or in the next one of the reused isolate.
#[test]
fn an_import_of_a_running_module_settles_across_a_reset() {
    for esbuild in [false, true] {
        let p = project("reset-running", esbuild);
        p.file(
            "self.ts",
            "const g = globalThis as any;\nexport const v = 1;\ng.again ??= import('./self');\ng.vi.resetModules();\n",
        );
        let test = r#"test('the import of the running module settles', async () => {
  // (the import comes after the reset, so it runs the module again: only the first may import)
  (globalThis as any).again = undefined;
  const first: any = await import('./self');
  const again: any = await (globalThis as any).again;
  expect([first.v, again.v]).toEqual([1, 1]);
});
"#;
        p.file("a.test.ts", test);
        p.file("z.test.ts", test);
        assert_passes(&p);
    }
}
