// File names that are not UTF-8: Node gives and takes them as Buffers.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { spawnSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const latin1 = (text) => Buffer.from(text, 'latin1');
const replaced = (bytes) => bytes.toString('utf8');
const same = assert.deepStrictEqual;
// each test has a folder; `at` is a path in it, a character for each byte
function folder(run) {
  return async () => {
    const root = fs.mkdtempSync(join(tmpdir(), 'byte-names-'));
    try { await run((name) => Buffer.concat([Buffer.from(root + '/'), latin1(name)]), root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
  };
}
const called = (name, ...args) => new Promise((resolve, reject) => fs[name](...args, (error, value) => (error ? reject(error) : resolve(value))));
// the three forms of a function
const forms = [(name, ...args) => fs[name + 'Sync'](...args), called, (name, ...args) => fs.promises[name](...args)];

test('files', folder(async (at, root) => {
  let n = 0;
  for (const call of forms) {
    const file = at(`f\xe9${++n}`), copy = at(`c\xff${n}`), moved = at(`m\xff${n}`);
    await call('writeFile', file, 'one');
    await call('appendFile', file, 'two');
    same(await call('readFile', file, 'utf8'), 'onetwo');
    same((await call('stat', file)).size, 6);
    same((await call('lstat', file)).isFile(), true);
    await call('access', file);
    await call('chmod', file, 0o600);
    await call('utimes', file, 1, 2);
    same((await call('stat', file)).mtimeMs, 2000);
    await call('copyFile', file, copy);
    await call('rename', copy, moved);
    await call('truncate', moved, 2);
    same(fs.readFileSync(moved, 'utf8'), 'on');
    await call('link', moved, copy);
    same((await call('stat', copy)).nlink, 2);
    await call('unlink', copy);
    await call('rm', moved);
    same([fs.existsSync(copy), fs.existsSync(moved), fs.existsSync(file)], [false, false, true]);
  }
  same(fs.readdirSync(root, 'buffer'), [1, 2, 3].map((n) => latin1(`f\xe9${n}`)));
  same(fs.statSync(new Uint8Array(at('f\xe91'))).size, 6);
}));
test('folders', folder(async (at, root) => {
  fs.mkdirSync(at('d\xff'));
  fs.writeFileSync(at('d\xff/f\xe9'), '');
  fs.mkdirSync(at('d\xff/s\xfe\xe9'));
  const names = [latin1('f\xe9'), latin1('s\xfe\xe9')];
  for (const call of forms) {
    const dir = at('d\xff');
    same(await call('readdir', dir), names.map(replaced));
    same(await call('readdir', dir, 'buffer'), names);
    same(await call('readdir', dir, { encoding: 'latin1' }), ['f\xe9', 's\xfe\xe9']);
    same(await call('readdir', dir, 'hex'), ['66e9', '73fee9']);
    const entries = await call('readdir', dir, { withFileTypes: true, encoding: 'buffer' });
    same(entries.map((entry) => [entry.name, entry.isDirectory(), entry.parentPath]), [[names[0], false, dir], [names[1], true, dir]]);
    same((await call('readdir', root, { withFileTypes: true })).map((entry) => [entry.name, entry.parentPath]), [[replaced(latin1('d\xff')), root]]);
    const opened = await call('opendir', dir, { encoding: 'buffer' });
    same(opened.path, dir);
    const read = [opened.readSync(), opened.readSync()].map((entry) => entry.name);
    same(read.sort(Buffer.compare), names);
    opened.closeSync();
    same(await call('mkdir', at('n\xff/a/b'), { recursive: true }), replaced(at('n\xff')));
    await call('rmdir', at('n\xff/a/b'));
    await call('rm', at('n\xff'), { recursive: true });
    same(fs.existsSync(at('n\xff')), false);
    const made = await call('mkdtemp', at('t\xff-'), 'buffer');
    same([made.subarray(0, -6), fs.existsSync(made)], [at('t\xff-'), true]);
    fs.rmdirSync(made);
  }
}));
test('links', folder(async (at, root) => {
  fs.writeFileSync(at('f\xe9'), 'linked');
  fs.symlinkSync(latin1('f\xe9'), at('l\xe8'));
  const real = Buffer.concat([Buffer.from(fs.realpathSync(root) + '/'), latin1('f\xe9')]);
  for (const call of forms) {
    same(await call('readlink', at('l\xe8'), 'buffer'), latin1('f\xe9'));
    same(await call('readlink', at('l\xe8')), replaced(latin1('f\xe9')));
    same(await call('readFile', at('l\xe8'), 'utf8'), 'linked');
  }
  for (const realpath of [fs.realpathSync.native, fs.promises.realpath]) {
    same(await realpath(at('l\xe8'), 'buffer'), real);
    same(await realpath(at('l\xe8'), { encoding: 'latin1' }), real.toString('latin1'));
    same(await realpath(at('l\xe8')), replaced(real));
  }
}));
test('descriptors and streams', folder(async (at) => {
  const file = at('s\xff');
  const writer = fs.createWriteStream(file);
  await new Promise((resolve, reject) => { writer.on('error', reject); writer.end('stream', resolve); });
  const reader = fs.createReadStream(file, 'utf8');
  same([writer.path, reader.path], [file, file]);
  let text = '';
  for await (const chunk of reader) text += chunk;
  same(text, 'stream');
  const handle = await fs.promises.open(file);
  same(await handle.readFile('utf8'), 'stream');
  await handle.close();
  const fd = fs.openSync(file);
  same(fs.readFileSync(fd, 'utf8'), 'stream');
  fs.closeSync(fd);
}));
test('errors name the path as text', folder(async (at) => {
  const missing = at('no\xff'), text = replaced(missing);
  const look = (error) => [error.code, error.path, error.dest, error.message];
  for (const call of forms) {
    const failed = async (...args) => { try { await call(...args); } catch (error) { return look(error); } };
    same(await failed('readFile', missing), ['ENOENT', text, undefined, `ENOENT: no such file or directory, open '${text}'`]);
    same(await failed('readdir', missing), ['ENOENT', text, undefined, `ENOENT: no such file or directory, scandir '${text}'`]);
    same(await failed('rename', missing, missing), ['ENOENT', text, text, `ENOENT: no such file or directory, rename '${text}' -> '${text}'`]);
  }
  assert.throws(() => fs.statSync(Buffer.from('a\0b')), { code: 'ERR_INVALID_ARG_VALUE' });
}));
test('text stays text', folder(async (at, root) => {
  // a lone surrogate is a replacement character in a name
  const names = ['\u00e9', '\u{1f600}', '\ufffd', '\u{10fc00}', 'a\udc80', 'b\ud83d'];
  for (const name of names) fs.writeFileSync(join(root, name), name);
  same(fs.readdirSync(root).sort(), names.map((name) => name.toWellFormed()).sort());
  same(fs.readdirSync(root, 'buffer').map(String).sort(), names.map((name) => name.toWellFormed()).sort());
}));
test('fs.cpSync copies a folder with such names', folder(async (at, root) => {
  fs.mkdirSync(join(root, 'from'));
  fs.writeFileSync(at('from/n\xff'), 'n');
  fs.cpSync(join(root, 'from'), join(root, 'to'), { recursive: true });
  same(fs.readdirSync(join(root, 'to'), 'buffer'), [latin1('n\xff')]);
}));
test('fs.watch', folder(async (at, root) => {
  for (const encoding of ['buffer', 'utf8']) {
    const file = latin1(encoding + '\xff');
    const told = new Promise((resolve, reject) => {
      const watcher = fs.watch(root, { encoding }, (event, name) => {
        if (!String(name).startsWith(encoding)) return;
        watcher.close();
        resolve(name);
      });
      watcher.on('error', reject);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    fs.writeFileSync(at(encoding + '\xff'), '');
    same(await told, encoding === 'buffer' ? file : replaced(file));
  }
}));
test('fs.watch of a file with such a name', folder(async (at, root) => {
  fs.writeFileSync(at('f\xff'), '');
  const told = new Promise((resolve, reject) => {
    const watcher = fs.watch(at('f\xff'), 'buffer', (event, name) => { watcher.close(); resolve(name); });
    watcher.on('error', reject);
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  fs.writeFileSync(at('f\xff'), 'x');
  same(await told, latin1('f\xff'));
}));
test('the output of a child process', folder(async (at, root) => {
  fs.writeFileSync(at('o\xff'), '');
  same(spawnSync('ls', [root]).stdout, latin1('o\xff\n'));
  same(spawnSync('ls', [root], { encoding: 'latin1' }).stdout, 'o\xff\n');
  const chunks = [];
  for await (const chunk of spawn('ls', [root]).stdout) chunks.push(chunk);
  same(Buffer.concat(chunks), latin1('o\xff\n'));
  same(spawnSync('cat', { input: latin1('i\xff') }).stdout, latin1('i\xff'));
}));
// Node 24 fails with these; 26 takes them
const recursive = globalThis.it || Number(process.versions.node.split('.')[0]) >= 26;
test('a recursive readdir', { skip: !recursive }, folder(async (at, root) => {
  fs.mkdirSync(at('d\xff/s\xfe'), { recursive: true });
  fs.writeFileSync(at('d\xff/s\xfe/f\xe9'), '');
  const names = ['d\xff', 'd\xff/s\xfe', 'd\xff/s\xfe/f\xe9'].map(latin1);
  for (const call of forms) {
    same(await call('readdir', root, { recursive: true, encoding: 'buffer' }), names);
    same(await call('readdir', Buffer.from(root), { recursive: true }), names.map(replaced));
    const entries = await call('readdir', root, { recursive: true, withFileTypes: true, encoding: 'buffer' });
    same(entries.map((entry) => entry.parentPath), [root, at('d\xff'), at('d\xff/s\xfe')]);
  }
}));
