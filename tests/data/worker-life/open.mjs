// For the tests of this folder: whatever a test leaves open, it ends. No worker and no port of a test that
// failed keeps the process alive, and a test that waits for something that does not come fails.
import * as threads from 'node:worker_threads';

const LIMIT = 30000;
const open = new Set();
export class Worker extends threads.Worker {
  constructor(...options) {
    super(...options);
    open.add(() => this.terminate());
    // Heard from the start: the exit can come in the same turn as the last message, before a test that waits
    // for the message goes on.
    this.ended = new Promise((resolve) => this.once('exit', resolve));
  }
}
export class MessageChannel extends threads.MessageChannel {
  constructor() { super(); for (const port of [this.port1, this.port2]) open.add(() => port.close()); }
}
function limited(run) {
  let timer;
  const over = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`not over after ${LIMIT} ms`)), LIMIT); });
  return Promise.race([run(), over]).finally(() => clearTimeout(timer));
}
const define = globalThis.it ?? (await import('node:test')).test;
export const test = (name, run) => define(name, async () => {
  try { await limited(async () => run()); } finally {
    const ends = [...open].map((end) => end());
    open.clear();
    await Promise.all(ends);
  }
});
export const timer = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// On a busy machine the time can be over before the loop looks at the ports: a few turns more. It ends in a
// timer, as in Node the phase of the loop decides if a close comes before the messages.
export async function wait(ms) {
  await timer(ms);
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
  await timer(1);
}
