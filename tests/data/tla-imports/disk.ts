import { readdir } from 'node:fs/promises';
export const value = (await readdir('.')).length > 0 ? 'f' : '';
