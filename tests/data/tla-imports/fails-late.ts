import { ran } from './shared';
export type Never = never;
ran('fails-late');
await Promise.resolve();
throw new Error('late failure');
