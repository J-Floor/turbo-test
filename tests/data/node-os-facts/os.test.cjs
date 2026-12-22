const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const shell = (...args) => execFileSync(args[0], args.slice(1), { encoding: 'utf8' }).trim();

test('the user is the one of the process', () => {
  const user = os.userInfo();
  assert.equal(user.uid, Number(shell('id', '-u')));
  assert.equal(user.gid, Number(shell('id', '-g')));
  assert.equal(user.username, shell('id', '-un'));
  assert.equal(user.homedir, shell('getent', 'passwd', String(user.uid)).split(':')[5]);
  assert.ok(Buffer.isBuffer(os.userInfo({ encoding: 'buffer' }).username));
});
test('tmpdir and homedir follow process.env', () => {
  const { TMPDIR, TMP, TEMP, HOME } = process.env;
  const restored = { TMPDIR, TMP, TEMP, HOME };
  try {
    for (const name of ['TMPDIR', 'TMP', 'TEMP']) delete process.env[name];
    assert.equal(os.tmpdir(), '/tmp');
    process.env.TEMP = '/made/temp';
    assert.equal(os.tmpdir(), '/made/temp');
    process.env.TMPDIR = '/made/up/';
    assert.equal(os.tmpdir(), '/made/up');
    process.env.HOME = '/made/home';
    assert.equal(os.homedir(), '/made/home');
    delete process.env.HOME;
    assert.equal(os.homedir(), os.userInfo().homedir);
  } finally {
    for (const [name, value] of Object.entries(restored)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
test('the system names are the ones uname gives', () => {
  assert.equal(os.hostname(), shell('uname', '-n'));
  assert.equal(os.release(), shell('uname', '-r'));
  assert.equal(os.version(), shell('uname', '-v'));
});
test('memory, load and processors are measured', () => {
  const total = Number(/MemTotal:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8'))[1]) * 1024;
  assert.equal(os.totalmem(), total);
  assert.ok(os.freemem() > 0 && os.freemem() < total);
  assert.equal(os.loadavg().length, 3);
  const uptime = Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]);
  assert.ok(Math.abs(os.uptime() - uptime) < 5);
  assert.ok(os.availableParallelism() >= 1);
  const processors = os.cpus();
  assert.equal(processors.length, fs.readFileSync('/proc/stat', 'utf8').match(/^cpu\d/gm).length);
  assert.deepEqual(Object.keys(processors[0].times), ['user', 'nice', 'sys', 'idle', 'irq']);
  assert.ok(processors[0].times.idle > 0);
});
