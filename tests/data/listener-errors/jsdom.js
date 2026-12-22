// @vitest-environment jsdom
import { test, expect } from 'vitest';

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
const fail = (label) => () => { throw new Error('reported: ' + label); };
const element = () => document.body.appendChild(document.createElement('div'));

test('reports what DOM callbacks throw', async () => {
  const div = element();
  let others = 0;
  div.addEventListener('click', fail('element listener'));
  div.addEventListener('click', () => { others++; });
  div.click();
  window.addEventListener('message', fail('posted message'));
  window.postMessage(1, '*');
  queueMicrotask(fail('microtask'));
  new MutationObserver(fail('mutation observer')).observe(div, { attributes: true });
  div.setAttribute('data-a', '1');
  const controller = new AbortController();
  controller.signal.addEventListener('abort', fail('abort listener'));
  controller.abort();
  const reader = new FileReader();
  reader.onload = fail('file reader');
  reader.readAsText(new Blob(['a']));
  await settle();
  expect(others).toBe(1);
  expect(new MutationObserver(() => {})).toBeInstanceOf(MutationObserver);
});
