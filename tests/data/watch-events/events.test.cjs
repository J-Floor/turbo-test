// The events of fs.watch on Linux: how many there are, their names, their order, and when they come.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const immediate = () => new Promise((resolve) => setImmediate(resolve));
const soon = () => new Promise((resolve) => setTimeout(resolve, 0));

// `run` gets a folder and `heard(target, options, change)`: the events of a change, told as
// `kind:name`, that are there in the first turn after it.
const within = (run) => async () => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'watch-events-')));
  const heard = async (target, options, change) => {
    const events = [];
    const watcher = fs.watch(target, options, (kind, name) => events.push(`${kind}:${name}`));
    try { await change(); await immediate(); } finally { watcher.close(); }
    return events;
  };
  try { await run(folder, heard); } finally { fs.rmSync(folder, { recursive: true, force: true }); }
};

test('each write of a file is one change', within(async (folder, heard) => {
  const file = path.join(folder, 'a.txt');
  fs.writeFileSync(file, 'one');
  const writes = Array.from({ length: 200 });
  const events = await heard(file, {}, async () => {
    for (const _ of writes) { fs.writeFileSync(file, 'two'); await immediate(); }
  });
  assert.deepEqual(events, writes.map(() => 'change:a.txt'));
}));

test('an event is there in the first turn after its cause', within(async (folder) => {
  let events = 0;
  const watcher = fs.watch(folder, () => { events++; });
  for (const [kind, turn] of Object.entries({ immediate, soon })) {
    for (let at = 0; at < 100; at++) {
      events = 0;
      fs.mkdirSync(path.join(folder, `${kind}-${at}`));
      await turn();
      assert.equal(events, 1, `${kind} ${at}`);
    }
  }
  watcher.close();
}));

test('renames, removals and modes', within(async (folder, heard) => {
  const file = path.join(folder, 'a.txt'), other = path.join(folder, 'b.txt'), sub = path.join(folder, 'sub');
  fs.writeFileSync(file, '');
  assert.deepEqual(await heard(folder, {}, () => fs.renameSync(file, other)), ['rename:a.txt', 'rename:b.txt']);
  assert.deepEqual(await heard(other, {}, () => fs.rmSync(other)), ['change:b.txt', 'rename:b.txt', 'rename:b.txt']);
  fs.mkdirSync(sub);
  assert.deepEqual(await heard(sub, {}, () => fs.chmodSync(sub, 0o700)), ['rename:sub']);
  assert.deepEqual(await heard(sub, {}, () => fs.rmdirSync(sub)), ['rename:sub', 'rename:sub']);
}));

test('a file made anew is watched while a watcher of the old one is open', within(async (folder, heard) => {
  const file = path.join(folder, 'a.txt');
  fs.writeFileSync(file, 'one');
  let old = 0;
  const watcher = fs.watch(file, () => { old++; });
  fs.rmSync(file);
  await immediate();
  fs.writeFileSync(file, 'two');
  old = 0;
  assert.deepEqual(await heard(file, {}, () => fs.appendFileSync(file, 'x')), ['change:a.txt']);
  assert.equal(old, 0);
  watcher.close();
}));

test('a watcher hears nothing that came before it, and nothing once it is closed', within(async (folder) => {
  const file = path.join(folder, 'a.txt');
  fs.writeFileSync(file, 'one');
  let before = 0, after = 0;
  const first = fs.watch(file, () => { before++; });
  fs.appendFileSync(file, 'x');
  first.close();
  const second = fs.watch(file, () => { after++; });
  await immediate();
  second.close();
  assert.deepEqual([before, after], [0, 0]);
}));

test('a name is that of the path given, in the encoding asked for', within(async (folder, heard) => {
  const file = path.join(folder, 'a.txt'), link = path.join(folder, 'link');
  fs.writeFileSync(file, '');
  fs.symlinkSync(file, link);
  assert.deepEqual(await heard(link, {}, () => fs.appendFileSync(file, 'x')), ['change:link']);
  assert.deepEqual(await heard(folder, 'hex', () => fs.appendFileSync(file, 'x')), ['change:612e747874']);
  const names = [];
  const watcher = fs.watch(folder, 'buffer', (kind, name) => names.push(name));
  fs.mkdirSync(Buffer.concat([Buffer.from(`${folder}/`), Buffer.from('é')]));
  await immediate();
  watcher.close();
  assert.deepEqual(names, [Buffer.from('é')]);
  assert.throws(() => fs.watch(folder, 'none'), { code: 'ERR_INVALID_ARG_VALUE' });
}));

test('the events of two watchers keep their order', within(async (folder) => {
  const log = [];
  const watchers = ['a', 'b'].map((name) => {
    fs.mkdirSync(path.join(folder, name));
    return fs.watch(path.join(folder, name), (kind, entry) => log.push(name + entry));
  });
  for (const at of [0, 1, 2]) for (const name of ['b', 'a']) fs.mkdirSync(path.join(folder, name, `${at}`));
  await immediate();
  for (const watcher of watchers) watcher.close();
  assert.deepEqual(log, ['b0', 'a0', 'b1', 'a1', 'b2', 'a2']);
}));

test('a failure is an error of the call watch', within((folder) => {
  const file = path.join(folder, 'none');
  const message = `ENOENT: no such file or directory, watch '${file}'`;
  assert.throws(() => fs.watch(file), { code: 'ENOENT', errno: -2, syscall: 'watch', path: file, filename: file, message });
  assert.throws(() => fs.watch(file, { recursive: true }), { code: 'ENOENT', filename: file });
}));

test('a watcher is an FSWatcher that closes in a later tick, or at once with a tree', within(async (folder) => {
  const log = [];
  for (const recursive of [false, true]) {
    const watcher = fs.watch(folder, { recursive });
    assert.equal(watcher.constructor.name, 'FSWatcher');
    watcher.on('close', () => log.push(`closed ${recursive}`));
    watcher.close();
    watcher.close();
    log.push(`after ${recursive}`);
  }
  await immediate();
  assert.deepEqual(log, ['after false', 'closed true', 'after true', 'closed false']);
}));

test('a tree of folders', within(async (folder, heard) => {
  const at = (...names) => path.join(folder, ...names);
  fs.mkdirSync(at('s', 't'), { recursive: true });
  fs.writeFileSync(at('s', 'old'), '');
  const tree = { recursive: true };
  assert.deepEqual(await heard(folder, tree, () => fs.writeFileSync(at('s', 't', 'a'), 'x')), ['rename:s/t/a', 'change:s/t/a']);
  assert.deepEqual(await heard(folder, tree, () => fs.appendFileSync(at('s', 'old'), 'x')), ['change:s/old']);
  assert.deepEqual(await heard(folder, tree, async () => {
    fs.mkdirSync(at('n'));
    await immediate();
    fs.writeFileSync(at('n', 'b'), '');
  }), ['rename:n', 'rename:n/b']);
  assert.deepEqual(await heard(folder, tree, () => fs.rmSync(at('n', 'b'))), ['rename:n/b']);
  assert.deepEqual(await heard(at('s', 'old'), tree, () => fs.appendFileSync(at('s', 'old'), 'x')), ['change:old']);
  const events = await heard(folder, tree, async () => { fs.rmSync(at('s'), { recursive: true }); });
  assert.deepEqual([...new Set(events)].sort(), ['rename:s', 'rename:s/old', 'rename:s/t', 'rename:s/t/a']);
}));

test('a folder that comes back is told again, with all that is in it', within(async (folder, heard) => {
  const at = (...names) => path.join(folder, ...names);
  const make = () => { fs.mkdirSync(at('s', 't'), { recursive: true }); fs.writeFileSync(at('s', 't', 'a'), ''); };
  make();
  fs.mkdirSync(at('st')); // begins like `s`, and stays
  const events = await heard(folder, { recursive: true }, async () => {
    fs.rmSync(at('s'), { recursive: true });
    await immediate();
    make();
    await immediate();
    fs.writeFileSync(at('st', 'b'), '');
  });
  const last = (name) => events.lastIndexOf(`rename:${name}`);
  assert.deepEqual(events.slice(last('s')), ['rename:s', 'rename:s/t', 'rename:s/t/a', 'rename:st/b']);
}));

test('the flags of a recursive watcher are booleans', within((folder) => {
  const refused = (options) => assert.throws(() => fs.watch(folder, options), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
  for (const recursive of ['x', 1]) refused({ recursive });
  refused({ recursive: true, persistent: 1 });
  refused({ recursive: true, throwIfNoEntry: 0 });
  for (const recursive of [0, null, '']) fs.watch(folder, { recursive, persistent: 'x' }).close();
}));

test('a relative path keeps its spelling after a change of folder', within(async (folder, heard) => {
  const before = process.cwd(), sub = path.join(folder, 'sub');
  fs.mkdirSync(sub);
  process.chdir(folder);
  try {
    for (const [given, name] of [['sub', 'sub'], ['sub/', ''], ['./sub', 'sub']]) {
      assert.deepEqual(await heard(given, {}, () => fs.chmodSync(sub, 0o700)), [`rename:${name}`]);
    }
    assert.throws(() => fs.watch('none'), { path: 'none', message: "ENOENT: no such file or directory, watch 'none'" });
  } finally { process.chdir(before); }
}));

test('names to ignore', within(async (folder, heard) => {
  const at = (...names) => path.join(folder, ...names);
  let round = 0;
  const left = async (ignore, recursive) => {
    const base = at(`${round++}`);
    fs.mkdirSync(path.join(base, 'sub'), { recursive: true });
    const events = await heard(base, { ignore, recursive }, () => {
      for (const name of ['a.log', 'b.txt', '.x.log', 'sub/a.log']) fs.mkdirSync(path.join(base, name));
    });
    return events.map((event) => event.slice('rename:'.length)).filter((name) => name !== 'sub');
  };
  assert.deepEqual(await left('*.log', false), ['b.txt', '.x.log']);
  assert.deepEqual(await left(/^b/, false), ['a.log', '.x.log']);
  assert.deepEqual(await left(['{a,c}.log', (name) => name.startsWith('.')], false), ['b.txt']);
  assert.deepEqual((await left('*.log', true)).sort(), ['.x.log', 'b.txt']);
  assert.deepEqual((await left('sub/*.log', true)).sort(), ['.x.log', 'a.log', 'b.txt']);
  assert.throws(() => fs.watch(folder, { ignore: 1 }), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => fs.watch(folder, { ignore: ['a', ''] }), { code: 'ERR_INVALID_ARG_VALUE' });
}));

test('a file that need not be there', within(async (folder) => {
  const log = [];
  for (const recursive of [false, true]) {
    const watcher = fs.watch(path.join(folder, 'none'), { recursive, throwIfNoEntry: false });
    watcher.on('close', () => log.push(recursive));
    watcher.close();
  }
  await immediate();
  assert.deepEqual(log, [true]);
}));

test('a recursive watcher is an async iterator', within(async (folder) => {
  const events = fs.watch(folder, { recursive: true })[Symbol.asyncIterator]();
  const first = events.next();
  fs.mkdirSync(path.join(folder, 'a'));
  assert.deepEqual((await first).value, { eventType: 'rename', filename: 'a' });
  assert.equal(events.return().done, true);
  assert.equal(events.next().done, true);
  const stop = new AbortController();
  const next = fs.watch(folder, { recursive: true, signal: stop.signal })[Symbol.asyncIterator]().next();
  stop.abort();
  await assert.rejects(next, { name: 'AbortError', code: 'ABORT_ERR' });
}));
