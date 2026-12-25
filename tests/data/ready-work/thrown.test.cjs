const { randomBytes, randomFill } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fail = () => { throw new Error('from the callback'); };
const wait = () => new Promise((resolve) => setTimeout(resolve, 20));

test('fs.stat', async () => { fs.stat(__filename, fail); await wait(); });
test('randomBytes', async () => { randomBytes(2, fail); await wait(); });
test('randomFill', async () => { randomFill(Buffer.alloc(2), fail); await wait(); });
test('a file stream', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'thrown-'));
  const stream = fs.createWriteStream(path.join(folder, 'out'));
  stream.write('x', fail);
  await wait();
  stream.destroy();
  fs.rmSync(folder, { recursive: true });
});
test('nothing', wait);
