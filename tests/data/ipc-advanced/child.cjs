process.on('message', (message) => {
  const seen = message?.bytes && [message.bytes.constructor.name, String(message.bytes)];
  process.send({ seen, message, big: process.argv[2] === 'json' ? 1 : 2n ** 70n });
});
