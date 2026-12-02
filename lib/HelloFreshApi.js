'use strict';

/**
 * Client voor de (onofficiële) gateway van HelloFresh.
 *
 * Gebaseerd op hoe de Python-bibliotheek pantherale0/pyhellofresh (MIT-licentie)
 * met hellofresh.co.uk praat, aangepast voor Nederland en België.
 * Dit is geen officiële API van HelloFresh en kan zonder aankondiging veranderen.
 */

const { httpFetch } = require('./http');

const COUNTRIES = {
  NL: { base: 'https://www.hellofresh.nl', locale: 'nl-NL' },
  BE: { base: 'https://www.hellofresh.be', locale: 'nl-BE' },
};

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BRAND = 'BRAND_HELLOFRESH';
const TIMEOUT = 15000;

// Gasttoken uit pyhellofresh; wordt vervangen door een vers token van de inlogpagina zodra dat nodig is
const DEFAULT_GUEST_TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.'
  + 'eyJleHAiOjE3ODc5NjE3NjUsImlhdCI6MTc4NTMzMjAyMiwiaXNzIjoic2VuZiIsImp0aSI6IjBmNDRhYmYwLWJmMjctNDc0Ni04MzI1LWZmNGMyNDcwODRjNSJ9.'
  + 'ojqzKBZ4RSnLsUEHIyyJfuSZvko11JUaNOHehvx3XsI';

class HelloFreshError extends Error {
  constructor(message, { status, auth = false, detail = null } = {}) {
    super(message);
    this.name = auth ? 'AuthError' : 'HelloFreshError';
    this.status = status;
    this.auth = auth;
    this.detail = detail;
  }
}

class HelloFreshApi {

  /**
   * @param {object} opts
   * @param {'NL'|'BE'} [opts.country]
   * @param {string} [opts.accessToken]
   * @param {string} [opts.refreshToken]
   * @param {function} [opts.onTokens] wordt aangeroepen met {accessToken, refreshToken} als ze veranderen
   * @param {function} [opts.log]
   */
  constructor({ country = 'NL', accessToken = null, refreshToken = null, email = null, password = null, onTokens, log } = {}) {
    this.country = COUNTRIES[country] ? country : 'NL';
    this.base = COUNTRIES[this.country].base;
    this.locale = COUNTRIES[this.country].locale;
    this.accessToken = accessToken;
    this.refreshToken = refreshToken;
    this.email = email;
    this.password = password;
    this.guestToken = DEFAULT_GUEST_TOKEN;
    this.onTokens = onTokens || (() => {});
    this.log = log || (() => {});
    this._refreshing = null;
  }

  /* ---------- HTTP ---------- */

  async _fetch(url, options = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
    try {
      return await httpFetch(url, { ...options, signal: ctrl.signal });
    } catch (err) {
      throw new HelloFreshError(err.name === 'AbortError' ? 'HelloFresh reageert niet (time-out)' : `Geen verbinding met HelloFresh: ${err.message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async _send(method, path, { params, json, token }) {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(params || {})) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
    const headers = { 'User-Agent': USER_AGENT, Accept: 'application/json', Origin: this.base, Referer: `${this.base}/` };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (json !== undefined) headers['Content-Type'] = 'application/json';
    const res = await this._fetch(url, { method, headers, body: json !== undefined ? JSON.stringify(json) : undefined });
    const text = await res.text();
    let data = text;
    try { data = text ? JSON.parse(text) : null; } catch (e) { /* geen JSON */ }
    return { status: res.status, data, text };
  }

  async _request(method, path, { params, json, auth = true } = {}) {
    if (auth && !this.accessToken) throw new HelloFreshError('Niet ingelogd bij HelloFresh', { auth: true });
    const token = auth ? this.accessToken : (this.accessToken || this.guestToken);
    let res = await this._send(method, path, { params, json, token });

    // Toegangstoken verlopen: verversen en één keer opnieuw
    if ((res.status === 401 || res.status === 403) && auth && (this.refreshToken || this.password)) {
      await this.refresh();
      res = await this._send(method, path, { params, json, token: this.accessToken });
    }

    if (res.status === 401 || res.status === 403) {
      throw new HelloFreshError(`HelloFresh weigert toegang (${res.status}). Log opnieuw in.`, { status: res.status, auth: true });
    }
    if (res.status >= 400) {
      const msg = res.data && typeof res.data === 'object'
        ? (res.data.error_description || res.data.message || res.data.error || res.text) : res.text;
      const lower = String(msg || '').toLowerCase();
      const isAuth = ['invalid_grant', 'invalid_token', 'expired', 'refresh token'].some((k) => lower.includes(k));
      throw new HelloFreshError(`HelloFresh gaf fout ${res.status}: ${String(msg).slice(0, 200)}`, { status: res.status, auth: isAuth });
    }
    return res.data;
  }

  _setTokens(data) {
    if (!data || typeof data !== 'object' || !data.access_token) {
      throw new HelloFreshError('HelloFresh gaf geen inlogtoken terug', { auth: true });
    }
    this.accessToken = data.access_token;
    if (data.refresh_token) this.refreshToken = data.refresh_token;
    this.onTokens({ accessToken: this.accessToken, refreshToken: this.refreshToken });
  }

  /** Leest een antwoord van inloggen of verversen, met duidelijke foutmeldingen */
  async _authResponse(res, wrongMessage) {
    const type = res.headers.get('content-type') || '';
    const text = await res.text();
    const detail = res.status >= 400 ? `HTTP ${res.status} ${type.split(';')[0]}: ${text.replace(/\s+/g, ' ').slice(0, 300)}` : null;
    if (detail) this.lastAuthError = { at: new Date().toISOString(), detail };
    if (res.status >= 400 && (type.includes('text/html') || /cloudflare|just a moment|<html/i.test(text.slice(0, 400)))) {
      throw new HelloFreshError('HelloFresh blokkeert inloggen vanaf Homey met een beveiliging. Dit is geen fout wachtwoord. Probeer het later opnieuw.', { status: res.status, detail });
    }
    if (res.status === 429) throw new HelloFreshError('Te vaak geprobeerd. Wacht even en probeer het opnieuw.', { status: 429, detail });
    // Tijdelijke fouten: niet uitloggen, later opnieuw proberen
    if (res.status === 408 || res.status >= 500) throw new HelloFreshError(`HelloFresh is tijdelijk niet bereikbaar (${res.status})`, { status: res.status, detail });
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { /* geen JSON */ }
    if (res.status >= 400) {
      const hint = data && typeof data === 'object' ? [data.error, data.error_description, data.message].filter(Boolean).join(' ') : '';
      if (/google|apple|facebook|social/i.test(hint)) {
        throw new HelloFreshError('Dit account logt in met Google, Apple of Facebook. Stel eerst een wachtwoord in via "Wachtwoord vergeten" op de website van HelloFresh.', { status: res.status, auth: true });
      }
      throw new HelloFreshError(wrongMessage, { status: res.status, auth: true, detail });
    }
    return data;
  }

  _authHeaders(contentType) {
    return {
      Accept: 'application/json, text/plain, */*',
      'Content-Type': contentType,
      Origin: this.base,
      Referer: `${this.base}/login`,
      'User-Agent': USER_AGENT,
    };
  }

  /** Inloggen met e-mailadres en wachtwoord (zoals op de website) */
  async loginPassword(email, password) {
    const url = new URL(`${this.base}/gw/login`);
    url.searchParams.set('country', this.country);
    url.searchParams.set('locale', this.locale);
    const res = await this._fetch(url, {
      method: 'POST',
      headers: this._authHeaders('application/json'),
      body: JSON.stringify({ username: String(email).trim(), password }),
    });
    const data = await this._authResponse(res, 'E-mailadres of wachtwoord klopt niet.');
    this.email = String(email).trim();
    this.password = password;
    this._setTokens(data);
    return { accessToken: this.accessToken, refreshToken: this.refreshToken };
  }

  async refresh() {
    if (!this._refreshing) {
      this._refreshing = (async () => {
        if (this.refreshToken) {
          try {
            const url = new URL(`${this.base}/gw/refresh`);
            url.searchParams.set('country', this.country);
            url.searchParams.set('locale', this.locale);
            // Zoals de website: JSON als platte tekst, zonder Authorization-header
            const res = await this._fetch(url, {
              method: 'POST',
              headers: this._authHeaders('text/plain;charset=UTF-8'),
              body: JSON.stringify({ refresh_token: this.refreshToken }),
            });
            const data = await this._authResponse(res, 'Inlog verlopen.');
            this._setTokens(data);
            this.log('HelloFresh-token ververst');
            return;
          } catch (err) {
            if (!err.auth || !this.password) throw err;
            this.log('Verversen geweigerd, opnieuw inloggen met wachtwoord');
          }
        }
        if (this.email && this.password) {
          try {
            await this.loginPassword(this.email, this.password);
            return;
          } catch (err) {
            // Opnieuw inloggen vanaf Homey wordt meestal geblokkeerd: dan moet de gebruiker herstellen
            throw new HelloFreshError('Inlog verlopen. Kies Herstellen en log opnieuw in.', { auth: true, detail: err.detail || err.message });
          }
        }
        throw new HelloFreshError('Inlog verlopen. Herstel het apparaat en log opnieuw in.', { auth: true });
      })().finally(() => { this._refreshing = null; });
    }
    return this._refreshing;
  }

  /* ---------- Gegevens ---------- */

  async getCustomerInfo() {
    return this._request('GET', '/gw/api/customers/me/info', { params: { country: this.country, locale: this.locale } });
  }

  async getProfile() {
    return this._request('GET', '/gw/profile-service/v2/customers/me/profile', { params: { brand: BRAND, regionCode: this.country } });
  }

  /** Bezorgschema; rangeStart/rangeEnd zijn ISO-weken zoals '2026-W49' */
  async getDeliveries(rangeStart, rangeEnd) {
    return this._request('GET', '/gw/api/customers/me/deliveries', {
      params: { country: this.country, locale: this.locale, rangeStart, rangeEnd },
    });
  }

  async getMenu(week, { subscription, sku } = {}) {
    return this._request('GET', '/gw/my-deliveries/menu', {
      params: { week, country: this.country.toLowerCase(), locale: this.locale, 'product-sku': sku, subscription },
    });
  }

  async getRecipe(id) {
    return this._request('GET', `/gw/recipes/recipes/${encodeURIComponent(id)}`, { params: { country: this.country, locale: this.locale } });
  }

}

module.exports = { HelloFreshApi, HelloFreshError, COUNTRIES };
