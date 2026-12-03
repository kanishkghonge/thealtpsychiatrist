/* Prescription pad – vanilla JS, all data stored on-device in IndexedDB. */
(() => {
'use strict';
const P = window.PSYCH;
const APP_V = (() => { try { return new URL(document.currentScript.src).searchParams.get('v') || 'dev'; } catch { return 'dev'; } })();
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const el = (tag, attrs = {}, html) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (html != null) e.innerHTML = html; return e; };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const digits = s => String(s ?? '').replace(/\D/g, '');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const fmtDate = iso => { if (!iso) return ''; const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; };
const debounce = (fn, ms) => { let t; const f = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; f.flush = (...a) => { clearTimeout(t); return fn(...a); }; return f; };
const fmtPhone = p => { const d = digits(p); return d.length === 10 ? d.slice(0, 5) + ' ' + d.slice(5) : p || ''; };
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2400); }

/* ---------------- IndexedDB ---------------- */
// STORES = the app's own records (these go into backups). The 'fhir' store holds the same data as
// FHIR R4 resources (see fhir.js). It is written in the SAME transaction as every patient,
// prescription and settings save, so the two can never disagree, and it can always be rebuilt.
const STORES = ['terms', 'meddef', 'patients', 'rx', 'kv'];
const FM = window.FHIRMAP; // undefined only if fhir.js failed to load: the app still works, FHIR is rebuilt next start
const FHIR_V = FM ? 'm' + FM.MAP_V : '';
const fhirOf = { // store → { grp, resources } for a saved record
  patients: v => ({ grp: 'pt:' + v.id, res: FM.patientResources(v) }),
  rx: v => ({ grp: 'rx:' + v.id, res: FM.rxResources(v) }),
  kv: v => v.k === 'settings' ? { grp: 'settings', res: FM.settingsResources({ ...SETTINGS_DEFAULT, ...v.v }) } : null
};
const fhirGrp = { patients: k => 'pt:' + k, rx: k => 'rx:' + k };
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('altrx', 3);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('terms')) d.createObjectStore('terms', { keyPath: 'k' });
        if (!d.objectStoreNames.contains('meddef')) d.createObjectStore('meddef', { keyPath: 'k' });
        if (!d.objectStoreNames.contains('patients')) d.createObjectStore('patients', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('rx')) d.createObjectStore('rx', { keyPath: 'id' }).createIndex('patientId', 'patientId');
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv', { keyPath: 'k' });
        if (!d.objectStoreNames.contains('fhir')) d.createObjectStore('fhir', { keyPath: 'key' }).createIndex('grp', 'grp'); // { key: 'Patient/pt-x', grp, resource }
      };
      // An older copy of the app open in another tab/window keeps the old database version open and
      // holds up the upgrade until it closes: say so instead of hanging silently.
      r.onblocked = () => toast('Updating storage – please close other tabs of this app');
      r.onsuccess = () => {
        this.db = r.result;
        this.db.onversionchange = () => { this.db.close(); this.db = null; toast('App updated in another tab – reloading'); setTimeout(() => location.reload(), 800); };
        res();
      };
      r.onerror = () => rej(r.error);
    });
  },
  // fn gets (objectStore, transaction). Writes to patients/rx/kv also open the fhir store.
  req(store, mode, fn) {
    return new Promise((res, rej) => {
      if (!this.db) return res(undefined);
      const stores = mode === 'readwrite' && FM && fhirOf[store] ? [store, 'fhir'] : store;
      const tx = this.db.transaction(stores, mode); const r = fn(tx.objectStore(store), tx);
      tx.oncomplete = () => res(r && r.result); tx.onerror = () => rej(tx.error);
    });
  },
  // Replace the FHIR resources of one record (removes ones that no longer exist, e.g. a deleted medicine).
  mirror(tx, s, v) {
    if (!FM || !fhirOf[s]) return;
    let m;
    try { m = fhirOf[s](v); } catch (e) { console.error('FHIR mapping failed', e); this.fhirBroken = true; return; }
    if (!m) return;
    const fs = tx.objectStore('fhir'), keep = new Set(m.res.map(FM.keyOf));
    const old = fs.index('grp').getAllKeys(m.grp);
    old.onsuccess = () => old.result.forEach(k => { if (!keep.has(k)) fs.delete(k); });
    m.res.forEach(resource => fs.put({ key: FM.keyOf(resource), grp: m.grp, resource }));
  },
  unmirror(tx, s, k) {
    if (!FM || !fhirGrp[s]) return;
    const fs = tx.objectStore('fhir'), old = fs.index('grp').getAllKeys(fhirGrp[s](k));
    old.onsuccess = () => old.result.forEach(x => fs.delete(x));
  },
  get(s, k) { return this.req(s, 'readonly', o => o.get(k)); },
  all(s) { return this.req(s, 'readonly', o => o.getAll()).then(r => r || []); },
  put(s, v) { return this.req(s, 'readwrite', (o, tx) => { const r = o.put(v); this.mirror(tx, s, v); return r; }); },
  del(s, k) { return this.req(s, 'readwrite', (o, tx) => { const r = o.delete(k); this.unmirror(tx, s, k); return r; }); },
  putMany(s, list) { return this.req(s, 'readwrite', (o, tx) => { list.forEach(v => { o.put(v); this.mirror(tx, s, v); }); }); },
  // Rebuild the whole FHIR store from the app's records (first start after this update, after a
  // mapping change (MAP_V), or if a mapping ever failed). Uses a cursor, so prescriptions are never all in memory.
  async rebuildFhir() {
    if (!FM || !this.db) return;
    this.fhirBroken = false;
    await new Promise((res, rej) => {
      const tx = this.db.transaction(['fhir', 'patients', 'rx', 'kv'], 'readwrite');
      tx.objectStore('fhir').clear();
      const s = tx.objectStore('kv').get('settings');
      s.onsuccess = () => this.mirror(tx, 'kv', s.result || { k: 'settings', v: {} });
      for (const st of ['patients', 'rx']) {
        const c = tx.objectStore(st).openCursor();
        c.onsuccess = () => { const cur = c.result; if (!cur) return; this.mirror(tx, st, cur.value); cur.continue(); };
      }
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
    if (!this.fhirBroken) await this.kvSet('fhirV', FHIR_V);
  },
  byIndex(s, idx, k) { return this.req(s, 'readonly', o => o.index(idx).getAll(k)).then(r => r || []); },
  async kvGet(k, d) { const r = await this.get('kv', k); return r ? r.v : d; },
  kvSet(k, v) { return this.put('kv', { k, v }); },
  count(s) { return this.req(s, 'readonly', o => o.count()).then(n => n || 0); }
};

/* ---------------- Learned terms ---------------- */
const learned = new Map();
let meddef = new Map();
function learnedFor(f) { if (!learned.has(f)) learned.set(f, new Map()); return learned.get(f); }
function learn(f, term) {
  term = String(term ?? '').replace(/\s+/g, ' ').trim();
  if (!term || term.length > 200) return;
  const m = learnedFor(f), key = norm(term);
  const rec = m.get(key) || { k: f + '|' + key, f, t: term, n: 0 };
  rec.n += 1; rec.t = term; rec.last = Date.now();
  m.set(key, rec); DB.put('terms', rec).catch(() => {});
}
function learnedTop(f, n) { return [...learnedFor(f).values()].sort((a, b) => b.n - a.n).slice(0, n).map(r => ({ t: r.t, tag: 'mine' })); }

/* ---------------- Static sources ---------------- */
const medPsych = [];
for (const [g, strengths, form] of P.meds) for (const s of strengths) medPsych.push(`${form}. ${g}${s ? ' ' + s : ''}`);
const src = {
  cc: { psy: P.complaints, db: [] }, dur: { psy: P.durations }, dx: { psy: P.diagnoses },
  ix: { psy: P.investigations, db: [] }, adv: { psy: P.advice, db: [] }, med: { psy: medPsych },
  instr: { psy: P.instructions }, hopi: { psy: P.hopi }, past: { psy: P.pastHistory },
  family: { psy: P.familyHistory }, personal: { psy: P.personalHistory }, prevmeds: { psy: [] }, mseNotes: { psy: [] }
};
const loadJSON = url => fetch(url).then(r => r.ok ? r.json() : []).catch(() => []);
loadJSON('data/complaints.json').then(d => src.cc.db = d);
loadJSON('data/investigations.json').then(d => src.ix.db = d);
loadJSON('data/advice.json').then(d => src.adv.db = d);

const shards = {};
const composition = new Map();
function shardKey(q) { const c = norm(q)[0]; return c && /[a-z]/.test(c) ? c : '0'; }
function getShard(q) {
  const k = shardKey(q);
  if (!shards[k]) {
    shards[k] = loadJSON(`data/meds/${k}.json`).then(d => {
      const list = (d.m || []).map(([t, gi]) => ({ t, c: gi != null ? d.g[gi] : '' }));
      return { list, low: list.map(e => norm(e.t)) };
    });
    $('#med-db-status').textContent = 'Searching MC medication database…';
    shards[k].then(s => { $('#med-db-status').textContent = s.list.length ? '' : 'Medication database unavailable offline – your own and psychiatry list still work.'; });
  }
  return shards[k];
}
let psychBrands = [];
loadJSON('data/psych-brands.json').then(d => { psychBrands = d.map(([t, c]) => ({ t, c, tl: norm(t), cl: norm(c) })); });

/* ---------------- Ranking ---------------- */
const SPLIT = /[\s\-\/(),.+;:]+/;
function matchLevel(tl, q, toks) {
  if (tl.startsWith(q)) return 3;
  const words = tl.split(SPLIT);
  if (toks.every(t => words.some(w => w.startsWith(t)))) return 2;
  if (q.length >= 3 && tl.includes(q)) return 1;
  return 0;
}
async function search(field, query, limit = 8) {
  const q = norm(query); if (!q) return [];
  const toks = q.split(SPLIT).filter(Boolean);
  const out = new Map();
  const add = (t, tag, base, n = 0, tl = norm(t), c = '', m = matchLevel(tl, q, toks)) => {
    if (!m) return;
    const sc = base + m * 300 + Math.min(n, 60) * 4 - t.length * 0.3;
    const prev = out.get(tl); if (!prev || prev.sc < sc) out.set(tl, { t, tag, sc, c: c || prev?.c || '' });
  };
  for (const r of learnedFor(field).values()) add(r.t, 'mine', 10000, r.n, undefined, field === 'med' ? (meddef.get(norm(r.t))?.comp || '') : '');
  const s = src[field] || {};
  (s.psy || []).forEach(t => add(t, 'psy', 6000));
  if (s.db) for (const t of s.db) { add(t, 'db', 1000); if (out.size > 200) break; }
  if (field === 'med') {
    for (const b of psychBrands) {
      let m = matchLevel(b.tl, q, toks);
      if (!m && q.length >= 3) { const mc = matchLevel(b.cl, q, toks); if (mc) m = Math.max(1, mc - 1); }
      if (m) add(b.t, 'psy', 4000, 0, b.tl, b.c, m);
    }
    const sh = await getShard(q);
    let hits = 0;
    for (let i = 0; i < sh.low.length && hits < 60; i++) {
      const tl = sh.low[i];
      if (tl.startsWith(q) || (toks.length > 1 && matchLevel(tl, q, toks) >= 2)) { add(sh.list[i].t, 'db', 1000, 0, tl, sh.list[i].c); hits++; }
    }
  }
  const res = [...out.values()].sort((a, b) => b.sc - a.sc).slice(0, limit);
  res.forEach(r => r.c && composition.set(norm(r.t), r.c));
  return res;
}
function highlight(t, q) {
  const toks = norm(q).split(SPLIT).filter(Boolean).sort((a, b) => b.length - a.length);
  if (!toks.length) return esc(t);
  const re = new RegExp('(^|[\\s\\-/(),.+;:])(' + toks.map(x => esc(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
  return esc(t).replace(re, (m, a, b) => `${a}<mark>${b}</mark>`);
}

/* ---------------- Autocomplete ---------------- */
function attachAC(input, { field, source, onPick, allowAdd = true, mount, showOnFocus = false, keepFocus = true }) {
  const ul = el('ul', { class: 'sugg', role: 'listbox' }); ul.hidden = true;
  (mount || input.parentElement).appendChild(ul);
  let items = [], active = -1, seq = 0, shownFor = null;
  source = source || (q => search(field, q));
  const close = () => { ul.hidden = true; active = -1; };
  const render = (q) => {
    const typed = input.value.trim();
    const exact = items.some(i => norm(i.t) === norm(typed));
    const rows = items.map((it, i) => `<li data-i="${i}" role="option"><span class="lt">${it.label || highlight(it.t, q)}${it.c ? `<small class="comp">${highlight(it.c, q)}</small>` : ''}</span>${it.tag ? `<span class="tag ${it.tag}">${{ mine: 'yours', psy: 'psych', db: 'MC db' }[it.tag] || it.tag}</span>` : ''}</li>`);
    if (allowAdd && typed && !exact) rows.push(`<li class="add" data-i="add">＋ Add “${esc(typed)}”</li>`);
    ul.innerHTML = rows.join(''); ul.hidden = !rows.length; active = -1;
  };
  const refresh = async () => {
    const q = input.value; const my = ++seq;
    if (!q.trim()) { if (showOnFocus && document.activeElement === input) { items = await source(''); if (my === seq) render(''); } else close(); return; }
    const r = await source(q); if (my !== seq) return;
    items = r; render(q); shownFor = q;
  };
  const setActive = (i) => {
    const lis = [...ul.children]; active = i;
    lis.forEach((li, j) => li.classList.toggle('active', j === active));
    lis[active]?.scrollIntoView({ block: 'nearest' });
  };
  const deb = debounce(refresh, 70);
  const pick = (i) => {
    const typed = input.value.trim();
    const it = i === 'add' ? { t: typed, tag: 'new' } : items[i];
    if (!it || !it.t) return;
    close(); onPick(it.t, it);
    if (!keepFocus) input.blur();
  };
  input.addEventListener('input', deb);
  input.addEventListener('focus', () => { if (showOnFocus || input.value) refresh(); });
  input.addEventListener('blur', () => setTimeout(close, 150));
  input.addEventListener('keydown', async e => {
    const lis = [...ul.children];
    if (e.key === 'ArrowDown' && !ul.hidden) { e.preventDefault(); setActive(Math.min(active + 1, lis.length - 1)); }
    else if (e.key === 'ArrowUp' && !ul.hidden) { e.preventDefault(); setActive(Math.max(active - 1, 0)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (active >= 0 && lis[active]) return pick(lis[active].dataset.i);
      if (!input.value.trim()) return;
      // Suggestions still loading: highlight the best match instead of adding half-typed text.
      if (shownFor !== input.value) {
        await refresh();
        if (items.length && norm(items[0].t) !== norm(input.value)) return setActive(0);
      }
      pick('add');
    } else if (e.key === 'Escape') close();
  });
  ul.addEventListener('pointerdown', e => e.preventDefault());
  ul.addEventListener('click', e => { const li = e.target.closest('li'); if (li) pick(li.dataset.i); });
  return { close, refresh };
}

/* ================================================================
   SETTINGS (stored in IndexedDB, applied live)
   ================================================================ */
const SETTINGS_DEFAULT = {
  name: 'Dr. Ananya Kanojia', qual: 'MBBS, MD (Psychiatry)', spec: 'Psychiatrist', reg: '', council: '', clinic: '', address: '',
  timings: '', phone: '', email: '', website: '',
  footer: 'In case of emergency, contact the nearest hospital or Tele-MANAS helpline 14416.',
  logo: '', signature: '', printMse: true, printHist: false, printVitals: true, printHopi: true, countryCode: '91'
};
let settings = { ...SETTINGS_DEFAULT };
const saveSettings = debounce(() => DB.kvSet('settings', settings), 300);

// Header: logo left, clinic (or doctor) name centred, doctor line under it.
function letterheadHTML(s) {
  const title = s.clinic || s.name;
  const sub = [s.clinic && s.name, s.qual, s.spec].filter(Boolean).map(esc).join(' · ');
  return `<div class="lh">
    <div class="lh-side">${s.logo ? `<img class="lh-logo" src="${s.logo}" alt="">` : ''}</div>
    <div class="lh-mid">${title ? `<h1>${esc(title)}</h1>` : ''}${sub ? `<div class="lh-sub">${sub}</div>` : ''}${s.timings ? `<div class="lh-tm">${esc(s.timings)}</div>` : ''}</div>
    <div class="lh-side"></div>
  </div>`;
}
function signatureHTML(s) {
  return `<div class="sig"><div>${s.signature ? `<img src="${s.signature}" alt="">` : '<div class="sig-space"></div>'}
    ${s.name ? `<div class="sig-name">${esc(s.name)}</div>` : ''}${s.spec || s.qual ? `<div class="sig-meta">${esc([s.spec, s.qual].filter(Boolean).join(', '))}</div>` : ''}
    ${s.reg ? `<div class="sig-meta">Reg. No.: ${esc(s.reg)}${s.council ? ` (${esc(s.council)})` : ''}</div>` : ''}</div></div>`;
}
function footerHTML(s) {
  const contact = [s.address && esc(s.address).replace(/\n/g, ', '), s.phone && esc(s.phone), s.email && esc(s.email), s.website && esc(s.website)].filter(Boolean);
  if (!s.footer && !s.clinic && !contact.length) return '';
  return `<div class="pfoot">
    ${s.footer ? `<div class="pf-note"><b>Important notice</b> — ${esc(s.footer)}</div>` : ''}
    ${s.clinic || contact.length ? `<div class="pf-org">${s.clinic ? `<b>${esc(s.clinic)}</b>` : ''}${contact.length ? `<div>${contact.join(' · ')}</div>` : ''}</div>` : ''}
  </div>`;
}
function renderLhPreview() { $('#lh-preview').innerHTML = `<div class="paper mini${innerWidth < 640 ? ' compact' : ''}">${letterheadHTML(settings)}${signatureHTML(settings)}${footerHTML(settings)}</div>`; renderImgSlots(); }
function renderImgSlots() {
  $('#logo-slot').innerHTML = settings.logo ? `<img src="${settings.logo}" alt="Logo">` : '<span>No logo</span>';
  $('#sig-slot').innerHTML = settings.signature ? `<img src="${settings.signature}" alt="Signature">` : '<span>No signature</span>';
  $('#logo-del').hidden = !settings.logo; $('#sig-del').hidden = !settings.signature;
}
function fillSettingsForm() {
  $$('#scr-settings [data-s]').forEach(i => { const k = i.dataset.s; if (i.type === 'checkbox') i.checked = !!settings[k]; else i.value = settings[k] ?? ''; });
  renderLhPreview();
}
$$('#scr-settings [data-s]').forEach(i => i.addEventListener(i.type === 'checkbox' ? 'change' : 'input', () => {
  settings[i.dataset.s] = i.type === 'checkbox' ? i.checked : i.value; saveSettings(); renderLhPreview();
}));
// Resize uploaded image; for signatures, turn near-white pixels transparent.
function processImage(file, { max = 600, clearWhite = false } = {}) {
  return new Promise((res, rej) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const x = c.getContext('2d'); x.drawImage(img, 0, 0, c.width, c.height);
      if (clearWhite) {
        const d = x.getImageData(0, 0, c.width, c.height), p = d.data;
        for (let i = 0; i < p.length; i += 4) { const l = (p[i] + p[i + 1] + p[i + 2]) / 3; if (l > 200) p[i + 3] = 0; else if (l > 150) p[i + 3] = Math.round(255 * (200 - l) / 50); }
        x.putImageData(d, 0, 0);
      }
      URL.revokeObjectURL(url); res(c.toDataURL('image/png'));
    };
    img.onerror = () => rej(new Error('Could not read image'));
    img.src = url;
  });
}
$('#logo-file').onchange = async e => { const f = e.target.files[0]; if (!f) return; settings.logo = await processImage(f, { max: 400 }); saveSettings(); renderLhPreview(); e.target.value = ''; toast('Logo updated'); };
$('#sig-file').onchange = async e => { const f = e.target.files[0]; if (!f) return; settings.signature = await processImage(f, { max: 500, clearWhite: true }); saveSettings(); renderLhPreview(); e.target.value = ''; toast('Signature updated'); };
// One time per device: fill in Dr. Kanojia's signature (signature.svg, a vector trace) and her
// council registration number. Removing or replacing them later is kept; this never runs again.
async function applyDefaultSignature() {
  if (settings.defaultsV >= 1) return;
  try {
    if (!settings.signature) {
      const svg = await (await fetch('signature.svg')).text();
      const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      await img.decode();
      const c = document.createElement('canvas'); c.width = 900; c.height = Math.round(900 * img.height / img.width);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      settings.signature = c.toDataURL('image/png');
    }
    if (!settings.reg) settings.reg = 'DMC-18547';
    settings.defaultsV = 1;
    await DB.kvSet('settings', settings);
  } catch (e) { console.warn('Default signature not applied, retrying next start', e); }
}
$('#logo-del').onclick = () => { settings.logo = ''; saveSettings(); renderLhPreview(); };
$('#sig-del').onclick = () => { settings.signature = ''; saveSettings(); renderLhPreview(); };

/* ---------------- Backup ---------------- */
async function buildBackup() {
  await saveSettings.flush();
  const data = { app: 'altrx', v: 2, exported: new Date().toISOString() };
  for (const s of STORES) data[s] = await DB.all(s);
  const name = `prescriptions-backup-${today()}.json`;
  return { data, name, blob: new Blob([JSON.stringify(data)], { type: 'application/json' }) };
}
function download(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function exportAll() {
  const { data, name, blob } = await buildBackup();
  download(blob, name);
  await DB.kvSet('lastBackup', Date.now());
  toast(`Backup saved: ${data.patients.length} patients, ${data.rx.length} prescriptions`);
  renderStats();
}
$('#btn-export').onclick = exportAll;

// FHIR R4 transaction Bundle of everything on this device. POST it to a FHIR server's base URL
// (e.g. HAPI: POST http://host:8080/fhir with Content-Type application/fhir+json).
$('#btn-fhir').onclick = async () => {
  if (!FM) { toast('FHIR export unavailable – reload the app'); return; }
  await saveSettings.flush(); await persist.flush();
  if (DB.fhirBroken || (await DB.kvGet('fhirV', '')) !== FHIR_V) await DB.rebuildFhir();
  const recs = await DB.all('fhir');
  const order = k => k.startsWith('Practitioner') || k.startsWith('Organization') ? 0 : k.startsWith('Patient') ? 1 : k.startsWith('Encounter') ? 2 : 3;
  recs.sort((a, b) => order(a.key) - order(b.key) || a.key.localeCompare(b.key));
  const bundle = FM.transactionBundle(recs.map(r => r.resource));
  download(new Blob([JSON.stringify(bundle, null, 1)], { type: 'application/fhir+json' }), `fhir-r4-bundle-${today()}.json`);
  toast(`FHIR bundle saved: ${recs.length} resources`);
};

// Send backup to yourself on WhatsApp (via the phone's share sheet).
// Shared as .txt because browsers refuse to share .json files; the contents are the same
// and "Import data" accepts either.
let shareFile = null;
async function markSent() { await DB.kvSet('lastSentMC', Date.now()); await DB.kvSet('lastBackup', Date.now()); renderBackupNag(); renderStats(); }
async function openMC() {
  $('#mc').hidden = false; shareFile = null;
  const btn = $('#mc-share'); btn.disabled = true; btn.textContent = 'Preparing backup…';
  // build the file now, so the tap on Share opens the share sheet instantly (phones block slow ones)
  const { name, blob } = await buildBackup();
  shareFile = new File([blob], name.replace(/\.json$/, '.txt'), { type: 'text/plain' });
  btn.disabled = false; btn.textContent = navigator.canShare?.({ files: [shareFile] }) ? '📤 Share backup file' : '⬇ Download backup file';
}
$('#mc-close').onclick = () => { $('#mc').hidden = true; };
$('#mc').addEventListener('click', e => { if (e.target.id === 'mc') $('#mc').hidden = true; });
$('#mc-share').onclick = async () => {
  if (!shareFile) return;
  if (!navigator.canShare?.({ files: [shareFile] })) { download(shareFile, shareFile.name); await markSent(); toast('Backup downloaded – send the file to yourself on WhatsApp'); $('#mc').hidden = true; return; }
  try { await navigator.share({ files: [shareFile], title: 'Prescription backup' }); await markSent(); $('#mc').hidden = true; toast('Backup shared'); }
  catch (e) { if (e.name !== 'AbortError') { download(shareFile, shareFile.name); toast('Could not open sharing – backup downloaded instead'); } }
};
$('#btn-send-mc').onclick = openMC;

$('#btn-import').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const d = JSON.parse(await f.text()); if (d.app !== 'altrx') throw new Error('Not a prescription backup');
    if (!confirm(`Import ${d.patients?.length || 0} patients and ${d.rx?.length || 0} prescriptions? They are merged with the data on this device (records with the same ID are replaced).`)) return;
    for (const s of STORES) if (Array.isArray(d[s])) await DB.putMany(s, d[s]);
    if (d.settings) await DB.kvSet('settings', { ...settings, ...d.settings }); // v1 backups
    await loadAll(); await rebuildSummaries(); fillSettingsForm(); renderLearned(); renderStats();
    toast('Data imported');
  } catch (err) { toast('Import failed: ' + err.message); }
  finally { e.target.value = ''; }
};

// Mock data to try the app out
$('#btn-mock').onclick = async () => {
  if (!confirm('Add 6 sample patients with past prescriptions? Your own data is not touched. Use "Remove all data" to clear everything later.')) return;
  const day = n => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };
  const med = (name, freq, timing, dur, unit = 'days', instr = '') => ({ name, comp: '', freq, timing, dur: String(dur), unit, instr });
  const pts = [
    { name: 'Priya Verma', phone: '9810000001', age: '29', sex: 'F', visits: [
      { d: 60, cc: [['Low mood', '3 months'], ['Decreased sleep', '1 month']], dx: ['F32.1 Moderate depressive episode'], hopi: 'Insidious onset. Gradually worsening. Precipitated by stress at work. Sleep disturbed. Appetite decreased. No suicidal ideation.',
        meds: [med('Tab. Escitalopram 10 mg', '1-0-0', 'After food', 30), med('Tab. Clonazepam 0.25 mg', '0-0-1', 'At bedtime', 14, 'days', 'Only if unable to sleep')], adv: ['Take medicines regularly as prescribed', 'Maintain regular sleep schedule'] },
      { d: 30, cc: [['Follow-up review', '']], dx: ['F32.1 Moderate depressive episode'], hopi: 'Doing better since last visit. Sleep improved. Mood better. No side effects reported.',
        meds: [med('Tab. Escitalopram 15 mg', '1-0-0', 'After food', 1, 'months')], adv: ['Daily physical activity / walk for 30 minutes'] }] },
    { name: 'Rohan Verma', phone: '9810000001', age: '34', sex: 'M', visits: [
      { d: 20, cc: [['Excessive alcohol use', '5 years'], ['Tremors', '3 days']], dx: ['F10.2 Alcohol dependence syndrome', 'F10.3 Alcohol withdrawal state'], hopi: 'Daily alcohol use. Last drink 2 days ago. Tremors and restlessness.',
        meds: [med('Tab. Chlordiazepoxide 25 mg', '1-1-1', 'After food', 5, 'days', 'Taper and stop as advised'), med('Tab. Thiamine 100 mg', '1-1-1', 'After food', 1, 'months'), med('Tab. Naltrexone 50 mg', '1-0-0', 'After food', 1, 'months')],
        ix: ['LFT', 'CBC'], adv: ['Avoid alcohol and recreational drugs', 'Family to supervise medication'] }] },
    { name: 'Ananya Iyer', phone: '9810000002', age: '22', sex: 'F', visits: [
      { d: 10, cc: [['Panic attacks', '2 months'], ['Palpitations', '2 months']], dx: ['F41.0 Panic disorder'], hopi: 'Episodic course. Sudden episodes of fear with palpitations. Fear of dying.',
        meds: [med('Tab. Sertraline 25 mg', '1-0-0', 'After food', 2, 'weeks', 'Increase to 1 tab after 1 week'), med('Tab. Propranolol 10 mg', 'SOS', '', 14, 'days', 'Only during panic attack')], adv: ['Practice relaxation / deep breathing exercises'] }] },
    { name: 'Mohammed Khan', phone: '9810000003', age: '41', sex: 'M', visits: [
      { d: 90, cc: [['Suspiciousness', '6 months'], ['Hearing voices', '4 months']], dx: ['F20.0 Paranoid schizophrenia'], hopi: 'Insidious onset. Continuous course. Brought by family members. Insight absent.',
        meds: [med('Tab. Olanzapine 10 mg', '0-0-1', 'At bedtime', 1, 'months')], ix: ['Fasting blood sugar', 'Lipid profile'], adv: ['Family to supervise medication'] },
      { d: 45, cc: [['Follow-up review', '']], dx: ['F20.0 Paranoid schizophrenia'], hopi: 'Symptoms reduced by about 50%. Complains of weight gain.',
        meds: [med('Tab. Olanzapine 15 mg', '0-0-1', 'At bedtime', 1, 'months'), med('Tab. Metformin 500 mg', '1-0-1', 'After food', 1, 'months')] },
      { d: 7, cc: [['Follow-up review', '']], dx: ['F20.0 Paranoid schizophrenia'], hopi: 'Doing well, maintaining improvement.',
        meds: [med('Tab. Olanzapine 15 mg', '0-0-1', 'At bedtime', 2, 'months'), med('Tab. Metformin 500 mg', '1-0-1', 'After food', 2, 'months')] }] },
    { name: 'Kavya Nair', phone: '9810000004', age: '16', sex: 'F', visits: [
      { d: 15, cc: [['Inattention', 'Since childhood'], ['Poor academic performance', '1 year']], dx: ['F90.0 ADHD'], hopi: 'Came with parents. Difficulty sustaining attention in class.',
        meds: [med('Tab. Atomoxetine 18 mg', '1-0-0', 'After food', 1, 'months')], adv: ['Psychotherapy / counselling sessions advised'] }] },
    { name: 'Suresh Gupta', phone: '9810000005', age: '68', sex: 'M', visits: [
      { d: 5, cc: [['Forgetfulness', '1 year'], ['Getting lost in familiar places', '2 months']], dx: ["F00 Dementia in Alzheimer's disease"], hopi: 'Progressive course. Brought by family members.',
        meds: [med('Tab. Donepezil 5 mg', '0-0-1', 'At bedtime', 1, 'months')], ix: ['Vitamin B12', 'Thyroid profile (T3, T4, TSH)', 'MRI brain'] }] }
  ];
  const patientsOut = [], rxOut = [];
  for (const p of pts) {
    const pid = uid();
    patientsOut.push({ id: pid, name: p.name, phone: p.phone, age: p.age, sex: p.sex, created: day(p.visits[0].d), mock: true });
    p.visits.forEach((v, i) => {
      const r = blank();
      Object.assign(r, { id: uid(), patientId: pid, status: 'final', created: Date.now() - v.d * 864e5, updated: Date.now(), finalized: Date.now() - v.d * 864e5, mock: true,
        cc: v.cc.map(([t, d]) => ({ t, d })), hopi: v.hopi || '', dx: v.dx || [], meds: v.meds, ix: v.ix || [], adv: v.adv || [] });
      r.patient = { name: p.name, age: p.age, sex: p.sex, phone: p.phone, date: day(v.d), visit: i ? 'Follow-up' : 'New' };
      rxOut.push(r);
    });
  }
  await DB.putMany('patients', patientsOut); await DB.putMany('rx', rxOut);
  await rebuildSummaries(); renderStats();
  toast(`Added ${patientsOut.length} sample patients and ${rxOut.length} prescriptions`);
};

// Remove everything on this device
$('#btn-wipe').onclick = async () => {
  const [nPts, nRx] = await Promise.all([DB.count('patients'), DB.count('rx')]);
  const typed = prompt(`This permanently deletes ALL data on this device: ${nPts} patients, ${nRx} prescriptions, learned terms and settings (including logo and signature). It cannot be undone, so take a backup first.\n\nType DELETE to confirm.`);
  if (typed == null) return;
  if (typed.trim().toUpperCase() !== 'DELETE') { toast('Not deleted – you must type DELETE'); return; }
  for (const s of [...STORES, 'fhir']) await DB.req(s, 'readwrite', o => o.clear());
  await DB.rebuildFhir(); // leaves just the default Practitioner/Organization
  await loadAll(); fillSettingsForm(); renderLearned(); renderStats();
  toast('All data removed');
};

async function renderStats() {
  const [nRx, nPts, nF] = await Promise.all([DB.count('rx'), DB.count('patients'), DB.count('fhir')]);
  const n = [...learned.values()].reduce((s, m) => s + m.size, 0);
  const lb = await DB.kvGet('lastBackup', 0), mc = await DB.kvGet('lastSentMC', 0);
  $('#db-stats').textContent = `${nPts} patients · ${nRx} prescriptions · ${n} learned terms · ${nF} FHIR R4 resources. Last backup: ${lb ? new Date(lb).toLocaleString() : 'never'} · Last sent on WhatsApp: ${mc ? new Date(mc).toLocaleDateString() : 'never'}`;
}
// Weekly reminder on the home screen
async function renderBackupNag() {
  const mc = await DB.kvGet('lastSentMC', 0);
  const box = $('#backup-nag');
  if (!patients.length || (mc && Date.now() - mc < 7 * 864e5)) { box.hidden = true; return; }
  box.innerHTML = `<span style="flex:1">💾 All backups are on this device for now.${mc ? ` Last sent ${Math.floor((Date.now() - mc) / 864e5)} days ago.` : ''} Send this week's backup to yourself on WhatsApp.</span><button class="btn wa sm" type="button">Send backup</button>`;
  box.querySelector('button').onclick = openMC; box.hidden = false;
}

/* ---------------- Learned list ---------------- */
const FIELD_NAMES = { cc: 'Complaint', dur: 'Duration', hopi: 'HOPI', past: 'Past hx', family: 'Family hx', personal: 'Personal hx', prevmeds: 'Prev meds', mseNotes: 'MSE', dx: 'Diagnosis', med: 'Medicine', instr: 'Instruction', ix: 'Investigation', adv: 'Advice' };
function renderLearned() {
  const q = norm($('#learn-search').value);
  const all = [...learned.values()].flatMap(m => [...m.values()]).filter(r => !q || norm(r.t).includes(q)).sort((a, b) => (b.last || 0) - (a.last || 0)).slice(0, 60);
  $('#learn-list').innerHTML = all.length ? all.map(r => `<div class="learn-item" data-k="${esc(r.k)}"><span>${esc(r.t)}</span><em>${FIELD_NAMES[r.f] || r.f} · ${r.n}×</em><button class="x" type="button" aria-label="Forget">×</button></div>`).join('') : '<p class="muted small">Nothing learned yet.</p>';
}
$('#learn-search').addEventListener('input', debounce(renderLearned, 120));
$('#learn-list').addEventListener('click', async e => {
  const b = e.target.closest('.x'); if (!b) return;
  const k = b.closest('.learn-item').dataset.k; const f = k.split('|')[0];
  const rec = [...learnedFor(f).values()].find(r => r.k === k);
  if (rec) { learnedFor(f).delete(norm(rec.t)); await DB.del('terms', k); renderLearned(); toast('Forgotten'); }
});

/* ================================================================
   PATIENTS
   ================================================================ */
// Scaling: only the small patient list is kept in memory. Each patient carries a summary
// (lastVisit, rxCount, lastDx) so search never touches prescriptions; a patient's
// prescriptions are fetched through the patientId index only when that patient is opened.
let patients = [];
async function loadPatients() { patients = await DB.all('patients'); }
const byDateDesc = (a, b) => (b.patient.date || '').localeCompare(a.patient.date || '') || (b.created || 0) - (a.created || 0);
async function rxOf(pid) { return (await DB.byIndex('rx', 'patientId', pid)).sort(byDateDesc); }
const isFinal = r => r.status !== 'draft';
async function refreshSummary(pid) {
  const p = patients.find(x => x.id === pid); if (!p) return;
  const fin = (await rxOf(pid)).filter(isFinal);
  Object.assign(p, { lastVisit: fin[0]?.patient.date || '', rxCount: fin.length, lastDx: fin[0]?.dx[0] || '', sumV: 1 });
  await DB.put('patients', p);
}
// One pass over all prescriptions with a cursor (never holds them all in memory).
// Used once after an upgrade, an import or mock data.
async function rebuildSummaries() {
  const sum = new Map();
  await DB.req('rx', 'readonly', o => {
    const c = o.openCursor();
    c.onsuccess = () => {
      const cur = c.result; if (!cur) return;
      const r = cur.value;
      if (isFinal(r)) {
        const s = sum.get(r.patientId) || { n: 0, last: '', dx: '' };
        s.n++; const d = r.patient?.date || '';
        if (d >= s.last) { s.last = d; s.dx = r.dx?.[0] || ''; }
        sum.set(r.patientId, s);
      }
      cur.continue();
    };
  });
  const pts = await DB.all('patients');
  for (const p of pts) { const s = sum.get(p.id) || { n: 0, last: '', dx: '' }; Object.assign(p, { rxCount: s.n, lastVisit: s.last, lastDx: s.dx, sumV: 1 }); }
  await DB.putMany('patients', pts);
  patients = pts;
}
const ptMeta = p => [p.age && p.age + ' y', p.sex, p.phone && fmtPhone(p.phone)].filter(Boolean).join(' · ');
const initials = n => String(n || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();

function renderHome() {
  const q = $('#home-search').value.trim(), nq = norm(q);
  // every typed word must appear in the name or mobile, in any order ("kumar 12", "9810 riya")
  const words = nq.split(' ').map(w => /^[\d+\-() ]+$/.test(w) ? digits(w) : w).filter(Boolean);
  const hay = p => norm(p.name) + ' ' + digits(p.phone);
  let list = q ? patients.filter(p => { const h = hay(p); return words.every(w => h.includes(w)); }) : patients;
  const last = p => String(p.lastVisit || p.created || '');
  list = [...list].sort((a, b) => last(b).localeCompare(last(a)));
  $('#home-list-title').textContent = q ? (list.length ? `${list.length} match${list.length > 1 ? 'es' : ''}` : 'No patient found') : (list.length ? 'Recent patients' : '');
  $('#home-results').innerHTML = list.slice(0, q ? 50 : 20).map(p => `
    <button class="pt-item" data-id="${p.id}" type="button">
      <span class="pt-avatar">${esc(initials(p.name))}</span>
      <span class="pt-info"><b>${highlight(p.name, q)}</b><span>${esc(ptMeta(p)) || '&nbsp;'}</span></span>
      <span class="pt-last">${p.lastVisit ? fmtDate(p.lastVisit) : 'New'}<small>${p.rxCount || 0} Rx</small></span>
    </button>`).join('') || (q ? '' : '<p class="empty">No patients yet.<br>Add your first patient below.</p>');
  $('#btn-add-patient').textContent = q ? `＋ Add “${q}” as new patient` : '＋ Add new patient';
}
$('#home-search').addEventListener('input', debounce(renderHome, 80));
$('#home-results').addEventListener('click', e => { const b = e.target.closest('.pt-item'); if (b) go('/p/' + b.dataset.id); });
$('#btn-add-patient').onclick = () => { const q = $('#home-search').value.trim(); go('/new' + (q ? '?q=' + encodeURIComponent(q) : '')); };

// Patient form (new or edit)
let editingPt = null;
function openPtForm(pt, q) {
  editingPt = pt;
  $('#ptform-title').textContent = pt ? 'Edit patient' : 'New patient';
  $('#pf-save').textContent = pt ? 'Save' : 'Save & start prescription';
  const isNum = q && digits(q).length >= 5 && !/[a-z]/i.test(q);
  $('#pf-name').value = pt?.name || (!isNum ? q || '' : '');
  $('#pf-phone').value = pt?.phone || (isNum ? digits(q) : '');
  $('#pf-age').value = pt?.age || ''; $('#pf-sex').value = pt?.sex || '';
  samePhone();
  setTimeout(() => ($('#pf-name').value ? $('#pf-phone') : $('#pf-name')).focus(), 50);
}
function samePhone() {
  const d = digits($('#pf-phone').value);
  const others = d.length >= 10 ? patients.filter(p => p.id !== editingPt?.id && digits(p.phone).endsWith(d.slice(-10))) : [];
  $('#pf-same-phone').hidden = !others.length;
  $('#pf-same-phone').textContent = others.length ? `Also on this number: ${others.map(p => p.name).join(', ')}` : '';
}
$('#pf-phone').addEventListener('input', samePhone);
$('#pf-save').onclick = async () => {
  const name = $('#pf-name').value.trim();
  if (!name) { toast('Enter patient name'); $('#pf-name').focus(); return; }
  const p = { ...(editingPt || { id: uid(), created: today(), rxCount: 0, lastVisit: '', lastDx: '', sumV: 1 }), name, phone: $('#pf-phone').value.trim(), age: $('#pf-age').value.trim(), sex: $('#pf-sex').value };
  await DB.put('patients', p); await loadPatients();
  if (editingPt) { toast('Saved'); back(); return; }
  // swap the form for the patient page in history (no render), then open a new prescription on top
  history.replaceState({ ...(history.state || {}), d: depth }, '', '#/p/' + p.id);
  route = parse(); curPatient = p;
  await startNewRx(p);
};

// Patient screen
let ptHistory = [];
async function renderPatient(p) {
  $('#pt-avatar').textContent = initials(p.name);
  $('#pt-name').textContent = p.name; $('#pt-meta').textContent = ptMeta(p);
  const list = ptHistory = await rxOf(p.id);
  $('#pt-history').innerHTML = list.length ? list.map(r => {
    const cc = r.cc.map(c => c.t + (c.d ? ` (${c.d})` : '')).join(', ');
    return `<button class="rx-item" type="button" data-id="${r.id}">
      <div class="rx-item-top"><b>${fmtDate(r.patient.date)}</b>${r.status === 'draft' ? '<span class="badge draft">Draft – tap to continue</span>' : `<span class="badge">${esc(r.patient.visit || '')}</span>`}</div>
      ${cc ? `<div class="rx-line"><span>CC</span>${esc(cc)}</div>` : ''}
      ${r.dx.length ? `<div class="rx-line"><span>Dx</span>${esc(r.dx.join('; '))}</div>` : ''}
      ${r.meds.length ? `<div class="rx-line"><span>℞</span><div>${r.meds.map(m => `<div>${esc(m.name)}${m.freq ? ` <b>${esc(m.freq)}</b>` : ''}${m.dur ? ` · ${esc(m.dur)} ${esc(m.unit)}` : ''}</div>`).join('')}</div></div>` : ''}
    </button>`;
  }).join('') : '<p class="empty">No prescriptions yet.</p>';
}
$('#pt-history').addEventListener('click', e => {
  const b = e.target.closest('.rx-item'); if (!b) return;
  const r = ptHistory.find(x => x.id === b.dataset.id); if (!r) return;
  go((isFinal(r) ? '/view/' : '/rx/') + r.id);
});
$('#pt-edit').onclick = () => go(`/p/${curPatient.id}/edit`);
$('#btn-new-rx').onclick = () => startNewRx(curPatient);

/* ================================================================
   PRESCRIPTION EDITOR
   ================================================================ */
const blank = () => ({
  id: null, patientId: null, status: 'draft', created: null, updated: null,
  patient: { name: '', age: '', sex: '', phone: '', date: today(), visit: 'New' },
  cc: [], hopi: '', past: '', family: '', personal: '', prevmeds: '',
  vitals: { bp: '', pulse: '', wt: '', ht: '' }, mse: {}, mseNotes: '',
  dx: [], meds: [], ix: [], adv: [], fu: { date: '', note: '' }, prevOffer: null
});
let S = blank();
let curPatient = null;
const clean = r => { const c = structuredClone(r); c.meds.forEach(m => delete m._learned); return c; };
const persist = debounce(async () => {
  if (!S.id) return;
  S.updated = Date.now();
  await DB.put('rx', clean(S));
  if (route.name === 'rx') $('#top-sub').textContent = (S.status === 'draft' ? 'Draft' : 'Finalised') + ' · saved ✓';
}, 400);
function changed() { if (route.name === 'rx') $('#top-sub').textContent = 'Saving…'; persist(); }
const isEmptyRx = r => !r.cc.length && !r.hopi.trim() && !r.meds.length && !r.dx.length && !r.ix.length && !r.adv.length && !r.past.trim() && !r.family.trim() && !r.personal.trim() && !r.prevmeds.trim() && !Object.keys(r.mse).length && !r.mseNotes.trim() && !r.fu.date && !r.prevOfferTouched;

async function startNewRx(p) {
  const hist = await rxOf(p.id);
  // reuse an untouched draft instead of piling up empty ones
  const emptyDraft = hist.find(r => r.status === 'draft' && isEmptyRx({ ...blank(), ...r }));
  if (emptyDraft) { go('/rx/' + emptyDraft.id); return; }
  const last = hist.find(isFinal);
  const r = blank();
  Object.assign(r, { id: uid(), patientId: p.id, created: Date.now(), updated: Date.now() });
  r.patient = { name: p.name, age: p.age || '', sex: p.sex || '', phone: p.phone || '', date: today(), visit: last ? 'Follow-up' : 'New' };
  if (last && (last.meds.length || last.dx.length)) r.prevOffer = { date: last.patient.date, meds: structuredClone(last.meds), dx: [...last.dx] };
  await DB.put('rx', r);
  go('/rx/' + r.id);
}
async function leaveEditor() {
  if (!S.id) return;
  await persist.flush();
  if (S.status === 'draft' && isEmptyRx(S)) await DB.del('rx', S.id);
  S = blank();
}

/* Patient strip */
const pf = { age: '#p-age', sex: '#p-sex', date: '#p-date' };
for (const [k, s] of Object.entries(pf)) $(s).addEventListener('input', e => { S.patient[k] = e.target.value; changed(); });
$('#p-visit').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; S.patient.visit = b.dataset.v; renderVisit(); changed(); });
function renderVisit() { [...$('#p-visit').children].forEach(b => b.classList.toggle('on', b.dataset.v === S.patient.visit)); }

/* Chief complaints */
function renderCC() {
  const box = $('#cc-list'); box.innerHTML = '';
  S.cc.forEach((c, i) => {
    const row = el('div', { class: 'crow' });
    row.innerHTML = `<div class="cterm">${esc(c.t)}</div><div class="ac"><input placeholder="since…" value="${esc(c.d)}" autocomplete="off" enterkeyhint="done"></div><button class="x" type="button" aria-label="Remove">×</button>`;
    const wrap = el('div'); wrap.appendChild(row);
    const inp = row.querySelector('input');
    inp.addEventListener('input', () => { S.cc[i].d = inp.value; changed(); });
    attachAC(inp, { field: 'dur', mount: wrap, showOnFocus: true, allowAdd: false, keepFocus: false,
      source: async q => q ? search('dur', q, 6) : [...learnedTop('dur', 4), ...P.durations.slice(4, 12).map(t => ({ t, tag: '' }))].slice(0, 8),
      onPick: t => { inp.value = t; S.cc[i].d = t; changed(); } });
    row.querySelector('.x').onclick = () => { S.cc.splice(i, 1); renderCC(); changed(); };
    box.appendChild(wrap);
  });
}
attachAC($('#cc-input'), { field: 'cc', onPick: t => {
  if (!S.cc.some(c => norm(c.t) === norm(t))) S.cc.push({ t, d: '' });
  learn('cc', t); $('#cc-input').value = ''; renderCC(); changed();
} });

/* Phrase textareas */
const phraseAreas = {};
$$('.phrase').forEach(div => {
  const field = div.dataset.field;
  const ta = el('textarea', { rows: div.dataset.rows || 3, placeholder: div.dataset.placeholder || 'Type or tap…', id: 'f-' + field });
  const acWrap = el('div', { class: 'ac' }); acWrap.appendChild(ta);
  const chips = el('div', { class: 'pchips' });
  div.append(acWrap, chips);
  const fragment = () => { const v = ta.value.slice(0, ta.selectionEnd ?? ta.value.length); const m = v.match(/[^.\n;]*$/); return m ? m[0] : ''; };
  attachAC(ta, {
    field, allowAdd: false,
    source: async () => { const f = fragment().trim(); return f.length >= 2 ? search(field, f, 5) : []; },
    onPick: t => {
      const end = ta.selectionEnd ?? ta.value.length, frag = fragment();
      const before = ta.value.slice(0, end - frag.length), after = ta.value.slice(end);
      const lead = before && !/[\s\n]$/.test(before) ? ' ' : '';
      ta.value = before + lead + t + '. ' + after.replace(/^\s*/, '');
      const pos = (before + lead + t + '. ').length; ta.setSelectionRange(pos, pos);
      S[field] = ta.value; changed(); renderPhraseChips(field);
    }
  });
  ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !acWrap.querySelector('.sugg li.active')) e.stopImmediatePropagation(); }, true);
  ta.addEventListener('input', () => { S[field] = ta.value; changed(); });
  chips.addEventListener('pointerdown', e => e.preventDefault());
  chips.addEventListener('click', e => {
    const b = e.target.closest('.pchip'); if (!b) return;
    const v = ta.value.replace(/\s+$/, '');
    ta.value = v + (v && !/[.\n]$/.test(v) ? '. ' : v ? ' ' : '') + b.dataset.t + '. ';
    S[field] = ta.value; changed(); renderPhraseChips(field);
  });
  phraseAreas[field] = { ta, chips, list: div.dataset.list };
});
function renderPhraseChips(field) {
  const { ta, chips, list } = phraseAreas[field];
  const used = norm(ta.value);
  const mine = [...learnedFor(field).values()].sort((a, b) => b.n - a.n).map(r => ({ t: r.t, mine: true }));
  const cur = (list && P[list] || []).map(t => ({ t }));
  const seen = new Set(); const out = [];
  for (const c of [...mine, ...cur]) { const k = norm(c.t); if (seen.has(k) || used.includes(k)) continue; seen.add(k); out.push(c); if (out.length >= 40) break; }
  chips.innerHTML = out.map(c => `<button type="button" class="pchip${c.mine ? ' mine' : ''}" data-t="${esc(c.t)}">${esc(c.t)}</button>`).join('');
  chips.hidden = !out.length;
}
const learnPhrases = (field, text) => String(text || '').split(/[.\n;]+/).map(s => s.trim()).filter(s => s.length >= 3 && s.length <= 120).forEach(s => learn(field, s));

/* Vitals */
const vf = { bp: '#v-bp', pulse: '#v-pulse', wt: '#v-wt', ht: '#v-ht' };
for (const [k, s] of Object.entries(vf)) $(s).addEventListener('input', e => { S.vitals[k] = e.target.value; renderBMI(); changed(); });
const bmiOf = v => { const w = parseFloat(v.wt), h = parseFloat(v.ht) / 100; return w && h ? (w / (h * h)).toFixed(1) : ''; };
function renderBMI() { const b = bmiOf(S.vitals); $('#v-bmi').textContent = b ? `BMI ${b} kg/m²` : ''; }

/* MSE */
const MSE_HINT = { Mood: 'In the patient’s own words, e.g. "feeling low"' };
function renderMSE(focusDom) {
  const box = $('#mse'); box.innerHTML = '';
  for (const [dom, opts] of Object.entries(P.mse)) {
    const sel = S.mse[dom] || [];
    const extra = sel.filter(s => !opts.includes(s));
    const d = el('div', { class: 'mse-dom' });
    d.innerHTML = `<div class="lbl">${esc(dom)}</div><div class="quick">${[...opts, ...extra].map(o => `<button type="button" class="${sel.includes(o) ? 'on' : ''}${opts.includes(o) ? '' : ' own'}" data-o="${esc(o)}">${esc(o)}${opts.includes(o) ? '' : ' <span aria-hidden="true">×</span>'}</button>`).join('')}</div>
      <div class="mse-own"><input autocomplete="off" enterkeyhint="done" placeholder="${esc(MSE_HINT[dom] || 'Write your own…')}" aria-label="${esc(dom)}: write your own"><button type="button" class="btn ghost sm">Add</button></div>`;
    const inp = d.querySelector('.mse-own input');
    const add = () => {
      const v = inp.value.trim(); if (!v) return;
      const cur = S.mse[dom] || (S.mse[dom] = []); if (!cur.includes(v)) cur.push(v);
      changed(); renderMSE(dom);
    };
    d.querySelector('.mse-own button').onclick = add;
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    if (focusDom === dom) setTimeout(() => inp.focus());
    d.querySelector('.quick').onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      const cur = S.mse[dom] || (S.mse[dom] = []); const o = b.dataset.o; const i = cur.indexOf(o);
      i >= 0 ? cur.splice(i, 1) : cur.push(o); if (!cur.length) delete S.mse[dom];
      if (b.classList.contains('own')) b.remove(); else b.classList.toggle('on', i < 0);
      changed();
    };
    box.appendChild(d);
  }
}

/* Chip lists */
function chipList(key, field, inputSel, boxSel) {
  const render = () => {
    $(boxSel).innerHTML = S[key].map((t, i) => `<span class="chip"><span>${esc(t)}</span><button type="button" data-i="${i}" aria-label="Remove">×</button></span>`).join('');
    if (key === 'adv') renderAdvQuick();
    if (key === 'dx') renderPrevOffer();
  };
  $(boxSel).addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; S[key].splice(+b.dataset.i, 1); render(); changed(); });
  attachAC($(inputSel), { field, onPick: t => {
    if (!S[key].some(x => norm(x) === norm(t))) S[key].push(t);
    learn(field, t); $(inputSel).value = ''; render(); changed();
  } });
  return render;
}
const renderDx = chipList('dx', 'dx', '#dx-input', '#dx-chips');
const renderIx = chipList('ix', 'ix', '#ix-input', '#ix-chips');
const renderAdv = chipList('adv', 'adv', '#adv-input', '#adv-chips');
// Grouped tap-to-add advice (therapy, assessment, referral, general). Tap again to remove.
const advOpen = new Set(['Therapy & counselling']);
function renderAdvQuick() {
  const used = new Set(S.adv.map(norm));
  const curated = new Set(P.advice.map(norm));
  const mine = [...learnedFor('adv').values()].filter(r => !curated.has(norm(r.t))).sort((a, b) => b.n - a.n).slice(0, 12).map(r => r.t);
  const groups = [...(mine.length ? [['Yours', mine]] : []), ...Object.entries(P.adviceGroups)];
  $('#adv-quick').innerHTML = groups.map(([g, items]) => {
    const n = items.filter(t => used.has(norm(t))).length;
    return `<details class="adv-group"${advOpen.has(g) ? ' open' : ''} data-g="${esc(g)}">
      <summary>${esc(g)}${n ? ` <span class="adv-n">${n}</span>` : ''}</summary>
      <div class="quick">${items.map(t => `<button type="button" class="${used.has(norm(t)) ? 'on' : ''}" data-t="${esc(t)}">${used.has(norm(t)) ? '✓' : '＋'} ${esc(t)}</button>`).join('')}</div>
    </details>`;
  }).join('');
}
$('#adv-quick').addEventListener('toggle', e => { const d = e.target.closest('details'); if (d) d.open ? advOpen.add(d.dataset.g) : advOpen.delete(d.dataset.g); }, true);
$('#adv-quick').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const t = b.dataset.t, i = S.adv.findIndex(x => norm(x) === norm(t));
  if (i >= 0) S.adv.splice(i, 1); else { S.adv.push(t); learn('adv', t); }
  renderAdv(); changed();
});

/* Medicines */
const UNITS = ['days', 'weeks', 'months'];
function newMed(name, comp) {
  const d = meddef.get(norm(name));
  return { name, comp: comp || d?.comp || composition.get(norm(name)) || '', freq: d?.freq || '', timing: d?.timing || '', dur: d?.dur || '', unit: d?.unit || 'days', instr: d?.instr || '', _learned: !!d };
}
attachAC($('#med-input'), { field: 'med', keepFocus: false, onPick: (t, it) => {
  S.meds.push(newMed(t, it.c)); learn('med', t);
  $('#med-input').value = ''; renderMeds(); changed();
  $$('.med').pop()?.scrollIntoView({ behavior: 'smooth', block: 'center' });
} });
const medSummary = m => [m.freq, m.timing, m.dur && `${m.dur} ${m.unit}`].filter(Boolean).join(' · ');

// "Last prescription had these – add them now?"
function renderPrevOffer() {
  const box = $('#prev-offer'); const o = S.prevOffer;
  const dxLeft = o ? o.dx.filter(d => !S.dx.some(x => norm(x) === norm(d))) : [];
  if (!o || (!o.meds.length && !dxLeft.length)) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="prev-offer">
    <div class="po-head"><div><b>From last prescription</b><span>${fmtDate(o.date)} · continue these?</span></div>
      ${o.meds.length > 1 ? '<button type="button" class="btn sm primary" data-a="all">Add all</button>' : ''}</div>
    ${o.meds.map((m, i) => `<div class="po-row"><div class="po-med"><b>${esc(m.name)}</b><span>${esc(medSummary(m))}</span></div>
      <button type="button" class="po-yes" data-a="yes" data-i="${i}" aria-label="Add">✓ Add</button>
      <button type="button" class="po-no" data-a="no" data-i="${i}" aria-label="Don't add">✕</button></div>`).join('')}
    ${dxLeft.length ? `<div class="po-row"><div class="po-med"><b>Diagnosis</b><span>${esc(dxLeft.join('; '))}</span></div>
      <button type="button" class="po-yes" data-a="dx">✓ Add</button><button type="button" class="po-no" data-a="nodx">✕</button></div>` : ''}
  </div>`;
}
$('#prev-offer').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const o = S.prevOffer; const a = b.dataset.a, i = +b.dataset.i;
  const addMed = m => { if (!S.meds.some(x => norm(x.name) === norm(m.name))) S.meds.push(structuredClone(m)); };
  if (a === 'all') { o.meds.forEach(addMed); o.meds = []; }
  if (a === 'yes') { addMed(o.meds[i]); o.meds.splice(i, 1); }
  if (a === 'no') o.meds.splice(i, 1);
  if (a === 'dx') { o.dx.forEach(d => { if (!S.dx.some(x => norm(x) === norm(d))) S.dx.push(d); }); o.dx = []; renderDx(); }
  if (a === 'nodx') o.dx = [];
  S.prevOfferTouched = true;
  if (!o.meds.length && !o.dx.length) S.prevOffer = null;
  renderPrevOffer(); renderMeds(); changed();
});

function renderMeds() {
  const box = $('#med-list'); box.innerHTML = '';
  S.meds.forEach((m, i) => {
    const c = el('div', { class: 'med' });
    const freqs = [...new Set([...P.frequencies, ...(m.freq && !P.frequencies.includes(m.freq) ? [m.freq] : [])])];
    c.innerHTML = `
      <div class="med-head"><span class="med-num">${i + 1}</span><div class="med-name">${esc(m.name)}${m.comp ? `<small class="comp">${esc(m.comp)}</small>` : ''}</div>
        <div class="med-tools"><button type="button" data-a="up" aria-label="Move up">↑</button><button type="button" data-a="edit" aria-label="Edit name">✎</button><button type="button" data-a="del" aria-label="Remove">×</button></div></div>
      ${m._learned ? '<div class="learned-note">✓ Filled from your last prescription of this</div>' : ''}
      <div class="lbl">Frequency</div>
      <div class="quick q-freq">${freqs.map(f => `<button type="button" class="${m.freq === f ? 'on' : ''}" data-v="${esc(f)}">${esc(f)}</button>`).join('')}<button type="button" data-v="__custom">Other…</button></div>
      <div class="lbl">When</div>
      <div class="quick q-time">${P.timings.map(t => `<button type="button" class="${m.timing === t ? 'on' : ''}" data-v="${esc(t)}">${esc(t)}</button>`).join('')}</div>
      <div class="med-grid">
        <div><div class="lbl">Duration</div><div class="dur"><input class="i-dur" inputmode="numeric" value="${esc(m.dur)}" placeholder="–"><select class="i-unit">${UNITS.map(u => `<option ${m.unit === u ? 'selected' : ''}>${u}</option>`).join('')}</select></div></div>
        <div><div class="lbl">Qty</div><input class="i-qty" readonly tabindex="-1" value="${esc(qty(m))}" placeholder="auto"></div>
      </div>
      <div class="lbl">Instructions</div>
      <div class="ac"><input class="i-instr" value="${esc(m.instr)}" placeholder="e.g. Do not stop suddenly" autocomplete="off" enterkeyhint="done"></div>`;
    const upd = () => { c.querySelector('.i-qty').value = qty(m); changed(); };
    c.querySelector('.med-tools').onclick = e => {
      const a = e.target.closest('button')?.dataset.a; if (!a) return;
      if (a === 'del') { S.meds.splice(i, 1); renderMeds(); changed(); }
      if (a === 'up' && i > 0) { [S.meds[i - 1], S.meds[i]] = [S.meds[i], S.meds[i - 1]]; renderMeds(); changed(); }
      if (a === 'edit') { const n = prompt('Medicine name', m.name); if (n && n.trim()) { m.name = n.trim(); m.comp = composition.get(norm(m.name)) || meddef.get(norm(m.name))?.comp || ''; learn('med', m.name); renderMeds(); changed(); } }
    };
    c.querySelector('.q-freq').onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      let v = b.dataset.v;
      if (v === '__custom') { v = prompt('Frequency (e.g. 1-0-2, alternate days)', m.freq || ''); if (v == null) return; v = v.trim(); }
      m.freq = m.freq === v ? '' : v; renderMeds(); changed();
    };
    c.querySelector('.q-time').onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      m.timing = m.timing === b.dataset.v ? '' : b.dataset.v;
      c.querySelectorAll('.q-time button').forEach(x => x.classList.toggle('on', x.dataset.v === m.timing)); changed();
    };
    c.querySelector('.i-dur').oninput = e => { m.dur = e.target.value.replace(/[^\d]/g, ''); upd(); };
    c.querySelector('.i-unit').onchange = e => { m.unit = e.target.value; upd(); };
    const ii = c.querySelector('.i-instr');
    ii.oninput = () => { m.instr = ii.value; changed(); };
    attachAC(ii, { field: 'instr', keepFocus: false, onPick: t => { ii.value = t; m.instr = t; learn('instr', t); changed(); } });
    box.appendChild(c);
  });
}
function perDay(freq) {
  const f = String(freq || '').replace(/½/g, '.5');
  if (!/^[\d.]+(-[\d.]+){1,3}$/.test(f)) return null;
  return f.split('-').reduce((s, x) => s + (parseFloat(x) || 0), 0);
}
function qty(m) {
  const pd = perDay(m.freq), d = parseInt(m.dur); if (!pd || !d) return '';
  return String(Math.ceil(pd * d * ({ days: 1, weeks: 7, months: 30 }[m.unit] || 1)));
}
function freqWords(f) {
  const n = String(f).split('-'); if (n.length !== 3) return '';
  const lab = ['Morning', 'Afternoon', 'Night'];
  return n.map((x, i) => x !== '0' ? (x === '1' ? lab[i] : `${lab[i]} ${x}`) : null).filter(Boolean).join(' – ');
}

/* Follow-up */
$('#fu-quick').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = new Date(S.patient.date || today()); d.setDate(d.getDate() + +b.dataset.d);
  S.fu.date = d.toISOString().slice(0, 10); $('#fu-date').value = S.fu.date;
  [...$('#fu-quick').children].forEach(x => x.classList.toggle('on', x === b)); changed();
});
$('#fu-date').addEventListener('input', e => { S.fu.date = e.target.value; [...$('#fu-quick').children].forEach(x => x.classList.remove('on')); changed(); });
$('#fu-note').addEventListener('input', e => { S.fu.note = e.target.value; changed(); });

function renderEditor() {
  $('#rx-pt-name').textContent = S.patient.name;
  $('#rx-pt-phone').textContent = S.patient.phone ? fmtPhone(S.patient.phone) : '';
  for (const [k, s] of Object.entries(pf)) $(s).value = S.patient[k] || '';
  renderVisit(); renderCC();
  for (const f of Object.keys(phraseAreas)) { phraseAreas[f].ta.value = S[f] || ''; renderPhraseChips(f); }
  for (const [k, s] of Object.entries(vf)) $(s).value = S.vitals[k] || '';
  renderBMI(); renderMSE(); renderDx(); renderIx(); renderAdv(); renderMeds(); renderPrevOffer();
  $('#fu-date').value = S.fu.date || ''; $('#fu-note').value = S.fu.note || '';
  [...$('#fu-quick').children].forEach(x => x.classList.remove('on'));
  $('#btn-finish').textContent = S.status === 'draft' ? 'Finish & send' : 'Save & send';
}

async function finish() {
  S.status = 'final'; S.finalized = S.finalized || Date.now();
  if (!S.no) { S.no = (await DB.kvGet('rxSeq', 0)) + 1; await DB.kvSet('rxSeq', S.no); }
  // learn everything typed in this prescription
  S.cc.forEach(c => c.d && learn('dur', c.d));
  for (const f of Object.keys(phraseAreas)) learnPhrases(f, S[f]);
  for (const m of S.meds) {
    const d = { k: norm(m.name), comp: m.comp || '', freq: m.freq, timing: m.timing, dur: m.dur, unit: m.unit, instr: m.instr };
    meddef.set(d.k, d); DB.put('meddef', d);
    if (m.instr) learn('instr', m.instr);
  }
  await persist.flush();
  const p = patients.find(x => x.id === S.patientId);
  if (p) { Object.assign(p, { age: S.patient.age || p.age, sex: S.patient.sex || p.sex }); await refreshSummary(p.id); }
}
$('#btn-finish').onclick = async () => {
  if (S.status === 'draft' && isEmptyRx(S)) { toast('Prescription is empty'); return; }
  await finish();
  replace('/view/' + S.id + '?send=1'); // saved first, then offer sending
};
$('#btn-preview').onclick = async () => { await persist.flush(); go('/view/' + S.id + '?preview=1'); };

/* ================================================================
   VIEW / PRINT / SEND
   ================================================================ */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDate = iso => { if (!iso) return ''; const [y, m, d] = iso.split('-'); return `${+d} ${MONTHS[+m - 1]} ${y}`; };
const clock = t => t ? new Date(t).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }).toUpperCase() : '';
const rxNo = R => R.no ? `RX-${String(R.patient.date || '').slice(0, 4)}-${String(R.no).padStart(4, '0')}` : `RX-${String(R.id || '').slice(-6).toUpperCase()}`;
const sec = (title, inner) => inner ? `<section class="ps"><h4>${esc(title)}</h4>${inner}</section>` : '';
const kv = (k, v) => v && String(v).trim() ? `<p class="kv"><b>${esc(k)}:</b> ${esc(String(v).trim())}</p>` : '';
function paperHTML(R) {
  const s = settings, p = R.patient, v = R.vitals;
  const b = bmiOf(v);
  const vit = [v.bp && `BP ${v.bp} mmHg`, v.pulse && `Pulse ${v.pulse}/min`, v.wt && `Wt ${v.wt} kg`, v.ht && `Ht ${v.ht} cm`, b && `BMI ${b}`].filter(Boolean).join(' · ');
  const mse = Object.entries(R.mse).filter(([, a]) => a.length);
  const row = (k, val) => val ? `<dt>${k}</dt><dd>${esc(val)}</dd>` : '';
  const meds = R.meds.map(m => `<tr><td><div class="mn">${esc(m.name)}</div>${m.comp ? `<div class="mc">${esc(m.comp)}</div>` : ''}</td>
    <td class="c-fq"><span class="fq">${esc(m.freq)}</span>${freqWords(m.freq) ? `<div class="mc">${esc(freqWords(m.freq))}</div>` : ''}</td>
    <td class="c-tm">${esc(m.timing)}</td><td class="c-du">${m.dur ? `${esc(m.dur)} ${esc(m.unit)}` : ''}${qty(m) ? `<div class="mc">Qty ${qty(m)}</div>` : ''}</td>
    <td class="c-in">${esc(m.instr)}</td></tr>`).join('');
  const assess = [
    s.printHist ? kv('Past history', R.past) + kv('Family history', R.family) + kv('Personal history', R.personal) : '',
    kv('Past treatment history', R.prevmeds),
    s.printVitals && vit ? kv('Vitals', vit) : '',
    s.printMse && (mse.length || R.mseNotes.trim()) ? `<div class="kv"><b>Mental status examination:</b><ul class="mse-l">${mse.map(([d, a]) => `<li><span>${esc(d)}</span> ${esc(a.join(', '))}</li>`).join('')}${R.mseNotes.trim() ? `<li>${esc(R.mseNotes.trim())}</li>` : ''}</ul></div>` : '',
    R.dx.length ? `<p class="kv dx"><b>Provisional diagnosis:</b> ${esc(R.dx.join('; '))}</p>` : ''
  ].join('');
  return `${letterheadHTML(s)}
    <div class="pbox">
      <div class="pbox-h">Patient &amp; consultation details</div>
      <div class="pbox-g">
        <dl>${row('Patient name', p.name)}${row('Age', p.age && p.age + ' yrs')}${row('Gender', ({ M: 'Male', F: 'Female' })[p.sex] || p.sex)}${row('Mobile', p.phone && fmtPhone(p.phone))}</dl>
        <dl>${row('Prescriber', s.name)}${row('Speciality', s.spec)}${row('Consultation', p.visit && (p.visit === 'New' ? 'New consultation' : 'Follow-up consultation'))}</dl>
        <div class="pbox-id"><b>${esc(rxNo(R))}</b><span>${longDate(p.date)}</span><span>${clock(R.finalized || R.created)}</span></div>
      </div>
    </div>
    ${sec('Chief complaint', R.cc.length ? `<p>${R.cc.map(c => esc(c.t) + (c.d ? ` – ${esc(c.d)}` : '')).join(', ')}</p>` : '')}
    ${s.printHopi && R.hopi.trim() ? sec('History of present illness', `<p>${esc(R.hopi.trim())}</p>`) : ''}
    ${sec('Clinical assessment', assess)}
    ${sec('Medications', R.meds.length ? `<table class="rxt"><thead><tr><th>Medicine</th><th>Dose</th><th>When</th><th>Duration</th><th>Instructions</th></tr></thead><tbody>${meds}</tbody></table>` : '')}
    ${sec('Investigations', R.ix.length ? `<p>${esc(R.ix.join(', '))}</p>` : '')}
    ${sec('Advice', R.adv.length ? `<ol class="adv-l">${R.adv.map(x => `<li>${esc(x)}</li>`).join('')}</ol>` : '')}
    ${sec('Follow-up', R.fu.date || R.fu.note ? `<p>Next follow-up: <b>${R.fu.date ? longDate(R.fu.date) : ''}</b>${R.fu.note ? `${R.fu.date ? ' — ' : ''}${esc(R.fu.note)}` : ''}</p>` : '')}
    ${signatureHTML(s)}
    ${footerHTML(s)}`;
}
let V = null; // prescription being viewed
function renderView() {
  const paper = $('#paper');
  paper.innerHTML = paperHTML(V);
  paper.classList.toggle('compact', innerWidth < 640);
  $('#v-edit').hidden = false;
}
$('#v-edit').onclick = () => { if (history.state?.fromRx === V.id) back(); else go('/rx/' + V.id); };
$('#v-print').onclick = () => {
  const paper = $('#paper'); paper.classList.remove('compact');
  const t = document.title; document.title = pdfName(V).replace(/\.pdf$/, '');
  window.print(); document.title = t;
  paper.classList.toggle('compact', innerWidth < 640);
};
$('#v-send').onclick = () => openSend(V, false);

function shareText(R) {
  const s = settings, p = R.patient;
  const lines = [`*${s.name || 'Prescription'}*${s.qual ? ' – ' + s.qual : ''}`];
  if (s.clinic) lines.push(s.clinic);
  lines.push('', `Patient: ${p.name}${p.age ? ', ' + p.age + 'y' : ''}`, `Date: ${fmtDate(p.date)}`);
  if (R.dx.length) lines.push('', '*Diagnosis:* ' + R.dx.join('; '));
  if (R.meds.length) { lines.push('', '*Medicines:*'); R.meds.forEach((m, i) => lines.push(`${i + 1}. ${m.name}${m.comp ? ` (${m.comp})` : ''} — ${medSummary(m)}${m.instr ? `. ${m.instr}` : ''}`)); }
  if (R.ix.length) lines.push('', '*Tests:* ' + R.ix.join(', '));
  if (R.adv.length) { lines.push('', '*Advice:*'); R.adv.forEach(a => lines.push('• ' + a)); }
  if (R.fu.date || R.fu.note) lines.push('', `*Follow-up:* ${fmtDate(R.fu.date)}${R.fu.note ? ' — ' + R.fu.note : ''}`);
  if (s.phone || s.website) lines.push('', [s.phone, s.website].filter(Boolean).join(' · '));
  return lines.join('\n');
}
function waNumber(n) {
  let d = digits(n); const cc = digits(settings.countryCode) || '91';
  if (d.length === 11 && d[0] === '0') d = d.slice(1);
  if (d.length === 10) d = cc + d;
  return d;
}
function openWhatsApp(num, R) {
  const d = waNumber(num);
  if (d.length < 10) { toast('Enter a valid number'); return; }
  window.open(`https://wa.me/${d}?text=${encodeURIComponent(shareText(R))}`, '_blank');
}
let sendRx = null;
function openSend(R, justSaved) {
  sendRx = R;
  $('#send-title').textContent = justSaved ? 'Prescription saved ✓' : 'Send prescription';
  $('#send-sub').textContent = `${R.patient.name} · ${fmtDate(R.patient.date)}`;
  const ph = R.patient.phone;
  $('#send-pt').hidden = !ph;
  $('#send-pt').innerHTML = ph ? `<span class="wa-ico">💬</span> WhatsApp to patient · ${esc(fmtPhone(ph))}` : '';
  $('#send-num').value = ''; pdfBlob = null; $('#send-pdf').textContent = 'Share as PDF…';
  $('#send').hidden = false;
}
const closeSend = () => { $('#send').hidden = true; };
$('#send-close').onclick = closeSend;
$('#send').addEventListener('click', e => { if (e.target.id === 'send') closeSend(); });
$('#send-pt').onclick = () => openWhatsApp(sendRx.patient.phone, sendRx);
$('#send-other').onclick = () => openWhatsApp($('#send-num').value, sendRx);
$('#send-num').addEventListener('keydown', e => { if (e.key === 'Enter') openWhatsApp($('#send-num').value, sendRx); });

/* PDF (libraries loaded only when first needed) */
const loadScript = src => new Promise((res, rej) => { if ([...document.scripts].some(s => s.src === src)) return res(); const s = el('script', { src }); s.onload = res; s.onerror = () => rej(new Error('Could not load PDF tools – check internet')); document.head.appendChild(s); });
const pdfName = R => `Prescription_${R.patient.name.replace(/[^\w]+/g, '_')}_${R.patient.date}.pdf`;
async function makePdf(R) {
  await Promise.all([
    loadScript('https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js'),
    loadScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js')
  ]);
  const host = el('div', { class: 'pdf-host' });
  const paper = el('article', { class: 'paper' }, paperHTML(R));
  host.appendChild(paper); document.body.appendChild(host);
  try {
    await document.fonts?.ready;
    await Promise.all([...paper.querySelectorAll('img')].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; })));
    const canvas = await window.html2canvas(paper, { scale: 2, backgroundColor: '#ffffff', windowWidth: 794 });
    const pdf = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
    const img = canvas.toDataURL('image/jpeg', 0.92);
    const h = canvas.height * 210 / canvas.width;
    let y = 0;
    while (true) { pdf.addImage(img, 'JPEG', 0, -y, 210, h); y += 297; if (y >= h - 2) break; pdf.addPage(); }
    return pdf.output('blob');
  } finally { host.remove(); }
}
let pdfBlob = null;
$('#send-pdf').onclick = async () => {
  const btn = $('#send-pdf'); const R = sendRx;
  try {
    if (!pdfBlob) { btn.textContent = 'Creating PDF…'; btn.disabled = true; pdfBlob = await makePdf(R); }
    const file = new File([pdfBlob], pdfName(R), { type: 'application/pdf' });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'Prescription' }); }
      catch (e) { if (e.name === 'NotAllowedError') { btn.textContent = 'PDF ready – tap to share'; return; } if (e.name !== 'AbortError') throw e; }
    } else {
      const a = el('a', { href: URL.createObjectURL(pdfBlob), download: file.name }); document.body.appendChild(a); a.click(); a.remove();
      toast('PDF downloaded');
    }
    btn.textContent = 'Share as PDF…';
  } catch (e) { toast(e.message || 'Could not create PDF'); btn.textContent = 'Share as PDF…'; }
  finally { btn.disabled = false; }
};

/* ================================================================
   ROUTER (history-based so the phone's back button works)
   ================================================================ */
let route = { name: 'home' };
let depth = 0;
function parse() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = h.split('?'); const q = new URLSearchParams(qs || '');
  const seg = path.split('/').filter(Boolean);
  if (seg[0] === 'p' && seg[2] === 'edit') return { name: 'ptedit', id: seg[1], q };
  if (seg[0] === 'p') return { name: 'patient', id: seg[1], q };
  if (seg[0] === 'rx') return { name: 'rx', id: seg[1], q };
  if (seg[0] === 'view') return { name: 'view', id: seg[1], q };
  if (seg[0] === 'new') return { name: 'new', q };
  if (seg[0] === 'settings') return { name: 'settings', q };
  return { name: 'home', q };
}
function go(path, extra = {}) { depth++; history.pushState({ d: depth, ...extra, fromRx: route.name === 'rx' ? S.id : undefined }, '', '#' + path); render(); }
function replace(path) { history.replaceState({ ...(history.state || {}), d: depth }, '', '#' + path); render(); }
function back() { if (depth > 0) history.back(); else replace(parentOf(route)); }
function parentOf(r) {
  if (r.name === 'rx' || r.name === 'view') { const pid = r.name === 'rx' ? S.patientId : V?.patientId; return pid ? '/p/' + pid : '/'; }
  if (r.name === 'ptedit') return '/p/' + r.id;
  return '/';
}
window.addEventListener('popstate', e => { depth = e.state?.d || 0; render(); });
$('#btn-back').onclick = back;
$('#btn-settings').onclick = () => { if (route.name !== 'settings') go('/settings'); };

function show(id, title, sub = '') {
  $$('.screen').forEach(s => s.classList.toggle('active', s.id === id));
  $('#top-title').textContent = title; $('#top-sub').textContent = sub;
  $('#btn-back').hidden = id === 'scr-home';
  $('#btn-settings').hidden = id === 'scr-settings';
  document.body.dataset.screen = id;
}
let renderSeq = 0;
async function render() {
  const my = ++renderSeq;
  const prev = route; route = parse();
  if (prev.name === 'rx' && !(route.name === 'rx' && route.id === prev.id)) await leaveEditor();
  closeSend();
  window.scrollTo(0, 0);
  if (my !== renderSeq) return; // a newer navigation took over
  switch (route.name) {
    case 'home':
      show('scr-home', '℞ Prescriptions', settings.name); renderHome(); renderBackupNag(); renderInstallBox(); break;
    case 'new':
      show('scr-ptform', 'New patient'); openPtForm(null, route.q.get('q') || ''); break;
    case 'ptedit': {
      const p = patients.find(x => x.id === route.id); if (!p) return replace('/');
      show('scr-ptform', 'Edit patient'); openPtForm(p); break;
    }
    case 'patient': {
      const p = patients.find(x => x.id === route.id); if (!p) return replace('/');
      curPatient = p; show('scr-patient', p.name, ptMeta(p)); renderPatient(p); break;
    }
    case 'rx': {
      const r = await DB.get('rx', route.id); if (my !== renderSeq) return; if (!r) return replace('/');
      if (S.id !== r.id) S = { ...blank(), ...r };
      curPatient = patients.find(x => x.id === S.patientId) || curPatient;
      show('scr-rx', S.patient.name, (S.status === 'draft' ? 'Draft' : 'Finalised') + ' · auto-saved'); renderEditor(); break;
    }
    case 'view': {
      const r = await DB.get('rx', route.id); if (my !== renderSeq) return; if (!r) return replace('/');
      V = { ...blank(), ...r };
      show('scr-view', V.patient.name, fmtDate(V.patient.date) + (V.status === 'draft' ? ' · draft preview' : '')); renderView();
      if (route.q.get('send')) { openSend(V, true); history.replaceState(history.state, '', '#/view/' + V.id); }
      break;
    }
    case 'settings':
      show('scr-settings', 'Settings'); fillSettingsForm(); renderLearned(); renderStats(); break;
  }
}

/* ---------------- Installable app + offline (PWA) ---------------- */
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let installPrompt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; renderInstallBox(); });
window.addEventListener('appinstalled', () => { installPrompt = null; renderInstallBox(); toast('Installed – open it from your home screen'); });
async function renderInstallBox() {
  const box = $('#install-box');
  if (isStandalone() || (!installPrompt && !isIOS()) || await DB.kvGet('installDismissed', false)) { box.hidden = true; return; }
  box.innerHTML = installPrompt
    ? `<span style="flex:1">📲 Install as an app – opens full-screen and works without internet.</span><button class="btn primary sm" type="button" data-a="install">Install</button><button class="x" type="button" data-a="no" aria-label="Dismiss">×</button>`
    : `<span style="flex:1">📲 Install as an app: tap <b>Share</b> <span aria-hidden="true">⎋</span> then <b>Add to Home Screen</b>. It then works offline and your data is kept safe.</span><button class="x" type="button" data-a="no" aria-label="Dismiss">×</button>`;
  box.hidden = false;
  box.onclick = async e => {
    const a = e.target.closest('button')?.dataset.a; if (!a) return;
    if (a === 'install' && installPrompt) { installPrompt.prompt(); const r = await installPrompt.userChoice; installPrompt = null; if (r.outcome !== 'accepted') return renderInstallBox(); }
    if (a === 'no') await DB.kvSet('installDismissed', true);
    renderInstallBox();
  };
}
// APP_V comes from index.html (rx.js?v=N) – bump it there on every release.
// DATA_V only changes when files in data/ are regenerated.
const DATA_V = 'd1';
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', e => { if (e.data === 'meds-warm-done') DB.kvSet('medsOffline', DATA_V); });
  window.addEventListener('load', async () => {
    try {
      await navigator.serviceWorker.register(`sw.js?v=${APP_V}&d=${DATA_V}`);
      const reg = await navigator.serviceWorker.ready;
      // store every medicine file once so search works offline (skip on data-saver)
      if (!navigator.connection?.saveData && (await DB.kvGet('medsOffline', '')) !== DATA_V) reg.active?.postMessage('warm-meds');
    } catch {}
  });
}
window.addEventListener('offline', () => toast('Offline – everything still works; WhatsApp sends when you are back online'));
window.addEventListener('online', () => toast('Back online'));

/* ---------------- Boot ---------------- */
async function loadAll() {
  learned.clear();
  for (const r of await DB.all('terms')) learnedFor(r.f).set(norm(r.t), r);
  meddef = new Map((await DB.all('meddef')).map(d => [d.k, d]));
  settings = { ...SETTINGS_DEFAULT, ...(await DB.kvGet('settings', {})) };
  await applyDefaultSignature();
  await loadPatients();
}
(async () => {
  try {
    await DB.open(); await loadAll();
    if (patients.some(p => p.sumV !== 1)) await rebuildSummaries(); // one-time upgrade of existing data
  }
  catch { toast('Storage unavailable – data will not be saved'); }
  try { navigator.storage?.persist?.(); } catch {}
  history.replaceState({ d: 0 }, '', location.pathname + (location.hash || '#/')); // also drops ?repair=…
  await render();
  window.__rxStarted = true; // tells the start-up safety net in index.html that all is well
  const bf = document.getElementById('boot-fail'); if (bf) bf.style.display = 'none';
  // First start with FHIR (or mapping changed): build the FHIR copy in the background, after the
  // app is already on screen. Saves made meanwhile are mirrored anyway; failures are retried next start.
  try { if (FM && (await DB.kvGet('fhirV', '')) !== FHIR_V) await DB.rebuildFhir(); } catch (e) { console.error('FHIR rebuild failed', e); }
})();
window.addEventListener('pagehide', () => { persist.flush(); saveSettings.flush(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { persist.flush(); saveSettings.flush(); } });
window.addEventListener('resize', debounce(() => { if (route.name === 'view') $('#paper').classList.toggle('compact', innerWidth < 640); }, 150));
})();
