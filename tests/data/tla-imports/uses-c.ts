const c: any = await import('./mock-c');
export const used = 'c:' + c.v;
