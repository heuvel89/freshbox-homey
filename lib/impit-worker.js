'use strict';

/**
 * Apart proces voor impit (Chrome-verbinding).
 * impit is een ingebouwd programmaatje; als dat op een Homey niet werkt of crasht,
 * stopt alleen dit proces en blijft FreshBox zelf draaien.
 */

let client;
try {
  // eslint-disable-next-line global-require, import/no-unresolved
  const { Impit } = require('./vendor/impit/index.wrapper.js');
  client = new Impit({ browser: 'chrome' });
  process.send({ type: 'ready', arch: process.arch, node: process.version });
} catch (err) {
  process.send({ type: 'failed', error: String((err && err.message) || err).slice(0, 500) });
  process.exit(0);
}

process.on('message', async (msg) => {
  if (!msg || msg.type !== 'fetch') return;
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
    process.send({ type: 'response', id: msg.id, status: res.status, headers, body });
  } catch (err) {
    process.send({ type: 'response', id: msg.id, error: String((err && err.message) || err).slice(0, 500) });
  }
});
