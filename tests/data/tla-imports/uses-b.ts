const b: any = await import('./mock-b');
export const used = 'b:' + b.v;
