/* FHIR R4 mapping for the prescription pad.

   Every time the app saves a patient, a prescription or the settings, rx.js turns the record into
   FHIR R4 resources with these functions. It stores them in the same IndexedDB transaction, in
   the "fhir" store (key "ResourceType/id"). The app's own records stay the working copy for the UI.
   The FHIR copy is always complete and up to date, and it is made only from these pure functions,
   so any mapping change can rebuild it from the app records (bump MAP_V).

   Settings → "Export FHIR bundle" writes every stored resource as one R4 *transaction* Bundle of
   PUTs with fixed ids. A HAPI FHIR server (or any R4 server) accepts it as is:
       POST <server>/fhir   (Content-Type: application/fhir+json)
   Sending it twice is safe: PUT with the same id updates the resource, it does not duplicate it.

   Works in the browser (window.FHIRMAP) and in Node (module.exports) for tests. */
(function (root) {
'use strict';
const MAP_V = 2;
const BASE = 'https://thealtpsychiatrist.medcortico.com/fhir';
const SYS = {
  ptId: BASE + '/patient-id', rxId: BASE + '/prescription-id', reg: BASE + '/medical-registration',
  tag: BASE + '/tags', loinc: 'http://loinc.org', icd10: 'http://hl7.org/fhir/sid/icd-10', ucum: 'http://unitsofmeasure.org',
  obsCat: 'http://terminology.hl7.org/CodeSystem/observation-category',
  condCat: 'http://terminology.hl7.org/CodeSystem/condition-category',
  condClin: 'http://terminology.hl7.org/CodeSystem/condition-clinical',
  condVer: 'http://terminology.hl7.org/CodeSystem/condition-ver-status',
  actCode: 'http://terminology.hl7.org/CodeSystem/v3-ActCode'
};
const PRACTITIONER = 'Practitioner/doctor', ORG = 'Organization/clinic';

/* ---------- helpers ---------- */
const str = v => String(v ?? '').trim();
const fid = s => str(s).replace(/[^A-Za-z0-9\-.]/g, '-').slice(0, 64);           // valid FHIR id
const isNum = v => /^\d+(\.\d+)?$/.test(str(v));
const num = v => { const s = str(v).replace(/½/g, '.5').replace(/^\./, '0.'); return /^\d*\.?\d+$/.test(s) ? parseFloat(s) : null; };
const date = v => /^\d{4}-\d{2}-\d{2}$/.test(str(v)) ? str(v) : undefined;
const dt = ms => (typeof ms === 'number' && ms > 0) ? new Date(ms).toISOString() : undefined;
const xesc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xhtml = inner => `<div xmlns="http://www.w3.org/1999/xhtml">${inner}</div>`;
const narrP = text => xhtml(`<p>${xesc(text).replace(/\r?\n/g, '<br/>')}</p>`);
const narrUl = items => xhtml(`<ul>${items.map(i => `<li>${xesc(i)}</li>`).join('')}</ul>`);
const loinc = (code, display) => ({ coding: [{ system: SYS.loinc, code, display }], text: display });
const ref = (type, id) => ({ reference: `${type}/${id}` });
const prune = o => { // drop empty strings / arrays / objects so the validator never sees "" values
  if (Array.isArray(o)) { const a = o.map(prune).filter(v => v !== undefined); return a.length ? a : undefined; }
  if (o && typeof o === 'object') {
    const r = {}; for (const [k, v] of Object.entries(o)) { const p = prune(v); if (p !== undefined) r[k] = p; }
    return Object.keys(r).length ? r : undefined;
  }
  return o === '' || o === null || o === undefined ? undefined : o;
};
const meta = rec => rec && rec.mock ? { tag: [{ system: SYS.tag, code: 'mock', display: 'Sample data' }] } : undefined;
const GENDER = { m: 'male', male: 'male', f: 'female', female: 'female', other: 'other', o: 'other' };
const ICD = /^([A-Z]\d{2}(?:\.\d{1,3})?)\s+(.+)$/; // "F32.1 Moderate depressive episode"
function dxConcept(text) {
  const m = str(text).match(ICD);
  return m ? { coding: [{ system: SYS.icd10, code: m[1], display: m[2] }], text: str(text) } : { text: str(text) };
}
const UCUM_T = { days: ['d', 'days'], weeks: ['wk', 'weeks'], months: ['mo', 'months'] };
const duration = (n, unit) => { const v = num(n), u = UCUM_T[unit] || UCUM_T.days; return v ? { value: v, unit: u[1], system: SYS.ucum, code: u[0] } : undefined; };
const SLOTS = { 2: ['MORN', 'NIGHT'], 3: ['MORN', 'AFT', 'NIGHT'], 4: ['MORN', 'AFT', 'EVE', 'NIGHT'] };

/* Short human-readable summary (Resource.text) on every resource, as FHIR recommends (dom-6). */
const qtyText = q => q ? `${q.value}${q.unit ? ' ' + q.unit : ''}` : '';
function summary(r) {
  switch (r.resourceType) {
    case 'Patient': return [r.name?.[0]?.text, r.gender, r.telecom?.[0]?.value].filter(Boolean).join(', ');
    case 'Practitioner': return [r.name?.[0]?.text, ...(r.qualification || []).map(q => q.code.text)].filter(Boolean).join(', ');
    case 'Organization': return r.name;
    case 'Encounter': return [r.type?.[0]?.text || 'Visit', r.period?.start, r.status].filter(Boolean).join(', ');
    case 'Observation': return `${r.code.text}: ${qtyText(r.valueQuantity) || r.valueString || (r.component || []).map(c => `${c.code.text} ${qtyText(c.valueQuantity) || c.valueString}`).join('; ')}`;
    case 'Condition': return `${r.category?.[0]?.text || r.category?.[0]?.coding?.[0]?.display || 'Condition'}: ${r.code.text}${r.onsetString ? ' — ' + r.onsetString : ''}`;
    case 'MedicationRequest': return `${r.medicationReference.display}${r.dosageInstruction?.[0]?.text ? ' — ' + r.dosageInstruction[0].text : ''}${r.dosageInstruction?.[0]?.patientInstruction ? '. ' + r.dosageInstruction[0].patientInstruction : ''}`;
    case 'ServiceRequest': return 'Investigation: ' + r.code.text;
    case 'CarePlan': return (r.activity || []).map(a => a.detail.description).join('; ');
    case 'Composition': return `${r.title}, ${r.date}`;
    default: return r.resourceType;
  }
}
const withText = r => { r.text = { status: 'generated', div: narrP(summary(r) || r.resourceType) }; return r; };

/* ---------- settings → Practitioner + Organization ---------- */
function settingsResources(s) {
  s = s || {};
  const telecom = [s.phone && { system: 'phone', value: str(s.phone), use: 'work' }, s.email && { system: 'email', value: str(s.email), use: 'work' }, s.website && { system: 'url', value: str(s.website) }].filter(Boolean);
  const practitioner = prune({
    resourceType: 'Practitioner', id: 'doctor', active: true,
    identifier: s.reg ? [{ system: SYS.reg, value: str(s.reg) }] : undefined,
    name: [{ text: str(s.name) || 'Doctor' }],
    telecom,
    qualification: [s.qual && { code: { text: str(s.qual) } }, s.spec && { code: { text: str(s.spec) } }].filter(Boolean)
  });
  const organization = prune({
    resourceType: 'Organization', id: 'clinic', active: true,
    name: str(s.clinic) || str(s.name) || 'Clinic',
    telecom,
    address: s.address ? [{ text: str(s.address) }] : undefined
  });
  return [practitioner, organization].map(withText);
}

/* ---------- patient → Patient (+ age Observation) ---------- */
const patientId = id => 'pt-' + fid(id);
function patientResources(p) {
  const id = patientId(p.id);
  const out = [prune({
    resourceType: 'Patient', id, meta: meta(p),
    identifier: [{ system: SYS.ptId, value: str(p.id) }],
    active: true,
    name: [{ text: str(p.name) }],
    telecom: p.phone ? [{ system: 'phone', value: str(p.phone), use: 'mobile' }] : undefined,
    address: p.city ? [{ city: str(p.city) }] : undefined,
    gender: GENDER[str(p.sex).toLowerCase()] || (p.sex ? 'unknown' : undefined)
  })];
  // Age is recorded, not date of birth: kept as an observation (LOINC 30525-0) instead of a made-up birthDate.
  if (isNum(p.age)) out.push(ageObs(id + '-age', id, p.age, date(p.created), undefined, p));
  return out.map(withText);
}
function ageObs(id, pid, age, when, encId, rec) {
  return prune({
    resourceType: 'Observation', id, meta: meta(rec), status: 'final',
    code: loinc('30525-0', 'Age'), subject: ref('Patient', pid), performer: [{ reference: PRACTITIONER }], encounter: encId ? ref('Encounter', encId) : undefined,
    effectiveDateTime: when, valueQuantity: { value: num(age), unit: 'years', system: SYS.ucum, code: 'a' }
  });
}

/* ---------- prescription → Encounter, Conditions, Observations, MedicationRequests, ServiceRequests, CarePlan, Composition ---------- */
function rxResources(r) {
  const final = r.status !== 'draft';
  const pid = patientId(r.patientId), rid = fid(r.id), enc = 'enc-' + rid;
  const P = r.patient || {}, V = r.vitals || {}, when = date(P.date) || (dt(r.created) || '').slice(0, 10) || undefined;
  const authored = dt(r.finalized) || dt(r.created);
  const subject = ref('Patient', pid), encounter = ref('Encounter', enc), m = meta(r);
  const out = [], sections = [];
  const add = res => { const p = withText(prune(res)); out.push(p); return { reference: `${p.resourceType}/${p.id}` }; };
  const section = (title, code, text, entry) => { if (text || (entry && entry.length)) sections.push({ title, code, text: text ? { status: 'additional', div: text } : undefined, entry }); };

  add({
    resourceType: 'Encounter', id: enc, meta: m,
    identifier: [{ system: SYS.rxId, value: str(r.id) }],
    status: final ? 'finished' : 'in-progress',
    class: P.mode === 'Teleconsult' ? { system: SYS.actCode, code: 'VR', display: 'virtual' } : { system: SYS.actCode, code: 'AMB', display: 'ambulatory' },
    type: P.visit ? [{ text: str(P.visit) + ' visit' + (P.mode ? ` (${str(P.mode)})` : '') }] : undefined,
    subject, participant: [{ individual: { reference: PRACTITIONER } }],
    period: { start: when }, serviceProvider: { reference: ORG }
  });

  // Age at this visit
  if (isNum(P.age)) add(ageObs(enc + '-age', pid, P.age, when, enc, r));

  // Chief complaints, each with its duration
  const cc = (r.cc || []).filter(c => str(c.t));
  const ccRefs = cc.map((c, i) => add({
    resourceType: 'Condition', id: `${enc}-cc${i}`, meta: m,
    clinicalStatus: { coding: [{ system: SYS.condClin, code: 'active' }] },
    category: [loinc('10154-3', 'Chief complaint')],
    code: { text: str(c.t) }, subject, encounter,
    onsetString: str(c.d) || undefined, recordedDate: when
  }));
  section('Chief complaints', loinc('10154-3', 'Chief complaint'), cc.length ? narrUl(cc.map(c => c.t + (str(c.d) ? ' — ' + str(c.d) : ''))) : '', ccRefs);

  // Free-text history sections (kept word for word as narrative)
  section('History of present illness', loinc('10164-2', 'History of Present illness'), str(r.hopi) && narrP(r.hopi));
  section('Past history', loinc('11348-0', 'History of Past illness'), str(r.past) && narrP(r.past));
  section('Family history', loinc('10157-6', 'History of family member diseases'), str(r.family) && narrP(r.family));
  section('Personal history', loinc('29762-2', 'Social history'), str(r.personal) && narrP(r.personal));
  section('Current / previous medication', loinc('10160-0', 'History of Medication use'), str(r.prevmeds) && narrP(r.prevmeds));

  // Vitals (numbers become vital-sign observations; anything else is kept as text)
  const vit = [], vitText = [];
  const vs = { category: [{ coding: [{ system: SYS.obsCat, code: 'vital-signs', display: 'Vital Signs' }] }], subject, encounter, effectiveDateTime: when, performer: [{ reference: PRACTITIONER }], status: final ? 'final' : 'preliminary', meta: m };
  const qty = (v, unit, code) => ({ value: num(v), unit, system: SYS.ucum, code });
  const bp = str(V.bp).match(/^(\d{2,3})\s*\/\s*(\d{2,3})$/);
  if (bp) vit.push(add({ resourceType: 'Observation', id: enc + '-bp', ...vs, meta: { ...(m || {}), profile: ['http://hl7.org/fhir/StructureDefinition/bp'] }, code: loinc('85354-9', 'Blood pressure panel with all children optional'),
    component: [{ code: loinc('8480-6', 'Systolic blood pressure'), valueQuantity: qty(bp[1], 'mmHg', 'mm[Hg]') }, { code: loinc('8462-4', 'Diastolic blood pressure'), valueQuantity: qty(bp[2], 'mmHg', 'mm[Hg]') }] }));
  else if (str(V.bp)) vit.push(add({ resourceType: 'Observation', id: enc + '-bp', ...vs, code: loinc('85354-9', 'Blood pressure panel with all children optional'), valueString: str(V.bp) }));
  const one = (k, code, display, unit, ucum, profile) => {
    const v = str(V[k]); if (!v) return;
    const ok = num(v) != null;
    vit.push(add({ resourceType: 'Observation', id: `${enc}-${k}`, ...vs, meta: ok ? { ...(m || {}), profile: ['http://hl7.org/fhir/StructureDefinition/' + profile] } : m, code: loinc(code, display),
      valueQuantity: ok ? qty(v, unit, ucum) : undefined, valueString: ok ? undefined : v }));
  };
  one('pulse', '8867-4', 'Heart rate', '/min', '/min', 'heartrate');
  one('wt', '29463-7', 'Body weight', 'kg', 'kg', 'bodyweight');
  one('ht', '8302-2', 'Body height', 'cm', 'cm', 'bodyheight');
  const w = num(V.wt), h = num(V.ht) / 100;
  if (w && h) vit.push(add({ resourceType: 'Observation', id: enc + '-bmi', ...vs, meta: { ...(m || {}), profile: ['http://hl7.org/fhir/StructureDefinition/bmi'] }, code: loinc('39156-5', 'Body mass index (BMI) [Ratio]'),
    valueQuantity: { value: Math.round(w / (h * h) * 10) / 10, unit: 'kg/m2', system: SYS.ucum, code: 'kg/m2' } }));
  if (str(V.bp)) vitText.push('BP ' + str(V.bp) + ' mmHg');
  if (str(V.pulse)) vitText.push('Pulse ' + str(V.pulse) + '/min');
  if (str(V.wt)) vitText.push('Weight ' + str(V.wt) + ' kg');
  if (str(V.ht)) vitText.push('Height ' + str(V.ht) + ' cm');
  section('Vitals', loinc('8716-3', 'Vital signs'), vitText.length ? narrUl(vitText) : '', vit);

  // Mental status examination: one observation, one component per domain, free notes in note
  const mse = Object.entries(r.mse || {}).filter(([, a]) => Array.isArray(a) && a.length);
  if (mse.length || str(r.mseNotes)) {
    const mref = add({
      resourceType: 'Observation', id: enc + '-mse', meta: m, status: final ? 'final' : 'preliminary',
      category: [{ coding: [{ system: SYS.obsCat, code: 'exam', display: 'Exam' }] }],
      code: loinc('10190-7', 'Mental status Narrative'), subject, encounter, effectiveDateTime: when, performer: [{ reference: PRACTITIONER }],
      valueString: mse.length ? undefined : str(r.mseNotes),
      component: mse.map(([d, a]) => ({ code: { text: d }, valueString: a.join(', ') })),
      note: mse.length && str(r.mseNotes) ? [{ text: str(r.mseNotes) }] : undefined
    });
    section('Mental status examination', loinc('10190-7', 'Mental status Narrative'),
      narrUl([...mse.map(([d, a]) => `${d}: ${a.join(', ')}`), ...(str(r.mseNotes) ? [str(r.mseNotes)] : [])]), [mref]);
  }

  // Diagnoses (ICD-10 code is picked up when the text starts with one, e.g. "F32.1 …")
  const dx = (r.dx || []).filter(d => str(d));
  const dxRefs = dx.map((d, i) => add({
    resourceType: 'Condition', id: `${enc}-dx${i}`, meta: m,
    clinicalStatus: { coding: [{ system: SYS.condClin, code: 'active' }] },
    verificationStatus: { coding: [{ system: SYS.condVer, code: final ? 'confirmed' : 'provisional' }] },
    category: [{ coding: [{ system: SYS.condCat, code: 'encounter-diagnosis', display: 'Encounter Diagnosis' }] }],
    code: dxConcept(d), subject, encounter, recordedDate: when,
    recorder: { reference: PRACTITIONER }
  }));
  section('Diagnosis', loinc('29548-5', 'Diagnosis Narrative'), dx.length ? narrUl(dx) : '', dxRefs);

  // Medicines
  const meds = (r.meds || []).filter(x => str(x.name));
  const medRefs = meds.map((x, i) => add(medRequest(x, `${enc}-med${i}`, { final, subject, encounter, authored, m })));
  section('Medicines prescribed', loinc('57828-6', 'Prescription list'),
    meds.length ? narrUl(meds.map(x => [x.name, x.comp && `(${x.comp})`, x.freq, x.timing, x.dur && `${x.dur} ${x.unit || 'days'}`, x.instr].filter(Boolean).join(' · '))) : '', medRefs);

  // Investigations
  const ix = (r.ix || []).filter(t => str(t));
  const ixRefs = ix.map((t, i) => add({
    resourceType: 'ServiceRequest', id: `${enc}-ix${i}`, meta: m, status: final ? 'active' : 'draft', intent: 'order',
    category: [{ coding: [{ system: 'http://snomed.info/sct', code: '108252007', display: 'Laboratory procedure' }], text: 'Investigation' }],
    code: { text: str(t) }, subject, encounter, authoredOn: authored, requester: { reference: PRACTITIONER }
  }));
  section('Investigations', undefined, ix.length ? narrUl(ix) : '', ixRefs);

  // Advice + follow-up → one CarePlan
  const adv = (r.adv || []).filter(t => str(t)), fu = r.fu || {};
  const hasFu = date(fu.date) || str(fu.note);
  if (adv.length || hasFu) {
    const cp = add({
      resourceType: 'CarePlan', id: enc + '-plan', meta: m, status: final ? 'active' : 'draft', intent: 'plan',
      title: 'Advice and follow-up', subject, encounter, created: authored, author: { reference: PRACTITIONER },
      activity: [
        ...adv.map(t => ({ detail: { status: 'not-started', description: str(t) } })),
        ...(hasFu ? [{ detail: { kind: 'Appointment', code: { text: 'Follow-up visit' }, status: 'not-started',
          scheduledPeriod: date(fu.date) ? { start: date(fu.date) } : undefined, description: str(fu.note) || 'Follow-up visit' } }] : [])
      ]
    });
    section('Advice and follow-up', loinc('18776-5', 'Plan of care note'),
      narrUl([...adv, ...(hasFu ? [`Follow-up: ${str(fu.date)}${str(fu.note) ? ' — ' + str(fu.note) : ''}`] : [])]), [cp]);
  }

  // The prescription itself, as a clinical document that points at everything above
  add({
    resourceType: 'Composition', id: enc + '-doc', meta: m,
    identifier: { system: SYS.rxId, value: str(r.id) },
    status: final ? 'final' : 'preliminary',
    type: loinc('11488-4', 'Consult note'),
    subject, encounter, date: authored || when, author: [{ reference: PRACTITIONER }],
    title: 'Prescription' + (P.visit ? ` (${str(P.visit)} visit)` : ''),
    custodian: { reference: ORG },
    section: sections
  });
  return out;
}

function medRequest(x, id, { final, subject, encounter, authored, m }) {
  const freq = str(x.freq), bounds = duration(x.dur, x.unit);
  const parts = freq.split('-');
  const slots = SLOTS[parts.length];
  const base = {
    text: [freq, x.timing, x.dur && `${x.dur} ${x.unit || 'days'}`].filter(Boolean).join(' · ') || undefined,
    additionalInstruction: str(x.timing) ? [{ text: str(x.timing) }] : undefined,
    patientInstruction: str(x.instr) || undefined
  };
  let dosage;
  if (slots && parts.every(p => num(p) != null)) {
    // "1-0-½" → one dosage line per time of day with its own dose
    dosage = parts.map((p, i) => ({ v: num(p), when: slots[i] })).filter(s => s.v > 0).map(s => ({
      sequence: 1, ...base, timing: { repeat: { boundsDuration: bounds, frequency: 1, period: 1, periodUnit: 'd', when: [s.when] } },
      doseAndRate: [{ doseQuantity: { value: s.v } }]
    }));
  } else {
    const sos = /^sos$|as needed|when required|prn/i.test(freq);
    const weekly = /^weekly$/i.test(freq);
    dosage = [{ sequence: 1, ...base, asNeededBoolean: sos || undefined,
      timing: (bounds || weekly) ? { repeat: { boundsDuration: bounds, ...(weekly ? { frequency: 1, period: 1, periodUnit: 'wk' } : {}) } } : undefined }];
  }
  const q = qtyOf(x);
  return {
    resourceType: 'MedicationRequest', id, meta: m,
    status: final ? 'active' : 'draft', intent: 'order',
    contained: [{ resourceType: 'Medication', id: 'med', code: { text: str(x.name) }, ingredient: str(x.comp) ? [{ itemCodeableConcept: { text: str(x.comp) } }] : undefined }],
    medicationReference: { reference: '#med', display: str(x.name) },
    subject, encounter, authoredOn: authored, requester: { reference: PRACTITIONER },
    dosageInstruction: dosage,
    dispenseRequest: (q || bounds) ? { quantity: q ? { value: q } : undefined, expectedSupplyDuration: bounds } : undefined
  };
}
function qtyOf(x) { // same rule as the printed "Qty"
  const parts = str(x.freq).replace(/½/g, '.5').split('-');
  if (parts.length < 2 || parts.some(p => num(p) == null)) return null;
  const pd = parts.reduce((s, p) => s + num(p), 0), d = parseInt(x.dur, 10);
  return pd && d ? Math.ceil(pd * d * ({ days: 1, weeks: 7, months: 30 }[x.unit] || 1)) : null;
}

/* ---------- export ---------- */
const keyOf = res => `${res.resourceType}/${res.id}`;
function transactionBundle(resources) {
  return {
    resourceType: 'Bundle', type: 'transaction', timestamp: new Date().toISOString(),
    entry: resources.map(res => ({ fullUrl: `${BASE}/${keyOf(res)}`, resource: res, request: { method: 'PUT', url: keyOf(res) } }))
  };
}

const api = { MAP_V, BASE, settingsResources, patientResources, rxResources, transactionBundle, keyOf };
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FHIRMAP = api;
})(typeof self !== 'undefined' ? self : this);
