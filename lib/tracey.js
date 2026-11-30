'use strict';

/**
 * Live volgen van de bezorging in Nederland (hftrack.nl).
 * De volgpagina van HelloFresh leest deze openbare functie; er is geen account voor nodig.
 * Werkt alleen als HelloFresh zelf bezorgt en de week een volglink heeft.
 */

const { localTime, parseApiDate } = require('./dates');

const URL_BASE = 'https://europe-west1-hellofresh-prod.cloudfunctions.net/c_hf_getTraceyData';
const SITE = 'https://www.hftrack.nl';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const ON_THE_WAY = ['DRIVER_DEPARTED', 'ON_THE_WAY', 'DELAYED', 'ALMOST_THERE', 'NEXT_STOP'];
const DELIVERED = ['DELIVERED', 'DELIVERED_HOME', 'DELIVERED_NEIGHBOUR', 'DELIVERED_NEIGHBOR'];

function tokenOf(link) {
  try {
    const url = new URL(link);
    const parts = url.pathname.split('/').filter(Boolean);
    return parts.length ? decodeURIComponent(parts[parts.length - 1]) : null;
  } catch (e) {
    return null;
  }
}

/** Tijd uit een antwoord: '18:35', '18:35:00' of een ISO-tijd */
function timeOf(value, tz) {
  if (typeof value === 'number' && value > 1e9) return localTime(new Date(value > 1e12 ? value : value * 1000), tz);
  if (typeof value !== 'string' || !value) return null;
  const hm = /^(\d{1,2})[:.](\d{2})/.exec(value.trim());
  if (hm) return `${hm[1].padStart(2, '0')}:${hm[2]}`;
  const d = parseApiDate(value);
  return d ? localTime(d, tz) : null;
}

/** Haalt de live status op. Geeft null als er (nog) niets te volgen is. */
async function getTracey(link, tz) {
  const token = link ? tokenOf(link) : null;
  if (!token) return null;
  const url = `${URL_BASE}?token=${encodeURIComponent(token)}&screenWidth=500`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  let data;
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { Accept: 'application/json', Origin: SITE, Referer: `${SITE}/`, 'User-Agent': UA },
    });
    if (!res.ok) return null;
    data = await res.json();
  } finally {
    clearTimeout(timer);
  }
  if (!data || typeof data !== 'object') return null;
  const phase = String(data.traceyPhase || data.phase || '').toUpperCase();
  if (!phase || phase === 'INVALID_LINK') return null;
  const stops = Number.isFinite(Number(data.amountOfStopsBefore)) ? Number(data.amountOfStopsBefore) : null;
  return {
    phase,
    state: DELIVERED.some((p) => phase.startsWith(p)) ? 'delivered'
      : ON_THE_WAY.includes(phase) ? 'on_the_way' : null,
    eta: timeOf(data.estimatedTimeOfArrival, tz) || timeOf(data.deliveryTime, tz),
    deliveredAt: DELIVERED.some((p) => phase.startsWith(p)) ? timeOf(data.deliveryTime, tz) : null,
    stops,
    at: new Date().toISOString(),
  };
}

module.exports = { getTracey, tokenOf };
