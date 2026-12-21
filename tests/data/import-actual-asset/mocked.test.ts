import { expect, it, vi } from 'vitest'

vi.mock('./sample.txt', () => ({ default: 'mocked plain' }))
vi.mock('./sample.txt?raw', () => ({ default: 'mocked raw' }))

it('a mock of the plain id leaves the ?raw id alone, and importActual reads the file', async () => {
  expect((await import('./sample.txt')).default).toBe('mocked plain')
  expect((await import('./sample.txt?raw')).default).toBe('mocked raw')
  expect((await vi.importActual<{ default: string }>('./sample.txt?raw')).default).toBe('hello raw\n')
  expect((await vi.importActual<{ default: string }>('./sample.txt')).default).toMatch(/^\/.*sample\.txt$/)
})
