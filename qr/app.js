// ═══════════════════════════════════════════════════════
// gencod · QR code generator
// ═══════════════════════════════════════════════════════

// ═══ Constants ═══
const HISTORY_MAX = 50;
const HISTORY_KEY = 'gencod_history';
const LANG_KEY = 'gencod_lang';
const COOKIE_KEY = 'gencod_cookies_accepted';
const SENSITIVE_TYPES = new Set(['wifi', 'vcard']);
const DEBOUNCE_MS = 150;
const LOGO_MAX_BYTES = 500 * 1024;

const TYPE_ICONS = {
  url: '🔗', text: '✎', wifi: '📶', vcard: '👤',
  email: '✉', sms: '💬', geo: '📍',
  code128: '▮', ean13: '▮', ean8: '▮', upca: '▮', code39: '▮',
};

// ═══════════════════════════════════════════════════════
// Čiarové kódy — vlastný kóder, žiadna knižnica ani sieť
// Code 128 (auto B/C), EAN-13, EAN-8, UPC-A, Code 39
// ═══ BARCODE-START ═══
const BARCODE_TYPES = new Set(['code128', 'ean13', 'ean8', 'upca', 'code39']);
const isBarcode = (t) => BARCODE_TYPES.has(t);
const BAR_MAX_CHARS = 80;

class BarError extends Error {
  constructor(key, ...args) { super(key); this.key = key; this.args = args; }
}

// Code 128: šírky prvkov (pruh, medzera, ...) pre hodnoty 0–106
const C128 = [
  '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
  '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
  '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
  '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
  '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
  '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
  '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
  '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
  '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
  '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
  '114131','311141','411131','211412','211214','211232','2331112',
];

function widthsToBits(w) {
  let s = '', bar = true;
  for (const ch of w) { s += (bar ? '1' : '0').repeat(+ch); bar = !bar; }
  return s;
}

function encodeCode128(text) {
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c < 32 || c > 126) throw new BarError('barCharset', ch);
  }
  const isD = (ch) => ch >= '0' && ch <= '9';
  const runAt = (i) => { let j = i; while (j < text.length && isD(text[j])) j++; return j - i; };
  const vals = [];
  let mode = null, i = 0;
  while (i < text.length) {
    const run = runAt(i);
    let useC = false;
    if (mode === null) useC = run >= 4 || (run >= 2 && run === text.length && run % 2 === 0);
    else if (mode === 'B') useC = run >= 6 || (run >= 4 && i + run === text.length);
    if (useC) {
      let r = run;
      if (r % 2) { // nepárny počet číslic: prvú zakóduj v B
        if (mode === null) { vals.push(104); mode = 'B'; }
        vals.push(text.charCodeAt(i) - 32); i++; r--;
      }
      vals.push(mode === null ? 105 : 99); mode = 'C';
      for (; r > 0; r -= 2, i += 2) vals.push(+text.substr(i, 2));
    } else {
      if (mode === null) { vals.push(104); mode = 'B'; }
      else if (mode === 'C') { vals.push(100); mode = 'B'; }
      vals.push(text.charCodeAt(i) - 32); i++;
    }
  }
  let sum = vals[0];
  for (let k = 1; k < vals.length; k++) sum += vals[k] * k;
  vals.push(sum % 103, 106);
  return {
    bits: vals.map(v => widthsToBits(C128[v])).join(''),
    quietL: 10, quietR: 10, guards: null, text, texts: null,
  };
}

// Code 39: n = úzky, w = široký (3×); 5 pruhov + 4 medzery
const C39_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%*';
const C39 = [
  'nnnwwnwnn','wnnwnnnnw','nnwwnnnnw','wnwwnnnnn','nnnwwnnnw','wnnwwnnnn','nnwwwnnnn','nnnwnnwnw','wnnwnnwnn','nnwwnnwnn',
  'wnnnnwnnw','nnwnnwnnw','wnwnnwnnn','nnnnwwnnw','wnnnwwnnn','nnwnwwnnn','nnnnnwwnw','wnnnnwwnn','nnwnnwwnn','nnnnwwwnn',
  'wnnnnnnww','nnwnnnnww','wnwnnnnwn','nnnnwnnww','wnnnwnnwn','nnwnwnnwn','nnnnnnwww','wnnnnnwwn','nnwnnnwwn','nnnnwnwwn',
  'wwnnnnnnw','nwwnnnnnw','wwwnnnnnn','nwnnwnnnw','wwnnwnnnn','nwwnwnnnn','nwnnnnwnw','wwnnnnwnn','nwwnnnwnn','nwnwnwnnn',
  'nwnwnnnwn','nwnnnwnwn','nnnwnwnwn','nwnnwnwnn',
];

function encodeCode39(raw) {
  const text = raw.toUpperCase();
  for (const ch of text) {
    if (ch === '*' || C39_CHARS.indexOf(ch) < 0) throw new BarError('barCharset', ch);
  }
  const full = '*' + text + '*';
  const parts = [];
  for (const ch of full) {
    const pat = C39[C39_CHARS.indexOf(ch)];
    parts.push(widthsToBits(pat.replace(/n/g, '1').replace(/w/g, '3')));
  }
  return { bits: parts.join('0'), quietL: 10, quietR: 10, guards: null, text, texts: null };
}

// EAN / UPC
const EAN_L = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
const EAN_G = ['0100111','0110011','0011011','0100001','0011101','0111001','0000101','0010001','0001001','0010111'];
const EAN_R = EAN_L.map(p => p.replace(/./g, b => (b === '1' ? '0' : '1')));
const EAN_PAR = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];

function eanCheckDigit(digits) {
  let s = 0;
  for (let k = 0; k < digits.length; k++) {
    s += (+digits[digits.length - 1 - k]) * (k % 2 === 0 ? 3 : 1);
  }
  return (10 - (s % 10)) % 10;
}

function eanNormalize(raw, len) {
  const t = raw.replace(/[\s-]/g, '');
  if (!/^\d+$/.test(t)) throw new BarError('barDigits');
  if (t.length === len - 1) return t + eanCheckDigit(t);
  if (t.length === len) {
    const c = eanCheckDigit(t.slice(0, -1));
    if (+t[len - 1] !== c) throw new BarError('barCheck', c);
    return t;
  }
  throw new BarError('barLength', len - 1, len);
}

const range = (a, b) => { const r = []; for (let i = a; i <= b; i++) r.push(i); return r; };
// Stred číslice: modul (začiatok + 3.5)
const digitX = (start, k) => start + 7 * k + 3.5;

function encodeEan13(raw) {
  const d = eanNormalize(raw, 13);
  const par = EAN_PAR[+d[0]];
  let bits = '101';
  for (let k = 0; k < 6; k++) bits += (par[k] === 'L' ? EAN_L : EAN_G)[+d[k + 1]];
  bits += '01010';
  for (let k = 0; k < 6; k++) bits += EAN_R[+d[k + 7]];
  bits += '101';
  const texts = [{ t: d[0], x: -2, anchor: 'end' }];
  for (let k = 0; k < 6; k++) texts.push({ t: d[k + 1], x: digitX(3, k), anchor: 'middle' });
  for (let k = 0; k < 6; k++) texts.push({ t: d[k + 7], x: digitX(50, k), anchor: 'middle' });
  return { bits, quietL: 11, quietR: 7, guards: new Set([...range(0, 2), ...range(45, 49), ...range(92, 94)]), text: d, texts };
}

function encodeEan8(raw) {
  const d = eanNormalize(raw, 8);
  let bits = '101';
  for (let k = 0; k < 4; k++) bits += EAN_L[+d[k]];
  bits += '01010';
  for (let k = 0; k < 4; k++) bits += EAN_R[+d[k + 4]];
  bits += '101';
  const texts = [];
  for (let k = 0; k < 4; k++) texts.push({ t: d[k], x: digitX(3, k), anchor: 'middle' });
  for (let k = 0; k < 4; k++) texts.push({ t: d[k + 4], x: digitX(36, k), anchor: 'middle' });
  return { bits, quietL: 7, quietR: 7, guards: new Set([...range(0, 2), ...range(31, 35), ...range(64, 66)]), text: d, texts };
}

function encodeUpcA(raw) {
  const d = eanNormalize(raw, 12);
  let bits = '101';
  for (let k = 0; k < 6; k++) bits += EAN_L[+d[k]];
  bits += '01010';
  for (let k = 0; k < 6; k++) bits += EAN_R[+d[k + 6]];
  bits += '101';
  const texts = [{ t: d[0], x: -2, anchor: 'end' }];
  for (let k = 1; k < 6; k++) texts.push({ t: d[k], x: digitX(3, k), anchor: 'middle' });
  for (let k = 0; k < 5; k++) texts.push({ t: d[k + 6], x: digitX(50, k), anchor: 'middle' });
  texts.push({ t: d[11], x: 97, anchor: 'start' });
  // pri UPC-A sú predĺžené aj pruhy prvej a poslednej číslice
  return { bits, quietL: 9, quietR: 9, guards: new Set([...range(0, 9), ...range(45, 49), ...range(85, 94)]), text: d, texts };
}

function encodeBarcode(type, raw) {
  if (raw.length > BAR_MAX_CHARS) throw new BarError('barTooLong');
  switch (type) {
    case 'code128': return encodeCode128(raw);
    case 'code39': return encodeCode39(raw);
    case 'ean13': return encodeEan13(raw);
    case 'ean8': return encodeEan8(raw);
    case 'upca': return encodeUpcA(raw);
  }
  throw new Error('unknown barcode type ' + type);
}

// Geometria v pixeloch — spoločná pre canvas aj SVG, aby PNG a SVG boli zhodné
function barcodeLayout(enc, targetWidth, showText) {
  const n = enc.bits.length;
  const totalModules = enc.quietL + n + enc.quietR;
  const m = Math.max(1, Math.floor(targetWidth / totalModules)); // celé px = ostré hrany
  const W = totalModules * m;
  const isEan = !!enc.texts;
  const barH = Math.max(40, Math.round(W * (isEan ? 0.5 : 0.28)));
  const pad = Math.max(6, m * 4);
  let font = 0;
  if (showText) {
    font = isEan ? Math.round(m * 7.5) : Math.round(Math.min(m * 10, (n * m) / (enc.text.length * 0.62), 48));
    font = Math.max(10, font);
  }
  const guardExt = showText && isEan ? Math.round(font * 0.55) : 0;
  const textTop = pad + barH + (isEan ? Math.round(m * 1) : Math.round(font * 0.3));
  const H = showText ? textTop + Math.round(font * 1.05) + pad : pad + barH + pad;
  // pruhy: zlúčené behy rovnakej výšky
  const rects = [];
  let i = 0;
  while (i < n) {
    if (enc.bits[i] !== '1') { i++; continue; }
    const long = !!(guardExt && enc.guards && enc.guards.has(i));
    let j = i;
    while (j < n && enc.bits[j] === '1' && !!(guardExt && enc.guards && enc.guards.has(j)) === long) j++;
    rects.push({ x: (enc.quietL + i) * m, y: pad, w: (j - i) * m, h: barH + (long ? guardExt : 0) });
    i = j;
  }
  const texts = [];
  if (showText) {
    const baseline = textTop + Math.round(font * 0.8);
    if (isEan) {
      enc.texts.forEach(t => texts.push({ t: t.t, x: (enc.quietL + t.x) * m, y: baseline, anchor: t.anchor }));
    } else {
      texts.push({ t: enc.text, x: W / 2, y: baseline, anchor: 'middle' });
    }
  }
  return { W, H, rects, texts, font };
}

const BAR_FONT = "'JetBrains Mono', ui-monospace, monospace";

function drawBarcodeCanvas(canvas, L, fg, bg) {
  canvas.width = L.W; canvas.height = L.H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, L.W, L.H);
  ctx.fillStyle = fg;
  L.rects.forEach(r => ctx.fillRect(r.x, r.y, r.w, r.h));
  if (L.texts.length) {
    ctx.font = `500 ${L.font}px ${BAR_FONT}`;
    ctx.textBaseline = 'alphabetic';
    const map = { start: 'left', middle: 'center', end: 'right' };
    L.texts.forEach(t => { ctx.textAlign = map[t.anchor]; ctx.fillText(t.t, t.x, t.y); });
  }
}

function barcodeSvg(L, fg, bg) {
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const p = [`<svg xmlns="http://www.w3.org/2000/svg" width="${L.W}" height="${L.H}" viewBox="0 0 ${L.W} ${L.H}" shape-rendering="crispEdges">`,
    `<rect width="${L.W}" height="${L.H}" fill="${esc(bg)}"/>`,
    `<path fill="${esc(fg)}" d="${L.rects.map(r => `M${r.x} ${r.y}h${r.w}v${r.h}h${-r.w}z`).join('')}"/>`];
  L.texts.forEach(t => p.push(`<text x="${t.x}" y="${t.y}" text-anchor="${t.anchor}" font-family="JetBrains Mono, ui-monospace, monospace" font-weight="500" font-size="${L.font}" fill="${esc(fg)}">${esc(t.t)}</text>`));
  p.push('</svg>');
  return p.join('');
}
// ═══ BARCODE-END ═══


// ═══ State ═══
let lang = 'sk';
let currentType = 'url';
let qrInstance = null;
let qrCurrentlyValid = false;
let logoDataUrl = null;
let logoFileName = '';
let debounceTimer = null;
let history = [];

// ═══ Init ═══
document.addEventListener('DOMContentLoaded', () => {
  loadHistory();
  bindEvents();

  lang = detectLang();
  const app = document.getElementById('app');
  app.style.display = 'flex';
  app.classList.add('visible');
  initApp();
  // canvas použije JetBrains Mono až keď je načítaný — prekresli po načítaní
  if (document.fonts && document.fonts.load) {
    document.fonts.load("500 16px 'JetBrains Mono'").then(() => { if (isBarcode(currentType)) regenerate(); }).catch(() => {});
  }
});

function detectLang() {
  let saved = null;
  try { saved = localStorage.getItem(LANG_KEY); } catch (e) { /* súkromný režim */ }
  if (saved && window.I18N[saved]) return saved;
  const prefs = navigator.languages || [navigator.language || 'sk'];
  for (const p of prefs) {
    const code = String(p).toLowerCase().slice(0, 2);
    if (code === 'sk' || code === 'cs') return 'sk';
    if (code === 'fr') return 'fr';
    if (code === 'en') return 'en';
  }
  return 'sk';
}

function bindEvents() {
  // All input fields trigger debounced regenerate
  document.querySelectorAll('#inputs-container input, #inputs-container textarea, #inputs-container select')
    .forEach(el => {
      el.addEventListener('input', debouncedRegenerate);
      el.addEventListener('change', debouncedRegenerate);
    });

  // Styling controls
  document.getElementById('opt-size').addEventListener('input', (e) => {
    document.getElementById('size-value').textContent = `${e.target.value} px`;
    debouncedRegenerate();
  });
  document.getElementById('opt-ecc').addEventListener('change', debouncedRegenerate);
  document.getElementById('opt-fg').addEventListener('input', (e) => {
    document.getElementById('fg-hex').textContent = e.target.value;
    debouncedRegenerate();
  });
  document.getElementById('opt-bg').addEventListener('input', (e) => {
    document.getElementById('bg-hex').textContent = e.target.value;
    debouncedRegenerate();
  });

  // Logo upload
  document.getElementById('logo-input').addEventListener('change', onLogoSelected);
}

// ═══════════════════════════════════════════════════════
// Language selection / switching
// ═══════════════════════════════════════════════════════
function setLang(l) {
  if (!window.I18N[l]) return;
  lang = l;
  try { localStorage.setItem(LANG_KEY, l); } catch (e) { /* ignore */ }
  applyLang();
  regenerate(); // hint a chybové hlášky čiarového kódu sú jazykové
}

function initApp() {
  applyLang();
  renderHistory();
  maybeShowCookieBanner();

  // Prehliadač si po reloade pamätá vybraný typ aj hodnoty — zosynchronizuj a vygeneruj
  onTypeChange();
}

function applyLang() {
  const c = window.I18N[lang];
  document.documentElement.lang = lang;

  // Header: aktívny jazyk
  document.querySelectorAll('.lang-toggle button').forEach(b => {
    const on = b.dataset.lang === lang;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });

  // History panel
  document.getElementById('history-title').textContent = c.historyTitle;
  document.getElementById('history-clear-label').textContent = c.historyClear;


  // Tools panel (header only - links are bilingual by design)
  document.getElementById('tools-title').textContent = c.toolsTitle;

  // Main panel labels
  document.getElementById('type-label').textContent = c.typeLabel;
  document.getElementById('sensitive-warning-text').textContent = c.sensitiveWarning;
  document.getElementById('styling-title').textContent = c.stylingTitle;
  document.getElementById('size-label').textContent = c.sizeLabel;
  document.getElementById('ecc-label').textContent = c.eccLabel;
  document.getElementById('ecc-hint').textContent = c.eccHint;
  document.getElementById('colors-label').textContent = c.colorsLabel;
  document.getElementById('fg-label').textContent = c.fgColor;
  document.getElementById('bg-label').textContent = c.bgColor;
  document.getElementById('logo-label').textContent = c.logoLabel;
  document.getElementById('logo-upload-label').textContent = c.logoUpload;
  document.getElementById('preview-empty-text').textContent = c.outputEmpty;
  document.getElementById('dl-png-label').textContent = c.dlPng;
  document.getElementById('dl-svg-label').textContent = c.dlSvg;
  document.getElementById('copy-label').textContent = c.copyClipboard;

  document.getElementById('og-qr').label = c.groupQr;
  document.getElementById('og-bar').label = c.groupBar;
  applyTypeUi();

  // Type select options
  document.querySelectorAll('#qr-type option').forEach(opt => {
    const key = opt.dataset.i18nType;
    if (key && c.types[key]) opt.textContent = c.types[key];
  });

  // Per-type input labels
  document.querySelectorAll('[data-i18n-input]').forEach(el => {
    const key = el.dataset.i18nInput;
    if (c.inputs[key]) el.textContent = c.inputs[key];
  });

  // Placeholders
  document.querySelectorAll('[data-placeholder]').forEach(el => {
    const key = el.dataset.placeholder;
    if (c.inputs[key]) el.placeholder = c.inputs[key];
  });

  // Cookie banner
  document.getElementById('cookie-text').innerHTML = c.cookieText;
  document.getElementById('cookie-btn').textContent = c.cookieBtn;

  // Update history count and items
  renderHistory();
}

// ═══════════════════════════════════════════════════════
// Type switching
// ═══════════════════════════════════════════════════════
function onTypeChange() {
  currentType = document.getElementById('qr-type').value;

  // Show only the relevant input group (data-type môže obsahovať viac typov)
  document.querySelectorAll('.input-group').forEach(g => {
    g.style.display = g.dataset.type.split(' ').includes(currentType) ? '' : 'none';
  });
  applyTypeUi();

  // Show sensitive warning for wifi/vcard
  const warn = document.getElementById('sensitive-warning');
  warn.style.display = SENSITIVE_TYPES.has(currentType) ? '' : 'none';

  regenerate();
}

// QR-only voľby (ECC, logo) skryť pri čiarovom kóde; nápoveda formátu
function applyTypeUi() {
  const c = window.I18N[lang];
  const bar = isBarcode(currentType);
  document.getElementById('ecc-block').style.display = bar ? 'none' : '';
  document.getElementById('logo-block').style.display = bar ? 'none' : '';
  document.getElementById('size-label').textContent = bar ? c.widthLabel : c.sizeLabel;
  document.getElementById('bar-hint').textContent = bar ? c.barHint[currentType] : '';
}

// ═══════════════════════════════════════════════════════
// Data builders per type
// ═══════════════════════════════════════════════════════
function buildData() {
  const v = (id) => document.getElementById(id).value.trim();

  switch (currentType) {
    case 'url': {
      const url = v('in-url');
      return url || null;
    }
    case 'text': {
      const text = document.getElementById('in-text').value;
      return text.trim() ? text : null;
    }
    case 'wifi': {
      const ssid = v('in-wifi-ssid');
      if (!ssid) return null;
      const pass = v('in-wifi-pass');
      const enc = document.getElementById('in-wifi-enc').value;
      const hidden = document.getElementById('in-wifi-hidden').checked;
      // WIFI format: WIFI:T:<auth>;S:<ssid>;P:<pass>;H:<true|false>;;
      const esc = (s) => s.replace(/([\\;,":])/g, '\\$1');
      return `WIFI:T:${enc};S:${esc(ssid)};P:${esc(pass)};H:${hidden ? 'true' : 'false'};;`;
    }
    case 'vcard': {
      const name = v('in-vcard-name');
      if (!name) return null;
      const phone = v('in-vcard-phone');
      const email = v('in-vcard-email');
      const org = v('in-vcard-org');
      const url = v('in-vcard-url');
      const lines = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${name}`];
      if (org) lines.push(`ORG:${org}`);
      if (phone) lines.push(`TEL;TYPE=CELL:${phone}`);
      if (email) lines.push(`EMAIL:${email}`);
      if (url) lines.push(`URL:${url}`);
      lines.push('END:VCARD');
      return lines.join('\n');
    }
    case 'email': {
      const to = v('in-email-to');
      if (!to) return null;
      const subj = v('in-email-subject');
      const body = document.getElementById('in-email-body').value;
      const params = [];
      if (subj) params.push(`subject=${encodeURIComponent(subj)}`);
      if (body) params.push(`body=${encodeURIComponent(body)}`);
      return `mailto:${to}${params.length ? '?' + params.join('&') : ''}`;
    }
    case 'sms': {
      const phone = v('in-sms-phone');
      if (!phone) return null;
      const body = document.getElementById('in-sms-body').value;
      return `SMSTO:${phone}${body ? ':' + body : ''}`;
    }
    case 'geo': {
      const lat = v('in-geo-lat');
      const lng = v('in-geo-lng');
      if (!lat || !lng) return null;
      return `geo:${lat},${lng}`;
    }
    case 'code128': {
      // Code 128 kóduje aj medzery na okrajoch — neorezávať
      const raw = document.getElementById('in-bar').value;
      return raw.length ? raw : null;
    }
    case 'ean13': case 'ean8': case 'upca': case 'code39': {
      const raw = v('in-bar');
      return raw || null;
    }
  }
  return null;
}

// ═══════════════════════════════════════════════════════
// QR generation (debounced)
// ═══════════════════════════════════════════════════════
function debouncedRegenerate() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(regenerate, DEBOUNCE_MS);
}

function regenerate() {
  const data = buildData();
  const card = document.getElementById('preview-card');
  const emptyText = document.getElementById('preview-empty-text');
  const container = document.getElementById('qr-canvas');
  const barCanvas = document.getElementById('bar-canvas');
  const barErr = document.getElementById('bar-error');
  barErr.style.display = 'none';

  const showEmpty = () => {
    qrCurrentlyValid = false;
    card.classList.add('empty');
    emptyText.style.display = '';
    container.style.display = 'none';
    barCanvas.style.display = 'none';
    updateDownloadButtons();
  };

  if (!data) { showEmpty(); return; }

  if (isBarcode(currentType)) {
    const L = currentBarcodeLayout();
    if (!L) { showEmpty(); return; }
    drawBarcodeCanvas(barCanvas, L, document.getElementById('opt-fg').value, document.getElementById('opt-bg').value);
    qrCurrentlyValid = true;
    card.classList.remove('empty');
    emptyText.style.display = 'none';
    container.style.display = 'none';
    barCanvas.style.display = '';
    updateDownloadButtons();
    return;
  }
  barCanvas.style.display = 'none';

  if (typeof QRCodeStyling === 'undefined') {
    console.warn('qr-code-styling not loaded yet');
    return;
  }

  const size = parseInt(document.getElementById('opt-size').value, 10);
  // If logo present, force H regardless of UI select (auto-rule)
  const eccSelected = document.getElementById('opt-ecc').value;
  const ecc = logoDataUrl ? 'H' : eccSelected;
  const fg = document.getElementById('opt-fg').value;
  const bg = document.getElementById('opt-bg').value;

  const options = {
    width: size,
    height: size,
    type: 'canvas',
    data,
    image: logoDataUrl || undefined,
    qrOptions: {
      errorCorrectionLevel: ecc,
    },
    dotsOptions: {
      color: fg,
      type: 'square',
    },
    backgroundOptions: {
      color: bg,
    },
    cornersSquareOptions: {
      color: fg,
      type: 'square',
    },
    cornersDotOptions: {
      color: fg,
      type: 'square',
    },
    imageOptions: {
      crossOrigin: 'anonymous',
      margin: 4,
      imageSize: 0.35,
      hideBackgroundDots: true,
    },
  };

  if (!qrInstance) {
    qrInstance = new QRCodeStyling(options);
    container.innerHTML = '';
    qrInstance.append(container);
  } else {
    qrInstance.update(options);
  }

  qrCurrentlyValid = true;
  card.classList.remove('empty');
  emptyText.style.display = 'none';
  container.style.display = '';
  updateDownloadButtons();
}

// Zakóduje aktuálny vstup; pri chybe ukáže hlášku a vráti null
function currentBarcodeLayout() {
  const data = buildData();
  if (!data) return null;
  const c = window.I18N[lang];
  const barErr = document.getElementById('bar-error');
  try {
    const enc = encodeBarcode(currentType, data);
    const size = parseInt(document.getElementById('opt-size').value, 10);
    const showText = document.getElementById('in-bar-text').checked;
    return barcodeLayout(enc, size, showText);
  } catch (e) {
    if (!(e instanceof BarError)) { console.warn(e); barErr.textContent = c.err.generic; }
    else {
      const msg = c.err[e.key];
      barErr.textContent = typeof msg === 'function' ? msg(...e.args) : msg;
    }
    barErr.style.display = '';
    return null;
  }
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function barCanvasBlob() {
  return new Promise((resolve, reject) => {
    document.getElementById('bar-canvas').toBlob(b => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png');
  });
}

function updateDownloadButtons() {
  ['dl-png-btn', 'dl-svg-btn', 'copy-btn'].forEach(id => {
    document.getElementById(id).disabled = !qrCurrentlyValid;
  });
}

// ═══════════════════════════════════════════════════════
// Logo handling
// ═══════════════════════════════════════════════════════
function onLogoSelected(e) {
  const file = e.target.files[0];
  if (!file) return;

  const c = window.I18N[lang];
  if (file.size > LOGO_MAX_BYTES) {
    alert(c.err.logoTooLarge);
    e.target.value = '';
    return;
  }
  if (!file.type.startsWith('image/')) {
    alert(c.err.logoInvalid);
    e.target.value = '';
    return;
  }

  const reader = new FileReader();
  reader.onload = (ev) => {
    logoDataUrl = ev.target.result;
    logoFileName = file.name;

    document.getElementById('logo-zone-empty').style.display = 'none';
    document.getElementById('logo-preview').style.display = 'flex';
    document.getElementById('logo-img').src = logoDataUrl;
    document.getElementById('logo-name').textContent = file.name;

    regenerate();
  };
  reader.readAsDataURL(file);
}

function removeLogo(e) {
  e.stopPropagation();
  logoDataUrl = null;
  logoFileName = '';
  document.getElementById('logo-input').value = '';
  document.getElementById('logo-zone-empty').style.display = '';
  document.getElementById('logo-preview').style.display = 'none';
  regenerate();
}

// ═══════════════════════════════════════════════════════
// Downloads & clipboard
// ═══════════════════════════════════════════════════════
function downloadQr(extension) {
  if (!qrCurrentlyValid) return;

  if (isBarcode(currentType)) {
    const L = currentBarcodeLayout();
    if (!L) return;
    const name = `gencod-${currentType}.${extension}`;
    if (extension === 'svg') {
      const svg = barcodeSvg(L, document.getElementById('opt-fg').value, document.getElementById('opt-bg').value);
      triggerDownload(new Blob([svg], { type: 'image/svg+xml' }), name);
      saveToHistory();
    } else {
      barCanvasBlob().then(b => { triggerDownload(b, name); saveToHistory(); })
        .catch(err => { console.warn(err); alert(window.I18N[lang].err.generic); });
    }
    return;
  }

  if (!qrInstance) return;

  // For SVG, qr-code-styling requires the instance type = svg.
  // Rebuild a one-off SVG instance to export.
  if (extension === 'svg') {
    const data = buildData();
    if (!data) return;
    const size = parseInt(document.getElementById('opt-size').value, 10);
    const ecc = logoDataUrl ? 'H' : document.getElementById('opt-ecc').value;
    const fg = document.getElementById('opt-fg').value;
    const bg = document.getElementById('opt-bg').value;

    const svgInstance = new QRCodeStyling({
      width: size, height: size, type: 'svg', data,
      image: logoDataUrl || undefined,
      qrOptions: { errorCorrectionLevel: ecc },
      dotsOptions: { color: fg, type: 'square' },
      backgroundOptions: { color: bg },
      cornersSquareOptions: { color: fg, type: 'square' },
      cornersDotOptions: { color: fg, type: 'square' },
      imageOptions: { crossOrigin: 'anonymous', margin: 4, imageSize: 0.35, hideBackgroundDots: true, saveAsBlob: true },
    });
    svgInstance.download({ name: `gencod-${currentType}`, extension: 'svg' });
    saveToHistory();
    return;
  }

  qrInstance.download({ name: `gencod-${currentType}`, extension: 'png' });
  saveToHistory();
}

async function copyQrToClipboard() {
  if (!qrCurrentlyValid) return;
  const bar = isBarcode(currentType);
  if (!bar && !qrInstance) return;
  const c = window.I18N[lang];
  try {
    const blob = bar ? await barCanvasBlob() : await qrInstance.getRawData('png');
    if (!navigator.clipboard || !navigator.clipboard.write) {
      throw new Error('Clipboard API not available');
    }
    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': blob }),
    ]);
    saveToHistory();
    const btn = document.getElementById('copy-btn');
    const label = document.getElementById('copy-label');
    label.textContent = c.copied;
    btn.classList.add('copied');
    setTimeout(() => {
      label.textContent = c.copyClipboard;
      btn.classList.remove('copied');
    }, 1800);
  } catch (err) {
    console.warn('Clipboard copy failed', err);
    alert(c.err.copyFail);
  }
}

// ═══════════════════════════════════════════════════════
// History
// ═══════════════════════════════════════════════════════
function saveToHistory() {
  const data = buildData();
  if (!data) return;
  if (SENSITIVE_TYPES.has(currentType)) return;

  // Snapshot current settings (variant B from our plan)
  const entry = {
    id: Date.now() + '-' + Math.random().toString(36).slice(2, 7),
    type: currentType,
    data,
    inputs: snapshotInputs(),
    options: {
      size: parseInt(document.getElementById('opt-size').value, 10),
      ecc: document.getElementById('opt-ecc').value,
      fg: document.getElementById('opt-fg').value,
      bg: document.getElementById('opt-bg').value,
      hasLogo: !isBarcode(currentType) && !!logoDataUrl,
      logo: isBarcode(currentType) ? null : logoDataUrl,
      logoName: isBarcode(currentType) ? '' : logoFileName,
    },
    ts: Date.now(),
  };

  // Avoid duplicating the most recent entry if it has the same data string
  if (history.length > 0 && history[0].data === data && history[0].type === currentType) {
    history[0] = entry; // refresh timestamp & options
  } else {
    history.unshift(entry);
  }

  if (history.length > HISTORY_MAX) history.length = HISTORY_MAX;
  persistHistory();
  renderHistory();
}

function snapshotInputs() {
  // Save raw values of all input fields so we can fully restore
  const ids = [
    'in-url', 'in-text',
    'in-wifi-ssid', 'in-wifi-pass', 'in-wifi-enc', 'in-wifi-hidden',
    'in-vcard-name', 'in-vcard-phone', 'in-vcard-email', 'in-vcard-org', 'in-vcard-url',
    'in-email-to', 'in-email-subject', 'in-email-body',
    'in-sms-phone', 'in-sms-body',
    'in-geo-lat', 'in-geo-lng',
    'in-bar', 'in-bar-text',
  ];
  const snap = {};
  ids.forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (el.type === 'checkbox') snap[id] = el.checked;
    else snap[id] = el.value;
  });
  return snap;
}

function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (raw) history = JSON.parse(raw);
  } catch (e) {
    console.warn('Failed to load history', e);
    history = [];
  }
}

function persistHistory() {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  } catch (e) {
    // localStorage might be full
    console.warn('Failed to persist history', e);
  }
}

function renderHistory() {
  const c = window.I18N[lang];
  const list = document.getElementById('history-list');
  const countEl = document.getElementById('history-count');
  const clearBtn = document.getElementById('history-clear-btn');

  countEl.textContent = c.historyCount(history.length, HISTORY_MAX);
  clearBtn.disabled = history.length === 0;

  list.innerHTML = '';

  if (history.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'history-empty';
    empty.textContent = c.historyEmpty;
    list.appendChild(empty);
    return;
  }

  history.forEach(entry => {
    const item = document.createElement('div');
    item.className = 'history-item';
    item.title = entry.data;
    item.onclick = () => restoreFromHistory(entry.id);

    const icon = document.createElement('div');
    icon.className = 'history-item-icon';
    icon.textContent = TYPE_ICONS[entry.type] || '◇';

    const body = document.createElement('div');
    body.className = 'history-item-body';

    const text = document.createElement('div');
    text.className = 'history-item-text';
    text.textContent = previewText(entry);

    const time = document.createElement('div');
    time.className = 'history-item-time';
    time.textContent = relativeTime(entry.ts);

    body.appendChild(text);
    body.appendChild(time);

    const del = document.createElement('button');
    del.className = 'history-item-delete';
    del.textContent = '×';
    del.title = c.historyItemDelete;
    del.onclick = (e) => {
      e.stopPropagation();
      deleteHistoryItem(entry.id);
    };

    item.appendChild(icon);
    item.appendChild(body);
    item.appendChild(del);
    list.appendChild(item);
  });
}

function previewText(entry) {
  // Short, human-readable summary per type
  const inp = entry.inputs || {};
  switch (entry.type) {
    case 'url': return inp['in-url'] || entry.data;
    case 'text': return (inp['in-text'] || entry.data).slice(0, 60);
    case 'email': return inp['in-email-to'] || entry.data;
    case 'sms': return inp['in-sms-phone'] || entry.data;
    case 'geo': return `${inp['in-geo-lat']}, ${inp['in-geo-lng']}`;
    case 'code128': case 'ean13': case 'ean8': case 'upca': case 'code39':
      return `${entry.type.toUpperCase()} · ${inp['in-bar'] || entry.data}`;
    default: return entry.data.slice(0, 60);
  }
}

function relativeTime(ts) {
  const c = window.I18N[lang];
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return c.historyJustNow;
  if (mins < 60) return c.historyMinAgo(mins);
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return c.historyHourAgo(hrs);
  const days = Math.floor(hrs / 24);
  return c.historyDayAgo(days);
}

function restoreFromHistory(id) {
  const entry = history.find(e => e.id === id);
  if (!entry) return;

  // Restore type
  document.getElementById('qr-type').value = entry.type;
  onTypeChange();

  // Restore inputs
  if (entry.inputs) {
    Object.entries(entry.inputs).forEach(([elId, val]) => {
      const el = document.getElementById(elId);
      if (!el) return;
      if (el.type === 'checkbox') el.checked = !!val;
      else el.value = val;
    });
  }

  // Restore options
  if (entry.options) {
    document.getElementById('opt-size').value = entry.options.size;
    document.getElementById('size-value').textContent = `${entry.options.size} px`;
    document.getElementById('opt-ecc').value = entry.options.ecc;
    document.getElementById('opt-fg').value = entry.options.fg;
    document.getElementById('fg-hex').textContent = entry.options.fg;
    document.getElementById('opt-bg').value = entry.options.bg;
    document.getElementById('bg-hex').textContent = entry.options.bg;

    if (entry.options.hasLogo && entry.options.logo) {
      logoDataUrl = entry.options.logo;
      logoFileName = entry.options.logoName || 'logo';
      document.getElementById('logo-zone-empty').style.display = 'none';
      document.getElementById('logo-preview').style.display = 'flex';
      document.getElementById('logo-img').src = logoDataUrl;
      document.getElementById('logo-name').textContent = logoFileName;
    } else if (logoDataUrl && !isBarcode(entry.type)) {
      // History entry had no logo but we currently do - clear it
      logoDataUrl = null;
      logoFileName = '';
      document.getElementById('logo-input').value = '';
      document.getElementById('logo-zone-empty').style.display = '';
      document.getElementById('logo-preview').style.display = 'none';
    }
  }

  regenerate();
}

function deleteHistoryItem(id) {
  history = history.filter(e => e.id !== id);
  persistHistory();
  renderHistory();
}

function clearHistory() {
  if (history.length === 0) return;
  const c = window.I18N[lang];
  if (!confirm(c.historyClearConfirm)) return;
  history = [];
  persistHistory();
  renderHistory();
}

// ═══════════════════════════════════════════════════════
// Cookie banner
// ═══════════════════════════════════════════════════════
function maybeShowCookieBanner() {
  if (!localStorage.getItem(COOKIE_KEY)) {
    document.getElementById('cookie-banner').classList.add('visible');
  }
}
function acceptCookies() {
  localStorage.setItem(COOKIE_KEY, '1');
  document.getElementById('cookie-banner').classList.remove('visible');
}
