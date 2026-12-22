export const base = new URL('http://lib/x');
export const since = new Date(5);
export const names = new Map([['a', 1]]);
export const make = () => new URL('http://lib/made');
export const nested = { run: () => 1, at: new URL('http://lib/y') };
