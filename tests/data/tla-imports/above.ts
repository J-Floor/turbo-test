import { got, seen as inner } from './waits';
import './late';
import type { Never } from './fails-late';
export const seen = inner;
export const gotAbove: string | Never = got;
