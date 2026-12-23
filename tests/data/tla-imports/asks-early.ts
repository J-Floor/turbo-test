export let value = 'first';
const asked = await import('./asked-early');
value = 'then ' + asked.value;
