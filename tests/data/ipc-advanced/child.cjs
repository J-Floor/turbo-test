const { MessageChannel } = require('node:worker_threads');
const views = require('./views.cjs');

function hosts() {
  const { port1 } = new MessageChannel();
  const env = process.env;
  const cyclic = { env, again: env, port: port1 };
  cyclic.itself = cyclic;
  process.send(cyclic);
  port1.close();
}
process.on('message', (message) => {
  if (message === 'views') { process.send(views.message()); return; }
  if (message === 'hosts') { hosts(); return; }
  if (message?.check) { process.send(views.problem(message)); return; }
  const seen = message?.bytes && [message.bytes.constructor.name, String(message.bytes)];
  process.send({ seen, message, big: process.argv[2] === 'json' ? 1 : 2n ** 70n });
});
