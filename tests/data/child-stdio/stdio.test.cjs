const test = globalThis.it ?? require('node:test').test; const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { spawn, spawnSync, execFile } = require('node:child_process');
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'stdio-'));
const over = (child) => new Promise((done) => child.once('close', (code, signal) => done([code, signal])));
const text = async (stream) => { let all = ''; for await (const part of stream) all += part; return all; };
test('open with numeric flags', () => {
  const C = fs.constants, file = path.join(dir(), 'f'), fd = fs.openSync(file, C.O_CREAT | C.O_RDWR | C.O_NOFOLLOW, 0o600);
  assert.equal(fs.fstatSync(fd).mode & 0o777, 0o600); fs.closeSync(fd);
  fs.symlinkSync(file, file + '-link'); assert.throws(() => fs.openSync(file + '-link', C.O_RDWR | C.O_NOFOLLOW), { code: 'ELOOP' });
  assert.throws(() => fs.openSync(file, C.O_CREAT | C.O_EXCL | C.O_WRONLY), { code: 'EEXIST' });
  assert.throws(() => fs.openSync(file, C.O_RDONLY | C.O_DIRECTORY), { code: 'ENOTDIR' });
  for (const name of ['O_APPEND', 'O_TRUNC', 'O_SYNC', 'O_NONBLOCK', 'S_IFMT', 'S_IFIFO', 'S_IFSOCK', 'S_IRWXU', 'S_IXOTH', 'UV_FS_COPYFILE_EXCL', 'UV_DIRENT_FILE']) assert.equal(typeof C[name], 'number', name);
});
test('a child writes to an inherited descriptor', async () => {
  const file = path.join(dir(), 'f'), fd = fs.openSync(file, 'w+'), child = spawn('sh', ['-c', 'echo three >&3; echo out; echo five >&5'], { stdio: ['ignore', 'pipe', 'pipe', fd, 'ignore', fd] });
  assert.equal(child.stdio.length, 6); assert.deepEqual([child.stdio[0], child.stdio[3], child.stdio[4], child.stdio[5]], [null, null, null, null]);
  const [out, end] = await Promise.all([text(child.stdout), over(child)]); fs.closeSync(fd); assert.deepEqual([out, end], ['out\n', [0, null]]); assert.equal(fs.readFileSync(file, 'utf8'), 'three\nfive\n');
});
test('stdout and stderr go to a file', async () => {
  const file = path.join(dir(), 'f'), fd = fs.openSync(file, 'a'), child = spawn('sh', ['-c', 'echo a; echo b >&2'], { stdio: ['ignore', fd, fd] }); assert.equal(child.stdout, null); await over(child); fs.closeSync(fd); assert.equal(fs.readFileSync(file, 'utf8'), 'a\nb\n');
});
test('stdin comes from a file', async () => { const file = path.join(dir(), 'f'); fs.writeFileSync(file, 'from file'); const fd = fs.openSync(file, 'r'), child = spawn('cat', { stdio: [fd, 'pipe', 'inherit'] }); fs.closeSync(fd); assert.equal(await text(child.stdout), 'from file'); });
test('an extra pipe goes both ways', async () => {
  const child = spawn('sh', ['-c', 'read line <&3; echo "got $line" >&3; echo done'], { stdio: ['ignore', 'pipe', 'inherit', 'pipe'] }); child.stdio[3].write('hello\n');
  const [extra, out, end] = await Promise.all([text(child.stdio[3]), text(child.stdout), over(child)]); assert.deepEqual([extra, out, end], ['got hello\n', 'done\n', [0, null]]);
});
test('ending an extra pipe ends the child\'s input', async () => { const child = spawn('sh', ['-c', 'cat <&4'], { stdio: ['ignore', 'pipe', 'inherit', 'ignore', 'pipe'] }); child.stdio[4].end('all of it'); assert.equal(await text(child.stdout), 'all of it'); });
test('an extra pipe the child closes unread does not hold it up', async () => { const child = spawn('true', { stdio: ['pipe', 'pipe', 'pipe', 'pipe', 'pipe'] }); assert.deepEqual(await over(child), [0, null]); });
test('ipc at a later index', async () => {
  const child = spawn(process.execPath.includes('node') ? process.execPath : 'node', ['-e', 'process.send({ up: require("fs").readFileSync(3, "utf8") }); process.once("message", (m) => { process.send(m); process.disconnect(); })'], { stdio: ['ignore', 'inherit', 'inherit', fs.openSync(__filename, 'r'), 'ipc'] });
  const seen = []; child.on('message', (m) => { seen.push(m); if (seen.length === 1) child.send({ back: 1 }); }); await over(child); assert.equal(seen[0].up.length, fs.statSync(__filename).size); assert.deepEqual(seen[1], { back: 1 });
});
test('a lock taken by a child stays with the descriptor', async () => {
  const file = path.join(dir(), 'f'), lock = async (fd) => (await over(spawn('flock', ['-n', '-E', '75', '3'], { stdio: ['ignore', 'ignore', 'inherit', fd] })))[0];
  const a = fs.openSync(file, 'w+'), b = fs.openSync(file, 'r+'); assert.equal(await lock(a), 0); assert.equal(await lock(b), 75); fs.closeSync(a); assert.equal(await lock(b), 0); fs.closeSync(b);
});
test('spawnSync takes descriptors', () => { const file = path.join(dir(), 'f'), fd = fs.openSync(file, 'w'); const r = spawnSync('sh', ['-c', 'echo out; echo three >&3'], { stdio: ['ignore', fd, 'pipe', fd] }); fs.closeSync(fd); assert.equal(r.status, 0); assert.equal(r.stdout, null); assert.equal(fs.readFileSync(file, 'utf8'), 'out\nthree\n'); });
test('a command that does not exist fails with ENOENT, extra descriptors or not', async () => { const child = spawn('no-such-command-here', { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }); child.stdio[3].on('error', () => {}); child.stdio[4].on('error', () => {}); const [error] = await new Promise((r) => child.once('error', (...a) => r(a))); assert.equal(error.code, 'ENOENT'); });
test('an abort signal kills the child', async () => {
  const stop = new AbortController(), child = spawn('sleep', ['20'], { signal: stop.signal, killSignal: 'SIGKILL' }); const failed = new Promise((r) => child.once('error', r)); child.once('spawn', () => stop.abort(new Error('enough')));
  const [error, end] = await Promise.all([failed, over(child)]); assert.equal(error.name, 'AbortError'); assert.equal(error.code, 'ABORT_ERR'); assert.equal(error.cause.message, 'enough'); assert.deepEqual(end, [null, 'SIGKILL']);
  const early = spawn('sleep', ['20'], { signal: AbortSignal.abort() }); assert.equal((await new Promise((r) => early.once('error', r))).name, 'AbortError'); assert.deepEqual(await over(early), [null, 'SIGTERM']);
});
test('execFile takes an abort signal', async () => { const stop = new AbortController(); const error = await new Promise((r) => { execFile('sleep', ['20'], { signal: stop.signal }, r); setTimeout(() => stop.abort(), 20); }); assert.equal(error.name, 'AbortError'); });
test('kill sends any signal, and 0 asks whether it runs', async () => { const child = spawn('sh', ['-c', 'trap "echo hup; exit 3" HUP; echo up; while :; do sleep 0.05; done'], { stdio: ['ignore', 'pipe', 'inherit'] }); await new Promise((r) => child.stdout.once('data', r)); assert.equal(child.kill(0), true); assert.equal(child.kill('SIGHUP'), true); assert.deepEqual(await over(child), [3, null]); assert.equal(child.kill(0), false); assert.throws(() => child.kill('SIGNOPE'), { code: 'ERR_UNKNOWN_SIGNAL' }); });
const { promisify } = require('node:util');
test('whole-file calls take a descriptor', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-')), file = path.join(dir, 'a'), fd = fs.openSync(file, 'w+');
  fs.writeFileSync(fd, 'one'); fs.writeFileSync(fd, Buffer.from(' two')); fs.appendFileSync(fd, ' three');
  await promisify(fs.writeFile)(fd, ' four'); await promisify(fs.appendFile)(fd, ' five');
  assert.equal(fs.readFileSync(fd, 'utf8'), ''); assert.equal(fs.readFileSync(file, 'utf8'), 'one two three four five');
  const read = fs.openSync(file, 'r'); fs.readSync(read, Buffer.alloc(4)); assert.equal(fs.readFileSync(read, 'utf8'), 'two three four five'); fs.closeSync(read);
  const again = fs.openSync(file, 'r'); assert.equal((await promisify(fs.readFile)(again)).toString(), 'one two three four five'); fs.closeSync(again);
  const handle = await fs.promises.open(file, 'w+'); await fs.promises.writeFile(handle, 'p'); await fs.promises.appendFile(handle, 'q'); assert.equal(fs.readFileSync(file, 'utf8'), 'pq'); await handle.close();
  const last = await fs.promises.open(file, 'r'); assert.equal(await fs.promises.readFile(last, 'utf8'), 'pq'); await last.close();
  fs.closeSync(fd); assert.throws(() => fs.writeFileSync(fd, 'x'), { code: 'EBADF' }); assert.equal(fs.existsSync(String(fd)), false); fs.rmSync(dir, { recursive: true });
});
test('a pipe nobody reads does not hold up close', async () => { const child = spawn('sh', ['-c', 'head -c 100000 /dev/zero >&3'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] }); assert.deepEqual(await over(child), [0, null]); });
test('the end of stdin leaves the other pipes their data', async () => {
  const child = spawn('sh', ['-c', 'cat >/dev/null; wc -c <&3'], { stdio: ['pipe', 'pipe', 'inherit', 'pipe'] }), size = 3000000; child.stdio[3].end(Buffer.alloc(size)); child.stdin.end('x'); assert.equal(Number(await text(child.stdout)), size);
});
test('destroying a pipe fails the write in flight', async () => { const child = spawn('sleep', ['20'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] }); child.stdio[3].on('error', () => {}); const failed = new Promise((r) => child.stdio[3].write(Buffer.alloc(900000), r)); setImmediate(() => child.stdio[3].destroy()); assert.ok(await failed instanceof Error); child.kill('SIGKILL'); await over(child); });
test('the signal that ended a child has its name', async () => {
  for (const name of ['SIGHUP', 'SIGUSR1', 'SIGABRT', 'SIGQUIT']) { const child = spawn('sleep', ['20'], { stdio: 'ignore' }); child.kill(name); assert.deepEqual(await over(child), [null, name]); assert.equal(spawnSync('sh', ['-c', 'kill -s ' + name.slice(3) + ' $$']).signal, name); }
});
test('fs.promises takes a FileHandle, not a number', async () => { for (const call of [() => fs.promises.readFile(0), () => fs.promises.writeFile(1, 'x'), () => fs.promises.appendFile(1, 'x')]) await assert.rejects(call(), { code: 'ERR_INVALID_ARG_TYPE' }); });
test('spawn checks its signal first, and asks fs nothing', () => {
  assert.throws(() => spawn('sleep', ['20'], { signal: {} }), { code: 'ERR_INVALID_ARG_TYPE' }); const fd = fs.openSync('/dev/null', 'r+'), real = fs.fstatSync; let asked = 0; fs.fstatSync = (...a) => { asked++; return real(...a); };
  try { assert.deepEqual(spawnSync('true', [], { stdio: [fd, fd, fd, fd] }).output, [null, null, null, null]); } finally { fs.fstatSync = real; fs.closeSync(fd); } assert.equal(asked, 0);
});
