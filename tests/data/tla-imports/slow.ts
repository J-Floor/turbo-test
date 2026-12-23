import { ran } from './shared';
ran('slow');
await new Promise((resolve) => setTimeout(resolve, 10));
export const value = 'slow';
