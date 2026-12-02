'use strict';

/**
 * Verbinding met HelloFresh.
 *
 * Gegevens ophalen werkt met de gewone verbinding. Inloggen met wachtwoord blokkeert HelloFresh
 * (Cloudflare) vanaf Homey; dat doet het koppelscherm daarom op de telefoon.
 * Daarom gebruikt FreshBox, als die meegebouwd is, impit (github.com/apify/impit): die bouwt
 * de verbinding op zoals Chrome. impit draait in een eigen worker thread (impit-worker.js), zodat
 * laden of een hangende aanvraag de app niet ophoudt. Stopt FreshBox tijdens het laden, dan
 * wordt impit daarna niet meer geprobeerd (crashbeveiliging). Lukt het niet, dan gebruikt de app de gewone fetch.
 */

const path = require('path');
const fs = require('fs');

const WORKER = path.join(__dirname, 'impit-worker.js');
const VENDOR = path.join(__dirname, 'vendor', 'impit', 'index.wrapper.js');

let child = null;
let state = 'idle'; // idle | starting | ready | off
let info = '';
let starting = null;
let nextId = 1;
const pending = new Map();

function failAll(reason) {
  for (const { reject } of pending.values()) reject(new Error(reason));
  pending.clear();
}

let settings = null;
let log = () => {};

/** Door app.js aangeroepen: instellingen voor de crashbeveiliging */
function init(homeySettings, logger, version) {
  settings = homeySettings;
  if (logger) log = logger;
  // Liep FreshBox vast tijdens het laden van impit? Dan niet nog eens proberen (tot een nieuwe versie).
  const loading = settings && settings.get('impitLoading');
  if (loading) {
    settings.set('impitDisabled', { at: new Date().toISOString(), version, reason: 'FreshBox stopte tijdens het laden van impit' });
    settings.unset('impitLoading');
  }
  const disabled = settings && settings.get('impitDisabled');
  if (disabled && version && disabled.version !== version) settings.unset('impitDisabled');
}

/** Chrome-verbinding opnieuw proberen (knop op de instellingenpagina) */
function retry() {
  if (settings) settings.unset('impitDisabled');
  if (state === 'off') { state = 'idle'; info = ''; }
}

function start() {
  if (state === 'ready') return Promise.resolve(true);
  if (state === 'off') return Promise.resolve(false);
  if (starting) return starting;
  const disabled = settings && settings.get('impitDisabled');
  if (disabled) {
    state = 'off';
    info = `impit uitgeschakeld: ${disabled.reason}`;
    return Promise.resolve(false);
  }
  if (!fs.existsSync(VENDOR)) {
    state = 'off';
    info = 'impit niet meegebouwd';
    return Promise.resolve(false);
  }
  state = 'starting';
  starting = new Promise((resolve) => {
    let done = false;
    let stage = 'thread niet gestart';
    const finish = (ok) => {
      if (done) return;
      done = true;
      starting = null;
      if (settings) settings.unset('impitLoading');
      resolve(ok);
    };
    try {
      // eslint-disable-next-line global-require
      const { Worker } = require('worker_threads');
      if (settings) settings.set('impitLoading', new Date().toISOString());
      child = new Worker(WORKER);
    } catch (err) {
      state = 'off';
      info = `worker thread niet toegestaan: ${err.message}`;
      finish(false);
      return;
    }
    const timer = setTimeout(() => {
      state = 'off';
      info = `impit start niet (time-out na 60 s; ${stage})`;
      try { child.terminate(); } catch (e) { /* al gestopt */ }
      finish(false);
    }, 60000);
    child.on('message', (msg) => {
      if (!msg) return;
      if (msg.type === 'hello') stage = `thread draait (${msg.arch}, ${msg.node}), impit laden`;
      else if (msg.type === 'stage') stage = msg.stage;
      else if (msg.type === 'ready') {
        clearTimeout(timer);
        state = 'ready';
        info = `Chrome (impit, ${msg.arch}, ${msg.node}, gestart in ${msg.ms} ms)`;
        log(info);
        finish(true);
      } else if (msg.type === 'failed') {
        clearTimeout(timer);
        state = 'off';
        info = `impit niet geladen: ${msg.error}`;
        try { child.terminate(); } catch (e) { /* al gestopt */ }
        finish(false);
      } else if (msg.type === 'response' && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error));
        else p.resolve(msg);
      }
    });
    child.on('error', (err) => {
      info = `impit-thread fout: ${err.message}`;
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (state !== 'off') info = `impit-thread gestopt (code ${code})${info ? ` · ${info}` : ''}`;
      state = 'off';
      child = null;
      failAll(info);
      finish(false);
    });
  });
  return starting;
}

/** Antwoord dat lijkt op dat van fetch() */
function toResponse(msg) {
  const headers = new Map(Object.entries(msg.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status: msg.status,
    ok: msg.status >= 200 && msg.status < 300,
    headers: { get: (k) => headers.get(String(k).toLowerCase()) || null },
    text: async () => msg.body,
    json: async () => JSON.parse(msg.body),
  };
}

/** Via de Chrome-verbinding (impit), of null als die niet werkt */
async function viaImpit(url, options) {
  if (!(await start())) return null;
  const headers = { ...(options.headers || {}) };
  delete headers['User-Agent']; // impit zet zelf de headers die bij Chrome horen
  const id = nextId++;
  try {
    const msg = await new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      child.postMessage({
        type: 'fetch', id, url: String(url), method: options.method, headers,
        body: typeof options.body === 'string' ? options.body : undefined,
        redirect: options.redirect,
      });
      if (options.signal) {
        options.signal.addEventListener('abort', () => {
          if (pending.has(id)) { pending.delete(id); const e = new Error('Afgebroken'); e.name = 'AbortError'; reject(e); }
        }, { once: true });
      }
    });
    return toResponse(msg);
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    info = `${info} · laatste fout: ${err.message}`.slice(0, 600);
    return null;
  }
}

const isChallenge = (res) => res && res.status === 403 && String(res.headers.get('content-type') || '').includes('text/html');

/**
 * Zoals fetch(). Eerst de gewone verbinding (die werkt voor het ophalen van gegevens);
 * alleen als Cloudflare een controle ("Just a moment…") geeft, nog een keer via Chrome.
 */
async function httpFetch(url, options = {}) {
  const res = await fetch(url, options);
  lastPlain = isChallenge(res) ? 'geblokkeerd (403)' : `ok (${res.status})`;
  if (!isChallenge(res)) return res;
  const alt = await viaImpit(url, options);
  if (alt) {
    lastImpit = isChallenge(alt) ? 'ook geblokkeerd (403)' : `ok (${alt.status})`;
    if (!isChallenge(alt)) return alt;
  }
  return res;
}

let lastPlain = '';
let lastImpit = '';

function transportInfo() {
  const chrome = state === 'ready' ? info : (info || 'nog niet nodig geweest');
  return `Gewone verbinding: ${lastPlain || 'nog niet gebruikt'} · Chrome: ${chrome}${lastImpit ? `, laatste poging ${lastImpit}` : ''}`;
}

function stop() {
  if (child) { try { child.terminate(); } catch (e) { /* al gestopt */ } }
}

module.exports = { httpFetch, transportInfo, stop, init, retry };
