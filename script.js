// Booking backend (MedCortico)
const API_BASE = 'https://b2b.medcortico.com/api';
const PRACTITIONER_ID = 'HLC-PRAC-2026-00002';

// The three booking plans. `type` is the slot name without the practitioner prefix.
const PLANS = {
    main:     { slot: 'hlc_prac_2026_00002_consultation_vc',          type: 'consultation_vc',          fee: 800, label: 'New Consultation' },
    followup: { slot: 'hlc_prac_2026_00002_consultation_vc_repeat',   type: 'consultation_vc_repeat',   fee: 500, label: 'Follow-up Consultation' },
    discount: { slot: 'hlc_prac_2026_00002_consultation_vc_discount', type: 'consultation_vc_discount', fee: 300, label: 'Follow-up Consultation' }
};

// Codes typed on the coupon screen, also usable in a link as ?code=...
const COUPON_CODES = {
    followtap: 'followup',
    discounttap: 'discount'
};

// Global variables
let selectedDate = null;   // Date object
let selectedTime = null;   // "HH:MM:SS" as the API expects
let selectedPlanKey = null;
let planFromLink = false;
let slotRequestId = 0;
let bookingInFlight = false;
let bookingData = {
    consultationFee: 0
};
let inactivityTimer = null;
let currentTestimonial = 0;
let testimonialInterval = null;

// Initialize on page load
document.addEventListener('DOMContentLoaded', function() {
    applyPlanFromLink();
    startInactivityTimer();
    setupEventListeners();
    initTestimonials();
});

// Setup event listeners
function setupEventListeners() {
    // Gender self-describe toggle
    const genderSelect = document.getElementById('patient-gender');
    if (genderSelect) {
        genderSelect.addEventListener('change', function() {
            const selfDescribeGroup = document.getElementById('self-describe-group');
            if (this.value === 'self-describe') {
                selfDescribeGroup.style.display = 'block';
                document.getElementById('gender-self-describe').required = true;
            } else {
                selfDescribeGroup.style.display = 'none';
                document.getElementById('gender-self-describe').required = false;
            }
        });
    }

    // Coupon code form
    const couponForm = document.getElementById('coupon-form');
    if (couponForm) {
        couponForm.addEventListener('submit', function(e) {
            e.preventDefault();
            const input = document.getElementById('coupon-code');
            const planKey = COUPON_CODES[input.value.trim().toLowerCase()];
            const errorEl = document.getElementById('coupon-error');
            if (!planKey) {
                errorEl.textContent = 'That code is not valid. Please check the code the clinic sent you.';
                return;
            }
            errorEl.textContent = '';
            choosePlan(planKey);
        });
    }

    // Current medications toggle
    const currentMedsSelect = document.getElementById('current-meds');
    if (currentMedsSelect) {
        currentMedsSelect.addEventListener('change', function() {
            const medsDetailsGroup = document.getElementById('meds-details-group');
            if (this.value === 'yes') {
                medsDetailsGroup.style.display = 'block';
                document.getElementById('meds-details').required = true;
            } else {
                medsDetailsGroup.style.display = 'none';
                document.getElementById('meds-details').required = false;
            }
        });
    }

    // Previous treatment toggle
    const previousTreatmentSelect = document.getElementById('previous-treatment');
    if (previousTreatmentSelect) {
        previousTreatmentSelect.addEventListener('change', function() {
            const treatmentDetailsGroup = document.getElementById('treatment-details-group');
            if (this.value === 'yes') {
                treatmentDetailsGroup.style.display = 'block';
                document.getElementById('treatment-details').required = true;
            } else {
                treatmentDetailsGroup.style.display = 'none';
                document.getElementById('treatment-details').required = false;
            }
        });
    }

    // Emergency checkboxes - only allow "none" to be exclusive
    const emergencyCheckboxes = document.querySelectorAll('#patient-form-5 input[type="checkbox"]');
    const noneCheckbox = document.getElementById('none-emergency');
    
    emergencyCheckboxes.forEach(checkbox => {
        checkbox.addEventListener('change', function() {
            if (this.id === 'none-emergency' && this.checked) {
                // If "none" is checked, uncheck all others
                emergencyCheckboxes.forEach(cb => {
                    if (cb.id !== 'none-emergency') {
                        cb.checked = false;
                    }
                });
            } else if (this.id !== 'none-emergency' && this.checked) {
                // If any other is checked, uncheck "none"
                noneCheckbox.checked = false;
            }
        });
    });

    // Terms checkbox
    const termsCheckbox = document.getElementById('terms-agree');
    if (termsCheckbox) {
        termsCheckbox.addEventListener('change', function() {
            document.getElementById('proceed-payment-btn').disabled = !this.checked;
        });
    }

    // Form submissions
    setupFormHandlers();
}

// Setup form handlers
function setupFormHandlers() {
    // Form 1: Basic details
    const form1 = document.getElementById('patient-form-1');
    if (form1) {
        form1.addEventListener('submit', function(e) {
            e.preventDefault();
            bookingData.name = document.getElementById('patient-name').value;
            bookingData.age = document.getElementById('patient-age').value;
            
            const genderSelect = document.getElementById('patient-gender');
            if (genderSelect.value === 'self-describe') {
                bookingData.gender = document.getElementById('gender-self-describe').value;
            } else {
                bookingData.gender = genderSelect.options[genderSelect.selectedIndex].text;
            }
            
            bookingData.phone = document.getElementById('patient-phone').value.trim();
            bookingData.email = document.getElementById('patient-email').value.trim();
            
            // Validate phone
            const phoneRegex = /^[0-9]{10}$/;
            if (!phoneRegex.test(bookingData.phone)) {
                alert('Please enter a valid 10-digit mobile number');
                return;
            }
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(bookingData.email)) {
                alert('Please enter a valid email address');
                return;
            }
            
            showPage('patient-info-2');
        });
    }

    // Form 2: Consultation type
    const form2 = document.getElementById('patient-form-2');
    if (form2) {
        form2.addEventListener('submit', function(e) {
            e.preventDefault();
            
            const helpWith = document.getElementById('help-with');
            bookingData.helpWith = helpWith.options[helpWith.selectedIndex].text;
            
            showPage('patient-info-3');
        });
    }

    // Form 3: Concern description
    const form3 = document.getElementById('patient-form-3');
    if (form3) {
        form3.addEventListener('submit', function(e) {
            e.preventDefault();
            bookingData.concern = document.getElementById('patient-concern').value;
            showPage('patient-info-4');
        });
    }

    // Form 4: Medical history
    const form4 = document.getElementById('patient-form-4');
    if (form4) {
        form4.addEventListener('submit', function(e) {
            e.preventDefault();
            
            bookingData.currentMeds = document.getElementById('current-meds').value;
            if (bookingData.currentMeds === 'yes') {
                bookingData.medsDetails = document.getElementById('meds-details').value;
            }
            
            bookingData.previousTreatment = document.getElementById('previous-treatment').value;
            if (bookingData.previousTreatment === 'yes') {
                bookingData.treatmentDetails = document.getElementById('treatment-details').value;
            }
            
            showPage('patient-info-5');
        });
    }

    // Form 5: Emergency screening
    const form5 = document.getElementById('patient-form-5');
    if (form5) {
        form5.addEventListener('submit', function(e) {
            e.preventDefault();
            
            // Collect emergency flags
            const emergencyFlags = [];
            if (document.getElementById('self-harm').checked) emergencyFlags.push('self-harm');
            if (document.getElementById('harm-others').checked) emergencyFlags.push('harm-others');
            if (document.getElementById('confusion').checked) emergencyFlags.push('confusion');
            if (document.getElementById('psychotic').checked) emergencyFlags.push('psychotic');
            if (document.getElementById('none-emergency').checked) emergencyFlags.push('none');
            
            // Check if at least one is selected
            if (emergencyFlags.length === 0) {
                alert('Please select at least one option');
                return;
            }
            
            bookingData.emergencyFlags = emergencyFlags;
            
            // If emergency situation detected, show alert
            if (emergencyFlags.includes('self-harm') || emergencyFlags.includes('harm-others') || 
                emergencyFlags.includes('confusion') || emergencyFlags.includes('psychotic')) {
                const emergencyMsg = 'IMPORTANT: You have indicated experiencing a psychiatric emergency. While you can proceed with booking, if this is an immediate crisis, please call Tele-MANAS on 14416 (free, 24x7), call emergency services (112/102), or visit the nearest emergency department immediately.';
                
                if (confirm(emergencyMsg)) {
                    updateReviewPage();
                    showPage('review-page');
                }
            } else {
                updateReviewPage();
                showPage('review-page');
            }
        });
    }
}

// Update review page with booking data
function updateReviewPage() {
    const dateString = selectedDate.toLocaleDateString('en-US', 
        { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }
    );
    
    document.getElementById('summary-date').textContent = 'Date: ' + dateString;
    document.getElementById('summary-time').textContent = 'Time: ' + formatTime(selectedTime);
    document.getElementById('summary-name').textContent = 'Patient: ' + bookingData.name;
    document.getElementById('summary-consult-type').textContent = 'Type: ' + PLANS[selectedPlanKey].label;
    document.getElementById('summary-fee').textContent = 'Fee: ₹' + PLANS[selectedPlanKey].fee;
    document.getElementById('booking-error').textContent = '';
}

// ---- Plans: main link, follow-up and discount ----

// A link with ?code=followtap or ?code=discounttap opens straight into that plan.
function applyPlanFromLink() {
    const params = new URLSearchParams(window.location.search);
    const code = (params.get('code') || '').trim().toLowerCase();
    if (COUPON_CODES[code]) {
        setPlan(COUPON_CODES[code]);
        planFromLink = true;
    }
}

function setPlan(planKey) {
    selectedPlanKey = planKey;
    const plan = PLANS[planKey];
    bookingData.consultationFee = plan.fee;
    document.getElementById('consult-type').textContent = 'Online Teleconsultation · ' + plan.label;
    document.getElementById('consult-fee-note').textContent = 'Consultation fee: ₹' + plan.fee;
    document.getElementById('fee-plan-label').textContent = plan.label;
    document.getElementById('fee-amount').textContent = '₹' + plan.fee;
}

// "Book Appointment Now" on the landing page
function startBooking() {
    if (planFromLink) {
        showPage('booking-page');
    } else {
        showPage('visit-type-page');
    }
}

function choosePlan(planKey) {
    const changed = selectedPlanKey !== planKey;
    setPlan(planKey);
    if (changed) {
        selectedDate = null;
        selectedTime = null;
    }
    showPage('booking-page');
}

function leaveBookingPage() {
    if (planFromLink) {
        showPage('landing-page');
    } else if (selectedPlanKey === 'main') {
        showPage('visit-type-page');
    } else {
        showPage('coupon-page');
    }
}

// Language selection
function selectLanguage(lang) {
    selectedLanguage = lang;
    updateLanguage();
    showPage('booking-page');
    generateDateButtons();
    resetInactivityTimer();
}

// Update all text based on selected language
function updateLanguage() {
    const trans = translations[selectedLanguage];
    
    // Update all text elements
    const elements = {
        'booking-title': 'bookingTitle',
        'consult-type': 'consultType',
        'consult-fee-note': 'consultFeeNote',
        'date-label': 'dateLabel',
        'time-label': 'timeLabel',
        'next-btn-text': 'nextBtnText',
        'info1-title': 'info1Title',
        'info2-title': 'info2Title',
        'info3-title': 'info3Title',
        'info4-title': 'info4Title',
        'info5-title': 'info5Title',
        'label-name': 'labelName',
        'label-age': 'labelAge',
        'label-gender': 'labelGender',
        'label-self-describe': 'labelSelfDescribe',
        'label-phone': 'labelPhone',
        'label-consult-type': 'labelConsultType',
        'label-help-with': 'labelHelpWith',
        'label-concern': 'labelConcern',
        'concern-hint': 'concernHint',
        'label-current-meds': 'labelCurrentMeds',
        'label-meds-details': 'labelMedsDetails',
        'label-previous-treatment': 'labelPreviousTreatment',
        'label-treatment-details': 'labelTreatmentDetails',
        'label-emergency': 'labelEmergency',
        'check-self-harm': 'checkSelfHarm',
        'check-harm-others': 'checkHarmOthers',
        'check-confusion': 'checkConfusion',
        'check-psychotic': 'checkPsychotic',
        'check-none': 'checkNone',
        'emergency-text': 'emergencyText',
        'next-step1-text': 'nextStep1Text',
        'next-step2-text': 'nextStep2Text',
        'next-step3-text': 'nextStep3Text',
        'next-step4-text': 'nextStep4Text',
        'next-step5-text': 'nextStep5Text',
        'back-step2-text': 'backStep2Text',
        'back-step3-text': 'backStep3Text',
        'back-step4-text': 'backStep4Text',
        'back-step5-text': 'backStep5Text',
        'back-review-text': 'backReviewText',
        'review-title': 'reviewTitle',
        'summary-title': 'summaryTitle',
        'terms-text': 'termsText',
        'proceed-payment-text': 'proceedPaymentText',
        'payment-title': 'paymentTitle',
        'payment-summary-title': 'paymentSummaryTitle',
        'final-patient-label': 'finalPatientLabel',
        'final-date-label': 'finalDateLabel',
        'final-time-label': 'finalTimeLabel',
        'final-total-label': 'finalTotalLabel',
        'mock-payment-note': 'mockPaymentNote',
        'upi-text': 'upiText',
        'card-text': 'cardText',
        'netbanking-text': 'netbankingText',
        'back-text': 'backText',
        'success-title': 'successTitle',
        'success-message': 'successMessage',
        'conf-link-info': 'confLinkInfo',
        'book-another-text': 'bookAnotherText',
        'popup-text': 'popupText',
        'popup-btn-text': 'popupBtnText'
    };

    for (const [elementId, transKey] of Object.entries(elements)) {
        const element = document.getElementById(elementId);
        if (element) {
            element.textContent = trans[transKey];
        }
    }
}

// Show specific page
function showPage(pageId) {
    document.querySelectorAll('.page').forEach(page => {
        page.classList.remove('active');
    });
    document.getElementById(pageId).classList.add('active');
    window.scrollTo(0, 0);
    resetInactivityTimer();
    
    // Generate date buttons when showing booking page
    if (pageId === 'booking-page') {
        generateDateButtons();
    }
    
    // Stop testimonial slider when leaving landing page
    if (pageId !== 'landing-page' && testimonialInterval) {
        clearInterval(testimonialInterval);
    }
}

// Go back to a specific page
function goBackToPage(pageId) {
    showPage(pageId);
}

// Generate next 7 days date buttons
function generateDateButtons() {
    const dateButtonsContainer = document.getElementById('date-buttons');
    dateButtonsContainer.innerHTML = '';
    
    const daysOfWeek = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const monthsOfYear = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    
    for (let i = 0; i < 7; i++) {
        const date = new Date();
        date.setDate(date.getDate() + i);
        
        const dayOfWeek = daysOfWeek[date.getDay()];
        const dayOfMonth = date.getDate();
        const month = monthsOfYear[date.getMonth()];
        
        const button = document.createElement('button');
        button.className = 'date-btn';
        if (selectedDate && toIsoDate(selectedDate) === toIsoDate(date)) {
            button.classList.add('selected');
        }
        button.onclick = () => selectDate(date, button);
        button.innerHTML = `
            <span class="day">${dayOfWeek}</span>
            <span class="date">${dayOfMonth} ${month}</span>
        `;
        
        dateButtonsContainer.appendChild(button);
    }

    if (selectedDate) {
        generateTimeSlots();
    } else {
        document.getElementById('time-slots').innerHTML = '<p class="slot-status">Pick a date to see available times.</p>';
        document.getElementById('next-to-details').disabled = true;
    }
}

// Select date
function selectDate(date, button) {
    document.querySelectorAll('.date-btn').forEach(btn => {
        btn.classList.remove('selected');
    });
    
    button.classList.add('selected');
    selectedDate = date;
    selectedTime = null;
    document.getElementById('next-to-details').disabled = true;
    
    generateTimeSlots();
    
    resetInactivityTimer();
}

// Load the free slots for the selected date and plan from the booking backend
async function generateTimeSlots() {
    const container = document.getElementById('time-slots');
    const nextBtn = document.getElementById('next-to-details');
    const plan = PLANS[selectedPlanKey];
    const isoDate = toIsoDate(selectedDate);
    const requestId = ++slotRequestId;

    nextBtn.disabled = !selectedTime;
    container.innerHTML = '<p class="slot-status">Loading available times…</p>';

    let slots;
    let booked = [];
    try {
        const url = `${API_BASE}/v2/appointments/slots?practitioner=${encodeURIComponent(PRACTITIONER_ID)}` +
            `&date=${isoDate}&slot_name=${encodeURIComponent(plan.slot)}`;
        // MedCortico's slot list can still offer a time that already has a paid appointment,
        // so also fetch the day's booked appointments and block those times ourselves.
        // If that list can't be loaded, carry on with the slot list alone.
        const bookedUrl = `${API_BASE}/v1/appointments/booked?practitioner_id=${encodeURIComponent(PRACTITIONER_ID)}` +
            `&date=${isoDate}`;
        const [res, bookedResult] = await Promise.all([
            fetch(url),
            fetch(bookedUrl).then(r => (r.ok ? r.json() : null)).catch(() => null)
        ]);
        const data = await res.json();
        if (!res.ok || data.success === false) throw new Error(data.message || 'Request failed');
        slots = data.slots || [];
        const bookedList = bookedResult && Array.isArray(bookedResult.booked) ? bookedResult.booked : [];
        booked = bookedList.filter(appt => !/cancel/i.test(appt.status || ''));
    } catch (err) {
        if (requestId !== slotRequestId) return;
        container.innerHTML = '';
        const msg = document.createElement('p');
        msg.className = 'slot-status';
        msg.textContent = "Couldn't load times. Check your connection and try again. ";
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'link-btn';
        retry.textContent = 'Retry';
        retry.onclick = generateTimeSlots;
        msg.appendChild(retry);
        container.appendChild(msg);
        return;
    }
    if (requestId !== slotRequestId) return; // a newer date was picked meanwhile

    // Hide slots that have already started today
    const now = new Date();
    const isToday = isoDate === toIsoDate(now);
    const nowTime = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:00`;
    const upcoming = slots.filter(slot => !(isToday && slot.start_time <= nowTime));

    // A slot is taken if MedCortico marks it unavailable, or a booked appointment overlaps it
    const toMinutes = hms => {
        const [h, m] = String(hms).split(':').map(Number);
        return h * 60 + (m || 0);
    };
    const isTaken = slot => {
        if (!slot.available) return true;
        const start = toMinutes(slot.start_time);
        const end = slot.end_time ? toMinutes(slot.end_time) : start + 30;
        return booked.some(appt => {
            if (!appt.appointment_time) return false;
            const apptStart = toMinutes(appt.appointment_time);
            const apptEnd = apptStart + (Number(appt.duration) || 30);
            return start < apptEnd && end > apptStart;
        });
    };

    container.innerHTML = '';
    if (!upcoming.some(slot => !isTaken(slot))) {
        container.innerHTML = '<p class="slot-status">No times left on this day. Please pick another date.</p>';
        selectedTime = null;
        nextBtn.disabled = true;
        return;
    }

    if (selectedTime && !upcoming.some(slot => slot.start_time === selectedTime && !isTaken(slot))) {
        selectedTime = null;
    }

    upcoming.forEach(slot => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'time-slot';
        button.textContent = formatTime(slot.start_time);
        if (isTaken(slot)) {
            // Booked: greyed out and not selectable
            button.classList.add('booked');
            button.disabled = true;
            button.title = 'Already booked';
        } else {
            if (slot.start_time === selectedTime) button.classList.add('selected');
            button.onclick = () => selectTimeSlot(slot.start_time, button);
        }
        container.appendChild(button);
    });
    nextBtn.disabled = !selectedTime;
}

// Select time slot
function selectTimeSlot(time, button) {
    document.querySelectorAll('.time-slot').forEach(btn => {
        btn.classList.remove('selected');
    });

    button.classList.add('selected');
    selectedTime = time;

    document.getElementById('next-to-details').disabled = false;

    resetInactivityTimer();
}

// Go to patient info page 1
function goToPatientInfo1() {
    if (!selectedDate || !selectedTime) {
        alert('Please select date and time');
        return;
    }
    
    showPage('patient-info-1');
}

// Patient's gender as the booking API accepts it: Male, Female or Other
function apiGender() {
    const value = document.getElementById('patient-gender').value;
    if (value === 'male') return 'Male';
    if (value === 'female') return 'Female';
    return 'Other';
}

// Everything the patient told us, as the complaint the doctor sees with the appointment
// MedCortico fails the whole booking (502) if this note is longer than 255 characters,
// so it is always cut to fit. The full questionnaire goes to the clinic by email
// (emailBookingForm). Measured in UTF-8 bytes so Hindi text or symbols can't push it over.
const COMPLAINT_MAX_BYTES = 255;

function utf8Length(text) {
    return new TextEncoder().encode(text).length;
}

function fitBytes(text, maxBytes) {
    if (utf8Length(text) <= maxBytes) return text;
    // Each character is at least 1 byte, so only the first maxBytes characters can fit
    const chars = [...text].slice(0, maxBytes);
    while (chars.length && utf8Length(chars.join('') + '...') > maxBytes) chars.pop();
    return chars.join('').trimEnd() + '...';
}

function buildComplaint() {
    const oneLine = text => String(text || '').replace(/\s+/g, ' ').trim();
    const flags = (bookingData.emergencyFlags || []).filter(f => f !== 'none');

    // Most important first: anything past 255 characters is cut off
    const parts = [];
    if (flags.length) parts.push('SAFETY FLAG: ' + flags.join(', ').toUpperCase());
    parts.push('Concern: ' + oneLine(bookingData.helpWith));
    parts.push('Age: ' + oneLine(bookingData.age));
    if (apiGender() === 'Other') parts.push('Gender: ' + oneLine(bookingData.gender));
    parts.push('Psych meds: ' + (bookingData.currentMeds === 'yes' ? 'Yes' : 'No'));
    parts.push('Past treatment: ' + (bookingData.previousTreatment === 'yes' ? 'Yes' : 'No'));
    if (!flags.length) parts.push('Safety: none');
    const words = oneLine(bookingData.concern);
    if (words) parts.push('Notes: ' + words);

    return fitBytes(parts.join(' | '), COMPLAINT_MAX_BYTES);
}

// ---- Email the full questionnaire to the clinic (splitforms.com) ----
const SPLITFORMS_URL = 'https://splitforms.com/api/submit';
const SPLITFORMS_ACCESS_KEY = 'a1869248024643468cbee0ebcb9c49c7';

const SAFETY_SCREEN_LABELS = {
    'self-harm': 'Thoughts of self-harm or suicide',
    'harm-others': 'Thoughts of harming others',
    'confusion': 'Severe confusion or disorientation',
    'psychotic': 'Psychotic symptoms (hallucinations/delusions)'
};

// Sends every answer the patient gave, one field per question, so the clinic has the
// full questionnaire even though the booking system only keeps a short note.
// Never throws and never takes more than a few seconds, so it can't block the booking.
async function emailBookingForm() {
    const plan = PLANS[selectedPlanKey];
    const dateString = selectedDate.toLocaleDateString('en-IN',
        { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const flags = (bookingData.emergencyFlags || []).filter(f => f !== 'none');
    const genderValue = document.getElementById('patient-gender').value;
    const gender = (genderValue === 'male' || genderValue === 'female')
        ? bookingData.gender
        : 'I identify myself as: ' + (bookingData.gender || 'not specified');

    const form = {
        access_key: SPLITFORMS_ACCESS_KEY,
        subject: (flags.length ? 'SAFETY FLAG - ' : '') + 'New booking: ' + bookingData.name +
            ' - ' + dateString + ', ' + formatTime(selectedTime),
        from_name: 'TheAltPsychiatrist booking form',
        replyto: bookingData.email,
        'Safety screening': flags.length
            ? 'FLAGGED: ' + flags.map(f => SAFETY_SCREEN_LABELS[f] || f).join('; ')
            : 'None of the above',
        'Appointment date': dateString,
        'Appointment time': formatTime(selectedTime),
        'Consultation type': plan.label + ' (Rs ' + plan.fee + ')',
        'Patient name': bookingData.name,
        'Age': bookingData.age,
        'Gender': gender,
        'Mobile number': '+91 ' + bookingData.phone,
        'Patient email': bookingData.email,
        'What they would like help with': bookingData.helpWith,
        'Concern in their own words': bookingData.concern || '-',
        'Currently taking psychiatric medication?': bookingData.currentMeds === 'yes' ? 'Yes' : 'No',
        'Medication details': bookingData.currentMeds === 'yes' ? (bookingData.medsDetails || '-') : '-',
        'Previous psychiatric treatment?': bookingData.previousTreatment === 'yes' ? 'Yes' : 'No',
        'Previous treatment details': bookingData.previousTreatment === 'yes' ? (bookingData.treatmentDetails || '-') : '-',
        'Submitted from': window.location.href,
        botcheck: ''
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
        const res = await fetch(SPLITFORMS_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify(form),
            keepalive: true,
            signal: controller.signal
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) console.warn('Booking form email failed:', res.status, data);
    } catch (err) {
        console.warn('Booking form email failed:', err);
    } finally {
        clearTimeout(timer);
    }
}

// Book the appointment with the backend
async function submitBooking() {
    if (bookingInFlight) return;
    const plan = PLANS[selectedPlanKey];
    const button = document.getElementById('proceed-payment-btn');
    const label = document.getElementById('proceed-payment-text');
    const errorEl = document.getElementById('booking-error');

    if (!plan || !selectedDate || !selectedTime) {
        errorEl.textContent = 'Please go back and choose a date and time.';
        return;
    }

    // Same shape as the working MedCortico integration: email always sent.
    const customer = {
        name: bookingData.name,
        phone: '+91' + bookingData.phone.replace(/^0+/, ''),
        email: bookingData.email,
        gender: apiGender()
    };

    const body = {
        customer,
        practitioner_id: PRACTITIONER_ID,
        appointment_date: toIsoDate(selectedDate),
        appointment_time: selectedTime,
        appointment_type: plan.type,
        complaint: buildComplaint()
    };

    bookingInFlight = true;
    button.disabled = true;
    label.textContent = 'Booking…';
    errorEl.textContent = '';

    // Email the full questionnaire first, so it isn't lost when we move on to payment.
    // Any problem with the email is ignored: the booking below must always go ahead.
    await emailBookingForm().catch(err => console.warn('Booking form email failed:', err));

    try {
        const res = await fetch(`${API_BASE}/v1/appointments/book`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        let data = {};
        try { data = await res.json(); } catch (e) { /* empty body */ }
        if (!res.ok || data.success === false) {
            throw new Error(bookingErrorMessage(data));
        }
        // MedCortico returns a payment link; send the patient there to pay.
        if (data && data.payment_url) {
            window.location.href = data.payment_url;
            return;
        }
        showConfirmation();
    } catch (err) {
        // Online booking failed: let the patient send their booking to the clinic on WhatsApp
        // so the request isn't lost. (The booking server currently fails when a phone number
        // is already registered under a different name; that fails with a network error.)
        const dateString = selectedDate.toLocaleDateString('en-IN',
            { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
        const waText = [
            'Hello, I could not complete my booking online. Please book this appointment for me:',
            'Name: ' + bookingData.name,
            'Phone: ' + bookingData.phone,
            'Email: ' + bookingData.email,
            'Type: ' + plan.label + ' (Rs ' + plan.fee + ')',
            'Date: ' + dateString,
            'Time: ' + formatTime(selectedTime),
            'Concern: ' + bookingData.helpWith
        ].join('\n');

        errorEl.textContent = "We couldn't complete your booking online. Please send your booking to the clinic on WhatsApp and we'll confirm it for you. ";
        const wa = document.createElement('a');
        wa.href = 'https://wa.me/919862977905?text=' + encodeURIComponent(waText);
        wa.target = '_blank';
        wa.rel = 'noopener';
        wa.className = 'wa-fallback-btn';
        wa.textContent = 'Send booking on WhatsApp';
        errorEl.appendChild(wa);
        console.warn('Booking failed:', err);
    } finally {
        bookingInFlight = false;
        label.textContent = 'Confirm & Pay';
        button.disabled = !document.getElementById('terms-agree').checked;
    }
}

function bookingErrorMessage(data) {
    const detail = data && data.detail;
    let text = '';
    if (typeof detail === 'string') text = detail;
    else if (detail && detail.message) text = detail.message;
    else if (Array.isArray(detail) && detail.length) text = detail.map(d => d.msg).join('. ');
    else if (data && data.message) text = data.message;
    return 'Booking failed' + (text ? ': ' + text : '.') +
        ' If the time was just taken, go back and pick another slot.';
}

// Show confirmation page
function showConfirmation() {
    const dateString = selectedDate.toLocaleDateString('en-US',
        { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }
    );
    
    document.getElementById('conf-patient').textContent = 'Patient: ' + bookingData.name;
    document.getElementById('conf-date').textContent = 'Date: ' + dateString;
    document.getElementById('conf-time').textContent = 'Time: ' + formatTime(selectedTime);
    document.getElementById('conf-fee').textContent = PLANS[selectedPlanKey].label + ' · ₹' + PLANS[selectedPlanKey].fee;
    
    showPage('confirmation-page');
}

// ---- Small helpers ----
function pad2(n) {
    return String(n).padStart(2, '0');
}

// Local date as YYYY-MM-DD
function toIsoDate(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

// "19:30:00" -> "7:30 PM"
function formatTime(hms) {
    const [h, m] = hms.split(':').map(Number);
    const period = h >= 12 ? 'PM' : 'AM';
    const hour12 = h % 12 === 0 ? 12 : h % 12;
    return `${hour12}:${pad2(m)} ${period}`;
}

// Show terms modal
function showTerms() {
    document.getElementById('terms-modal').style.display = 'flex';
    document.body.style.overflow = 'hidden';
}

// Close terms modal
function closeTerms() {
    document.getElementById('terms-modal').style.display = 'none';
    document.body.style.overflow = 'auto';
}

// Close modal when clicking outside
window.onclick = function(event) {
    const modal = document.getElementById('terms-modal');
    if (event.target === modal) {
        closeTerms();
    }
}

// Inactivity timer for WhatsApp popup
function startInactivityTimer() {
    inactivityTimer = setTimeout(() => {
        showWhatsAppPopup();
    }, 20000); // 20 seconds
}

function resetInactivityTimer() {
    clearTimeout(inactivityTimer);
    hideWhatsAppPopup();
    startInactivityTimer();
}

function showWhatsAppPopup() {
    const popup = document.getElementById('whatsapp-popup');
    if (popup) {
        popup.classList.add('show');
    }
}

function hideWhatsAppPopup() {
    const popup = document.getElementById('whatsapp-popup');
    if (popup) {
        popup.classList.remove('show');
    }
}

// Track user activity
document.addEventListener('click', resetInactivityTimer);
document.addEventListener('keypress', resetInactivityTimer);
document.addEventListener('scroll', resetInactivityTimer);
document.addEventListener('touchstart', resetInactivityTimer);

// Testimonial Slider Functions
function initTestimonials() {
    const testimonialCards = document.querySelectorAll('.testimonial-card');
    const dotsContainer = document.getElementById('testimonial-dots');
    
    if (!testimonialCards.length || !dotsContainer) return;
    
    // Create dots
    testimonialCards.forEach((_, index) => {
        const dot = document.createElement('span');
        dot.className = 'testimonial-dot' + (index === 0 ? ' active' : '');
        dot.onclick = () => goToTestimonial(index);
        dotsContainer.appendChild(dot);
    });
    
    // Start auto-slide
    startTestimonialSlider();
}

function startTestimonialSlider() {
    testimonialInterval = setInterval(() => {
        nextTestimonial();
    }, 5000); // Change every 5 seconds
}

function goToTestimonial(index) {
    const testimonialCards = document.querySelectorAll('.testimonial-card');
    const dots = document.querySelectorAll('.testimonial-dot');
    
    if (!testimonialCards.length) return;
    
    // Remove active class from all
    testimonialCards.forEach(card => card.classList.remove('active'));
    dots.forEach(dot => dot.classList.remove('active'));
    
    // Add active class to current
    testimonialCards[index].classList.add('active');
    dots[index].classList.add('active');
    
    currentTestimonial = index;
    
    // Reset interval
    clearInterval(testimonialInterval);
    startTestimonialSlider();
}

function nextTestimonial() {
    const testimonialCards = document.querySelectorAll('.testimonial-card');
    const nextIndex = (currentTestimonial + 1) % testimonialCards.length;
    goToTestimonial(nextIndex);
}

function previousTestimonial() {
    const testimonialCards = document.querySelectorAll('.testimonial-card');
    const prevIndex = (currentTestimonial - 1 + testimonialCards.length) % testimonialCards.length;
    goToTestimonial(prevIndex);
}
