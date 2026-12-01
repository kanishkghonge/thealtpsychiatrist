// Regenerates prescription/data/* from a local clone of MedCortico-pvt-ltd/MC-database.
// Usage: node prescription/tools/build-data.mjs <path-to-MC-database>
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { readdirSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { readSheet } from './xlsx.mjs';
import { fileURLToPath } from 'node:url';

const src = process.argv[2];
if (!src) { console.error('usage: node build-data.mjs <MC-database dir>'); process.exit(1); }
const dbDir = join(src, 'EMR SQLite files');
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
mkdirSync(out, { recursive: true });

const clean = s => String(s ?? '').replace(/\uFFFD/g, "'").replace(/\s+/g, ' ').trim();
function terms(file, sql) {
  const db = new DatabaseSync(join(dbDir, file), { readOnly: true });
  const rows = db.prepare(sql).all().map(r => clean(Object.values(r)[0])).filter(Boolean);
  db.close();
  const seen = new Set(), res = [];
  for (const t of rows) { const k = t.toLowerCase(); if (!seen.has(k)) { seen.add(k); res.push(t); } }
  return res.sort((a, b) => a.localeCompare(b));
}
const write = (name, data) => {
  const s = JSON.stringify(data);
  writeFileSync(join(out, name), s);
  console.log(name, data.length ?? Object.keys(data).length, (s.length / 1024).toFixed(0) + 'KB');
};

// Chief complaints: cc (MC terms) + cc2 (ICD-phrased)
write('complaints.json', [...new Set([...terms('cc.db', 'select terms from data'), ...terms('cc2.db', 'select Terms from cc2')])]);
write('advice.json', terms('advice.db', 'select term from advice'));
write('investigations.json', terms('Ix-lp.db', 'select Terms from Sheet1'));

// Medications.
// 1) Indian brands with composition from predata/Rx/*.xlsx  2) rx.db terms (SNOMED + more brands).
const rxDir = join(src, 'EMR Excel files', 'predata', 'Rx');
const brands = new Map(); // lower name -> [name, composition]
for (const f of readdirSync(rxDir).filter(f => f.endsWith('.xlsx'))) {
  for (const [name, , , , gen] of readSheet(join(rxDir, f)).slice(1)) {
    const n = clean(name), g = clean(gen);
    if (n && !brands.has(n.toLowerCase())) brands.set(n.toLowerCase(), [n, g]);
  }
}
const junk = /(containing product|only product|\bproduct in\b|measurement|poisoning|allergy|adverse reaction)/i;
const all = new Map(brands);
for (const t of terms('rx.db', 'select term from data')) {
  if (junk.test(t) || t.length > 120) continue;
  const k = t.toLowerCase(); if (!all.has(k)) all.set(k, [t, '']);
}
const entries = [...all.values()].sort((a, b) => a[0].localeCompare(b[0]));

// Brands whose composition contains a psychiatric molecule from psych-data.js (always loaded, searchable by generic).
const ctx = { window: {} }; vm.runInNewContext(readFileSync(join(out, '..', 'psych-data.js'), 'utf8'), ctx);
const skip = /^(thiamine|vitamin|methylcobalamin|omega|pantoprazole)/i;
const generic = w => !/^(sodium|carbonate|decanoate|palmitate|acids?|fatty|gum|naloxone)$/i.test(w);
const stems = new Set(['valpro']);
for (const [g] of ctx.window.PSYCH.meds) if (!skip.test(g)) g.toLowerCase().split(/[^a-z]+/).filter(w => w.length >= 5 && generic(w)).forEach(w => stems.add(w));
const stemRe = new RegExp('\\b(' + [...stems].join('|') + ')', 'i');
const psychBrands = entries.filter(([, g]) => g && stemRe.test(g));
write('psych-brands.json', psychBrands);
// Shard everything by first character; compositions de-duplicated per shard: {g:[compositions], m:[[name, gIndex|-1]]}
const shards = {};
for (const e of entries) {
  const c = e[0][0].toLowerCase(); const k = /[a-z]/.test(c) ? c : '0';
  (shards[k] ||= []).push(e);
}
rmSync(join(out, 'meds'), { recursive: true, force: true });
mkdirSync(join(out, 'meds'));
let total = 0;
for (const [k, list] of Object.entries(shards)) {
  const g = [], gi = new Map();
  const m = list.map(([n, c]) => { if (!c) return [n]; if (!gi.has(c)) { gi.set(c, g.length); g.push(c); } return [n, gi.get(c)]; });
  const s = JSON.stringify({ g, m }); total += s.length;
  writeFileSync(join(out, 'meds', k + '.json'), s);
}
console.log('meds', entries.length, 'terms (' + brands.size + ' brands w/ composition) in', Object.keys(shards).length, 'shards,', (total / 1024 / 1024).toFixed(1) + 'MB total; psych stems:', stems.size);
