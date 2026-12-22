const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { spawn, exec } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');

const LEAVE = 'sleep 30 >/dev/null 2>&1 & echo $!';
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function lives(started) {
  const pid = Number(await started);
  assert.ok(pid > 0);
  await wait(100);
  const answer = alive(pid);
  if (answer) process.kill(pid);
  return answer;
}

test('what a shell left in the background lives on after the shell has ended', async () => {
  const child = spawn('/bin/sh', ['-c', LEAVE], { stdio: ['ignore', 'pipe', 'ignore'] });
  let text = '';
  child.stdout.on('data', (chunk) => { text += chunk; });
  assert.strictEqual(await lives(new Promise((resolve) => child.on('close', () => resolve(text)))), true);
});

test('the same after exec', async () => {
  const started = new Promise((resolve, reject) => exec(LEAVE, (error, stdout) => (error ? reject(error) : resolve(stdout))));
  assert.strictEqual(await lives(started), true);
});
