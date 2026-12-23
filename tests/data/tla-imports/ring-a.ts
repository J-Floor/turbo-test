import { b, readA } from './ring-b';
await Promise.resolve();
export const a = 'a after ' + b;
export const viaB = () => readA();
