export const token = {};
export const runs: Record<string, number> = ((globalThis as any).runs ??= {});
export const ran = (name: string) => { runs[name] = (runs[name] ?? 0) + 1; order.push(name); };
export const order: string[] = [];
ran('shared');
