import { ran } from './shared';
ran('each');
export const all: number[] = [];
for await (const value of [1, 2]) all.push(value);
