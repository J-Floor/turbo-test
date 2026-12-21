import { expect, it, vi } from 'vitest'
import raw from './sample.txt?raw'
import url from './sample.txt?url'
import inline from './sample.txt?inline'
import plain from './sample.txt'
import png from './pic.png?v=1'
import pngInline from './pic.png?inline'

const actual = async (id: string) => (await vi.importActual<{ default: string }>(id)).default

it('a static ?raw import', () => {
  expect(raw).toBe('hello raw\n')
})
it('importActual of ?raw', async () => {
  expect(await actual('./sample.txt?raw')).toBe('hello raw\n')
})
it('importActual of ?url, a plain asset and an asset with a query', async () => {
  expect(await actual('./sample.txt?url')).toBe(url)
  expect(url).toMatch(/^\/.*sample\.txt$/)
  expect(await actual('./sample.txt')).toBe(plain)
  expect(await actual('./pic.png?v=1')).toBe(png)
  expect(png).toMatch(/^\/.*pic\.png\?v=1$/)
})
it('?inline is a base64 data URL, static and importActual', async () => {
  expect(inline).toBe('data:text/plain;base64,aGVsbG8gcmF3Cg==')
  expect(pngInline).toBe('data:image/png;base64,bm90IHJlYWxseSBhIHBuZw==')
  expect(await actual('./sample.txt?inline')).toBe(inline)
  expect(await actual('./pic.png?inline')).toBe(pngInline)
})
it('importMock of an asset', async () => {
  expect((await vi.importMock<{ default: string }>('./sample.txt?raw')).default).toBe('hello raw\n')
})
