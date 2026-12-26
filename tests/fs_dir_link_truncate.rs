//! fs.opendirSync / opendir / Dir, linkSync and truncateSync, with their callback and promise
//! forms. All of them are in Node 22 (opendir 12.12), so none is gated by `--node-features`.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

const FS_CASES: &str = r#"
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsdir-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'x');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'c.txt'), 'y');
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const codeOf = (f) => { try { f(); } catch (e) { return e.name + ' ' + e.code; } return 'returned'; };
const call = (fn, ...args) => new Promise((resolve) => fn(...args, (...result) => resolve(result)));

test('opendirSync hands out Dirents one by one, then null', () => {
  const d = fs.opendirSync(dir);
  expect(d).toBeInstanceOf(fs.Dir);
  expect(d.path).toBe(dir);
  const seen = [];
  for (let e = d.readSync(); e; e = d.readSync()) seen.push([e.name, e.isDirectory(), e.parentPath]);
  expect(seen.sort()).toEqual([['a.txt', false, dir], ['b.txt', false, dir], ['sub', true, dir]]);
  expect(d.readSync()).toBeNull();
  d.closeSync();
});

test('a Dir has what the folder holds at the first read', () => {
  const [one, gone] = [fs.opendirSync(dir), path.join(dir, 'sub')];
  fs.writeFileSync(path.join(dir, 'new.txt'), '');
  const names = [];
  for (let e = one.readSync(); e; e = one.readSync()) names.push(e.name);
  expect(names).toContain('new.txt');
  one.closeSync();
  const two = fs.opendirSync(gone);
  fs.renameSync(gone, gone + '2');
  expect(two.readSync().name).toBe('c.txt');
  two.closeSync();
  expect(codeOf(() => fs.opendirSync(gone))).toBe('Error ENOENT');
});

test('a recursive Dir lists a link to a folder and does not follow it', () => {
  fs.symlinkSync(dir, path.join(dir, 'sub', 'loop'));
  const d = fs.opendirSync(dir, { recursive: true });
  const seen = [];
  for (let e = d.readSync(); e; e = d.readSync()) seen.push([e.name, e.parentPath, e.isDirectory()]);
  d.closeSync();
  const sub = path.join(dir, 'sub');
  expect(seen.sort()).toEqual([['a.txt', dir, false], ['b.txt', dir, false], ['c.txt', sub, false], ['loop', sub, false], ['sub', dir, true]]);
});

test('a closed Dir throws ERR_DIR_CLOSED, sync and async', async () => {
  const d = fs.opendirSync(dir);
  d.closeSync();
  expect(codeOf(() => d.readSync())).toBe('Error ERR_DIR_CLOSED');
  expect(codeOf(() => d.closeSync())).toBe('Error ERR_DIR_CLOSED');
  await expect(d.read()).rejects.toMatchObject({ code: 'ERR_DIR_CLOSED' });
  await expect(d.close()).rejects.toMatchObject({ code: 'ERR_DIR_CLOSED' });
  expect(codeOf(() => d.read(() => {}))).toBe('Error ERR_DIR_CLOSED');
});

test('Dir.read and Dir.close take a callback or return a promise', async () => {
  const d = fs.opendirSync(dir);
  const order = [];
  const first = new Promise((resolve) => d.read((err, e) => { order.push('callback'); resolve([err, e.name]); }));
  order.push('sync');
  const [error, name] = await first;
  expect(error).toBeNull();
  expect(order).toEqual(['sync', 'callback']);
  expect([name, (await d.read()).name, (await d.read()).name].sort()).toEqual(['a.txt', 'b.txt', 'sub']);
  expect(await call((cb) => d.close(cb))).toEqual([null]);
  const e = fs.opendirSync(dir);
  expect(codeOf(() => e.read('nope'))).toBe('TypeError ERR_INVALID_ARG_TYPE');
  await e.close();
});

test('a Dir is an async iterable that closes itself', async () => {
  const d = fs.opendirSync(dir);
  const names = [];
  for await (const e of d) names.push(e.name);
  expect(names.sort()).toEqual(['a.txt', 'b.txt', 'sub']);
  expect(codeOf(() => d.readSync())).toBe('Error ERR_DIR_CLOSED');
  const early = fs.opendirSync(dir);
  for await (const e of early) { expect(names).toContain(e.name); break; }
  expect(codeOf(() => early.closeSync())).toBe('Error ERR_DIR_CLOSED');
});

test('a Dir closes with using: Symbol.dispose and Symbol.asyncDispose', async () => {
  const d = fs.opendirSync(dir);
  d[Symbol.dispose]();
  expect(codeOf(() => d.readSync())).toBe('Error ERR_DIR_CLOSED');
  const e = fs.opendirSync(dir);
  await e[Symbol.asyncDispose]();
  expect(codeOf(() => e.readSync())).toBe('Error ERR_DIR_CLOSED');
  // one that is closed already, by a loop for example
  expect(e[Symbol.dispose]()).toBeUndefined();
  expect(await e[Symbol.asyncDispose]()).toBeUndefined();
  expect((await call((cb) => e.close(cb)))[0].code).toBe('ERR_DIR_CLOSED');
  const names = [];
  for await (const entry of fs.opendirSync(dir).entries()) names.push(entry.name);
  expect(names).toContain('a.txt');
  const loop = async () => { const f = fs.opendirSync(dir); for await (const entry of f) { f.closeSync(); break; } };
  await expect(loop()).rejects.toMatchObject({ code: 'ERR_DIR_CLOSED' });
  expect(fs.Dir.prototype.entries).toBe(fs.Dir.prototype[Symbol.asyncIterator]);
});

test('opendir callback and fs.promises.opendir', async () => {
  const [err, d] = await call(fs.opendir, dir);
  expect(err).toBeNull();
  expect(['a.txt', 'b.txt', 'sub']).toContain(d.readSync().name);
  d.closeSync();
  const [err2, d2] = await call(fs.opendir, dir, { recursive: true });
  expect(err2).toBeNull();
  const names = [];
  for await (const e of d2) names.push(path.relative(dir, path.join(e.parentPath, e.name)));
  expect(names.sort()).toEqual(['a.txt', 'b.txt', 'sub', 'sub/c.txt']);
  const d3 = await fs.promises.opendir(dir);
  expect(['a.txt', 'b.txt', 'sub']).toContain(d3.readSync().name);
  d3.closeSync();
  const [err3] = await call(fs.opendir, path.join(dir, 'nope'));
  const nope = path.join(dir, 'nope');
  expect([err3.code, err3.syscall, err3.path]).toEqual(['ENOENT', 'opendir', nope]);
  await expect(fs.promises.opendir(nope)).rejects.toMatchObject({ code: 'ENOENT', path: nope, message: `ENOENT: no such file or directory, opendir '${nope}'` });
});

test('opendirSync errors and options follow Node', () => {
  const missing = path.join(dir, 'nope');
  let error;
  try { fs.opendirSync(missing); } catch (e) { error = e; }
  expect([error.code, error.syscall, error.path, error.errno, error.message]).toEqual(['ENOENT', 'opendir', undefined, -2, 'ENOENT: no such file or directory, opendir']);
  let notDir;
  try { fs.opendirSync(path.join(dir, 'a.txt')); } catch (e) { notDir = e; }
  expect([notDir.code, notDir.syscall, notDir.path, notDir.message]).toEqual(['ENOTDIR', 'opendir', undefined, 'ENOTDIR: not a directory, opendir']);
  expect(codeOf(() => fs.readdirSync(missing))).toBe('Error ENOENT');
  expect(codeOf(() => fs.opendirSync(5))).toBe('TypeError ERR_INVALID_ARG_TYPE');
  expect(codeOf(() => fs.opendirSync(dir, { bufferSize: '1' }))).toBe('TypeError ERR_INVALID_ARG_TYPE');
  expect(codeOf(() => fs.opendirSync(dir, { bufferSize: 0 }))).toBe('RangeError ERR_OUT_OF_RANGE');
  expect(codeOf(() => fs.opendirSync(dir, { bufferSize: 8 }))).toBe('returned');
  expect(codeOf(() => fs.opendirSync(dir, 'utf8'))).toBe('returned');
});

test('linkSync makes a hard link, and fails with Node\'s error', async () => {
  const a = path.join(dir, 'a.txt');
  const b = path.join(dir, 'link.txt');
  fs.linkSync(a, b);
  expect(fs.readFileSync(b, 'utf8')).toBe('hello');
  expect(fs.statSync(a).ino).toBe(fs.statSync(b).ino);
  expect(fs.statSync(a).nlink).toBe(2);
  let error;
  try { fs.linkSync(a, b); } catch (e) { error = e; }
  expect([error.code, error.syscall, error.path, error.dest, error.message]).toEqual(['EEXIST', 'link', a, b, `EEXIST: file already exists, link '${a}' -> '${b}'`]);
  expect(codeOf(() => fs.linkSync(path.join(dir, 'nope'), path.join(dir, 'x')))).toBe('Error ENOENT');
  expect(codeOf(() => fs.linkSync(a))).toBe('TypeError ERR_INVALID_ARG_TYPE');
  expect(codeOf(() => fs.linkSync(5, b))).toBe('TypeError ERR_INVALID_ARG_TYPE');
  expect(await call(fs.link, a, path.join(dir, 'cb.txt'))).toEqual([null]);
  await fs.promises.link(a, path.join(dir, 'p.txt'));
  expect(fs.statSync(a).nlink).toBe(4);
  expect((await call(fs.link, a, b))[0].code).toBe('EEXIST');
});

test('truncateSync shortens, extends with zeros, and clamps a negative length', async () => {
  const a = path.join(dir, 'a.txt');
  fs.truncateSync(a, 2);
  expect(fs.readFileSync(a, 'utf8')).toBe('he');
  fs.truncateSync(a, 4);
  expect(fs.readFileSync(a)).toEqual(Buffer.from([104, 101, 0, 0]));
  fs.truncateSync(a, -3);
  expect(fs.statSync(a).size).toBe(0);
  fs.writeFileSync(a, 'hello');
  fs.truncateSync(a);
  expect(fs.statSync(a).size).toBe(0);
  fs.writeFileSync(a, 'hello');
  const fd = fs.openSync(a, 'r+');
  fs.truncateSync(fd, 1);
  fs.closeSync(fd);
  expect(fs.readFileSync(a, 'utf8')).toBe('h');
});

test('truncate errors, callback and promise forms', async () => {
  const a = path.join(dir, 'a.txt');
  const missing = path.join(dir, 'nope');
  let error;
  try { fs.truncateSync(missing, 1); } catch (e) { error = e; }
  expect([error.code, error.syscall]).toEqual(['ENOENT', 'open']);
  expect(codeOf(() => fs.truncateSync(a, '1'))).toBe('TypeError ERR_INVALID_ARG_TYPE');
  expect(codeOf(() => fs.truncateSync(a, 1.5))).toBe('RangeError ERR_OUT_OF_RANGE');
  expect(codeOf(() => fs.truncateSync(a, 2 ** 53))).toBe('RangeError ERR_OUT_OF_RANGE');
  // the file comes first, but not in the callback form
  expect(codeOf(() => fs.truncateSync(missing, '1'))).toBe('Error ENOENT');
  expect(codeOf(() => fs.truncate(missing, '1', () => {}))).toBe('TypeError ERR_INVALID_ARG_TYPE');
  expect(codeOf(() => fs.truncateSync({}, 1))).toBe('TypeError ERR_INVALID_ARG_TYPE');
  expect(fs.readFileSync(a, 'utf8')).toBe('hello');
  expect(await call(fs.truncate, a, 3)).toEqual([null]);
  expect(fs.readFileSync(a, 'utf8')).toBe('hel');
  expect(await call(fs.truncate, a)).toEqual([null]);
  expect(fs.statSync(a).size).toBe(0);
  fs.writeFileSync(a, 'hello');
  await fs.promises.truncate(a, 2);
  expect(fs.readFileSync(a, 'utf8')).toBe('he');
  expect((await call(fs.truncate, missing, 1))[0].code).toBe('ENOENT');
});
"#;

/// Run the files in a fresh project and assert how many tests pass (and that none fail).
fn run(name: &str, files: &[(&str, &str)], args: &[&str], env: &[(&str, &str)], passed: u64) {
    let p = Project::new(name);
    p.file("package.json", "{}");
    p.file("vitest.config.js", "export default { test: {} };\n");
    for (file, source) in files {
        p.file(file, source);
    }
    let mut all = vec!["--reporter", "json"];
    all.extend_from_slice(args);
    let result = turbo_test(&p.dir, &all, env);
    let report = json_report(&result);
    let counts = (
        report["numPassedTests"].as_u64(),
        report["numFailedTests"].as_u64(),
    );
    assert_eq!(counts, (Some(passed), Some(0)), "{name}:\n{}", result.all());
}

#[test]
fn fs_dir_link_truncate_match_node() {
    run(
        "fs-dir-link-truncate",
        &[("fs.test.js", FS_CASES)],
        &[],
        &[],
        12,
    );
}
