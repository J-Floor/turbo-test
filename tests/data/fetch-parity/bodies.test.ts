import { expect, it } from 'vitest';
const url = 'http://example.com/p';
const mime = (value: string | null) => (value ?? '').replace(/\d{11,}/g, 'N');
const kinds: [string, () => BodyInit, string | null][] = [
  ['string', () => 'h\u00e9llo', 'text/plain;charset=UTF-8'],
  ['URLSearchParams', () => new URLSearchParams({ a: '1 2' }), 'application/x-www-form-urlencoded;charset=UTF-8'],
  ['Blob with a type', () => new Blob(['x'], { type: 'a/b' }), 'a/b'],
  ['Blob without', () => new Blob(['x']), null],
  ['File', () => new File(['x'], 'f.txt', { type: 'text/csv' }), 'text/csv'],
  ['Uint8Array', () => new Uint8Array([104, 105]), null],
  ['ArrayBuffer', () => new Uint8Array([104, 105]).buffer, null],
  ['DataView', () => new DataView(new Uint8Array([104, 105]).buffer), null],
  ['FormData', () => { const form = new FormData(); form.append('a', 'b'); return form; }, 'multipart/form-data; boundary=----formdata-undici-N'],
];
it('gives every body kind its content type and reads back through each reader', async () => {
  for (const [name, make, type] of kinds) {
    expect(mime(new Response(make()).headers.get('content-type')) || null, name).toBe(type);
    expect(mime(new Request(url, { method: 'POST', body: make() }).headers.get('content-type')) || null, name).toBe(type);
    expect(new Response(make(), { headers: { 'Content-Type': 'my/type' } }).headers.get('content-type'), name).toBe('my/type');
    const response = new Response(make()), request = new Request(url, { method: 'POST', body: make() });
    const text = await response.clone().text();
    expect(new Uint8Array(await response.clone().arrayBuffer()), name).toEqual(new TextEncoder().encode(text));
    expect(await response.clone().bytes(), name).toEqual(new TextEncoder().encode(text));
    expect(await (await response.clone().blob()).text(), name).toBe(text);
    expect(await request.text().then((value) => value.length), name).toBe(text.length);
  }
  expect(await new Response('x', { headers: { 'content-type': 'Text/X;  Charset=UTF-8' } }).blob().then((blob) => blob.type)).toBe('text/x;charset=utf-8');
  expect(await new Response('x').blob().then((blob) => blob.type)).toBe('text/plain;charset=utf-8');
  expect(await new Response(new Uint8Array([1])).blob().then((blob) => blob.type)).toBe('');
});
it('copies the bytes it is given and takes the right window of a view', async () => {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const response = new Response(bytes.subarray(1, 3));
  bytes[1] = 9;
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([2, 3]);
  expect((await new Response('h\u00e9').arrayBuffer()).byteLength).toBe(3);
  expect([...await new Response(new Uint8Array([0xef, 0xbb, 0xbf, 104, 105])).bytes()]).toEqual([0xef, 0xbb, 0xbf, 104, 105]);
  expect(await new Response(new Uint8Array([0xef, 0xbb, 0xbf, 104, 105])).text()).toBe('hi');
  expect(await new Response({ toString: () => 'obj' } as never).text()).toBe('obj');
  expect(new Response({} as never).headers.get('content-type')).toBe('text/plain;charset=UTF-8');
  await expect(new Response({ a: 1 } as never).json()).rejects.toThrow(SyntaxError);
});
it('writes multipart as undici does and parses it back with files', async () => {
  const form = new FormData();
  form.append('a', '1');
  form.append('a', 'two\nlines');
  form.append('f', new Blob(['zz'], { type: 't/p' }), 'f "q".bin');
  form.append('\u00e9', '\u00fc\u20ac');
  const text = mime(await new Response(form).text());
  expect(text).toBe([
    '------formdata-undici-N', 'Content-Disposition: form-data; name="a"', '', '1',
    '------formdata-undici-N', 'Content-Disposition: form-data; name="a"', '', 'two\r\nlines',
    '------formdata-undici-N', 'Content-Disposition: form-data; name="f"; filename="f %22q%22.bin"', 'Content-Type: t/p', '', 'zz',
    '------formdata-undici-N', 'Content-Disposition: form-data; name="\u00e9"', '', '\u00fc\u20ac',
    '------formdata-undici-N--', '',
  ].join('\r\n'));
  form.append('b', new Blob([new Uint8Array([0, 255, 13, 10, 128])]));
  const parsed = await new Response(form).formData();
  expect([...parsed.keys()]).toEqual(['a', 'a', 'f', '\u00e9', 'b']);
  expect(parsed.getAll('a')).toEqual(['1', 'two\r\nlines']);
  const file = parsed.get('f') as File;
  expect([file.name, file.type, file.size, await file.text()]).toEqual(['f "q".bin', 't/p', 2, 'zz']);
  expect(parsed.get('\u00e9')).toBe('\u00fc\u20ac');
  expect([...new Uint8Array(await (parsed.get('b') as File).arrayBuffer())]).toEqual([0, 255, 13, 10, 128]);
  expect(parsed).toBeInstanceOf(FormData);
});
it('streams multipart one entry at a time and snapshots the form when the body is made', async () => {
  const form = new FormData();
  form.append('a', '1');
  form.append('b', '2');
  const response = new Response(form);
  form.append('c', '3');
  const reader = response.body!.getReader();
  const sizes: number[] = [];
  for (let step = await reader.read(); !step.done; step = await reader.read()) sizes.push(step.value.length);
  expect(sizes.length).toBe(3);
  expect([...(await new Response(form).formData()).keys()]).toEqual(['a', 'b', 'c']);
  const request = new Request(url, { method: 'POST', body: form });
  expect([...(await request.clone().formData()).keys()]).toEqual(['a', 'b', 'c']);
});
const parse = async (body: string, type: string) => [...(await new Response(body, { headers: { 'content-type': type } }).formData()).entries()].map(([name, value]) => [name, typeof value === 'string' ? value : [value.name, value.type]]);
it('parses multipart and urlencoded bodies', async () => {
  const multipart = 'multipart/form-data; boundary=b';
  const part = (disposition: string, value: string, extra = '') => `--b\r\nContent-Disposition: ${disposition}\r\n${extra}\r\n${value}\r\n`;
  expect(await parse(part('form-data; name="a"', 'v') + '--b--\r\n', multipart)).toEqual([['a', 'v']]);
  expect(await parse('junk\r\n' + part('form-data; name="a"', 'v') + '--b--\r\nepilogue', multipart)).toEqual([['a', 'v']]);
  expect(await parse(part('form-data; name="f"; filename="x.txt"', 'd', 'Content-Type: a/b\r\n') + '--b--\r\n', multipart)).toEqual([['f', ['x.txt', 'a/b']]]);
  expect(await parse(part('form-data; name="f"; filename=""', 'd') + '--b--\r\n', multipart)).toEqual([['f', ['', 'text/plain']]]);
  expect(await parse(part('form-data; name="a%22b%0Ac"', 'v') + '--b--\r\n', multipart)).toEqual([['a"b\nc', 'v']]);
  expect(await parse(part('form-data; name="a"', '\u00fc\u20ac') + '--b--\r\n', multipart)).toEqual([['a', '\u00fc\u20ac']]);
  expect(await parse('--b b\r\nContent-Disposition: form-data; name="a"\r\n\r\nv\r\n--b b--\r\n', 'multipart/form-data; boundary="b b"')).toEqual([['a', 'v']]);
  expect(await parse('--b--\r\n', multipart)).toEqual([]);
  for (const bad of ['garbage', part('form-data; name="a"', 'v'), part('form-data', 'v') + '--b--\r\n']) await expect(parse(bad, multipart)).rejects.toThrow('Failed to parse body as FormData');
  await expect(parse('x', 'multipart/form-data')).rejects.toThrow('Failed to parse body as FormData');
  expect(await parse('a=1&a=2&b=%20x+y&c', 'Application/X-WWW-Form-Urlencoded; charset=utf-8')).toEqual([['a', '1'], ['a', '2'], ['b', ' x y'], ['c', '']]);
  expect(await parse('', 'application/x-www-form-urlencoded')).toEqual([]);
  await expect(parse('x', 'text/plain')).rejects.toThrow('Content-Type was not one of');
  await expect(new Response('x').formData()).rejects.toThrow('Content-Type was not one of');
  const used = new Response('a=1', { headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  await used.formData();
  expect(used.bodyUsed).toBe(true);
  await expect(used.formData()).rejects.toThrow(TypeError);
});
it('stores a Blob in a FormData as a File and checks its arguments', () => {
  const form = new FormData();
  const blob = new Blob(['x'], { type: 'a/b' });
  form.append('b', blob);
  const stored = form.get('b') as File;
  expect([stored instanceof File, stored.name, stored.type, stored === (blob as unknown)]).toEqual([true, 'blob', 'a/b', false]);
  const file = new File(['x'], 'n.txt', { lastModified: 7 });
  form.append('kept', file);
  form.append('renamed', file, 'other');
  expect(form.get('kept')).toBe(file);
  const renamed = form.get('renamed') as File;
  expect([renamed.name, renamed.lastModified, renamed === file]).toEqual(['other', 7, false]);
  form.append('s', 'one');
  form.append('s', 'two');
  form.set('s', 'three');
  expect([form.getAll('s'), form.has('s'), form.get('zz'), Object.keys(form), String(form)]).toEqual([['three'], true, null, [], '[object FormData]']);
  expect(() => (form as any).append('a', 'b', 'c')).toThrow('Blob');
  expect(() => (form as any).append('a')).toThrow('2 arguments required');
  expect(() => new (FormData as any)(1)).toThrow(TypeError);
  expect(form.entries()[Symbol.iterator]).toBeTypeOf('function');
  form.delete('s');
  expect(form.has('s')).toBe(false);
  const seen: unknown[] = [];
  form.forEach((value, name, owner) => seen.push([name, owner === form]));
  expect(seen[0]).toEqual(['b', true]);
});
