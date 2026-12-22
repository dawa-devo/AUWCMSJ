function safePhotoUrl(value) {
    const source = String(value || '').trim();
    if (/^data:image\/(?:png|jpe?g|webp);base64,/i.test(source)) return source;
    try {
        const url = new URL(source, window.location.origin);
        return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
    } catch {
        return '';
    }
}

async function verifyMemberId() {
    const params = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#\??/, ''));
    const studentId = (params.get('studentId') || params.get('id') || params.get('code') ||
        hashParams.get('studentId') || hashParams.get('id') || hashParams.get('code') || '').trim();
    const heading = document.getElementById('verificationHeading');
    const message = document.getElementById('verificationMessage');
    const debug = document.getElementById('verificationDebug');
    if (!studentId) {
        heading.textContent = 'ID not provided';
        message.textContent = 'Open the verification link printed on the AUWCMSJ membership card.';
        debug.hidden = false;
        debug.textContent = 'Requested ID: (missing) · HTTP 400';
        return;
    }

    try {
        const response = await fetch(`/api/public/verify-id?studentId=${encodeURIComponent(studentId)}`, {
            cache: 'no-store',
            headers: { 'Cache-Control': 'no-cache' }
        });
        const result = await response.json().catch(() => ({}));
        debug.hidden = false;
        debug.textContent = `Requested ID: ${studentId} · HTTP ${response.status}`;
        if (response.status === 404) {
            heading.textContent = 'ID not found';
            message.textContent = result.message || `No AUWCMSJ member record matches “${studentId}” (HTTP 404).`;
            return;
        }
        if (!response.ok) {
            throw new Error(result.message || `Verification failed (HTTP ${response.status}).`);
        }

        heading.textContent = result.status === 'ACTIVE' ? 'Membership verified' : 'Membership inactive';
        message.textContent = result.status === 'ACTIVE'
            ? 'This student ID matches an active AUWCMSJ member.'
            : 'This student ID matches a member record, but the membership is currently inactive.';
        document.getElementById('verificationName').textContent = result.fullName || '—';
        document.getElementById('verificationStudentId').textContent = result.studentId || '—';
        document.getElementById('verificationDepartment').textContent = result.department || '—';
        document.getElementById('verificationYear').textContent = result.yearOfEntry || '—';
        const status = document.getElementById('verificationStatus');
        status.textContent = result.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE';
        status.classList.toggle('is-active', result.status === 'ACTIVE');
        const verifiedAt = result.verifiedAt ? new Date(result.verifiedAt) : null;
        document.getElementById('verificationTime').textContent = verifiedAt && !Number.isNaN(verifiedAt.getTime())
            ? `Verified live at ${verifiedAt.toLocaleString()}`
            : 'Verification time unavailable';

        const photo = document.getElementById('verificationPhoto');
        const photoUrl = safePhotoUrl(result.photoUrl);
        if (photoUrl) {
            photo.src = photoUrl;
            photo.style.display = 'block';
            photo.onerror = () => { photo.style.display = 'none'; };
        }
        document.getElementById('verificationDetails').hidden = false;
    } catch (error) {
        heading.textContent = 'Verification unavailable';
        message.textContent = `${error.message || 'Membership status could not be checked. Please try again later.'} Requested ID: ${studentId}.`;
    }
}

verifyMemberId();
