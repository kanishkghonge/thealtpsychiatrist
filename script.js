// Global variables
let selectedDate = null;
let selectedTime = null;
let bookingData = {
    consultationFee: 0
};
let inactivityTimer = null;
let currentTestimonial = 0;
let testimonialInterval = null;

// Initialize on page load
document.addEventListener('DOMContentLoaded', function() {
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

    // Consultation type fee display
    const consultTypeSelect = document.getElementById('consultation-type');
    if (consultTypeSelect) {
        consultTypeSelect.addEventListener('change', function() {
            const feeAmount = document.getElementById('fee-amount');
            if (this.value === 'new') {
                feeAmount.textContent = '₹800';
                bookingData.consultationFee = 800;
            } else if (this.value === 'followup') {
                feeAmount.textContent = '₹500';
                bookingData.consultationFee = 500;
            } else {
                feeAmount.textContent = '-';
                bookingData.consultationFee = 0;
            }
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
            
            bookingData.phone = document.getElementById('patient-phone').value;
            
            // Validate phone
            const phoneRegex = /^[0-9]{10}$/;
            if (!phoneRegex.test(bookingData.phone)) {
                alert('Please enter a valid 10-digit mobile number');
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
            
            const consultType = document.getElementById('consultation-type');
            bookingData.consultationType = consultType.value;
            bookingData.consultationTypeText = consultType.options[consultType.selectedIndex].text;
            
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
                const emergencyMsg = 'IMPORTANT: You have indicated experiencing a psychiatric emergency. While you can proceed with booking, if this is an immediate crisis, please call emergency services (112/102) or visit the nearest emergency department immediately.';
                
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
    document.getElementById('summary-time').textContent = 'Time: ' + selectedTime;
    document.getElementById('summary-name').textContent = 'Patient: ' + bookingData.name;
    document.getElementById('summary-consult-type').textContent = 'Type: ' + bookingData.consultationTypeText;
    document.getElementById('summary-fee').textContent = 'Fee: ₹' + bookingData.consultationFee;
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
        button.onclick = () => selectDate(date, button);
        button.innerHTML = `
            <span class="day">${dayOfWeek}</span>
            <span class="date">${dayOfMonth} ${month}</span>
        `;
        
        dateButtonsContainer.appendChild(button);
    }
}

// Select date
function selectDate(date, button) {
    document.querySelectorAll('.date-btn').forEach(btn => {
        btn.classList.remove('selected');
    });
    
    button.classList.add('selected');
    selectedDate = date;
    
    generateTimeSlots();
    selectedTime = null;
    document.getElementById('next-to-details').disabled = true;
    
    resetInactivityTimer();
}

// Generate time slots (7pm - 10pm in 20-min intervals)
function generateTimeSlots() {
    const timeSlotsContainer = document.getElementById('time-slots');
    timeSlotsContainer.innerHTML = '';
    
    const startHour = 19; // 7 PM
    const endHour = 22; // 10 PM
    const intervalMinutes = 20;
    
    for (let hour = startHour; hour < endHour; hour++) {
        for (let minute = 0; minute < 60; minute += intervalMinutes) {
            const timeSlot = document.createElement('button');
            timeSlot.className = 'time-slot';
            
            let displayHour = hour;
            let period = 'PM';
            
            if (hour > 12) {
                displayHour = hour - 12;
            }
            
            const timeString = `${displayHour}:${minute.toString().padStart(2, '0')} ${period}`;
            timeSlot.textContent = timeString;
            
            // Random booking simulation
            const isBooked = Math.random() < 0.2;
            
            if (isBooked) {
                timeSlot.classList.add('booked');
            } else {
                timeSlot.onclick = () => selectTimeSlot(timeString, timeSlot);
            }
            
            timeSlotsContainer.appendChild(timeSlot);
        }
    }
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

// Go to payment page
function goToPayment() {
    const dateString = selectedDate.toLocaleDateString('en-US',
        { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }
    );
    
    document.getElementById('final-patient-name').textContent = bookingData.name;
    document.getElementById('final-date').textContent = dateString;
    document.getElementById('final-time').textContent = selectedTime;
    document.getElementById('final-amount').textContent = '₹' + bookingData.consultationFee;
    
    showPage('payment-page');
}

// Process payment
function processPayment(method) {
    alert('Processing payment...');
    
    setTimeout(() => {
        showConfirmation();
    }, 1500);
    
    resetInactivityTimer();
}

// Show confirmation page
function showConfirmation() {
    const dateString = selectedDate.toLocaleDateString('en-US',
        { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }
    );
    
    document.getElementById('conf-patient').textContent = 'Patient: ' + bookingData.name;
    document.getElementById('conf-date').textContent = 'Date: ' + dateString;
    document.getElementById('conf-time').textContent = 'Time: ' + selectedTime;
    
    showPage('confirmation-page');
    
    // Here you would typically send booking data to backend
    console.log('Booking Data:', bookingData);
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
