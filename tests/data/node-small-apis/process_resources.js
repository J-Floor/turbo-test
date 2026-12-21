const count = (name) => process.getActiveResourcesInfo().filter((type) => type === name).length;
test('process.getActiveResourcesInfo lists a Timeout per pending timer and an Immediate per pending immediate', () => {
 expect(Array.isArray(process.getActiveResourcesInfo())).toBe(true);
 const timeouts = count('Timeout');
 const immediates = count('Immediate');
 const first = setTimeout(() => {}, 1000);
 const second = setTimeout(() => {}, 2000);
 const interval = setInterval(() => {}, 3000);
 const immediate = setImmediate(() => {});
 expect(count('Timeout') - timeouts).toBe(3);
 expect(count('Immediate') - immediates).toBe(1);
 clearTimeout(first);
 expect(count('Timeout') - timeouts).toBe(2);
 clearTimeout(second);
 clearInterval(interval);
 clearImmediate(immediate);
 expect(count('Timeout')).toBe(timeouts);
 expect(count('Immediate')).toBe(immediates);
 expect(process.getActiveResourcesInfo().every((type) => typeof type === 'string')).toBe(true);
 expect(process.getActiveResourcesInfo.name).toBe('getActiveResourcesInfo');
});
test('a timer that has fired is no longer active', async () => {
 const before = count('Timeout');
 await new Promise((resolve) => setTimeout(resolve, 5));
 expect(count('Timeout')).toBe(before);
});
