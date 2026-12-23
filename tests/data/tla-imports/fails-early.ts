import { ran } from './shared';
ran('fails-early');
if (Date.now() > 0) throw new Error('early failure');
await Promise.resolve();
