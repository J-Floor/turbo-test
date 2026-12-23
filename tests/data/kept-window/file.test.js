import { expect, test } from 'vitest';
test('the window is as the setup file left it', () => {
  const layout = navigator.vendor === '' ? 'function' : 'undefined'; // happy-dom has the observers
  expect(globalThis.beforeSetup).toEqual(['undefined', 'undefined', layout, layout]);
  expect([Worker.name, ResizeObserver.name, IntersectionObserver.name]).toEqual(['SetupWorker', 'SetupObserver', 'SetupIntersection']);
  expect(typeof SharedWorker).toBe('undefined');
  expect([navigator.clipboard.from, navigator.userAgent, navigator.maxTouchPoints, navigator.language]).toEqual(['setup', 'setup agent', 5, 'en-US']);
  const element = document.createElement('div');
  expect([element.offsetWidth, element.offsetHeight, element.getBoundingClientRect().width]).toEqual([640, 0, 640]);
  expect(document.startViewTransition()).toBe('setup transition');
  expect(location.href).toBe('http://localhost:3000/');
});
