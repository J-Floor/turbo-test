// The runtime's sources put together as src/runtime_sources.rs does, for the tests that run them in
// Node's VM.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { constants } from 'node:buffer';

export const read = (name) => fs.readFileSync(new URL('../../src/' + name, import.meta.url), 'utf8');

// Each marker with its source: one `include_str!`, or several in a `concat!`.
function fragments() {
  const entries = read('runtime_sources.rs').matchAll(/"(\/\* __TT_[A-Z0-9_]+__ \*\/)",\s*(include_str!\("[^"]+"\)|concat!\([\s\S]*?\n\s*\))/g);
  const text = (expression) => [...expression.matchAll(/include_str!\("([^"]+)"\)/g)].map((match) => read(match[1])).join('');
  // These controls run in Node's VM; native tests separately check the linked V8 limits.
  const limits = `MAX_LENGTH: ${constants.MAX_LENGTH}, MAX_STRING_LENGTH: ${constants.MAX_STRING_LENGTH}`;
  return [...entries].map(([, marker, expression]) => [marker, text(expression)]).concat([['/* __TT_NODE_BUFFER_LIMITS__ */', limits]]);
}

export function assembled(name) {
  const source = fragments().reduce((text, [marker, fragment]) => text.replaceAll(marker, () => fragment), read(name));
  assert.deepEqual(source.match(/\/\* __TT_[A-Z0-9_]+__ \*\//g), null);
  return source;
}
