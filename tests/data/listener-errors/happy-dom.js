// @vitest-environment happy-dom
import { test } from 'vitest';

const fail = (label) => () => { throw new Error('reported: ' + label); };

test('fails the run even when the test listens for errors', async () => {
  window.addEventListener('error', (event) => event.preventDefault());
  const div = document.body.appendChild(document.createElement('div'));
  div.addEventListener('click', fail('listener beside an error listener'));
  div.click();
  const reader = new FileReader();
  reader.onload = fail('file reader');
  reader.readAsText(new Blob(['a']));
  await new Promise((resolve) => setTimeout(resolve, 100));
});
