const crypto = require('crypto');

function getBcryptRounds(env = process.env) {
    if (!env.BCRYPT_ROUNDS) return env.VERCEL ? 10 : 12;

    const rounds = Number(env.BCRYPT_ROUNDS);
    if (!Number.isInteger(rounds) || rounds < 10 || rounds > 12) {
        throw new Error('BCRYPT_ROUNDS must be an integer between 10 and 12.');
    }
    return rounds;
}

function createRawToken(bytes = 32) {
    return crypto.randomBytes(bytes).toString('hex');
}

function hashToken(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function isStrongPassword(password) {
    const value = String(password || '');
    if (value.length < 8) return false;
    return /[A-Za-z]/.test(value) && /\d/.test(value);
}

function sanitizeUser(user) {
    if (!user) return null;
    const plain = typeof user.toObject === 'function' ? user.toObject() : { ...user };
    if (plain.id) {
        plain._id = plain.id;
        delete plain.id;
    }
    delete plain.password;
    delete plain.registrationTokenHash;
    delete plain.tokenVersion;
    delete plain.__v;
    return plain;
}

function stripDangerousKeys(value) {
    if (Array.isArray(value)) {
        return value.map(stripDangerousKeys);
    }
    if (value && typeof value === 'object') {
        const clean = {};
        for (const [key, nested] of Object.entries(value)) {
            if (key.startsWith('$') || key.includes('.')) continue;
            clean[key] = stripDangerousKeys(nested);
        }
        return clean;
    }
    return value;
}

function sanitizeRequest(req, _res, next) {
    if (req.body && typeof req.body === 'object') {
        req.body = stripDangerousKeys(req.body);
    }
    next();
}

module.exports = {
    createRawToken,
    hashToken,
    getBcryptRounds,
    isStrongPassword,
    sanitizeUser,
    sanitizeRequest
};
