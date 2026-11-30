'use strict';

/**
 * Verbinding met HelloFresh.
 *
 * HelloFresh laat via Cloudflare alleen verbindingen door die op een echte browser lijken.
 * Daarom gebruikt FreshBox, als die meegebouwd is, impit (github.com/apify/impit): die bouwt
 * de verbinding op zoals Chrome. Lukt dat niet (bijvoorbeeld op een ander soort Homey),
 * dan valt de app terug op de gewone fetch van Node.js.
 *
 * impit wordt bij het publiceren in lib/vendor/impit gezet (zie .github/workflows/publish.yml),
 * met de versies voor Linux arm64 (Homey Pro en Homey Pro mini).
 */

let client = null;
let loadError = null;
let tried = false;

function impit() {
  if (tried) return client;
  tried = true;
  try {
    // eslint-disable-next-line global-require, import/no-unresolved
    const { Impit } = require('./vendor/impit/index.wrapper.js');
    client = new Impit({ browser: 'chrome' });
  } catch (err) {
    loadError = err;
    client = null;
  }
  return client;
}

/** Zoals fetch(), maar via Chrome-verbinding als die er is */
async function httpFetch(url, options = {}) {
  const c = impit();
  if (c) {
    try {
      const headers = { ...(options.headers || {}) };
      // impit zet zelf de User-Agent en andere Chrome-headers die bij de verbinding passen
      delete headers['User-Agent'];
      return await c.fetch(String(url), {
        method: options.method || 'GET',
        headers,
        body: options.body,
        redirect: options.redirect || 'follow',
        signal: options.signal,
        timeout: 15000,
      });
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      loadError = err;
      // Eén keer terugvallen op de gewone verbinding
    }
  }
  return fetch(url, options);
}

/** Voor de instellingenpagina: welke verbinding wordt gebruikt */
function transportInfo() {
  impit();
  if (client) return loadError ? `Chrome (impit), laatste fout: ${loadError.message}` : 'Chrome (impit)';
  return `Node.js fetch${loadError ? ` (impit niet geladen: ${String(loadError.message).slice(0, 200)})` : ''}`;
}

module.exports = { httpFetch, transportInfo };
