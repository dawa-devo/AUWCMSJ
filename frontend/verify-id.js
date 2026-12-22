function safePhotoUrl(value) {
    const source = String(value || '').trim();
    if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(source)) return source;
    try {
        const url = new URL(source, window.location.origin);
        return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
    } catch { return ''; }
}

function renderMemberDetails(member, isLive) {
    const heading = document.getElementById('verificationHeading');
    const message = document.getElementById('verificationMessage');
    const badge = document.getElementById('verificationMembershipBadge');
    const details = document.getElementById('verificationDetails');
    const values = {
        verificationName: member.fullName || member.name || '',
        verificationStudentId: member.studentId || '',
        verificationDepartment: member.department || '',
        verificationYear: member.yearOfEntry || member.year || ''
    };
    const hasDetails = Object.values(values).some(Boolean) || Boolean(member.phone || member.status);
    if (!hasDetails) return false;
    heading.textContent = 'Member of AUWCMSJ';
    message.textContent = isLive ? 'Live membership record verified.' : 'Member details from the ID QR code.';
    badge.hidden = false;
    Object.entries(values).forEach(([id, value]) => { document.getElementById(id).textContent = value || '—'; });
    const status = document.getElementById('verificationStatus');
    status.textContent = member.status || 'Member of AUWCMSJ';
    status.classList.remove('is-active');
    const phone = document.getElementById('verificationPhone');
    if (phone) phone.textContent = member.phone || '—';
    const time = document.getElementById('verificationTime');
    time.textContent = isLive && member.verifiedAt ? `Verified live at ${new Date(member.verifiedAt).toLocaleString()}` : '';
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
    const fallback = {
        studentId,
        fullName: getParam('fullName') || getParam('name'),
        department: getParam('department'),
        year: getParam('year'),
        phone: getParam('phone'),
        status: getParam('status') || 'Member of AUWCMSJ'
    };
    const heading = document.getElementById('verificationHeading');
    const message = document.getElementById('verificationMessage');
    const debug = document.getElementById('verificationDebug');
    if (!studentId) {
        if (!renderMemberDetails(fallback, false)) {
            heading.textContent = 'ID not found';
            message.textContent = 'No member ID or details were provided.';
        }
        debug.hidden = false;
        debug.textContent = 'Requested ID: (missing) · HTTP 400';
        return;
    }
    try {
        const response = await fetch(`/api/public/verify-id?studentId=${encodeURIComponent(studentId)}`, { cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } });
        const result = await response.json().catch(() => ({}));
        debug.hidden = false;
        debug.textContent = `Requested ID: ${studentId} · HTTP ${response.status}`;
        if (response.ok && renderMemberDetails(result, true)) return;
        if (!renderMemberDetails(fallback, false)) {
            heading.textContent = 'ID not found';
            message.textContent = `No member details were available for ${studentId} (HTTP ${response.status}).`;
        }
    } catch (error) {
        debug.hidden = false;
        debug.textContent = `Requested ID: ${studentId} · API unavailable`;
        if (!renderMemberDetails(fallback, false)) {
            heading.textContent = 'ID not found';
            message.textContent = `No member details were available for ${studentId}. ${error.message || ''}`;
        }
    }
}

verifyMemberId();
