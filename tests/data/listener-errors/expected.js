// @vitest-environment jsdom
import { test, expect } from 'vitest';

const fail = () => { throw new Error('expected by the test'); };

test('a test that listens for the errors keeps them', () => {
  const seen = [];
  const listen = (event) => { seen.push(event.error.message); event.preventDefault(); };
  window.addEventListener('error', listen);
  const div = document.body.appendChild(document.createElement('div'));
  div.addEventListener('click', fail);
  div.click();
  window.removeEventListener('error', listen);
  expect(seen).toEqual(['expected by the test']);
});

test('an uncaughtException handler takes them', async () => {
  const seen = [];
  const listen = (error) => seen.push(error.message);
  process.on('uncaughtException', listen);
  const div = document.body.appendChild(document.createElement('div'));
  div.addEventListener('click', fail);
  div.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  process.off('uncaughtException', listen);
  expect(seen).toEqual(['expected by the test']);
});
