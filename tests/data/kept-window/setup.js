// What a setup file defines on the window: it runs once in a worker that keeps its isolate.
globalThis.setupRuns = (globalThis.setupRuns ?? 0) + 1;
globalThis.beforeSetup ??= ['Worker', 'SharedWorker', 'ResizeObserver', 'IntersectionObserver'].map((name) => typeof globalThis[name]);
const define = (object, name, value) => Object.defineProperty(object, name, { value, configurable: true, writable: true });
define(globalThis, 'Worker', class SetupWorker {});
define(globalThis, 'ResizeObserver', class SetupObserver { observe() {} disconnect() {} });
define(globalThis, 'IntersectionObserver', class SetupIntersection { observe() {} disconnect() {} });
define(navigator, 'clipboard', { from: 'setup' });
define(navigator, 'userAgent', 'setup agent');
define(navigator, 'maxTouchPoints', 5);
define(HTMLElement.prototype, 'offsetWidth', 640);
define(Element.prototype, 'getBoundingClientRect', () => ({ width: 640 }));
define(document, 'startViewTransition', () => 'setup transition');
