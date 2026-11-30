'use strict';

/**
 * Verbinding met HelloFresh.
 *
 * HelloFresh laat via Cloudflare alleen verbindingen door die op een echte browser lijken.
 * Daarom gebruikt FreshBox, als die meegebouwd is, impit (github.com/apify/impit): die bouwt
 * de verbinding op zoals Chrome. impit draait in een apart proces (impit-worker.js), zodat een
 * crash van impit de app niet meeneemt. Lukt het niet, dan gebruikt de app de gewone fetch.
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

function start() {
  if (state === 'ready') return Promise.resolve(true);
  if (state === 'off') return Promise.resolve(false);
  if (starting) return starting;
  if (!fs.existsSync(VENDOR)) {
    state = 'off';
    info = 'impit niet meegebouwd';
    return Promise.resolve(false);
  }
  state = 'starting';
  starting = new Promise((resolve) => {
    let done = false;
    const finish = (ok) => { if (!done) { done = true; starting = null; resolve(ok); } };
    try {
      // eslint-disable-next-line global-require
      const { fork } = require('child_process');
      child = fork(WORKER, [], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    } catch (err) {
      state = 'off';
      info = `apart proces niet toegestaan: ${err.message}`;
      finish(false);
      return;
    }
    let stderr = '';
    if (child.stderr) child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-400); });
    let stage = 'proces niet gestart';
    const timer = setTimeout(() => {
      state = 'off';
      info = `impit start niet (time-out na 60 s; ${stage})${stderr ? `: ${stderr.trim()}` : ''}`;
      try { child.kill(); } catch (e) { /* al gestopt */ }
      finish(false);
    }, 60000);
    child.on('message', (msg) => {
      if (!msg) return;
      if (msg.type === 'hello') stage = `proces draait (${msg.arch}, ${msg.node}), impit laden`;
      else if (msg.type === 'stage') stage = msg.stage;
      else if (msg.type === 'ready') {
        clearTimeout(timer);
        state = 'ready';
        info = `Chrome (impit, ${msg.arch}, ${msg.node}, gestart in ${msg.ms} ms)`;
        finish(true);
      } else if (msg.type === 'failed') {
        clearTimeout(timer);
        state = 'off';
        info = `impit niet geladen: ${msg.error}`;
        finish(false);
      } else if (msg.type === 'response' && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error));
        else p.resolve(msg);
      }
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      if (state !== 'off') {
        info = `impit gestopt (code ${code}${signal ? `, ${signal}` : ''})${stderr ? `: ${stderr.trim()}` : ''}`;
      }
      state = 'off';
      child = null;
      failAll(info);
      finish(false);
    });
    child.on('error', (err) => {
      info = `impit-proces fout: ${err.message}`;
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

/** Zoals fetch(), maar via de Chrome-verbinding als die werkt */
async function httpFetch(url, options = {}) {
  if (await start()) {
    const headers = { ...(options.headers || {}) };
    delete headers['User-Agent']; // impit zet zelf de headers die bij Chrome horen
    const id = nextId++;
    try {
      const msg = await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        child.send({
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
      // valt terug op de gewone verbinding
    }
  }
  return fetch(url, options);
}

function transportInfo() {
  if (state === 'ready') return info;
  return `Node.js fetch${info ? ` (${info})` : ''}`;
}

function stop() {
  if (child) { try { child.kill(); } catch (e) { /* al gestopt */ } }
}

module.exports = { httpFetch, transportInfo, stop };
