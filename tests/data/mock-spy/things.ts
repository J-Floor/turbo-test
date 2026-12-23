export const one = () => 1;
export default class Kind {
  two() { return 2; }
}
export class Holder {
  #value = 7;
  value() { return this.#value; }
}
export const holder = new Holder();
export const calls = { inner: () => 'inner', outer: (): string => calls.inner() };
export const list = [() => 'listed'];
export const address = new URL('http://example.com/');
export const later = async () => 5;
