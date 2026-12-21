//! fs.readlink, statfs, utimes / futimes / lutimes, chown / fchown / lchown, fs.cp and
//! fs.promises.cp (async filter, preserveTimestamps), and mkdtempDisposable. All are in Node 22
//! except mkdtempDisposable (Node 24.4), which `--node-features 24` turns on. Symlink and
//! descriptor cases are Unix only; the rest also runs on Windows, where libuv's chown family does
//! nothing and statfs / utimes use the Win32 calls.
mod common;
use common::{json_report, turbo_test, Project};

const HEAD: &str = r#"
import fs from 'node:fs';
import path from 'node:path';
let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.cwd(), 'fsmore-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const fail = (f) => { try { f(); } catch (e) { return e; } return null; };
const shape = (e) => e && [e.name, e.code, e.syscall, e.path, e.errno, e.message];
const call = (fn, ...args) => new Promise((resolve) => fn(...args, (...result) => resolve(result)));
const at = (p) => Math.round(fs.statSync(p).atimeMs);
const mt = (p) => Math.round(fs.statSync(p).mtimeMs);
"#;

#[cfg(unix)]
const LINKS: &str = r#"
beforeEach(() => {
  fs.symlinkSync('a.txt', path.join(dir, 'link'));
  fs.symlinkSync('missing', path.join(dir, 'dangling'));
});
"#;

#[cfg(unix)]
const READLINK: &str = r#"
test('readlinkSync returns the target, in the requested encoding', () => {
  const link = path.join(dir, 'link');
  expect(fs.readlinkSync(link)).toBe('a.txt');
  expect(fs.readlinkSync(link, 'utf8')).toBe('a.txt');
  expect(fs.readlinkSync(link, { encoding: 'buffer' })).toEqual(Buffer.from('a.txt'));
  expect(fs.readlinkSync(link, 'buffer')).toBeInstanceOf(Buffer);
  expect(fs.readlinkSync(link, { encoding: 'hex' })).toBe(Buffer.from('a.txt').toString('hex'));
  expect(fs.readlinkSync(link, { encoding: null })).toBe('a.txt');
});

test('readlink fails like Node, and checks its arguments', () => {
  const file = path.join(dir, 'a.txt');
  const gone = path.join(dir, 'nope');
  expect(shape(fail(() => fs.readlinkSync(file)))).toEqual(['Error', 'EINVAL', 'readlink', file, -22, `EINVAL: invalid argument, readlink '${file}'`]);
  expect(shape(fail(() => fs.readlinkSync(gone)))).toEqual(['Error', 'ENOENT', 'readlink', gone, -2, `ENOENT: no such file or directory, readlink '${gone}'`]);
  expect(shape(fail(() => fs.readlinkSync(5)))[1]).toBe('ERR_INVALID_ARG_TYPE');
  expect(shape(fail(() => fs.readlinkSync(file, 5)))[1]).toBe('ERR_INVALID_ARG_TYPE');
  const bad = fail(() => fs.readlinkSync(path.join(dir, 'link'), { encoding: 'bad' }));
  expect([bad.name, bad.code, bad.message]).toEqual(['TypeError', 'ERR_INVALID_ARG_VALUE', "The argument 'encoding' is invalid encoding. Received 'bad'"]);
});

test('readlink callback and promise forms', async () => {
  const link = path.join(dir, 'link');
  expect(await call(fs.readlink, link)).toEqual([null, 'a.txt']);
  expect(await call(fs.readlink, link, { encoding: 'buffer' })).toEqual([null, Buffer.from('a.txt')]);
  expect((await call(fs.readlink, path.join(dir, 'a.txt')))[0].code).toBe('EINVAL');
  expect(await fs.promises.readlink(link)).toBe('a.txt');
  await expect(fs.promises.readlink(path.join(dir, 'nope'))).rejects.toMatchObject({ code: 'ENOENT', syscall: 'readlink' });
  expect(() => fs.readlink(5, () => {})).toThrow(/"path" argument/);
});
"#;

const STATFS: &str = r#"
test('statfsSync returns the filesystem figures as numbers or BigInts', async () => {
  const s = fs.statfsSync(dir);
  expect(Object.keys(s)).toEqual(['type', 'bsize', 'blocks', 'bfree', 'bavail', 'files', 'ffree']);
  for (const key of Object.keys(s)) expect(typeof s[key]).toBe('number');
  expect(s.bsize).toBeGreaterThan(0);
  expect(s.blocks).toBeGreaterThan(0);
  expect(s.bavail).toBeLessThanOrEqual(s.bfree);
  expect(s.bfree).toBeLessThanOrEqual(s.blocks);
  expect(fs.statfsSync(path.join(dir, 'a.txt')).bsize).toBe(s.bsize);
  const big = fs.statfsSync(dir, { bigint: true });
  for (const key of Object.keys(big)) expect(typeof big[key]).toBe('bigint');
  expect([big.type, big.bsize, big.blocks]).toEqual([BigInt(s.type), BigInt(s.bsize), BigInt(s.blocks)]);
  expect(fs.statfsSync(dir, { bigint: false }).bsize).toBe(s.bsize);
  const gone = path.join(dir, 'nope');
  expect(shape(fail(() => fs.statfsSync(gone)))).toEqual(['Error', 'ENOENT', 'statfs', gone, -2, `ENOENT: no such file or directory, statfs '${gone}'`]);
  expect(shape(fail(() => fs.statfsSync(5)))[1]).toBe('ERR_INVALID_ARG_TYPE');
  const [err, value] = await call(fs.statfs, dir, { bigint: true });
  expect([err, typeof value.bsize]).toEqual([null, 'bigint']);
  expect((await call(fs.statfs, gone))[0].code).toBe('ENOENT');
  expect((await fs.promises.statfs(dir)).bsize).toBe(s.bsize);
  expect(typeof (await fs.promises.statfs(dir, { bigint: true })).files).toBe('bigint');
  await expect(fs.promises.statfs(gone)).rejects.toMatchObject({ code: 'ENOENT' });
});
"#;

const TIMES: &str = r#"
test('utimesSync takes seconds, numeric strings and Dates', () => {
  const file = path.join(dir, 'a.txt');
  fs.utimesSync(file, 1000, 2000);
  expect([at(file), mt(file)]).toEqual([1000000, 2000000]);
  fs.utimesSync(file, '3000', '4000');
  expect([at(file), mt(file)]).toEqual([3000000, 4000000]);
  fs.utimesSync(file, 1.5, 2.25);
  expect([at(file), mt(file)]).toEqual([1500, 2250]);
  fs.utimesSync(file, new Date(1500000000123), new Date(1600000000456));
  expect([at(file), mt(file)]).toEqual([1500000000123, 1600000000456]);
});

test('a negative time is now, anything else that is not a time is an error', () => {
  const file = path.join(dir, 'a.txt');
  fs.utimesSync(file, -1, -1);
  expect(Math.abs(mt(file) - Date.now())).toBeLessThan(60000);
  const e = fail(() => fs.utimesSync(file, {}, 1));
  expect([e.name, e.code, e.message]).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "time" argument must be an instance of Date or an Time in seconds. Received an instance of Object']);
  expect(fail(() => fs.utimesSync(file, 1, undefined)).message).toMatch(/Received undefined$/);
  expect(fail(() => fs.utimesSync(file, 'x', 1)).message).toMatch(/Received type string \('x'\)$/);
  expect(fail(() => fs.utimesSync(file, NaN, 1)).code).toBe('ERR_INVALID_ARG_TYPE');
  expect(fail(() => fs.utimesSync(5, 1, 1)).code).toBe('ERR_INVALID_ARG_TYPE');
});

test('an Invalid Date reaches the syscall, which rejects it', () => {
  const file = path.join(dir, 'a.txt');
  fs.utimesSync(file, 10, 20);
  expect(shape(fail(() => fs.utimesSync(file, new Date(NaN), 1)))).toEqual(['Error', 'EINVAL', 'utime', file, -22, `EINVAL: invalid argument, utime '${file}'`]);
  expect(shape(fail(() => fs.lutimesSync(file, 1, new Date(NaN))))[2]).toBe('lutime');
  expect([at(file), mt(file)]).toEqual([10000, 20000]);
});

test('utimes errors name the syscall; lutimes on a file works', async () => {
  const gone = path.join(dir, 'nope');
  const file = path.join(dir, 'a.txt');
  expect(shape(fail(() => fs.utimesSync(gone, 1, 1)))).toEqual(['Error', 'ENOENT', 'utime', gone, -2, `ENOENT: no such file or directory, utime '${gone}'`]);
  expect(shape(fail(() => fs.lutimesSync(gone, 1, 1)))).toEqual(['Error', 'ENOENT', 'lutime', gone, -2, `ENOENT: no such file or directory, lutime '${gone}'`]);
  fs.lutimesSync(file, 7, 8);
  expect([at(file), mt(file)]).toEqual([7000, 8000]);
  expect(await call(fs.utimes, file, 50, 60)).toEqual([null]);
  expect(mt(file)).toBe(60000);
  expect(await call(fs.lutimes, file, 7, 8)).toEqual([null]);
  expect((await call(fs.utimes, gone, 1, 1))[0].syscall).toBe('utime');
  await fs.promises.utimes(file, 70, 80);
  expect(mt(file)).toBe(80000);
  await fs.promises.lutimes(file, 9, 10);
  expect(mt(file)).toBe(10000);
  await expect(fs.promises.utimes(gone, 1, 1)).rejects.toMatchObject({ code: 'ENOENT' });
});
"#;

#[cfg(unix)]
const TIMES_UNIX: &str = r#"
test('times keep libuv\'s microsecond resolution', () => {
  const file = path.join(dir, 'a.txt');
  fs.utimesSync(file, 1.0000019, 2.0000019);
  expect(Math.abs(fs.statSync(file).atimeMs - 1000.001)).toBeLessThan(1e-6);
  expect(Math.abs(fs.statSync(file).mtimeMs - 2000.001)).toBeLessThan(1e-6);
  // before 1970 the seconds borrow from the fraction; stat reports such a time as 0
  fs.utimesSync(file, new Date(-1500), new Date(-2500));
  expect(fs.statSync(file).mtimeMs).toBeLessThanOrEqual(0);
});

test('utimes follows a link, lutimes changes the link itself', () => {
  const file = path.join(dir, 'a.txt');
  const link = path.join(dir, 'link');
  fs.utimesSync(link, 5, 6);
  expect(mt(file)).toBe(6000);
  fs.utimesSync(file, 100, 200);
  fs.lutimesSync(link, 300, 400);
  expect(Math.round(fs.lstatSync(link).mtimeMs)).toBe(400000);
  expect(mt(file)).toBe(200000);
  fs.lutimesSync(path.join(dir, 'dangling'), 5, 6);
  expect(Math.round(fs.lstatSync(path.join(dir, 'dangling')).mtimeMs)).toBe(6000);
  expect(shape(fail(() => fs.utimesSync(path.join(dir, 'dangling'), 1, 1)))[1]).toBe('ENOENT');
});

test('futimesSync and the callback form; its time arguments are named atime and mtime', async () => {
  const file = path.join(dir, 'a.txt');
  const fd = fs.openSync(file, 'r+');
  fs.futimesSync(fd, 10, 20);
  expect([at(file), mt(file)]).toEqual([10000, 20000]);
  expect(await call(fs.futimes, fd, 30, 40)).toEqual([null]);
  expect(mt(file)).toBe(40000);
  expect(fail(() => fs.futimesSync(fd, {}, 1)).message).toMatch(/^The "atime" argument must be an instance of Date/);
  expect(fail(() => fs.futimesSync(fd, 1, {})).message).toMatch(/^The "mtime" argument must be an instance of Date/);
  expect(fail(() => fs.futimesSync(fd, new Date(NaN), 1)).code).toBe('EINVAL');
  fs.closeSync(fd);
  expect(shape(fail(() => fs.futimesSync(fd, 1, 1)))).toEqual(['Error', 'EBADF', 'futime', undefined, -9, 'EBADF: bad file descriptor, futime']);
  expect(fail(() => fs.futimesSync('a', 1, 1)).message).toBe('The "fd" argument must be of type number. Received type string (\'a\')');
  expect((await call(fs.futimes, fd, 1, 1))[0].code).toBe('EBADF');
});

test('FileHandle.utimes and chown work on the descriptor and fail once closed', async () => {
  const file = path.join(dir, 'a.txt');
  const handle = await fs.promises.open(file, 'r+');
  await handle.utimes(11, 22);
  expect([at(file), mt(file)]).toEqual([11000, 22000]);
  await expect(handle.utimes({}, 1)).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_TYPE', message: expect.stringMatching(/^The "atime" argument/) });
  await handle.chown(-1, -1);
  await handle.close();
  await expect(handle.utimes(1, 1)).rejects.toMatchObject({ code: 'EBADF', syscall: 'futime' });
  await expect(handle.chown(1, 1)).rejects.toMatchObject({ code: 'EBADF', syscall: 'fchown' });
});
"#;

const CHOWN: &str = r#"
test('chownSync with the current ids, or -1 to keep them', async () => {
  const file = path.join(dir, 'a.txt');
  const { uid, gid } = fs.statSync(file);
  fs.chownSync(file, uid, gid);
  fs.chownSync(file, -1, -1);
  fs.lchownSync(file, -1, gid);
  expect(await call(fs.chown, file, uid, gid)).toEqual([null]);
  expect(await call(fs.lchown, file, uid, gid)).toEqual([null]);
  await fs.promises.chown(file, uid, gid);
  await fs.promises.lchown(file, -1, -1);
  const stat = fs.statSync(file);
  expect([stat.uid, stat.gid]).toEqual([uid, gid]);
});

test('the chown arguments are checked like Node does', async () => {
  const file = path.join(dir, 'a.txt');
  const e = (...args) => { const err = fail(() => fs.chownSync(file, ...args)); return [err.name, err.code, err.message]; };
  expect(e('a', 1)).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "uid" argument must be of type number. Received type string (\'a\')']);
  expect(e(1.5, 1)).toEqual(['RangeError', 'ERR_OUT_OF_RANGE', 'The value of "uid" is out of range. It must be an integer. Received 1.5']);
  expect(e(-2, 1)[2]).toBe('The value of "uid" is out of range. It must be >= -1 && <= 4294967295. Received -2');
  expect(e(1, 4294967296)[2]).toBe('The value of "gid" is out of range. It must be >= -1 && <= 4294967295. Received 4294967296');
  expect(e(2 ** 40, 1)[2]).toMatch(/Received 1_099_511_627_776$/);
  expect(e(1)[2]).toBe('The "gid" argument must be of type number. Received undefined');
  expect(fail(() => fs.chownSync(5, 1, 1)).code).toBe('ERR_INVALID_ARG_TYPE');
  expect(fail(() => fs.fchownSync('a', 1, 1)).code).toBe('ERR_INVALID_ARG_TYPE');
  await expect(fs.promises.lchown(file, 'x', 1)).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' });
});
"#;

#[cfg(unix)]
const CHOWN_UNIX: &str = r#"
test('chown follows a link, lchown does not', () => {
  const file = path.join(dir, 'a.txt');
  const { uid, gid } = fs.statSync(file);
  fs.chownSync(path.join(dir, 'link'), uid, -1);
  fs.lchownSync(path.join(dir, 'link'), -1, gid);
  fs.lchownSync(path.join(dir, 'dangling'), uid, gid);
  expect(shape(fail(() => fs.chownSync(path.join(dir, 'dangling'), -1, -1)))[1]).toBe('ENOENT');
});

test('chown errors name the syscall', async () => {
  const gone = path.join(dir, 'nope');
  expect(shape(fail(() => fs.chownSync(gone, 1, 1)))).toEqual(['Error', 'ENOENT', 'chown', gone, -2, `ENOENT: no such file or directory, chown '${gone}'`]);
  expect(shape(fail(() => fs.lchownSync(gone, 1, 1)))).toEqual(['Error', 'ENOENT', 'lchown', gone, -2, `ENOENT: no such file or directory, lchown '${gone}'`]);
  expect((await call(fs.chown, gone, 1, 1))[0].syscall).toBe('chown');
  await expect(fs.promises.chown(gone, 1, 1)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('fchownSync and the callback form', async () => {
  const file = path.join(dir, 'a.txt');
  const { uid, gid } = fs.statSync(file);
  const fd = fs.openSync(file, 'r');
  fs.fchownSync(fd, uid, gid);
  expect(await call(fs.fchown, fd, -1, -1)).toEqual([null]);
  fs.closeSync(fd);
  expect(shape(fail(() => fs.fchownSync(fd, 1, 1)))).toEqual(['Error', 'EBADF', 'fchown', undefined, -9, 'EBADF: bad file descriptor, fchown']);
  expect((await call(fs.fchown, fd, 1, 1))[0].code).toBe('EBADF');
});
"#;

#[cfg(windows)]
const CHOWN_WINDOWS: &str = r#"
test('chown, fchown and lchown succeed without doing anything, like libuv on Windows', async () => {
  const gone = path.join(dir, 'nope');
  fs.chownSync(gone, 1, 1);
  fs.lchownSync(gone, 1, 1);
  fs.fchownSync(3, 1, 1);
  await fs.promises.chown(gone, 1, 1);
});
"#;

const CP: &str = r#"
const tree = () => {
  const src = path.join(dir, 'src');
  fs.mkdirSync(path.join(src, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(src, 'a.txt'), 'A');
  fs.writeFileSync(path.join(src, 'b.txt'), 'B');
  fs.writeFileSync(path.join(src, 'sub', 'c.txt'), 'C');
  return src;
};

test('cpSync preserveTimestamps keeps the times of every copied file', () => {
  const src = tree();
  fs.utimesSync(path.join(src, 'a.txt'), 1000, 2000);
  fs.utimesSync(path.join(src, 'sub', 'c.txt'), 3000, 4000);
  // first: reading the source can move its atime (relatime)
  const kept = path.join(dir, 'kept');
  fs.cpSync(src, kept, { recursive: true, preserveTimestamps: true });
  const plain = path.join(dir, 'plain');
  fs.cpSync(src, plain, { recursive: true });
  // CopyFile keeps the times on Windows
  if (process.platform !== 'win32') expect(mt(path.join(plain, 'a.txt'))).not.toBe(2000000);
  // (the atime is the source's after the copy read it, so only the mtime is fixed)
  expect([mt(path.join(kept, 'a.txt')), mt(path.join(kept, 'sub', 'c.txt'))]).toEqual([2000000, 4000000]);
  expect(fs.readFileSync(path.join(kept, 'sub', 'c.txt'), 'utf8')).toBe('C');
});

test('fs.promises.cp copies like cpSync and awaits an async filter', async () => {
  const src = tree();
  fs.utimesSync(path.join(src, 'b.txt'), 5000, 6000);
  const seen = [];
  const filter = async (from, to) => { seen.push(path.relative(src, from)); return !from.endsWith('sub'); };
  const out = path.join(dir, 'out');
  await fs.promises.cp(src, out, { recursive: true, filter, preserveTimestamps: true });
  expect(seen).toEqual(['', 'a.txt', 'b.txt', 'sub']);
  expect(fs.readdirSync(out)).toEqual(['a.txt', 'b.txt']);
  expect(mt(path.join(out, 'b.txt'))).toBe(6000000);
  const all = path.join(dir, 'all');
  await fs.promises.cp(src, all, { recursive: true, filter: (from) => !from.endsWith('b.txt') });
  expect(fs.readdirSync(all)).toEqual(['a.txt', 'sub']);
  expect(fs.readFileSync(path.join(all, 'sub', 'c.txt'), 'utf8')).toBe('C');
  await fs.promises.cp(path.join(src, 'a.txt'), path.join(dir, 'single.txt'));
  expect(fs.readFileSync(path.join(dir, 'single.txt'), 'utf8')).toBe('A');
});

test('the async filter runs while the copy goes on, entry by entry', async () => {
  const src = tree();
  const out = path.join(dir, 'out');
  const states = [];
  const filter = async (from, to) => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    const rel = path.relative(src, from);
    states.push([rel, fs.existsSync(to), fs.existsSync(path.dirname(to)), fs.existsSync(path.join(out, 'a.txt')), fs.existsSync(path.join(out, 'b.txt'))]);
    return true;
  };
  await fs.promises.cp(src, out, { recursive: true, filter });
  expect(states).toEqual([
    ['', false, true, false, false],
    ['a.txt', false, true, false, false],
    ['b.txt', false, true, true, false],
    ['sub', false, true, true, true],
    [path.join('sub', 'c.txt'), false, true, true, true],
  ]);
  expect(fs.readFileSync(path.join(out, 'sub', 'c.txt'), 'utf8')).toBe('C');
});

test('a filter that throws leaves the earlier entries copied', async () => {
  const src = tree();
  const out = path.join(dir, 'out');
  const boom = new Error('boom');
  const filter = async (from) => { if (from.endsWith('b.txt')) throw boom; return true; };
  await expect(fs.promises.cp(src, out, { recursive: true, filter })).rejects.toBe(boom);
  expect(fs.readdirSync(out)).toEqual(['a.txt']);
  const again = path.join(dir, 'again');
  const [error] = await call(fs.cp, src, again, { recursive: true, filter });
  expect(error).toBe(boom);
  expect(fs.readdirSync(again)).toEqual(['a.txt']);
});

test('fs.promises.cp rejects like cpSync, filtered or not', async () => {
  const src = tree();
  await expect(fs.promises.cp(src, path.join(dir, 'x'))).rejects.toMatchObject({ code: 'ERR_FS_EISDIR' });
  await expect(fs.promises.cp(path.join(dir, 'nope'), path.join(dir, 'x'), { filter: async () => true })).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(fs.promises.cp(src, path.join(dir, 'x'), { filter: 5 })).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' });
  await expect(fs.promises.cp(5, path.join(dir, 'x'), { filter: async () => true })).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' });
  await expect(fs.promises.cp(src, path.join(src, 'inside'), { recursive: true })).rejects.toMatchObject({ code: 'ERR_FS_CP_EINVAL' });
});

test('fs.cp checks its arguments in the call, like Node', async () => {
  const src = tree();
  const out = path.join(dir, 'out');
  const message = (f) => { const e = fail(f); return [e.name, e.code, e.message]; };
  expect(message(() => fs.cp(src, out, { filter: 5 }, () => {}))).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "options.filter" property must be of type function. Received type number (5)']);
  expect(message(() => fs.cp(src, out, { recursive: 'yes' }, () => {}))[2]).toBe('The "options.recursive" property must be of type boolean. Received type string (\'yes\')');
  expect(message(() => fs.cp(src, out, 'opts', () => {}))[2]).toBe('The "options" argument must be of type object. Received type string (\'opts\')');
  expect(message(() => fs.cp(src, out, { dereference: true, verbatimSymlinks: true }, () => {}))[1]).toBe('ERR_INCOMPATIBLE_OPTION_PAIR');
  expect(message(() => fs.cp(5, out, {}, () => {}))[2]).toBe('The "src" argument must be of type string or an instance of Buffer or URL. Received type number (5)');
  expect(message(() => fs.cp(src, null, () => {}))[2]).toBe('The "dest" argument must be of type string or an instance of Buffer or URL. Received null');
  expect(message(() => fs.cp(src, out, { filter: 5 }, 5))[2]).toBe('The "cb" argument must be of type function. Received type number (5)');
  expect(message(() => fs.cp(src, out))[2]).toMatch(/"cb" argument/);
  expect(fs.existsSync(out)).toBe(false);
  expect(fail(() => fs.cpSync(src, out, { filter: 5 })).code).toBe('ERR_INVALID_ARG_TYPE');
});

test('fs.cp takes a callback with or without options', async () => {
  const src = tree();
  const out = path.join(dir, 'cb');
  expect(await call(fs.cp, src, out, { recursive: true })).toEqual([null, undefined]);
  expect(fs.readFileSync(path.join(out, 'sub', 'c.txt'), 'utf8')).toBe('C');
  const one = path.join(dir, 'one.txt');
  expect(await call(fs.cp, path.join(src, 'a.txt'), one)).toEqual([null, undefined]);
  expect(fs.readFileSync(one, 'utf8')).toBe('A');
  const [err] = await call(fs.cp, path.join(dir, 'nope'), one);
  expect(err.code).toBe('ENOENT');
  const [err2] = await call(fs.cp, src, path.join(dir, 'dir2'));
  expect(err2.code).toBe('ERR_FS_EISDIR');
  const order = [];
  const done = new Promise((resolve) => fs.cp(src, path.join(dir, 'later'), { recursive: true }, () => { order.push('callback'); resolve(); }));
  order.push('sync');
  await done;
  expect(order).toEqual(['sync', 'callback']);
});
"#;

#[cfg(unix)]
const CP_UNIX: &str = r#"
test('an async filter sees the entries behind a symlink only with dereference', async () => {
  const src = path.join(dir, 'src');
  fs.mkdirSync(path.join(src, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(src, 'a.txt'), 'A');
  fs.writeFileSync(path.join(src, 'sub', 'c.txt'), 'C');
  fs.symlinkSync(path.join(src, 'sub'), path.join(src, 'ln'));
  let copies = 0;
  const names = async (options) => {
    const seen = [];
    const filter = async (from) => { seen.push(path.relative(src, from)); return true; };
    await fs.promises.cp(src, path.join(dir, 'copy' + copies++), { recursive: true, filter, ...options });
    return seen;
  };
  expect(await names({})).toEqual(['', 'a.txt', 'ln', 'sub', 'sub/c.txt']);
  expect(await names({ dereference: true })).toEqual(['', 'a.txt', 'ln', 'ln/c.txt', 'sub', 'sub/c.txt']);
});
"#;

#[cfg(unix)]
const MODES: &str = r#"
const modeOf = (p) => fs.statSync(p).mode & 0o7777;
const withUmask = async (mask, body) => {
  const old = process.umask(mask);
  try { return await body(); } finally { process.umask(old); }
};

test('writeFile and appendFile create files with mode & ~umask, in every form', () => withUmask(0o022, async () => {
  const f = (name) => path.join(dir, name);
  fs.writeFileSync(f('default'), 'x');
  fs.writeFileSync(f('private'), 'x', { mode: 0o600 });
  fs.writeFileSync(f('wide'), 'x', { mode: 0o777 });
  fs.writeFileSync(f('text'), 'x', { mode: '640' });
  fs.appendFileSync(f('appended'), 'x', { mode: 0o640 });
  expect(['default', 'private', 'wide', 'text', 'appended'].map((n) => modeOf(f(n)))).toEqual([0o644, 0o600, 0o755, 0o640, 0o640]);
  fs.writeFileSync(f('private'), 'y', { mode: 0o666 });
  expect(modeOf(f('private'))).toBe(0o600);
  expect(await call(fs.writeFile, f('cb'), 'x', { mode: 0o600 })).toEqual([null]);
  expect(await call(fs.appendFile, f('cb-append'), 'x', { mode: 0o600 })).toEqual([null]);
  await fs.promises.writeFile(f('promise'), 'x', { mode: 0o600 });
  await fs.promises.appendFile(f('promise-append'), 'x', { mode: 0o600 });
  expect(['cb', 'cb-append', 'promise', 'promise-append'].map((n) => modeOf(f(n)))).toEqual([0o600, 0o600, 0o600, 0o600]);
  expect(fail(() => fs.writeFileSync(f('bad'), 'x', { mode: 'rw' })).code).toBe('ERR_INVALID_ARG_VALUE');
  expect(fs.existsSync(f('bad'))).toBe(false);
}));

test('writeFile honours flag, flush and encoding next to mode', () => withUmask(0o022, async () => {
  const f = (name) => path.join(dir, name);
  fs.writeFileSync(f('wx'), 'x', { mode: 0o600, flag: 'wx', flush: true });
  expect(modeOf(f('wx'))).toBe(0o600);
  const exists = fail(() => fs.writeFileSync(f('wx'), 'y', { flag: 'wx' }));
  expect([exists.code, exists.syscall, exists.path, exists.message]).toEqual(['EEXIST', 'open', f('wx'), `EEXIST: file already exists, open '${f('wx')}'`]);
  expect(fs.readFileSync(f('wx'), 'utf8')).toBe('x');
  await fs.promises.writeFile(f('promise'), 'x', { mode: 0o600, flush: true });
  await fs.promises.writeFile(f('promise-wx'), 'x', { mode: 0o600, flag: 'wx', flush: true });
  await expect(fs.promises.writeFile(f('promise-wx'), 'y', { flag: 'wx' })).rejects.toMatchObject({ code: 'EEXIST' });
  expect([modeOf(f('promise')), modeOf(f('promise-wx'))]).toEqual([0o600, 0o600]);
  fs.writeFileSync(f('log'), 'a');
  fs.writeFileSync(f('log'), 'b', { flag: 'a' });
  fs.appendFileSync(f('log'), 'c', { flag: 'a+' });
  expect(fs.readFileSync(f('log'), 'utf8')).toBe('abc');
  fs.appendFileSync(f('log'), 'z', { flag: 'w' });
  expect(fs.readFileSync(f('log'), 'utf8')).toBe('z');
  fs.writeFileSync(f('hex'), 'ff00', 'hex');
  fs.writeFileSync(f('latin1'), 'é', { encoding: 'latin1' });
  fs.writeFileSync(f('bytes'), new Uint8Array([1, 2]), { flush: false });
  expect([fs.readFileSync(f('hex')), fs.readFileSync(f('latin1')), fs.readFileSync(f('bytes'))]).toEqual([Buffer.from([255, 0]), Buffer.from([233]), Buffer.from([1, 2])]);
  const bad = fail(() => fs.writeFileSync(f('flush'), 'x', { flush: 'yes' }));
  expect([bad.code, bad.message]).toEqual(['ERR_INVALID_ARG_TYPE', 'The "options.flush" property must be of type boolean. Received type string (\'yes\')']);
  expect(fs.existsSync(f('flush'))).toBe(false);
}));

test('a stricter umask removes bits from the default file and directory modes', () => withUmask(0o077, () => {
  fs.writeFileSync(path.join(dir, 'plain'), 'x');
  fs.writeFileSync(path.join(dir, 'asked'), 'x', { mode: 0o666 });
  fs.mkdirSync(path.join(dir, 'd1'));
  fs.mkdirSync(path.join(dir, 'd2'), { mode: 0o755 });
  expect([modeOf(path.join(dir, 'plain')), modeOf(path.join(dir, 'asked')), modeOf(path.join(dir, 'd1')), modeOf(path.join(dir, 'd2'))]).toEqual([0o600, 0o600, 0o700, 0o700]);
}));

test('mkdir takes a mode, alone or in options, for every directory it creates', () => withUmask(0, async () => {
  const f = (name) => path.join(dir, name);
  fs.mkdirSync(f('number'), 0o750);
  fs.mkdirSync(f('object'), { mode: 0o700 });
  fs.mkdirSync(f('a/b/c'), { recursive: true, mode: 0o710 });
  expect([modeOf(f('number')), modeOf(f('object')), modeOf(f('a')), modeOf(f('a/b')), modeOf(f('a/b/c'))]).toEqual([0o750, 0o700, 0o710, 0o710, 0o710]);
  expect(await call(fs.mkdir, f('cb'), { mode: 0o700 })).toEqual([null]);
  await fs.promises.mkdir(f('promise/x'), { recursive: true, mode: 0o700 });
  expect([modeOf(f('cb')), modeOf(f('promise')), modeOf(f('promise/x'))]).toEqual([0o700, 0o700, 0o700]);
  expect(fs.mkdirSync(f('first/second'), { recursive: true })).toBe(f('first'));
  expect([modeOf(f('first')), modeOf(f('first/second'))]).toEqual([0o777, 0o777]);
}));

test('open, FileHandle and streams create files with mode & ~umask', () => withUmask(0o022, async () => {
  const f = (name) => path.join(dir, name);
  fs.closeSync(fs.openSync(f('sync'), 'w', 0o600));
  const [openError, fd] = await call(fs.open, f('cb'), 'w', 0o640);
  expect(openError).toBeNull();
  fs.closeSync(fd);
  const handle = await fs.promises.open(f('promise'), 'w', 0o600);
  await handle.close();
  const stream = fs.createWriteStream(f('stream'), { mode: 0o600 });
  await new Promise((resolve) => stream.end('x', resolve));
  fs.closeSync(fs.openSync(f('default'), 'w'));
  fs.closeSync(fs.openSync(f('text'), 'w', '600'));
  expect(['sync', 'cb', 'promise', 'stream', 'default', 'text'].map((n) => modeOf(f(n)))).toEqual([0o600, 0o640, 0o600, 0o600, 0o644, 0o600]);
}));

test('copyFile and cp give the copy the source mode', () => withUmask(0o022, async () => {
  const src = path.join(dir, 'src');
  fs.mkdirSync(path.join(src, 'inner'), { recursive: true });
  fs.writeFileSync(path.join(src, 'secret'), 's', { mode: 0o600 });
  fs.writeFileSync(path.join(src, 'tool'), 't', { mode: 0o755 });
  fs.writeFileSync(path.join(src, 'inner', 'deep'), 'd', { mode: 0o640 });
  fs.chmodSync(path.join(src, 'inner'), 0o750);
  fs.chmodSync(src, 0o700);
  fs.copyFileSync(path.join(src, 'secret'), path.join(dir, 'copy-secret'));
  fs.copyFileSync(path.join(src, 'tool'), path.join(dir, 'copy-tool'));
  fs.writeFileSync(path.join(dir, 'existing'), 'old');
  fs.copyFileSync(path.join(src, 'secret'), path.join(dir, 'existing'));
  await fs.promises.copyFile(path.join(src, 'tool'), path.join(dir, 'copy-promise'));
  expect(['copy-secret', 'copy-tool', 'existing', 'copy-promise'].map((n) => modeOf(path.join(dir, n)))).toEqual([0o600, 0o755, 0o600, 0o755]);
  const modes = (root) => ['', 'secret', 'tool', 'inner', 'inner/deep'].map((n) => modeOf(path.join(root, n)));
  const expected = [0o700, 0o600, 0o755, 0o750, 0o640];
  fs.cpSync(src, path.join(dir, 'cp-sync'), { recursive: true });
  await fs.promises.cp(src, path.join(dir, 'cp-promise'), { recursive: true });
  expect(await call(fs.cp, src, path.join(dir, 'cp-cb'), { recursive: true })).toEqual([null, undefined]);
  expect([modes(path.join(dir, 'cp-sync')), modes(path.join(dir, 'cp-promise')), modes(path.join(dir, 'cp-cb'))]).toEqual([expected, expected, expected]);
}));

test('copyFile gives the copy the exact source mode and, for an empty file, its times', () => withUmask(0o077, async () => {
  const f = (name) => path.join(dir, name);
  fs.writeFileSync(f('src'), 'data');
  fs.chmodSync(f('src'), 0o644);
  fs.writeFileSync(f('empty'), '');
  fs.chmodSync(f('empty'), 0o640);
  fs.utimesSync(f('empty'), 1000, 2000);
  fs.copyFileSync(f('src'), f('dest'));
  fs.copyFileSync(f('empty'), f('empty-copy'));
  fs.writeFileSync(f('old'), 'old', { mode: 0o600 });
  fs.copyFileSync(f('src'), f('old'));
  await fs.promises.copyFile(f('src'), f('promise'));
  expect(['dest', 'empty-copy', 'old', 'promise'].map((n) => modeOf(f(n)))).toEqual([0o644, 0o640, 0o644, 0o644]);
  expect(mt(f('empty-copy'))).toBe(2000000);
  expect(fs.readFileSync(f('old'), 'utf8')).toBe('data');
}));

test('cp replaces an existing file the way Node does: unlink, then copy, then the source mode', () => withUmask(0o077, async () => {
  const f = (name) => path.join(dir, name);
  fs.writeFileSync(f('src'), 'new');
  fs.chmodSync(f('src'), 0o640);
  fs.writeFileSync(f('dest'), 'old');
  fs.chmodSync(f('dest'), 0o444);
  fs.linkSync(f('dest'), f('hard'));
  fs.cpSync(f('src'), f('dest'));
  expect([fs.readFileSync(f('dest'), 'utf8'), fs.readFileSync(f('hard'), 'utf8'), modeOf(f('dest'))]).toEqual(['new', 'old', 0o640]);
  fs.writeFileSync(f('src'), 'newer');
  fs.chmodSync(f('dest'), 0o444);
  await fs.promises.cp(f('src'), f('dest'));
  expect([fs.readFileSync(f('dest'), 'utf8'), fs.readFileSync(f('hard'), 'utf8')]).toEqual(['newer', 'old']);
  fs.chmodSync(f('dest'), 0o444);
  expect(await call(fs.cp, f('src'), f('dest'))).toEqual([null, undefined]);
  expect(modeOf(f('dest'))).toBe(0o640);
  fs.chmodSync(f('dest'), 0o444);
  fs.cpSync(f('src'), f('dest'), { force: false });
  const exists = fail(() => fs.cpSync(f('src'), f('dest'), { force: false, errorOnExist: true }));
  expect([exists.name, exists.code, exists.message]).toEqual(['SystemError', 'ERR_FS_CP_EEXIST', `Target already exists: cp returned EEXIST (${f('dest')} already exists) ${f('dest')}`]);
  expect([exists.errno, exists.syscall, exists.path]).toEqual([17, 'cp', f('dest')]);
  expect(modeOf(f('dest'))).toBe(0o444);
  await expect(fs.promises.cp(f('src'), f('dest'), { force: false, errorOnExist: true })).rejects.toMatchObject({ code: 'ERR_FS_CP_EEXIST' });
  fs.chmodSync(f('dest'), 0o644);
  fs.mkdirSync(f('dir'));
  fs.cpSync(f('dir'), f('dir'), { recursive: true, filter: () => false });
  fs.cpSync(f('dir'), f('dir2'), { recursive: true, force: false, errorOnExist: true });
  fs.cpSync(f('dir'), f('dir2'), { recursive: true, force: false, errorOnExist: true });
}));

test('cp refuses a directory over a file and a file over a directory, with Node\'s errors', async () => {
  const f = (name) => path.join(dir, name);
  fs.mkdirSync(f('dir'));
  fs.writeFileSync(f('file'), 'x');
  const message = (e) => [e.name, e.code, e.errno, e.message];
  expect(message(fail(() => fs.cpSync(f('dir'), f('file'), { recursive: true })))).toEqual(['SystemError', 'ERR_FS_CP_DIR_TO_NON_DIR', 21, `Cannot overwrite non-directory with directory: cp returned EISDIR (cannot overwrite non-directory ${f('file')} with directory ${f('dir')}) ${f('file')}`]);
  expect(message(fail(() => fs.cpSync(f('file'), f('dir'))))).toEqual(['SystemError', 'ERR_FS_CP_NON_DIR_TO_DIR', 20, `Cannot overwrite directory with non-directory: cp returned ENOTDIR (cannot overwrite directory ${f('dir')} with non-directory ${f('file')}) ${f('dir')}`]);
  await expect(fs.promises.cp(f('dir'), f('file'), { recursive: true })).rejects.toMatchObject({ code: 'ERR_FS_CP_DIR_TO_NON_DIR' });
  await expect(fs.promises.cp(f('file'), f('dir'))).rejects.toMatchObject({ code: 'ERR_FS_CP_NON_DIR_TO_DIR' });
  expect((await call(fs.cp, f('file'), f('dir')))[0].code).toBe('ERR_FS_CP_NON_DIR_TO_DIR');
  fs.mkdirSync(f('tree/leaf'), { recursive: true });
  fs.writeFileSync(f('tree/leaf/x'), 'x');
  fs.mkdirSync(f('copy/leaf/x'), { recursive: true });
  expect(fail(() => fs.cpSync(f('tree'), f('copy'), { recursive: true })).code).toBe('ERR_FS_CP_NON_DIR_TO_DIR');
});

test('cp runs the filter before it looks at the paths, and names a copy onto itself', async () => {
  const f = (name) => path.join(dir, name);
  fs.mkdirSync(f('src/inner'), { recursive: true });
  const calls = [];
  const filter = (from, to) => { calls.push([from, to]); return false; };
  fs.cpSync(f('src'), f('src'), { recursive: true, filter });
  fs.cpSync(f('src'), f('src/inner/in'), { recursive: true, filter });
  await fs.promises.cp(f('src'), f('src'), { recursive: true, filter });
  expect(calls).toEqual([[f('src'), f('src')], [f('src'), f('src/inner/in')], [f('src'), f('src')]]);
  const same = fail(() => fs.cpSync(f('src'), f('src'), { recursive: true }));
  expect([same.code, same.message]).toEqual(['ERR_FS_CP_EINVAL', `Invalid src or dest: cp returned EINVAL (src and dest cannot be the same) ${f('src')}`]);
  const inside = fail(() => fs.cpSync(f('src'), f('src/inner/in'), { recursive: true }));
  expect([inside.code, inside.message]).toEqual(['ERR_FS_CP_EINVAL', `Invalid src or dest: cp returned EINVAL (cannot copy ${f('src')} to a subdirectory of self ${f('src/inner/in')}) ${f('src/inner/in')}`]);
  await expect(fs.promises.cp(f('src'), f('src'), { recursive: true })).rejects.toMatchObject({ code: 'ERR_FS_CP_EINVAL' });
  await expect(fs.promises.cp(f('src'), f('src/inner/in/deeper'), { recursive: true })).rejects.toMatchObject({ code: 'ERR_FS_CP_EINVAL' });
  fs.symlinkSync(f('src'), f('alias'));
  expect(fail(() => fs.cpSync(f('src'), f('alias/inner/new'), { recursive: true })).code).toBe('ERR_FS_CP_EINVAL');
  expect(fail(() => fs.cpSync(f('src'), f('src/inner'), { recursive: false })).code).toBe('ERR_FS_CP_EINVAL');
  const notRecursive = fail(() => fs.cpSync(f('src'), f('elsewhere')));
  expect([notRecursive.code, notRecursive.message]).toEqual(['ERR_FS_EISDIR', `Path is a directory: cp returned EISDIR (${f('src')} is a directory (not copied)) ${f('src')}`]);
});

test('cp preserveTimestamps reads the source times after the copy and copes with a read-only source', () => withUmask(0o022, async () => {
  const f = (name) => path.join(dir, name);
  fs.writeFileSync(f('src'), 'data');
  fs.utimesSync(f('src'), 1000, 2000);
  fs.chmodSync(f('src'), 0o444);
  fs.cpSync(f('src'), f('dest'), { preserveTimestamps: true });
  expect([mt(f('dest')), at(f('dest')), modeOf(f('dest'))]).toEqual([2000000, at(f('src')), 0o444]);
  await fs.promises.cp(f('src'), f('dest2'), { preserveTimestamps: true });
  expect([mt(f('dest2')), at(f('dest2')), modeOf(f('dest2'))]).toEqual([2000000, at(f('src')), 0o444]);
}));

test('chmod, fchmod and FileHandle.chmod set the mode exactly, whatever the umask', () => withUmask(0o077, async () => {
  const file = path.join(dir, 'a.txt');
  fs.chmodSync(file, 0o664);
  expect(modeOf(file)).toBe(0o664);
  fs.chmodSync(file, '640');
  expect(modeOf(file)).toBe(0o640);
  const fd = fs.openSync(file, 'r');
  fs.fchmodSync(fd, 0o604);
  expect(modeOf(file)).toBe(0o604);
  fs.closeSync(fd);
  expect(await call(fs.chmod, file, 0o666)).toEqual([null]);
  expect(modeOf(file)).toBe(0o666);
  await fs.promises.chmod(file, 0o644);
  const handle = await fs.promises.open(file, 'r');
  await handle.chmod(0o620);
  await handle.close();
  expect(modeOf(file)).toBe(0o620);
}));
"#;

#[cfg(unix)]
const FILE_SIZE_LIMIT: &str = r#"
test('a write or truncate past the file size limit fails with EFBIG instead of killing the process', async () => {
  const file = path.join(dir, 'big');
  const failure = (f) => { const e = fail(f); return e && [e.code, e.syscall, e.path, e.errno, e.message]; };
  const big = Buffer.alloc(8 * 1024 * 1024, 1);
  expect(failure(() => fs.writeFileSync(file, big))).toEqual(['EFBIG', 'write', undefined, -27, 'EFBIG: file too large, write']);
  expect(fs.statSync(file).size).toBeLessThan(big.length);
  expect(failure(() => fs.truncateSync(file, 64 * 1024 * 1024))).toEqual(['EFBIG', 'ftruncate', undefined, -27, 'EFBIG: file too large, ftruncate']);
  await expect(fs.promises.appendFile(file, big)).rejects.toMatchObject({ code: 'EFBIG', syscall: 'write' });
  const [error] = await call(fs.writeFile, path.join(dir, 'other'), big);
  expect(error.code).toBe('EFBIG');
  // the report's repro: an empty file truncated past the limit
  const empty = path.join(dir, 'empty');
  fs.writeFileSync(empty, '');
  expect(() => fs.truncateSync(empty, 4 * 1024 * 1024)).toThrow(/EFBIG|file too large/i);
  // a copy that fails is removed, as libuv does (big.bin was made before the limit)
  const copy = path.join(dir, 'copy');
  const source = path.join(process.cwd(), 'big.bin');
  expect(failure(() => fs.copyFileSync(source, copy))).toEqual(['EFBIG', 'copyfile', source, -27, `EFBIG: file too large, copyfile '${source}' -> '${copy}'`]);
  expect(fs.existsSync(copy)).toBe(false);
  fs.writeFileSync(path.join(dir, 'small'), 'still works');
  expect(fs.readFileSync(path.join(dir, 'small'), 'utf8')).toBe('still works');
});
"#;

const DISPOSABLE: &str = r#"
test('mkdtempDisposable is visible with --node-features 24', async () => {
  const prefix = path.join(process.cwd(), 'disp-');
  const d = fs.mkdtempDisposableSync(prefix);
  expect(d.path).toMatch(/disp-[A-Za-z0-9]{6}$/);
  expect(Reflect.ownKeys(d)).toEqual(['path', 'remove', Symbol.dispose]);
  fs.writeFileSync(path.join(d.path, 'f'), 'x');
  d.remove();
  expect(fs.existsSync(d.path)).toBe(false);
  d.remove();
  const e = fs.mkdtempDisposableSync(prefix);
  e[Symbol.dispose]();
  expect(fs.existsSync(e.path)).toBe(false);
  const b = fs.mkdtempDisposableSync(prefix, { encoding: 'buffer' });
  expect(Buffer.isBuffer(b.path)).toBe(true);
  b.remove();
  // mkdtemp names a missing parent ENOENT only where the OS error maps to it (not yet on Windows)
  const missing = shape(fail(() => fs.mkdtempDisposableSync(path.join(dir, 'nope', 'x'))));
  expect(process.platform === 'win32' ? missing[0] : missing[1]).toBe(process.platform === 'win32' ? 'Error' : 'ENOENT');
  const p = await fs.promises.mkdtempDisposable(prefix);
  expect(Reflect.ownKeys(p)).toEqual(['path', 'remove', Symbol.asyncDispose]);
  expect(fs.existsSync(p.path)).toBe(true);
  expect(p.remove()).toBeInstanceOf(Promise);
  await p.remove();
  expect(fs.existsSync(p.path)).toBe(false);
  const q = await fs.promises.mkdtempDisposable(prefix);
  await q[Symbol.asyncDispose]();
  expect(fs.existsSync(q.path)).toBe(false);
  await expect(fs.promises.mkdtempDisposable(path.join(dir, 'nope', 'x'))).rejects.toMatchObject(process.platform === 'win32' ? {} : { code: 'ENOENT' });
});
"#;

const GATED: &str = r#"
test('mkdtempDisposable is absent on the Node 22 baseline', () => {
  expect(fs.mkdtempDisposableSync).toBeUndefined();
  expect(fs.promises.mkdtempDisposable).toBeUndefined();
  expect(typeof fs.mkdtempSync).toBe('function');
});
"#;

/// Run the cases in a fresh project and assert how many tests pass (and that none fail).
fn run(name: &str, cases: &[&str], args: &[&str], passed: u64) {
    let p = Project::new(name);
    p.file("package.json", "{}");
    p.file("vitest.config.js", "export default { test: {} };\n");
    p.file("fs.test.js", &format!("{HEAD}{}", cases.concat()));
    let mut all = vec!["--reporter", "json"];
    all.extend_from_slice(args);
    let result = turbo_test(&p.dir, &all, &[]);
    let report = json_report(&result);
    let counts = (
        report["numPassedTests"].as_u64(),
        report["numFailedTests"].as_u64(),
    );
    assert_eq!(counts, (Some(passed), Some(0)), "{name}:\n{}", result.all());
}

#[cfg(unix)]
#[test]
fn readlink_matches_node() {
    run("fs-more-readlink", &[LINKS, READLINK], &[], 3);
}

#[test]
fn statfs_matches_node() {
    run("fs-more-statfs", &[STATFS], &[], 1);
}

#[test]
fn utimes_family_matches_node() {
    run("fs-more-times", &[TIMES], &[], 4);
}

#[cfg(unix)]
#[test]
fn utimes_family_matches_node_on_links_and_descriptors() {
    run("fs-more-times-unix", &[LINKS, TIMES_UNIX], &[], 4);
}

#[test]
fn chown_arguments_match_node() {
    run("fs-more-chown", &[CHOWN], &[], 2);
}

#[cfg(unix)]
#[test]
fn chown_family_matches_node_on_unix() {
    run("fs-more-chown-unix", &[LINKS, CHOWN_UNIX], &[], 3);
}

#[cfg(windows)]
#[test]
fn chown_family_does_nothing_on_windows() {
    run("fs-more-chown-windows", &[CHOWN_WINDOWS], &[], 1);
}

#[test]
fn cp_awaits_filters_and_preserves_timestamps() {
    run("fs-more-cp", &[CP], &[], 7);
}

#[cfg(unix)]
#[test]
fn cp_filter_walks_symlinks_only_with_dereference() {
    run("fs-more-cp-unix", &[CP_UNIX], &[], 1);
}

#[cfg(unix)]
#[test]
fn created_files_and_directories_honour_mode_and_umask() {
    run("fs-more-modes", &[MODES], &[], 12);
}

#[cfg(unix)]
const CHILD_SIGNALS: &str = r#"
import childProcess from 'node:child_process';
test('a child process gets the default SIGXFSZ, as libuv gives it', () => {
  const child = childProcess.spawnSync('sh', ['-c', 'ulimit -f 1; head -c 4000 /dev/zero > big.bin 2>/dev/null; echo $?'], { cwd: dir, encoding: 'utf8' });
  expect(child.stdout.trim()).toBe('153');
});
"#;

/// Run `cases` in a fresh project under `ulimit -f <blocks>` (a first run fills the caches, so the
/// limited one writes nothing large) and assert its one test passes.
#[cfg(unix)]
fn run_limited(name: &str, cases: &str, blocks: u32) {
    let p = Project::new(name);
    p.file("package.json", "{}");
    p.file("vitest.config.js", "export default { test: {} };\n");
    p.file("warm.test.js", "test('warm', () => {});\n");
    let warm = turbo_test(&p.dir, &["--reporter", "json"], &[]);
    assert_eq!(json_report(&warm)["numPassedTests"], 1, "{}", warm.all());
    std::fs::remove_file(p.dir.join("warm.test.js")).unwrap();
    std::fs::write(p.dir.join("big.bin"), vec![1u8; 2 * 1024 * 1024]).unwrap();
    p.file("fs.test.js", &format!("{HEAD}{cases}"));
    // ulimit -f counts blocks of 512 bytes (1024 in some shells)
    let script = format!("ulimit -f {blocks}; exec \"$0\" \"$@\"");
    let exe = env!("CARGO_BIN_EXE_turbo-test");
    let args = ["-c", script.as_str(), exe, "--reporter", "json"];
    let result = common::run_exe("/bin/sh", &p.dir, &args, &[]);
    let report = json_report(&result);
    let counts = (
        report["numPassedTests"].as_u64(),
        report["numFailedTests"].as_u64(),
    );
    assert_eq!(counts, (Some(1), Some(0)), "{}", result.all());
}

/// Under a file size limit a child still gets the default SIGXFSZ (libuv resets every signal), so
/// one that lowers its own limit is killed past it.
#[cfg(unix)]
#[test]
fn a_child_process_does_not_inherit_the_ignored_file_size_signal() {
    run_limited("fs-more-child-signal", CHILD_SIGNALS, 1_000_000);
}

#[cfg(unix)]
#[test]
fn file_size_limit_is_efbig_not_sigxfsz() {
    run_limited("fs-more-efbig", FILE_SIZE_LIMIT, 2048);
}

#[test]
fn mkdtemp_disposable_needs_node_features_24() {
    run(
        "fs-more-disposable",
        &[DISPOSABLE],
        &["--node-features", "24"],
        1,
    );
    run("fs-more-gated", &[GATED], &[], 1);
}
