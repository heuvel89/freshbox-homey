'use strict';

/**
 * impit (Chrome-verbinding) in een eigen worker thread.
 * Zo kan het laden of een hangende aanvraag de rest van FreshBox niet ophouden.
 */

const { parentPort } = require('worker_threads');

const t0 = Date.now();
const say = (msg) => { try { parentPort.postMessage(msg); } catch (e) { /* ouder is weg */ } };
say({ type: 'hello', arch: process.arch, node: process.version });

let client = null;
try {
  // eslint-disable-next-line global-require, import/no-unresolved
  const { Impit } = require('./vendor/impit/index.wrapper.js');
  say({ type: 'stage', stage: `geladen in ${Date.now() - t0} ms` });
  client = new Impit({ browser: 'chrome' });
  say({ type: 'ready', arch: process.arch, node: process.version, ms: Date.now() - t0 });
} catch (err) {
  say({ type: 'failed', error: String((err && err.message) || err).slice(0, 500) });
}

parentPort.on('message', async (msg) => {
  if (!msg || msg.type !== 'fetch' || !client) return;
  try {
    const res = await client.fetch(msg.url, {
      method: msg.method || 'GET',
      headers: msg.headers || {},
      body: msg.body,
      redirect: msg.redirect || 'follow',
      timeout: msg.timeout || 15000,
    });
    const headers = {};
    res.headers.forEach((value, key) => { headers[key] = value; });
    const body = await res.text();
    say({ type: 'response', id: msg.id, status: res.status, headers, body });
  } catch (err) {
    say({ type: 'response', id: msg.id, error: String((err && err.message) || err).slice(0, 500) });
  }
});
