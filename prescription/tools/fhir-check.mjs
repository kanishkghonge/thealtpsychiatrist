// Checks that what the prescription pad stores is valid FHIR R4, against a real HAPI FHIR server.
// It uses only made-up sample records (never real patient data).
//
//   node prescription/tools/fhir-check.mjs [server] [bundle.json]
//
// server  default https://hapi.fhir.org/baseR4 (public HAPI test server; only $validate is called,
//         nothing is stored there). Use your own HAPI, e.g. http://localhost:8080/fhir, with --post
//         to also send the transaction and read it back.
// bundle  optional: a bundle exported from the app (Settings → Export FHIR bundle) instead of samples.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const F = require('../fhir.js');

const args = process.argv.slice(2);
const post = args.includes('--post');
const [server = 'https://hapi.fhir.org/baseR4', file] = args.filter(a => !a.startsWith('--'));

function samples() {
  const settings = { name: 'Dr. Test Doctor', qual: 'MBBS, MD (Psychiatry)', spec: 'Psychiatrist', reg: 'TEST-123', clinic: 'Test Clinic', address: '1 Test Road\nTest City', phone: '0000000000', email: 'test@example.com', website: 'example.com' };
  const pts = [
    { id: 'mk1abc01', name: 'Test Patient One', phone: '9000000001', age: '29', sex: 'F', created: '2026-10-01', mock: true },
    { id: 'mk1abc02', name: 'Test Patient Two', phone: '9000000002', age: '41', sex: 'M', created: '2026-09-01' },
    { id: 'mk1abc03', name: 'Test Patient Three', phone: '', age: '', sex: 'Other', created: '2026-11-01' }
  ];
  const med = (name, freq, timing, dur, unit = 'days', instr = '', comp = '') => ({ name, comp, freq, timing, dur: String(dur), unit, instr });
  const rx = [
    { id: 'mkrx0001', patientId: 'mk1abc01', status: 'final', created: Date.parse('2026-10-01T10:00:00Z'), finalized: Date.parse('2026-10-01T10:20:00Z'), mock: true,
      patient: { name: 'Test Patient One', age: '29', sex: 'F', phone: '9000000001', date: '2026-10-01', visit: 'New' },
      cc: [{ t: 'Low mood', d: '3 months' }, { t: 'Decreased sleep', d: '' }],
      hopi: 'Insidious onset. Gradually worsening.\nSleep disturbed & appetite < usual.', past: 'Nil significant.', family: 'Mother – depression.', personal: 'Non-smoker.', prevmeds: 'None',
      vitals: { bp: '120/80', pulse: '78', wt: '60', ht: '160' },
      mse: { Mood: ['Sad', 'Anxious'], Risk: ['No risk to self'] }, mseNotes: 'Cooperative, good rapport.',
      dx: ['F32.1 Moderate depressive episode', 'Insomnia'],
      meds: [med('Tab. Escitalopram 10 mg', '1-0-0', 'After food', 30, 'days', '', 'Escitalopram (10mg)'), med('Tab. Clonazepam 0.25 mg', '0-0-½', 'At bedtime', 2, 'weeks', 'Only if unable to sleep'),
        med('Tab. Propranolol 10 mg', 'SOS', '', 14), med('Inj. Example', 'Weekly', '', 1, 'months'), med('Tab. Thiamine 100 mg', '1-1-1-1', 'After food', 1, 'months')],
      ix: ['Thyroid profile (T3, T4, TSH)', 'CBC'], adv: ['Maintain regular sleep schedule'], fu: { date: '2026-10-15', note: 'Review with sleep diary' } },
    { id: 'mkrx0002', patientId: 'mk1abc02', status: 'draft', created: Date.parse('2026-11-20T09:00:00Z'),
      patient: { name: 'Test Patient Two', age: '41', sex: 'M', phone: '9000000002', date: '2026-11-20', visit: 'Follow-up' },
      cc: [{ t: 'Follow-up review', d: '' }], hopi: '', past: '', family: '', personal: '', prevmeds: '',
      vitals: { bp: 'high', pulse: '', wt: 'seventy', ht: '' }, mse: {}, mseNotes: 'Calm',
      dx: ['F20.0 Paranoid schizophrenia'], meds: [med('Tab. Olanzapine 15 mg', '0-0-1', 'At bedtime', '', 'months')], ix: [], adv: [], fu: { date: '', note: '' } }
  ];
  return [...F.settingsResources(settings), ...pts.flatMap(F.patientResources), ...rx.flatMap(F.rxResources)];
}

const bundle = file ? JSON.parse(readFileSync(file, 'utf8')) : F.transactionBundle(samples());
const resources = bundle.entry.map(e => e.resource);
console.log(`Server: ${server}\nBundle: ${bundle.entry.length} entries (${Object.entries(resources.reduce((a, r) => (a[r.resourceType] = (a[r.resourceType] || 0) + 1, a), {})).map(([k, v]) => `${v} ${k}`).join(', ')})\n`);

const H = { 'Content-Type': 'application/fhir+json', Accept: 'application/fhir+json' };
const issuesOf = oo => (oo.issue || []).filter(i => i.severity !== 'information');
let errors = 0, warnings = 0;
const report = (label, oo) => {
  // Alone, a resource cannot resolve references to others in the bundle; step 2 checks those.
  const iss = issuesOf(oo).filter(i => !(alone && /Unable to resolve resource with reference/.test(i.diagnostics)));
  const e = iss.filter(i => i.severity === 'error' || i.severity === 'fatal'), w = iss.filter(i => i.severity === 'warning');
  errors += e.length; warnings += w.length;
  if (e.length) console.log(`✗ ${label}: ${e.length} errors`);
  for (const i of e) console.log(`    [${i.severity}] ${(i.expression || i.location || []).join(', ')} – ${i.diagnostics}`);
  w.forEach(i => { const k = i.diagnostics.replace(/'[^']*'/g, '…').replace(/#[\w.-]+/g, '#…').replace(/\(codes = [^)]*\)/, ''); warnKinds.set(k, (warnKinds.get(k) || 0) + 1); });
};
const warnKinds = new Map();
let alone = true;

// 1. every resource on its own
for (const r of resources) {
  const res = await fetch(`${server}/${r.resourceType}/$validate`, { method: 'POST', headers: H, body: JSON.stringify(r) });
  report(`${r.resourceType}/${r.id}`, await res.json());
}
// 2. the whole transaction bundle (checks bundle rules and references between entries)
{
  alone = false;
  const res = await fetch(`${server}/Bundle/$validate`, { method: 'POST', headers: H, body: JSON.stringify(bundle) });
  report('Bundle (transaction)', await res.json());
}
console.log(`\n$validate: ${errors} errors, ${warnings} warnings across ${resources.length + 1} checks`);
if (warnKinds.size) { console.log('Warnings by kind:'); [...warnKinds].sort((a, b) => b[1] - a[1]).forEach(([k, n]) => console.log(`  ${String(n).padStart(4)} × ${k}`)); }

// 3. optional: really send it (only to your own server) and read one record back
if (post) {
  const res = await fetch(server, { method: 'POST', headers: H, body: JSON.stringify(bundle) });
  const body = await res.json();
  console.log(`\nTransaction: HTTP ${res.status}`);
  if (body.resourceType === 'Bundle') {
    const bad = body.entry.filter(e => !/^20[01]/.test(e.response?.status || ''));
    console.log(`${body.entry.length - bad.length}/${body.entry.length} entries stored`); bad.forEach(e => console.log('   ', e.response));
    const pt = resources.find(r => r.resourceType === 'Patient');
    const back = await (await fetch(`${server}/Patient/${pt.id}/$everything`, { headers: H })).json();
    console.log(`Read back Patient/${pt.id}/$everything: ${back.total ?? back.entry?.length} resources`);
  } else { console.log(JSON.stringify(body, null, 1).slice(0, 2000)); errors++; }
}
process.exit(errors ? 1 : 0);
