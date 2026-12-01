# Prescription pad (`/prescription/`)

Private page for the doctor. It is not linked from the main site, and it is set to `noindex`. `robots.txt` also blocks it. Anyone with the URL can still open it. Patient data never leaves the device it was entered on.

- **Flow:** search by name or mobile, then pick a patient or add a new one (several patients can share one number). The patient page lists past prescriptions; tap one to see the full prescription. **New prescription** offers last visit's medicines and diagnosis to add or skip. Drafts save automatically. **Finish & send** saves the prescription first, then offers WhatsApp to the patient's number, WhatsApp to another number, or a PDF via the share sheet.
- **Settings:** doctor and clinic details, timings, website, logo and signature. These save automatically and update every prescription, including old ones when you view them again.
- **Storage:** IndexedDB in the browser holds patients, prescriptions, settings with images, learned terms and the last-used dose for each medicine. Settings → **Back up everything** downloads all of it as one JSON file. Restore merges a backup into this device. Each week the home screen asks you to send a backup to MedCortico on WhatsApp (+91 85271 83292). That button downloads the backup file and opens the MedCortico chat, where you attach the file. Settings also has **Import data**, **Load mock data** (6 sample patients, two of them sharing one number) and **Remove all data** (you have to type DELETE).
- **Hosted URL:** https://thealtpsychiatrist.medcortico.com/prescription/ (the repo is served by GitHub Pages on that domain; the folder name is the path).
- **PDF:** html2canvas and jsPDF load from cdnjs only the first time a PDF is made, so making a PDF needs internet.
- **Learning:** every complaint, duration, HOPI sentence, diagnosis, medicine, instruction, test and advice item you enter is saved. Next time it shows first in suggestions. You can remove wrong entries in Settings → Learned terms.
- **Data:** `data/` is generated from [MC-database](https://github.com/MedCortico-pvt-ltd/MC-database):
  - medicines: `rx.db` plus `predata/Rx/*.xlsx`, which has Indian brands with their composition. They are split into per-letter shards so the phone downloads only what you type.
  - complaints: `cc` + `cc2`
  - investigations: `Ix-lp`
  - advice: `advice`

  Curated psychiatry lists are in `psych-data.js`.

Regenerate after updating MC-database or `psych-data.js`:

    node prescription/tools/build-data.mjs <path-to-MC-database-clone>
