'use strict';

/**
 * Koken: stappen, ingrediënten en hoeveelheden uit een HelloFresh-recept.
 * Alles wordt voorzichtig gelezen: ontbreekt iets, dan blijft dat stukje leeg.
 */

const { isoDurationMinutes } = require('./dates');

const MEDIA = 'https://media.hellofresh.com/hellofresh_s3';

function str(v) { return typeof v === 'string' ? v : ''; }

function media(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const src = str(obj.path).trim() || str(obj.link).trim() || str(obj.imagePath).trim() || str(obj.imageLink).trim();
  if (!src) return null;
  if (/^https?:\/\//.test(src) && !src.includes('cloudfront.net')) return src;
  let asset = src;
  if (src.includes('cloudfront.net')) asset = src.split('/').slice(4).join('/');
  asset = asset.replace(/^\/+/, '');
  return asset ? `${MEDIA}/${asset}` : null;
}

/** HTML en markdown weg, gewone tekst over */
function plain(text) {
  return str(text)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|div)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\*\*|__/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

const UNITS = {
  gram: 'g', grams: 'g', gr: 'g', milliliter: 'ml', millilitre: 'ml', ml: 'ml', liter: 'l',
  stuk: 'stuk', stuks: 'stuks', 'stuk(s)': 'stuk', theelepel: 'tl', theelepels: 'tl', eetlepel: 'el', eetlepels: 'el',
  tl: 'tl', el: 'el', zakje: 'zakje', zakjes: 'zakjes', teen: 'teen', tenen: 'tenen', snuf: 'snuf', blik: 'blik', bosje: 'bosje',
};

function unitText(u) {
  const k = str(u).trim().toLowerCase();
  if (!k) return '';
  return UNITS[k] || str(u).trim();
}

/** Hoeveelheid netjes: 0.5 → ½, 1.333 → 1⅓ */
function amountText(a) {
  if (a === null || a === undefined || a === '' || Number.isNaN(Number(a))) return '';
  const n = Number(a);
  if (n <= 0) return '';
  const whole = Math.floor(n + 1e-9);
  const frac = n - whole;
  const FR = [[0.25, '¼'], [0.333, '⅓'], [0.5, '½'], [0.667, '⅔'], [0.75, '¾']];
  for (const [v, s] of FR) if (Math.abs(frac - v) < 0.04) return `${whole || ''}${s}`;
  if (frac < 0.04) return String(whole);
  if (n >= 10) return String(Math.round(n));
  return String(Math.round(n * 10) / 10).replace('.', ',');
}

/** Minuten uit een stap: eerst de kookwekkers van HelloFresh, anders "4-5 minuten" in de tekst */
function stepMinutes(step, text) {
  const timers = Array.isArray(step.timers) ? step.timers : [];
  for (const t of timers) {
    const m = isoDurationMinutes(t && (t.duration || t.ttl)) || (t && Number(t.duration) > 0 ? Math.round(Number(t.duration) / 60) : 0);
    if (m) return m;
  }
  const re = /(\d+)(?:\s*(?:-|–|à|tot)\s*(\d+))?\s*(?:min\b|minuten|minuut|minutes?)/gi;
  let best = 0;
  let mt;
  while ((mt = re.exec(text))) best = Math.max(best, Number(mt[2] || mt[1]));
  return best > 0 && best <= 240 ? best : 0;
}

/** Hoeveelheden per aantal personen: { 2: { ingredientId: { amount, unit } }, 4: {...} } */
function parseYields(raw) {
  const out = {};
  for (const y of Array.isArray(raw.yields) ? raw.yields : []) {
    const n = Number(y && (y.yields || y.servings));
    if (!n) continue;
    out[n] = {};
    for (const i of Array.isArray(y.ingredients) ? y.ingredients : []) {
      if (i && i.id) out[n][i.id] = { amount: i.amount === undefined ? null : i.amount, unit: unitText(i.unit) };
    }
  }
  return out;
}

function parseCooking(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const ingredients = (Array.isArray(raw.ingredients) ? raw.ingredients : [])
    .filter((i) => i && i.name)
    .map((i) => ({ id: str(i.id), name: String(i.name).trim(), shipped: i.shipped !== false }));
  const known = new Set(ingredients.map((i) => i.id));
  const steps = (Array.isArray(raw.steps) ? raw.steps : [])
    .slice()
    .sort((a, b) => (Number(a && a.index) || 0) - (Number(b && b.index) || 0))
    .map((s, i) => {
      const text = plain(s.instructionsMarkdown || s.instructions || s.instructionsHTML || '');
      const imgs = Array.isArray(s.images) ? s.images : [];
      const ids = (Array.isArray(s.ingredients) ? s.ingredients : [])
        .map((x) => (x && typeof x === 'object' ? x.id : x))
        .filter((x) => typeof x === 'string' && known.has(x));
      return { n: i + 1, text, image: media(imgs[0]), ingredients: ids, minutes: stepMinutes(s, text) };
    })
    .filter((s) => s.text);
  const yields = parseYields(raw);
  const sizes = Object.keys(yields).map(Number).sort((a, b) => a - b);
  return {
    id: str(raw.id),
    name: str(raw.name) || 'Recept',
    image: media({ path: raw.imagePath, link: raw.imageLink }),
    minutes: isoDurationMinutes(raw.totalTime) || isoDurationMinutes(raw.prepTime) || 0,
    ingredients,
    steps,
    yields,
    sizes,
  };
}

/** Hoeveelheden voor een aantal personen; ontbreekt die maat, dan rekenen vanaf de dichtstbijzijnde */
function amountsFor(cook, persons) {
  const p = Math.max(1, Math.min(12, Number(persons) || 2));
  const sizes = cook.sizes || [];
  if (!sizes.length) return {};
  let base = sizes.includes(p) ? p : sizes.reduce((best, s) => (Math.abs(s - p) < Math.abs(best - p) ? s : best), sizes[0]);
  const factor = p / base;
  const out = {};
  for (const [id, v] of Object.entries(cook.yields[base] || {})) {
    const n = v.amount === null || v.amount === undefined ? null : Number(v.amount) * factor;
    out[id] = { amount: n === null ? '' : amountText(n), unit: v.unit };
  }
  return out;
}

module.exports = { parseCooking, amountsFor, amountText, plain, stepMinutes };
