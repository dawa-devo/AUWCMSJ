(() => {
    const dialogId = 'digitalIdDialog';
    const logoUrl = '/frontend/logo.jpg';
    const barcodePatterns = {
        '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn',
        '4': 'nnnwwnnnw', '5': 'wnnwwnnnn', '6': 'nnwwwnnnn', '7': 'nnnwnnwnw',
        '8': 'wnnwnnwnn', '9': 'nnwwnnwnn', A: 'wnnnnwnnw', B: 'nnwnnwnnw',
        C: 'wnwnnwnnn', D: 'nnnnwwnnw', E: 'wnnnwwnnn', F: 'nnwnwwnnn',
        G: 'nnnnnwwnw', H: 'wnnnnwwnn', I: 'nnwnnwwnn', J: 'nnnnwwwnn',
        K: 'wnnnnnnww', L: 'nnwnnnnww', M: 'wnwnnnnwn', N: 'nnnnwnnww',
        O: 'wnnnwnnwn', P: 'nnwnwnnwn', Q: 'nnnnnnnww', R: 'wnnnnnnwn',
        S: 'nnwnnnnwn', T: 'nnnnwnnwn', U: 'wwnnnnnnw', V: 'nwwnnnnnw',
        W: 'wwwnnnnnn', X: 'nwnnwnnnw', Y: 'wwnnwnnnn', Z: 'nwwnwnnnn',
        '-': 'nwnnnnwnw', '.': 'wwnnnwnnn', ' ': 'nwwnnnwnw',
        '$': 'nwnwnwnnn', '/': 'nwnwnnnwn', '+': 'nwnnnwnwn', '%': 'nnnwnwnwn',
        '*': 'nwnnwnwnn'
    };

    function createDialog() {
        const dialog = document.createElement('dialog');
        dialog.id = dialogId;
        dialog.className = 'digital-id-dialog';
        dialog.dataset.activeSide = 'front';
        dialog.setAttribute('aria-labelledby', 'digitalIdDialogTitle');
        dialog.innerHTML = `
            <div class="digital-id-dialog-panel">
                <div class="digital-id-dialog-heading">
                    <h2 id="digitalIdDialogTitle">AUWCMSJ Digital ID</h2>
                    <button type="button" class="digital-id-close-button" data-close-id-card aria-label="Close ID card">&times;</button>
                </div>
                <div class="digital-id-print-sheet">
                    <article class="digital-id-card digital-id-card-front" aria-label="Front of membership ID">
                        <span class="digital-id-print-side-label">FRONT SIDE</span>
                        <header class="digital-id-card-header">
                            <img class="digital-id-card-logo" alt="AUWCMSJ emblem">
                            <div class="digital-id-card-brand">
                                <h3>AMBO UNIVERSITY WOLISO CAMPUS</h3>
                                <p>MUSLIM STUDENTS JEMA'A · AUWCMSJ</p>
                            </div>
                            <div class="digital-id-card-university-logo" role="img" aria-label="Ambo University monogram">
                                <img class="digital-id-card-university-image" alt="Ambo University logo">
                                <span class="digital-id-card-university-fallback">
                                <span class="digital-id-card-university-monogram">AU</span>
                                <span class="digital-id-card-university-name">AMBO UNIVERSITY</span>
                                </span>
                            </div>
                        </header>
                        <div class="digital-id-front-content">
                            <div class="digital-id-photo-frame">
                                <div class="digital-id-photo-fallback" aria-label="Member initials"></div>
                                <img class="digital-id-member-photo" alt="Member profile photo">
                            </div>
                            <div class="digital-id-member-fields">
                                <div class="digital-id-field"><span class="digital-id-field-label">Full Name</span><span class="digital-id-field-value" data-id-field="fullName"></span></div>
                                <div class="digital-id-field"><span class="digital-id-field-label">Student ID</span><span class="digital-id-field-value" data-id-field="studentId"></span></div>
                                <div class="digital-id-field"><span class="digital-id-field-label">Department</span><span class="digital-id-field-value" data-id-field="department"></span></div>
                                <div class="digital-id-field"><span class="digital-id-field-label">Year of Entry</span><span class="digital-id-field-value" data-id-field="yearOfEntry"></span></div>
                                <div class="digital-id-field"><span class="digital-id-field-label">Phone</span><span class="digital-id-field-value" data-id-field="phone"></span></div>
                            </div>
                            <div class="digital-id-qr-area">
                                <img class="digital-id-qr-image" alt="QR code for live membership verification">
                                <span class="digital-id-qr-fallback">Verification QR unavailable</span>
                                <span class="digital-id-qr-label">SCAN TO VERIFY</span>
                            </div>
                        </div>
                    </article>
                    <article class="digital-id-card digital-id-card-back" aria-label="Back of membership ID">
                        <span class="digital-id-print-side-label">BACK SIDE</span>
                        <div class="digital-id-stamp">
                            <img alt="AUWCMSJ official emblem">
                            <span class="digital-id-stamp-label">AUWCMSJ · OFFICIAL</span>
                        </div>
                        <div>
                            <p class="digital-id-return-notice">If found, please return to AUWCMSJ Office</p>
                            <p class="digital-id-validity" data-id-validity></p>
                        </div>
                        <div class="digital-id-barcode-wrap">
                            <svg class="digital-id-barcode" role="img" aria-label="Member ID barcode"></svg>
                            <span class="digital-id-barcode-text" data-id-barcode-text></span>
                        </div>
                    </article>
                </div>
                <div class="digital-id-side-controls" aria-label="Choose ID card side">
                    <button type="button" class="digital-id-side-button" data-id-side="front" aria-pressed="true">Front Side</button>
                    <button type="button" class="digital-id-side-button" data-id-side="back" aria-pressed="false">Back Side</button>
                </div>
                <div class="digital-id-dialog-actions">
                    <button type="button" class="digital-id-action-button secondary" data-close-id-card>Close</button>
                    <button type="button" class="digital-id-action-button" data-print-id-card>Print / Download ID</button>
                </div>
            </div>`;

        dialog.querySelectorAll('[data-close-id-card]').forEach((button) => {
            button.addEventListener('click', () => dialog.close());
        });
        dialog.querySelectorAll('[data-id-side]').forEach((button) => {
            button.addEventListener('click', () => setSide(dialog, button.dataset.idSide));
        });
        dialog.querySelector('[data-print-id-card]').addEventListener('click', printCard);
        dialog.addEventListener('click', (event) => {
            if (event.target === dialog) dialog.close();
        });
        dialog.addEventListener('close', () => {
            if (dialog.refreshTimer) clearInterval(dialog.refreshTimer);
            dialog.refreshTimer = null;
        });
        document.body.appendChild(dialog);
        return dialog;
    }

    function getDialog() {
        return document.getElementById(dialogId) || createDialog();
    }

    function setSide(dialog, side) {
        const activeSide = side === 'back' ? 'back' : 'front';
        dialog.dataset.activeSide = activeSide;
        dialog.querySelectorAll('[data-id-side]').forEach((button) => {
            button.setAttribute('aria-pressed', String(button.dataset.idSide === activeSide));
        });
    }

    function safePhotoUrl(value) {
        const photoUrl = String(value || '').trim();
        if (/^(?:data:image\/[a-z0-9.+-]+;base64,|blob:)/i.test(photoUrl)) return photoUrl;
        try {
            const relativePath = /^(?:\.\.\/|\.\/)?(?:frontend\/|uploads\/)/i.test(photoUrl);
            const url = new URL(photoUrl, relativePath ? `${window.location.origin}/` : window.location.href);
            return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
        } catch {
            return '';
        }
    }

    function getInitials(name) {
        const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
        return parts.slice(0, 2).map((part) => Array.from(part)[0].toUpperCase()).join('') || 'AU';
    }

    function setPhoto(dialog, photoUrl, fullName) {
        const image = dialog.querySelector('.digital-id-member-photo');
        const fallback = dialog.querySelector('.digital-id-photo-fallback');
        fallback.textContent = getInitials(fullName);
        image.onload = () => {
            image.style.display = 'block';
            fallback.style.display = 'none';
        };
        image.onerror = () => {
            image.style.display = 'none';
            fallback.style.display = 'grid';
        };
        const source = safePhotoUrl(photoUrl);
        if (!source) {
            image.removeAttribute('src');
            image.style.display = 'none';
            fallback.style.display = 'grid';
            return;
        }
        image.removeAttribute('crossorigin');
        if (!source.startsWith('data:') && !source.startsWith('blob:') && new URL(source).origin !== window.location.origin) {
            image.crossOrigin = 'anonymous';
        }
        image.src = source;
    }

    function buildBarcodeValue(studentId) {
        const value = String(studentId || '');
        if (value && value === value.toUpperCase() && /^[0-9A-Z\-.$/+% ]+$/.test(value)) return value;
        return Array.from(new TextEncoder().encode(value), (byte) => byte.toString(16).padStart(2, '0'))
            .join('')
            .toUpperCase();
    }

    function renderBarcode(svg, studentId) {
        const value = buildBarcodeValue(studentId);
        const encoded = `*${value || 'AU'}*`;
        const unit = 2;
        const barHeight = 46;
        let x = 8;
        const bars = [];
        for (const character of encoded) {
            const pattern = barcodePatterns[character];
            if (!pattern) continue;
            for (let index = 0; index < pattern.length; index++) {
                const width = pattern[index] === 'w' ? unit * 3 : unit;
                if (index % 2 === 0) bars.push(`<rect x="${x}" y="2" width="${width}" height="${barHeight}" fill="#111827"/>`);
                x += width;
            }
            x += unit;
        }
        svg.setAttribute('viewBox', `0 0 ${x + 8} 50`);
        svg.innerHTML = `<rect width="${x + 8}" height="50" fill="#fff"/>${bars.join('')}`;
    }

    async function populateDialog(dialog, member) {
        const studentId = String(member.studentId || member.universityId || '').trim();
        const fullName = String(member.fullName || member.name || '').trim();
        const fields = {
            fullName,
            studentId,
            department: member.department,
            yearOfEntry: member.yearOfEntry,
            phone: member.phone
        };
        Object.entries(fields).forEach(([key, value]) => {
            dialog.querySelector(`[data-id-field="${key}"]`).textContent = String(value || '—');
        });
        dialog.querySelector('.digital-id-card-logo').src = logoUrl;
        dialog.querySelector('.digital-id-stamp img').src = logoUrl;
        const universityImage = dialog.querySelector('.digital-id-card-university-image');
        const universityFallback = dialog.querySelector('.digital-id-card-university-fallback');
        const logoCandidates = ['/frontend/ambo.png?v=20261223-card-redesign-5', 'ambo.png?v=20261223-card-redesign-5'];
        let logoCandidateIndex = 0;
        universityImage.onload = () => { universityFallback.hidden = true; };
        universityImage.onerror = () => {
            logoCandidateIndex += 1;
            if (logoCandidateIndex < logoCandidates.length) universityImage.src = logoCandidates[logoCandidateIndex];
            else universityFallback.hidden = false;
        };
        universityImage.src = logoCandidates[logoCandidateIndex];
        setPhoto(dialog, member.profilePic || member.photoUrl || member.profilePhoto || member.avatar || member.image || member.photo, fullName);

        const year = String(member.yearOfEntry || '').match(/\b(?:19|20)\d{2}\b/);
        dialog.querySelector('[data-id-validity]').textContent = year
            ? `VALIDITY: ${year[0]} – ${Number(year[0]) + 4}`
            : 'VALIDITY: Four years from year of entry';

        const barcodeText = dialog.querySelector('[data-id-barcode-text]');
        barcodeText.textContent = studentId || '—';
        renderBarcode(dialog.querySelector('.digital-id-barcode'), studentId);

        const qrImage = dialog.querySelector('.digital-id-qr-image');
        const qrFallback = dialog.querySelector('.digital-id-qr-fallback');
        qrImage.onload = () => {
            qrImage.style.display = 'block';
            qrFallback.style.display = 'none';
        };
        qrImage.onerror = () => {
            qrImage.style.display = 'none';
            qrFallback.style.display = 'grid';
        };
        const qrParams = new URLSearchParams({
            studentId,
            fullName: String(member.fullName || member.name || '').slice(0, 160),
            department: String(member.department || '').slice(0, 120),
            year: String(member.yearOfEntry || '').slice(0, 20),
            phone: String(member.phone || '').slice(0, 40),
            status: 'Member of AUWCMSJ'
        });
        const qrToken = sessionStorage.getItem('token') || '';
        if (qrToken) {
            try {
                const response = await fetch(`/api/id-qr-payload?studentId=${encodeURIComponent(studentId)}`, {
                    cache: 'no-store', headers: { Authorization: `Bearer ${qrToken}` }
                });
                if (response.ok) {
                    const signed = await response.json();
                    qrParams.set('payload', signed.payload);
                    qrParams.set('sig', signed.sig);
                }
            } catch (error) {
                console.warn('Signed ID QR payload unavailable; showing an unverified preview QR.', error);
            }
        }
        qrImage.src = `/api/public/id-qr?${qrParams.toString()}`;
    }

    async function refreshStatus(dialog, studentId) {
        const response = await fetch(`/api/public/verify-id?studentId=${encodeURIComponent(studentId)}`, {
            cache: 'no-store',
            headers: { 'Cache-Control': 'no-cache' }
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(result.message || `Verification failed (HTTP ${response.status}).`);
        }
        dialog.verification = {
            status: result.status,
            verifiedAt: result.verifiedAt
        };
        if (result.photoUrl) setPhoto(dialog, result.photoUrl, result.fullName);
    }

    function open(member) {
        const studentId = String(member?.studentId || member?.universityId || '').trim();
        if (!studentId) throw new Error('A student ID is required to display this card.');

        const dialog = getDialog();
        const cardMember = { ...member, studentId };
        populateDialog(dialog, cardMember);
        setSide(dialog, 'front');
        if (!dialog.open) dialog.showModal();
        if (dialog.refreshTimer) clearInterval(dialog.refreshTimer);

        const updateLiveStatus = () => refreshStatus(dialog, studentId).catch((error) => {
            console.warn('Digital ID status could not be refreshed:', error);
        });
        updateLiveStatus();
        dialog.refreshTimer = setInterval(() => {
            if (dialog.open) updateLiveStatus();
        }, 60 * 1000);
    }

    function printCard() {
        const dialog = document.getElementById(dialogId);
        if (!dialog?.open) return;
        dialog.dataset.printBothSides = 'true';
        document.body.classList.add('printing-digital-id');
        window.addEventListener('afterprint', () => {
            document.body.classList.remove('printing-digital-id');
            delete dialog.dataset.printBothSides;
        }, { once: true });
        window.print();
    }

    window.AUWCMSJDigitalId = { open };
})();
