import { expect, it, vi } from 'vitest'

it('importActual twice and import() give one namespace', async () => {
  const first = await vi.importActual('./sample.txt?raw')
  expect(await vi.importActual('./sample.txt?raw')).toBe(first)
  expect(await import('./sample.txt?raw')).toBe(first)
})
it('an id that does not exist rejects, importActual and import() alike', async () => {
  await expect(vi.importActual('./nope.txt?raw')).rejects.toThrow(/ENOENT|nope/)
  await expect(import('./nope.txt?raw')).rejects.toThrow(/ENOENT|nope/)
})
