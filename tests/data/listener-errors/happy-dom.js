// @vitest-environment happy-dom
import { test } from 'vitest';

const fail = (label) => () => { throw new Error('reported: ' + label); };

test('reports what listeners and a FileReader throw', async () => {
  const div = document.body.appendChild(document.createElement('div'));
  div.addEventListener('click', fail('element listener'));
  div.click();
  const reader = new FileReader();
  reader.onload = fail('file reader');
  reader.readAsText(new Blob(['a']));
  await new Promise((resolve) => setTimeout(resolve, 100));
});

// what React does around a component's code: it listens for the error itself
test('an error listener added around a dispatch keeps the error', () => {
  const seen = [];
  const listen = (event) => { seen.push(event.error.message); event.preventDefault(); };
  const target = document.createElement('div');
  target.addEventListener('x', fail('handled by the listener'));
  window.addEventListener('error', listen);
  target.dispatchEvent(new Event('x'));
  window.removeEventListener('error', listen);
});
