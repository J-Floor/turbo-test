import './early';
import { ran, token } from './shared';
import { make } from './source';
ran('waits');
export let live = 'before';
export const got = await make();
live = 'after';
export const seen = token;
export const change = (to: string) => { live = to; };
