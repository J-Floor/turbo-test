const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

test('a report lists the libraries that process.execPath runs on', () => {
  const { sharedObjects } = process.report.getReport();
  const files = sharedObjects.filter((name) => name.startsWith('/'));
  assert.ok(files.some((file) => /^libc[.]/.test(path.basename(file))));
  const loader = files.find((file) => /^ld-/.test(path.basename(file)));
  // the loader and the folders of the libraries are enough to run that program
  const folders = [...new Set(files.map((file) => path.dirname(file)))].join(':');
  const out = execFileSync(loader, ['--library-path', folders, process.execPath, '-p', '1 + 1'], { encoding: 'utf8' });
  assert.strictEqual(out.trim(), '2');
});
