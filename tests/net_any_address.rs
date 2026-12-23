//! node:net, and what stands on it, on any address: clients, servers and the names they look up.
//! The same files pass in Node, which is the control.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn clients_connect_to_any_address() {
    let file = include_str!("data/net-any-address/connect.test.cjs");
    modes::matches_node("net-any-connect", &[("connect.test.cjs", file)], 20);
}

#[test]
fn servers_listen_on_any_address() {
    let file = include_str!("data/net-any-address/listen.test.cjs");
    modes::matches_node("net-any-listen", &[("listen.test.cjs", file)], 10);
}

/// undici looks into the state of its stream for what has come.
#[test]
fn undici_reads_a_body_late() {
    let file = include_str!("data/net-any-address/undici.test.cjs");
    modes::matches_node("undici-late-body", &[("undici.test.cjs", file)], 1);
}

/// In a DOM environment fetch stays on the machine; node:http, which is Node's, does not.
#[test]
fn fetch_in_a_dom_environment_stays_on_loopback() {
    let test = "// @vitest-environment jsdom
const http = require('node:http')
test('loopback only', async () => {
  const server = http.createServer((request, response) => response.end('here')).listen(0, '127.0.0.1')
  await new Promise((resolve) => server.on('listening', resolve))
  const { port } = server.address()
  expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('here')
  const error = await fetch('http://192.0.2.1/').catch((reason) => reason)
  expect(error.cause.message).toBe('fetch in a DOM environment supports loopback addresses only')
  server.closeAllConnections()
  server.close()
})
";
    let p = modes::project("dom-fetch", &[("dom.test.cjs", test)]);
    for env in modes::MODES {
        modes::passes_in(&p, env, 1);
    }
}
