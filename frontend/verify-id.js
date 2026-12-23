function safePhotoUrl(value) {
    const source = String(value || '').trim();
    if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(source)) return source;
    try { const url = new URL(source, window.location.origin); return ['http:', 'https:'].includes(url.protocol) ? url.href : ''; } catch { return ''; }
}

function renderMemberDetails(member, trust) {
    const heading = document.getElementById('verificationHeading');
    const message = document.getElementById('verificationMessage');
    const badge = document.getElementById('verificationMembershipBadge');
    const details = document.getElementById('verificationDetails');
    const values = { verificationName: member.fullName || member.name || '', verificationStudentId: member.studentId || '', verificationDepartment: member.department || '', verificationYear: member.yearOfEntry || member.year || '' };
    const hasDetails = Object.values(values).some(Boolean) || Boolean(member.phone || member.status) || trust === 'invalid';
    if (!hasDetails) return false;
    heading.textContent = trust === 'verified' ? 'Verified Member of AUWCMSJ' : trust === 'invalid' ? 'Invalid / Tampered QR Code' : 'Unverified Preview';
    message.textContent = trust === 'verified' ? 'Cryptographic signature and live membership record verified.' : trust === 'invalid' ? 'The QR signature is invalid, expired, revoked, or its contents were changed.' : 'Details are a preview only. This QR code was not cryptographically verified.';
    badge.textContent = heading.textContent;
    badge.hidden = false;
    badge.classList.toggle('is-verified', trust === 'verified');
    badge.classList.toggle('is-invalid', trust === 'invalid');
    Object.entries(values).forEach(([id, value]) => { document.getElementById(id).textContent = value || '—'; });
    const status = document.getElementById('verificationStatus');
    status.textContent = member.status || 'Member of AUWCMSJ';
    const phone = document.getElementById('verificationPhone');
    if (phone) phone.textContent = member.phone || '—';
    document.getElementById('verificationTime').textContent = trust === 'verified' && member.verifiedAt ? `Verified live at ${new Date(member.verifiedAt).toLocaleString()}` : '';
    const photo = document.getElementById('verificationPhoto');
    const photoUrl = safePhotoUrl(member.photoUrl);
    if (photoUrl) { photo.src = photoUrl; photo.style.display = 'block'; photo.onerror = () => { photo.style.display = 'none'; }; }
    details.hidden = false;
    return true;
}

async function verifyMemberId() {
    const params = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#\??/, ''));
    const getParam = (name) => params.get(name) || hashParams.get(name) || '';
    const studentId = (getParam('studentId') || getParam('id') || getParam('code')).trim();
    const fallback = { studentId, fullName: getParam('fullName') || getParam('name'), department: getParam('department'), year: getParam('year'), phone: getParam('phone'), status: getParam('status') };
    const heading = document.getElementById('verificationHeading');
    const message = document.getElementById('verificationMessage');
    const debug = document.getElementById('verificationDebug');
    if (!studentId) { heading.textContent = 'ID not found'; message.textContent = 'No member ID or details were provided.'; return; }
    const query = new URLSearchParams({ studentId });
    if (getParam('payload')) query.set('payload', getParam('payload'));
    if (getParam('sig')) query.set('sig', getParam('sig'));
    try {
        const response = await fetch(`/api/public/verify-id?${query}`, { cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } });
        const result = await response.json().catch(() => ({}));
        debug.hidden = false;
        debug.textContent = `Requested ID: ${studentId} · HTTP ${response.status}`;
        if (result.verified === true) { renderMemberDetails(result, 'verified'); return; }
        if (['invalid_signature', 'expired', 'revoked'].includes(result.reason)) { renderMemberDetails(fallback, 'invalid'); return; }
        renderMemberDetails(response.ok ? result : fallback, 'preview');
    } catch (error) {
        debug.hidden = false;
        debug.textContent = `Requested ID: ${studentId} · API unavailable`;
        renderMemberDetails(fallback, 'preview');
    }
}

verifyMemberId();
