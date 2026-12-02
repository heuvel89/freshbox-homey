'use strict';

/**
 * Verbinding met HelloFresh: de gewone fetch van Node.js.
 * Inloggen gebeurt op de telefoon (koppelscherm), omdat HelloFresh dat vanaf Homey blokkeert;
 * gegevens ophalen en verversen werkt gewoon vanaf Homey.
 */

let last = '';

async function httpFetch(url, options = {}) {
  const res = await fetch(url, options);
  last = `${res.status}${res.status === 403 ? ' (geblokkeerd)' : ''}`;
  return res;
}

function transportInfo() {
  return `Node.js fetch, laatste antwoord ${last || 'nog geen'}`;
}

module.exports = { httpFetch, transportInfo };
