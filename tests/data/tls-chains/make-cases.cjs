// The second half of make-certificates.sh: asks Node for its verdict on each row, as a client of
// such a server and as a server of such a client.
const tls = require('node:tls');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(name, 'utf8');
const texts = {};
for (const file of fs.readdirSync('.')) if (/\.(pem|crl)$/.test(file)) texts[file] = read(file);
const pem = (names) => names.map((name) => texts[name + '.pem']);
const plain = { key: read('self.key'), cert: read('self.pem') };
const once = (emitter, name) => new Promise((resolve) => emitter.once(name, resolve));
// the weak ones too: what a peer sends is not this side's to judge
const LOW = { ciphers: 'DEFAULT:@SECLEVEL=0' };

// OpenSSL 3.5.10 (Node 26) asks for no list about a root; 3.5.8 (Node 24.22) does
const MOVED = ['crl[onlyPeers]', 'crlPlaced', 'crlSelfCa', 'list[placedBelow below]'];

// what `judge`, the options of one side, makes of `identity`, the certificate of the other one
async function verdict(...args) {
  // options that cannot be read throw
  try { return await judged(...args); } catch (error) { if (error.code !== 'ERR_CRYPTO_OPERATION_FAILED') { console.error(error); process.exit(1); } return error.code; }
}
async function judged(judge, identity, clientJudges) {
  const lax = { rejectUnauthorized: false };
  const own = clientJudges ? identity : plain;
  const server = tls.createServer({ ...own, ...LOW, ...(clientJudges ? {} : { ...judge, ciphers: undefined, ...lax, requestCert: true }) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const accepted = once(server, 'secureConnection');
  // (an empty ca keeps OpenSSL from adding issuers to what the client sends)
  const client = tls.connect({ port: server.address().port, host: '127.0.0.1', checkServerIdentity() {}, ...lax, ...(clientJudges ? judge : { ...identity, ...LOW, ca: [] }) });
  client.on('error', (error) => { console.error(error); process.exit(1); });
  await once(client, 'secureConnect');
  const reason = (clientJudges ? client : await accepted).authorizationError;
  client.destroy(); server.close();
  return reason ?? null;
}

(async () => {
  const cases = [];
  for (const line of read('rows').trim().split('\n')) {
    const [name, chain, ca, crl, partial] = line.split('|').map((text, at) => (at && at < 4 ? text.split(' ').filter(Boolean) : text));
    const judge = { ca: pem(ca), allowPartialTrustChain: Boolean(partial), ...(crl.length && { crl: crl.map((one) => texts[one + '.crl']) }) };
    const key = fs.existsSync(chain[0] + '.key') ? chain[0] : 'ok';
    const identity = { key: read(key + '.key'), cert: pem(chain).join('') };
    const row = { name, chain, ca, crl, partial: Boolean(partial), server: await verdict(judge, identity, true), client: await verdict(judge, identity, false) };
    // no server or client of a test can have one of these itself
    cases.push({ ...row, ...(['sha1', 'betweenSha1', 'rsa1024'].includes(name) && { weak: true }), ...(MOVED.includes(name) && { moved: true }) });
  }
  const used = new Set(cases.flatMap(({ chain, ca, crl }) => [...chain, ...ca].map((one) => one + '.pem').concat(crl.map((one) => one + '.crl'))));
  const kept = Object.fromEntries(Object.entries(texts).filter(([name]) => used.has(name)));
  // the few keys that are not the common one
  for (const { chain: [name] } of cases) if (fs.existsSync(name + '.key') && read(name + '.key') !== read('peer.key')) kept[name + '.key'] = read(name + '.key');
  fs.writeFileSync(path.join(process.argv[2], 'certificates.json'), JSON.stringify({ peerKey: read('peer.key'), ...kept }, null, 1) + '\n');
  fs.writeFileSync(path.join(process.argv[2], 'cases.json'), '[\n' + cases.map((row) => JSON.stringify(row)).join(',\n') + '\n]\n');
  console.log(cases.length + ' cases, ' + Object.keys(kept).length + ' certificates and lists');
  process.exit(); // a server whose client could not even be made still listens
})();
