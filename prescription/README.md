# Prescription pad (`/prescription/`)

Private page for the doctor. It is not linked from the main site, and it is set to `noindex`. `robots.txt` also blocks it. Anyone with the URL can still open it. Patient data never leaves the device it was entered on.

- **Password lock:** the app asks for a password each time it is opened (it stays unlocked until the tab or installed app is closed). Only its SHA-256 hash is in `index.html`; to change the password, replace `HASH` there with the SHA-256 of the new one. This is a screen lock only: data on the device is not encrypted.
- **Flow:** search by name or mobile, then pick a patient or add a new one (several patients can share one number). The patient page lists past prescriptions; tap one to see the full prescription. **New prescription** offers last visit's medicines and diagnosis to add or skip. Drafts save automatically. **Finish & send** saves the prescription first, then shares it as a PDF through the phone's share sheet (WhatsApp, email or any app). Prescriptions are no longer sent as plain text.
- **Settings:** doctor and clinic details (including medical council reg. no. and council name), timings, website, logo and signature. These save automatically and update every prescription, including old ones when you view them again. On first start each device gets Dr. Kanojia's signature (`signature.svg`, a vector trace of her signature) and reg. no. DMC-18547 as defaults, plus the TheAltPsychiatrist brain logo (`logo.svg`); removing or replacing them sticks.
- **Consultation:** each prescription records New visit / Follow-up and, separately, **Teleconsult** or **In-person (booked)**. The mode prints as "Mode" in the patient box (and maps to a FHIR Encounter class of `VR` virtual or `AMB`). New prescriptions start with the previous visit's mode. Patients also have a **City**, editable on the patient form and in the prescription.
- **Prescription layout:** left-aligned header with reg. no. on top, then clinic/doctor name and qualifications, logo on the right, a grey "Patient & consultation details" box with a prescription number (RX-year-0001, numbered when first finished), sections for complaint, history, clinical assessment (MSE, diagnosis), a medications table, investigations, numbered advice, follow-up, signature block and a footer with the notice and clinic contact.
- **MSE:** Mood is written in the patient's own words, with quick picks for "I am feeling low", "I am feeling good" and "I am fine". Affect has presets (euthymic, sad, anxious, irritable, elated, fearful, angry, reactive, restricted, blunted, flat, labile, euphoric). Every MSE domain also has a "write your own" box.
- **Storage:** IndexedDB in the browser holds patients, prescriptions, settings with images, learned terms and the last-used dose for each medicine. Settings → **Back up everything** downloads all of it as one JSON file. Restore merges a backup into this device. Each week the home screen asks you to send a backup to yourself on WhatsApp. That button opens the phone's share sheet with the backup file; pick WhatsApp and your own chat. The file is shared as .txt because browsers will not share .json files, and Import data accepts both. Settings also has **Import data**, **Load mock data** (6 sample patients, two of them sharing one number) and **Remove all data** (you have to type DELETE).
- **FHIR R4 (ready for a HAPI FHIR server later):** every save of a patient, prescription or setting also writes the same data as FHIR R4 resources into the `fhir` IndexedDB store. Both writes happen in one transaction, so the copies always match. The mapping is in `fhir.js`:
  - Patient (+ age as an Observation, since only age is recorded, not date of birth)
  - Practitioner and Organization (from Settings)
  - one Encounter per prescription
  - Condition for each chief complaint (with duration) and each diagnosis (ICD-10 code taken from text like "F32.1 …")
  - vital-sign Observations (BP, pulse, weight, height, BMI) and one MSE Observation
  - a MedicationRequest per medicine, with one dosage line per time of day ("1-0-½"), duration and quantity
  - a ServiceRequest per investigation
  - a CarePlan for advice and follow-up
  - a Composition (the prescription document), with the free-text history sections kept word for word

  Settings → **Export FHIR R4 bundle** downloads a *transaction* Bundle of PUTs with fixed ids. POST it to the server's base URL (e.g. `http://host:8080/fhir`); sending it again updates records instead of duplicating them. If the mapping changes, bump `MAP_V` in `fhir.js` and every phone rebuilds its FHIR store from the app records on next start. Check against a real HAPI server with `node prescription/tools/fhir-check.mjs [server] [exported-bundle.json] [--post]`. By default it runs `$validate` on made-up sample data at the public `hapi.fhir.org` (nothing is stored there). Never point it at the public server with real patient data. `--post` really sends the bundle, so use it only with your own server.
- **Hosted URL:** https://thealtpsychiatrist.medcortico.com/prescription/ (the repo is served by GitHub Pages on that domain; the folder name is the path).
- **Installable and offline (PWA):** `manifest.webmanifest` and `sw.js` make it installable. Android shows an **Install** card on the home screen; on iPhone it says Share → Add to Home Screen. After the first visit everything works without internet: the app, patient data, all medicine files (downloaded once in the background, about 2 MB), and PDF creation. The html2canvas and jsPDF files from cdnjs are cached too. App files are re-checked with the server whenever the phone is online, so updates appear straight away.
- **Releasing an update (important):** GitHub Pages lets browsers keep `rx.js` for 4 hours but the page for only 10 minutes. If the two don't match, the app shows a blank screen; that happened once. So **on every release, bump `?v=` on `rx.css`, `psych-data.js`, `fhir.js` and `rx.js` in `index.html`** (all four to the same new number). A new page then always loads its own matching code. **After regenerating `data/`, also bump `DATA_V` in `rx.js`**, otherwise phones keep the old cached medicine data.
- **Safety net:** if the app ever fails to start, it shows "The app didn't load properly" with **Repair app** instead of a blank screen. Repair clears only cached app files; patients and prescriptions are kept.
- **Scaling:** only the patient list is held in memory. Each patient record stores `lastVisit`, `rxCount` and `lastDx`, so search never reads prescriptions. A patient's prescriptions load through the `patientId` index when they are opened. With a simulated year of 3,000 patients and 9,000 prescriptions on a laptop, search took 13–24 ms per keystroke and opening a patient took about 40 ms.
- **Learning:** every complaint, duration, HOPI sentence, diagnosis, medicine, instruction, test and advice item you enter is saved. Next time it shows first in suggestions. You can remove wrong entries in Settings → Learned terms.
- **Data:** `data/` is generated from [MC-database](https://github.com/MedCortico-pvt-ltd/MC-database):
  - medicines: `rx.db` plus `predata/Rx/*.xlsx`, which has Indian brands with their composition. They are split into per-letter shards so the phone downloads only what you type.
  - complaints: `cc` + `cc2`
  - investigations: `Ix-lp`
  - advice: `advice`

  Curated psychiatry lists are in `psych-data.js`.

Regenerate after updating MC-database or `psych-data.js`:

    node prescription/tools/build-data.mjs <path-to-MC-database-clone>
