'use strict';

/**
 * Apart proces voor impit (Chrome-verbinding).
 * impit is een ingebouwd programmaatje; als dat op een Homey niet werkt of crasht,
 * stopt alleen dit proces en blijft FreshBox zelf draaien.
 */

const t0 = Date.now();
const say = (msg) => { try { process.send(msg); } catch (e) { /* ouder is weg */ } };
say({ type: 'hello', arch: process.arch, platform: process.platform, node: process.version });

let client;
try {
  // eslint-disable-next-line global-require, import/no-unresolved
  const { Impit } = require('./vendor/impit/index.wrapper.js');
  say({ type: 'stage', stage: `geladen in ${Date.now() - t0} ms` });
  client = new Impit({ browser: 'chrome' });
  say({ type: 'ready', arch: process.arch, node: process.version, ms: Date.now() - t0 });
} catch (err) {
  say({ type: 'failed', error: String((err && err.message) || err).slice(0, 500) });
  setTimeout(() => process.exit(0), 100);
}

process.on('message', async (msg) => {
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

// Stoppen als FreshBox zelf stopt
process.on('disconnect', () => process.exit(0));
