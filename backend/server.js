const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const express = require('express');
const compression = require('compression');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const QRCode = require('qrcode');
const multer = require('multer');
const { v2: cloudinary } = require('cloudinary');

const { createAuth } = require('./middleware/auth');
const connectDatabase = require('./middleware/database');
const { ensureAdminAccount } = require('./utils/admin-account');
const prisma = connectDatabase.prisma;
const {
    createRawToken,
    getBcryptRounds,
    hashToken,
    isStrongPassword,
    sanitizeUser,
    sanitizeRequest
} = require('./utils/security');

let ExcelJS;
try {
    ExcelJS = require('exceljs');
} catch (err) {
    ExcelJS = null;
    console.warn('Excel export is unavailable until backend dependencies are installed.');
}

const app = express();

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(compression());
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));

const configuredOrigins = String(process.env.CORS_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
const allowedOrigins = new Set([
    ...configuredOrigins,
    'https://auwcmsj.com.et',
    'https://auwcmsj-flax.vercel.app'
]);

app.use(cors({
    origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (allowedOrigins.has(origin)) return callback(null, true);
        return callback(new Error('Not allowed by CORS'));
    },
    credentials: true
}));

const frontendDir = path.resolve(__dirname, '../frontend');

let serveFrontend;
try {
    serveFrontend = express.static(frontendDir);
} catch (err) {
    console.error('Error configuring frontend static serving:', err);
}

if (serveFrontend) {
    app.use((req, res, next) => {
        try {
            serveFrontend(req, res, (err) => {
                if (err) {
                    console.error('Error serving frontend static file:', err);
                    return next(err);
                }
                return next();
            });
        } catch (err) {
            console.error('Error serving frontend static file:', err);
            next(err);
        }
    });
}

app.get('/', (req, res, next) => {
    try {
        res.sendFile(path.join(frontendDir, 'login.html'), (err) => {
            try {
                if (err) {
                    console.error('Error serving login.html:', err);
                    if (res.headersSent) return next(err);
                    return res.status(200).send('AUWCMS Server is Running. Please open /login.html');
                }
            } catch (callbackError) {
                console.error('Error handling login.html response:', callbackError);
                next(callbackError);
            }
        });
    } catch (err) {
        console.error('Error serving login.html:', err);
        if (res.headersSent) return next(err);
        res.status(200).send('AUWCMS Server is Running. Please open /login.html');
    }
});

const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '2h';
const BCRYPT_ROUNDS = getBcryptRounds();
const REGISTRATION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_RESOURCE_FILE_SIZE = 25 * 1024 * 1024;
const API_REQUEST_TIMEOUT_MS = 30000;
const SITE_SETTING_CACHE_TTL_MS = 2000;
const DEFAULT_CONTACT_EMAIL = 'auwcmsj@gmail.com';
const DEFAULT_CONTACT_PHONE = '+251712363603';
const DEFAULT_REGISTRATION_CLOSED_MESSAGE = 'Registration is currently closed by AUWCMSJ administration.';
const DEFAULT_ABOUT_CONTENT = {
    history: 'AUWCMSJ has served the Muslim community at Wollega University since 2015, fostering faith, learning, and fellowship.',
    mission: 'Our mission is to nurture students through Islamic values, academic excellence, and a supportive community.',
    services: 'AUWCMSJ supports students through religious learning, community activities, guidance, and opportunities to serve.',
    rules: 'Members are expected to uphold Islamic ethics, respect one another, care for the community, and follow Jemae guidance.'
};
const ABOUT_CONTENT_KEYS = Object.keys(DEFAULT_ABOUT_CONTENT);
const ALLOWED_ROLES = ['student', 'admin', 'teacher'];
const ALLOWED_STATUS = ['pending', 'active', 'blocked'];
const RESOURCE_FILE_TYPES = new Map([
    ['application/pdf', ['.pdf']],
    ['application/msword', ['.doc']],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', ['.docx']],
    ['image/jpeg', ['.jpg', '.jpeg']],
    ['image/png', ['.png']],
    ['image/gif', ['.gif']],
    ['image/webp', ['.webp']]
]);

app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    req.setTimeout(API_REQUEST_TIMEOUT_MS, () => {
        if (res.headersSent || res.writableEnded) return;
        res.status(504).json({
            error: 'REQUEST_TIMEOUT',
            message: 'The request took too long. Please try again.'
        });
    });
    next();
});

app.use(express.json({ limit: '2mb' }));
app.use(sanitizeRequest);

app.get('/health', (req, res) => res.send('OK'));

app.use('/api', connectDatabase);

let adminAccountInitialization;
function initializeAdminAccount() {
    if (!adminAccountInitialization) {
        adminAccountInitialization = ensureAdminAccount(prisma).catch((err) => {
            adminAccountInitialization = null;
            throw err;
        });
    }
    return adminAccountInitialization;
}

app.use('/api', async (req, res, next) => {
    try {
        await initializeAdminAccount();
        return next();
    } catch (err) {
        console.error('Admin account initialization failed:', err);
        return next();
    }
});

const resourceUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_RESOURCE_FILE_SIZE, files: 1, fields: 2 },
    fileFilter(req, file, callback) {
        const extensions = RESOURCE_FILE_TYPES.get(file.mimetype);
        const extension = path.extname(file.originalname).toLowerCase();
        if (!extensions || !extensions.includes(extension)) {
            const error = new Error('Upload a PDF, Word document, or supported image file.');
            error.status = 400;
            return callback(error);
        }
        return callback(null, true);
    }
});

function parseResourceUpload(req, res, next) {
    resourceUpload.single('file')(req, res, (err) => {
        if (!err) return next();
        const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
        return res.status(status).json({
            message: status === 413
                ? 'Resource files must be 25 MB or smaller.'
                : err.message || 'Resource upload could not be processed.'
        });
    });
}

function configureCloudinary() {
    const cloudName = String(process.env.CLOUDINARY_CLOUD_NAME || '').trim();
    const apiKey = String(process.env.CLOUDINARY_API_KEY || '').trim();
    const apiSecret = String(process.env.CLOUDINARY_API_SECRET || '').trim();
    if (!cloudName || !apiKey || !apiSecret) {
        const error = new Error('Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET.');
        error.status = 503;
        throw error;
    }
    cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret });
}

function uploadResourceToCloudinary(file) {
    configureCloudinary();
    const resourceType = file.mimetype.startsWith('image/') ? 'image' : 'raw';
    const extension = path.extname(file.originalname).toLowerCase();
    const publicId = `${crypto.randomBytes(16).toString('hex')}${resourceType === 'raw' ? extension : ''}`;

    return new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
            {
                folder: 'digital-library',
                public_id: publicId,
                resource_type: resourceType,
                access_mode: 'public'
            },
            (error, result) => {
                if (error) return reject(error);
                if (!result?.secure_url || !result.public_id) {
                    return reject(new Error('Cloudinary did not return a secure file URL and public ID.'));
                }
                return resolve(result);
            }
        );
        Readable.from([file.buffer]).pipe(stream);
    });
}

async function deleteCloudinaryResource(resource) {
    if (!resource.publicId) return;
    configureCloudinary();
    const result = await cloudinary.uploader.destroy(resource.publicId, {
        resource_type: resource.resourceType || 'raw',
        invalidate: true
    });
    if (result.result !== 'ok' && result.result !== 'not found') {
        throw new Error(`Cloudinary deletion returned "${result.result || 'no result'}".`);
    }
}

function createApiRateLimiter({ windowMs, max, message }) {
    return rateLimit({
        windowMs,
        max,
        skip: (req) => req.method === 'OPTIONS',
        standardHeaders: true,
        legacyHeaders: false,
        handler(req, res) {
            const resetTime = req.rateLimit?.resetTime;
            const retryAfterSeconds = resetTime instanceof Date
                ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
                : Math.max(1, Math.ceil(windowMs / 1000));
            res.setHeader('Retry-After', String(retryAfterSeconds));
            res.setHeader('X-AUWCMS-Error', 'RATE_LIMITED');
            res.status(429).json({
                error: 'RATE_LIMITED',
                message,
                retryAfterSeconds
            });
        }
    });
}

const loginLimiter = createApiRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    message: 'Too many sign-in attempts. Please wait before trying again.'
});

const registrationStartLimiter = createApiRateLimiter({
    windowMs: 15 * 60 * 1000,
    // Leave room for a shared campus NAT while damping automated bursts.
    max: 180,
    message: 'Too many registration attempts. Please wait before trying again.'
});

const registrationContinuationLimiter = createApiRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 600,
    message: 'Too many registration requests. Please wait before trying again.'
});

const registrationStatusLimiter = createApiRateLimiter({
    windowMs: 60 * 1000,
    max: 120,
    message: 'Registration status is being requested too often. Please try again shortly.'
});

const publicVerificationLimiter = createApiRateLimiter({
    windowMs: 60 * 1000,
    max: 120,
    message: 'ID verification is being requested too often. Please try again shortly.'
});

const User = prisma.user;
const ProgressEntry = prisma.progressEntry;
const SiteSetting = prisma.siteSetting;
const { authenticate, requireAdmin, requireActive, getJwtSecret } = createAuth(prisma);
const QR_SIGNING_SECRET = String(process.env.QR_SIGNING_SECRET || '').trim() || (() => {
    console.warn('QR_SIGNING_SECRET is unset; using an unsafe development-only fallback. Configure it before production.');
    return process.env.NODE_ENV === 'production' ? crypto.randomBytes(32).toString('hex') : 'auw-cmsj-development-only-qr-signing-secret';
})();
function createCompactQrSignature(studentId, expiresAt) {
    const expires = Math.floor(new Date(expiresAt).getTime() / 1000).toString(36);
    const signedBytes = crypto.createHmac('sha256', QR_SIGNING_SECRET).update(`${studentId}.${expires}`).digest('base64url');
    return `${expires}.${signedBytes}`;
}
function verifyCompactQrSignature(studentId, sig) {
    if (typeof sig !== 'string') return { valid: false };
    const match = /^([0-9a-z]+)\.([A-Za-z0-9_-]{43})$/.exec(sig);
    if (!match) return { valid: false };
    const expires = Number.parseInt(match[1], 36);
    if (!Number.isSafeInteger(expires)) return { valid: false };
    const expected = crypto.createHmac('sha256', QR_SIGNING_SECRET).update(`${studentId}.${match[1]}`).digest();
    let supplied;
    try { supplied = Buffer.from(match[2], 'base64url'); } catch { return { valid: false }; }
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return { valid: false };
    return { valid: true, expired: expires <= Math.floor(Date.now() / 1000) };
}
function verifyQrSignature(payload, sig) {
    if (typeof payload !== 'string' || typeof sig !== 'string') return false;
    const expected = crypto.createHmac('sha256', QR_SIGNING_SECRET).update(payload).digest();
    let supplied;
    try { supplied = Buffer.from(sig, 'base64url'); } catch { return false; }
    return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}
const siteSettingCache = globalThis.__auwcmSiteSettingCache ||
    (globalThis.__auwcmSiteSettingCache = {
        entries: new Map(),
        inFlight: new Map(),
        version: 0
    });

async function getSiteSettingValues(keys) {
    const normalizedKeys = [...new Set(keys)].sort();
    const cacheKey = normalizedKeys.join('\0');
    const cached = siteSettingCache.entries.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
        return cached.values;
    }

    const pending = siteSettingCache.inFlight.get(cacheKey);
    if (pending) return pending;

    const version = siteSettingCache.version;
    const query = SiteSetting.findMany({
        where: { key: { in: normalizedKeys } }
    }).then((settings) => {
        const values = new Map(settings.map((setting) => [setting.key, setting.value]));
        if (siteSettingCache.version === version) {
            siteSettingCache.entries.set(cacheKey, {
                values,
                expiresAt: Date.now() + SITE_SETTING_CACHE_TTL_MS
            });
        }
        return values;
    }).finally(() => {
        if (siteSettingCache.inFlight.get(cacheKey) === query) {
            siteSettingCache.inFlight.delete(cacheKey);
        }
    });
    siteSettingCache.inFlight.set(cacheKey, query);
    return query;
}

function invalidateSiteSettingCache() {
    siteSettingCache.version += 1;
    siteSettingCache.entries.clear();
    siteSettingCache.inFlight.clear();
}

function buildAdminSettingsPayload(user) {
    const plain = user && typeof user.toObject === 'function' ? user.toObject() : { ...(user || {}) };
    const profile = plain.profile || {};
    const preferences = plain.preferences || {};

    return {
        userId: String(plain.id || ''),
        name: String(plain.name || profile.fullName || '').trim(),
        fullName: String(profile.fullName || plain.name || '').trim(),
        phone: String(profile.phone || plain.phone || '').trim(),
        profileImage: String(profile.profileImage || plain.profilePic || '').trim(),
        role: plain.role || 'admin',
        status: plain.status || 'active',
        preferences: {
            registrationNotifications: Boolean(preferences.registrationNotifications ?? true),
            approvalNotifications: Boolean(preferences.approvalNotifications ?? true),
            systemNotifications: Boolean(preferences.systemNotifications ?? true),
            darkMode: Boolean(preferences.darkMode ?? false),
            compactSidebar: Boolean(preferences.compactSidebar ?? false)
        },
        system: {
            applicationName: 'AUWCMSJ',
            userRole: 'Admin',
            backendStatus: 'online',
            databaseStatus: 'connected',
            applicationVersion: String(process.env.APP_VERSION || '1.0.0').trim() || '1.0.0'
        }
    };
}

function buildUserSettingsPayload(user) {
    const plain = user && typeof user.toObject === 'function' ? user.toObject() : { ...(user || {}) };
    const profile = plain.profile || {};
    const preferences = plain.preferences || {};

    return {
        userId: String(plain.id || ''),
        fullName: String(profile.fullName || plain.name || '').trim(),
        name: String(plain.name || profile.fullName || '').trim(),
        phone: String(profile.phone || plain.phone || '').trim(),
        studentId: String(plain.studentId || '').trim(),
        department: String(plain.department || '').trim(),
        yearOfEntry: String(plain.yearOfEntry || '').trim(),
        profileImage: String(profile.profileImage || plain.profilePic || '').trim(),
        role: plain.role || 'student',
        status: plain.status || 'active',
        registrationDate: plain.createdAt ? new Date(plain.createdAt).toISOString() : null,
        preferences: {
            eventNotifications: Boolean(preferences.eventNotifications ?? true),
            resourceNotifications: Boolean(preferences.resourceNotifications ?? true),
            accountNotifications: Boolean(preferences.accountNotifications ?? true),
            systemNotifications: Boolean(preferences.systemNotifications ?? true),
            darkMode: Boolean(preferences.darkMode ?? false),
            compactSidebar: Boolean(preferences.compactSidebar ?? false),
            language: String(preferences.language || 'en').trim() || 'en'
        }
    };
}

let spamProtectionEnabled = false;

const Message = prisma.message;
const ContactEmergency = prisma.contactEmergency;
const Resource = prisma.resource;

function toApiRecord(record) {
    if (!record) return record;
    const { id, ...fields } = record;
    return { _id: id, ...fields };
}

async function getRegistrationSettings() {
    const values = await getSiteSettingValues(['registrationOpen', 'registrationClosedMessage']);
    const openValue = values.get('registrationOpen');
    const closedMessage = values.get('registrationClosedMessage');

    return {
        registrationOpen: openValue === undefined || openValue === 'true',
        closedMessage: typeof closedMessage === 'string' && closedMessage.trim()
            ? closedMessage
            : DEFAULT_REGISTRATION_CLOSED_MESSAGE
    };
}

function signUserToken(user) {
    return jwt.sign(
        {
            userId: String(user.id),
            studentId: user.studentId,
            role: String(user.role || '').toLowerCase(),
            tokenVersion: Number(user.tokenVersion || 0)
        },
        getJwtSecret(),
        { expiresIn: JWT_EXPIRES_IN }
    );
}

async function assertRegistrationToken(universityId, registrationToken) {
    const studentId = String(universityId || '').trim();
    const token = String(registrationToken || '').trim();
    if (!studentId || !token) {
        const error = new Error('Registration session is missing or expired. Please start from Step 1.');
        error.status = 401;
        throw error;
    }

    const user = await User.findUnique({ where: { studentId } });
    if (!user) {
        const error = new Error('No registration was found for this student ID. Please check the ID and try again.');
        error.status = 404;
        throw error;
    }
    if (user.status !== 'pending') {
        const error = new Error('This registration is no longer pending.');
        error.status = 403;
        throw error;
    }
    if (!user.registrationTokenHash || !user.registrationTokenExpires) {
        const error = new Error('Registration session is missing or expired. Please start from Step 1.');
        error.status = 401;
        throw error;
    }
    if (user.registrationTokenExpires.getTime() < Date.now()) {
        const error = new Error('Registration session expired. Please start from Step 1.');
        error.status = 401;
        throw error;
    }
    if (user.registrationTokenHash !== hashToken(token)) {
        const error = new Error('Invalid registration session.');
        error.status = 401;
        throw error;
    }
    return user;
}

async function countAdmins() {
    return User.count({ where: { role: 'admin' } });
}

app.post('/api/admin/resources', authenticate, requireAdmin, parseResourceUpload, async (req, res) => {
    if (!req.file) {
        return res.status(400).json({ message: 'Choose a PDF, Word document, or image file to upload.' });
    }

    const title = String(req.body.title || '').trim();
    if (!title) {
        return res.status(400).json({ message: 'Resource title is required.' });
    }

    let cloudAsset;
    try {
        cloudAsset = await uploadResourceToCloudinary(req.file);
        const newRes = await Resource.create({
            data: {
                title,
                category: String(req.body.category || '').trim(),
                fileName: String(req.file.originalname).replace(/^.*[\\/]/, '').slice(0, 255),
                fileUrl: cloudAsset.secure_url,
                publicId: cloudAsset.public_id,
                resourceType: cloudAsset.resource_type,
                mimeType: req.file.mimetype
            }
        });
        return res.status(201).json({ message: 'Resource uploaded successfully.', resource: toApiRecord(newRes) });
    } catch (err) {
        if (cloudAsset?.public_id) {
            try {
                await deleteCloudinaryResource({
                    publicId: cloudAsset.public_id,
                    resourceType: cloudAsset.resource_type
                });
            } catch (cleanupError) {
                console.error('Cloudinary cleanup failed after resource upload error:', cleanupError);
            }
        }
        console.error('Resource upload failed:', err);
        const status = err.status === 503 ? 503 : cloudAsset ? 500 : 502;
        return res.status(status).json({
            message: status === 503
                ? err.message
                : status === 502
                    ? 'The resource could not be uploaded to cloud storage.'
                    : 'The resource was uploaded but could not be saved.'
        });
    }
});

async function findResourcesWithUploadDates() {
    const resources = await Resource.findMany({ orderBy: { createdAt: 'desc' } });
    return resources.map((resource) => ({
        _id: resource.id,
        title: resource.title,
        category: resource.category,
        fileName: resource.fileName,
        fileUrl: resource.fileUrl,
        mimeType: resource.mimeType,
        createdAt: resource.createdAt,
        uploadedAt: resource.createdAt
    }));
}

app.get('/api/admin/resources', authenticate, requireAdmin, async (req, res) => {
    try {
        return res.json(await findResourcesWithUploadDates());
    } catch (err) {
        console.error('Admin resource list loading failed:', err);
        return res.status(500).json({ message: 'Resources could not be loaded.' });
    }
});

async function deleteResourceHandler(req, res) {
    let resource;
    try {
        resource = await Resource.findUnique({ where: { id: req.params.id } });
    } catch (err) {
        console.error('Resource lookup failed before deletion:', err);
        return res.status(500).json({ message: 'Resource could not be loaded for deletion.' });
    }
    if (!resource) return res.status(404).json({ message: 'Resource not found.' });

    try {
        await deleteCloudinaryResource(resource);
    } catch (err) {
        console.error('Cloudinary resource deletion failed:', err);
        return res.status(err.status || 502).json({
            message: err.status === 503
                ? err.message
                : 'Resource storage could not be deleted; the database record was retained.'
        });
    }

    try {
        await Resource.delete({ where: { id: resource.id } });
        return res.json({ message: 'Resource deleted successfully.' });
    } catch (err) {
        console.error('Resource database deletion failed after cloud file removal:', err);
        return res.status(500).json({
            message: 'The cloud file was deleted, but its database record could not be removed.'
        });
    }
}

app.delete(
    ['/api/admin/resources/:id', '/api/resources/:id'],
    authenticate,
    requireAdmin,
    deleteResourceHandler
);

app.get('/api/resources/:id/file', async (req, res) => {
    try {
        const resource = await Resource.findUnique({ where: { id: req.params.id } });
        if (!resource) return res.status(404).json({ message: 'Resource not found.' });
        if (!resource.publicId) {
            return res.status(404).json({ message: 'The file is unavailable in cloud storage.' });
        }

        const extension = path.extname(resource.fileName || resource.publicId).toLowerCase();
        const format = extension.slice(1);
        if (!format) {
            return res.status(404).json({ message: 'The file format is unavailable.' });
        }

        const resourceType = resource.resourceType === 'image' ? 'image' : 'raw';
        const download = req.query.download === '1';
        configureCloudinary();
        const signedUrl = cloudinary.utils.private_download_url(resource.publicId, format, {
            resource_type: resourceType,
            type: 'upload',
            attachment: download,
            expires_at: Math.floor(Date.now() / 1000) + 5 * 60
        });
        const cloudResponse = await fetch(signedUrl, { signal: AbortSignal.timeout(30000) });
        if (!cloudResponse.ok || !cloudResponse.body) {
            await cloudResponse.body?.cancel();
            console.error(`Cloudinary file delivery failed for resource ${resource.id}: HTTP ${cloudResponse.status}`);
            return res.status(502).json({ message: 'The resource file could not be retrieved from cloud storage.' });
        }

        const fileName = String(resource.fileName || `resource.${format}`).replace(/[\\/]/g, '_').replace(/[\r\n]/g, '_');
        const fallbackFileName = fileName.replace(/[^\x20-\x7E]|["\\]/g, '_');
        const encodedFileName = encodeURIComponent(fileName).replace(/[!'()*]/g, (character) => (
            `%${character.charCodeAt(0).toString(16).toUpperCase()}`
        ));
        const mimeType = [...RESOURCE_FILE_TYPES.entries()]
            .find(([, extensions]) => extensions.includes(extension))?.[0] || 'application/octet-stream';

        res.setHeader('Content-Type', mimeType);
        res.setHeader(
            'Content-Disposition',
            `${download ? 'attachment' : 'inline'}; filename="${fallbackFileName}"; filename*=UTF-8''${encodedFileName}`
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        await pipeline(Readable.fromWeb(cloudResponse.body), res);
    } catch (err) {
        console.error('Resource file delivery failed:', err);
        if (res.headersSent) return res.destroy(err);
        return res.status(err.status || 502).json({
            message: err.status === 503
                ? err.message
                : 'The resource file could not be delivered.'
        });
    }
});

app.get('/api/resources', authenticate, requireActive, async (req, res) => {
    try {
        return res.json(await findResourcesWithUploadDates());
    } catch (err) {
        console.error('Resource list loading failed:', err);
        return res.status(500).json({ message: 'Resources could not be loaded.' });
    }
});

app.post('/api/register-step1', registrationStartLimiter, async (req, res) => {
    const startedAt = Date.now();
    try {
        const registrationSettings = await getRegistrationSettings();
        if (!registrationSettings.registrationOpen) {
            return res.status(403).json({ message: registrationSettings.closedMessage });
        }

        const universityId = String(req.body.universityId || '').trim();
        const fullName = String(req.body.fullName || '').trim();
        const gender = String(req.body.gender || '').trim();
        const department = String(req.body.department || '').trim();
        const yearOfEntry = String(req.body.year || req.body.yearOfEntry || '').trim();
        const phone = String(req.body.phone || '').trim();

        if (!universityId || !fullName || !phone) {
            return res.status(400).json({ message: 'Error: Full name, university ID, and phone are required.' });
        }
        if (universityId.length > 80 || fullName.length > 160 || phone.length > 40) {
            return res.status(400).json({ message: 'One or more registration fields are too long.' });
        }

        const registrationToken = createRawToken(24);
        // Pending accounts cannot authenticate; Step 2 replaces this random placeholder.
        const placeholderPassword = createRawToken(32);

        await User.create({
            data: {
                studentId: universityId,
                name: fullName,
                gender: gender === 'Male' || gender === 'Female' ? gender : '',
                department,
                yearOfEntry,
                phone,
                password: placeholderPassword,
                status: 'pending',
                role: 'student',
                registrationTokenHash: hashToken(registrationToken),
                registrationTokenExpires: new Date(Date.now() + REGISTRATION_TTL_MS)
            }
        });
        const durationMs = Date.now() - startedAt;
        if (durationMs >= 1000) {
            console.warn(`[REGISTER STEP1] Slow request durationMs=${durationMs}`);
        }
        return res.status(200).json({ message: 'Step 1 saved!', registrationToken });
    } catch (err) {
        if (err.code === 'P2002') {
            return res.status(409).json({ message: 'This university ID is already registered.' });
        }
        const durationMs = Date.now() - startedAt;
        console.error(`[REGISTER STEP1] Failed durationMs=${durationMs} code=${err.code || 'unknown'}`);
        return res.status(500).json({ message: 'Registration could not be saved. Please try again.' });
    }
});

app.post('/api/register-step2', registrationContinuationLimiter, async (req, res) => {
    console.info('[REGISTER STEP2] Request received');
    try {
        const registrationSettings = await getRegistrationSettings();
        if (!registrationSettings.registrationOpen) {
            return res.status(403).json({ error: registrationSettings.closedMessage });
        }

        const data = req.body || {};
        if (!data.universityId) {
            return res.status(400).json({ error: 'Student ID was not found. Please return to Step 1 and try again.' });
        }

        const registrationFields = ['eName', 'ePhone', 'eRel', 'fName', 'fPhone', 'fRel'];
        if (registrationFields.some((field) => String(data[field] || '').length > 160)) {
            return res.status(400).json({ error: 'Emergency contact fields are too long.' });
        }
        if (!data.eName || !data.ePhone || !data.fName || !data.fPhone) {
            return res.status(400).json({ error: 'Emergency and family contact names and phone numbers are required.' });
        }

        console.info('[REGISTER STEP2] Registration data validated');
        const updatedUser = await assertRegistrationToken(data.universityId, data.registrationToken);

        const generatedPassword = cryptoRandomPassword();
        const hashedPw = await bcrypt.hash(generatedPassword, 10);
        const universityId = String(data.universityId).trim();
        const contactData = {
            eName: data.eName || '',
            ePhone: data.ePhone || '',
            eRel: data.eRel || '',
            fName: data.fName || '',
            fPhone: data.fPhone || '',
            fRel: data.fRel || ''
        };
        await prisma.$transaction([
            User.update({
                where: { id: updatedUser.id },
                data: { password: hashedPw, ...contactData }
            }),
            ContactEmergency.upsert({
                where: { universityId },
                update: contactData,
                create: {
                    universityId,
                    ...contactData
                }
            })
        ]);

        console.info('[REGISTER STEP2] User data saved');
        return res.status(200).json({
            message: 'Registration completed. Save your generated password to log in after admin approval.',
            registrationComplete: true,
            studentId: updatedUser.studentId,
            generatedPassword
        });
    } catch (err) {
        const status = Number(err.status) >= 400 && Number(err.status) < 600 ? Number(err.status) : 500;
        console.error(`[REGISTER STEP2] Failed status=${status}`);
        return res.status(status).json({ error: status === 500 ? 'Registration could not be completed because of a server error.' : err.message });
    }
});

function cryptoRandomPassword() {
    return String(crypto.randomInt(10000, 100000));
}

app.post('/api/skills', registrationContinuationLimiter, async (req, res) => {
    try {
        const registrationSettings = await getRegistrationSettings();
        if (!registrationSettings.registrationOpen) {
            return res.status(403).json({ message: registrationSettings.closedMessage });
        }

        const { universityId, academicSkill, spiritualSkill, contribution, registrationToken } = req.body || {};
        if (!universityId) {
            return res.status(400).json({ message: 'University ID is required.' });
        }

        const user = await assertRegistrationToken(universityId, registrationToken);
        if ([academicSkill, spiritualSkill, contribution].some((value) => String(value || '').length > 4000)) {
            return res.status(400).json({ message: 'Skill details are too long.' });
        }
        await User.update({
            where: { id: user.id },
            data: {
                academicSkill: academicSkill || '',
                spiritualSkill: spiritualSkill || '',
                contribution: contribution || ''
            }
        });

        res.status(200).json({ message: 'Skills saved successfully.' });
    } catch (err) {
        res.status(err.status || 500).json({ message: err.message });
    }
});

app.post('/api/login', loginLimiter, async (req, res) => {
    try {
        const studentId = String(req.body.studentId || req.body.identifier || '').trim();
        const password = String(req.body.password || '');

        if (!studentId || !password) {
            return res.status(400).json({ message: 'Student ID and password are required.' });
        }

        const user = await User.findUnique({
            where: { studentId },
            select: { id: true, studentId: true, name: true, role: true, status: true, password: true, tokenVersion: true }
        });
        if (!user) return res.status(400).json({ message: 'Student ID was not found.' });
        if (user.status === 'blocked') return res.status(403).json({ message: 'This account is blocked.' });
        if (user.status !== 'active') return res.status(403).json({ message: 'Wait for admin approval!' });

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) return res.status(400).json({ message: 'Incorrect password. Please try again.' });

        const token = signUserToken(user);
        res.json({
            message: 'Success',
            name: user.name,
            role: String(user.role || '').toLowerCase(),
            studentId: user.studentId,
            token
        });
    } catch (err) {
        console.error('Login failed:', err);
        if (err.message === 'JWT_SECRET is not configured.') {
            return res.status(503).json({ message: 'Login service is not configured. Please contact an administrator.' });
        }
        res.status(500).json({ message: 'Server Error' });
    }
});

app.post('/api/logout', authenticate, async (req, res) => {
    try {
        await User.update({
            where: { id: req.user.id },
            data: { tokenVersion: { increment: 1 } }
        });
        res.json({ message: 'Logged out successfully.' });
    } catch (err) {
        res.status(500).json({ message: 'Could not log out securely.' });
    }
});

app.get('/api/user/me', authenticate, async (req, res) => {
    try {
        const select = req.query.view === 'admin'
            ? { id: true, role: true, status: true }
            : req.query.view === 'dashboard'
                ? {
                    id: true, name: true, studentId: true, profilePic: true, role: true,
                    status: true, department: true, yearOfEntry: true, phone: true
                }
                : {
                    id: true, name: true, studentId: true, profilePic: true, role: true,
                    status: true, profile: true, preferences: true, department: true,
                    yearOfEntry: true, phone: true, createdAt: true
                };
        const user = await User.findUnique({
            where: { id: req.user.id },
            select
        });
        if (!user) {
            return res.status(404).json({ message: 'User not found.' });
        }
        res.json(toApiRecord(user));
    } catch (err) {
        res.status(500).json({ message: 'User profile could not be loaded.' });
    }
});

app.get('/api/user/settings', authenticate, async (req, res) => {
    try {
        const user = await User.findUnique({ where: { id: req.user.id } });
        if (!user) {
            return res.status(404).json({ message: 'User not found.' });
        }

        res.json({
            message: 'User settings loaded successfully.',
            settings: buildUserSettingsPayload(user)
        });
    } catch (err) {
        res.status(500).json({ message: 'User settings could not be loaded.' });
    }
});

app.put('/api/user/settings/profile', authenticate, async (req, res) => {
    try {
        const user = await User.findUnique({ where: { id: req.user.id } });
        if (!user) {
            return res.status(404).json({ message: 'User not found.' });
        }

        const fullName = String(req.body.fullName || user.profile?.fullName || user.name || '').trim();
        const phone = String(req.body.phone || user.profile?.phone || user.phone || '').trim();
        const department = String(req.body.department || user.department || '').trim();
        const yearOfEntry = String(req.body.yearOfEntry || user.yearOfEntry || '').trim();
        const profileImage = String(req.body.profileImage || req.body.profilePic || user.profile?.profileImage || user.profilePic || '').trim();

        if (!fullName) {
            return res.status(400).json({ message: 'Full name is required.' });
        }
        if (profileImage && !profileImage.startsWith('data:image/') && !/^https?:\/\//i.test(profileImage)) {
            return res.status(400).json({ message: 'Profile image must be a valid image URL or base64 image.' });
        }

        let updatedUser = user;
        if (user.role !== 'admin') {
            updatedUser = await User.update({
                where: { id: user.id },
                data: {
                    name: fullName,
                    phone,
                    department,
                    yearOfEntry,
                    profilePic: profileImage || user.profilePic || '',
                    profile: {
                        ...(user.profile || {}),
                        fullName,
                        phone,
                        profileImage: profileImage || user.profile?.profileImage || user.profilePic || ''
                    }
                }
            });
        }

        res.json({
            message: 'Profile updated successfully.',
            settings: buildUserSettingsPayload(updatedUser)
        });
    } catch (err) {
        res.status(500).json({ message: 'Profile could not be updated.' });
    }
});

app.put('/api/user/settings/password', authenticate, async (req, res) => {
    try {
        const currentPassword = String(req.body.currentPassword || '');
        const newPassword = String(req.body.newPassword || '');
        const confirmPassword = String(req.body.confirmPassword || '');

        if (!currentPassword || !newPassword || !confirmPassword) {
            return res.status(400).json({ message: 'Current password, new password, and confirm password are required.' });
        }
        if (newPassword !== confirmPassword) {
            return res.status(400).json({ message: 'Passwords do not match.' });
        }
        if (!isStrongPassword(newPassword)) {
            return res.status(400).json({ message: 'Password does not meet security requirements.' });
        }

        const user = await User.findUnique({ where: { id: req.user.id } });
        if (!user) {
            return res.status(404).json({ message: 'User not found.' });
        }

        const isMatch = await bcrypt.compare(currentPassword, user.password);
        if (!isMatch) {
            return res.status(400).json({ message: 'Incorrect current password.' });
        }

        const updatedUser = await User.update({
            where: { id: user.id },
            data: {
                password: await bcrypt.hash(newPassword, BCRYPT_ROUNDS),
                tokenVersion: { increment: 1 }
            }
        });

        const token = signUserToken(updatedUser);
        res.json({ message: 'Password changed successfully.', token });
    } catch (err) {
        res.status(500).json({ message: 'Password could not be changed.' });
    }
});

app.put('/api/user/settings/notifications', authenticate, async (req, res) => {
    try {
        const user = await User.findUnique({ where: { id: req.user.id } });
        if (!user) {
            return res.status(404).json({ message: 'User not found.' });
        }

        const previous = user.preferences || {};
        const preferences = {
            ...previous,
            eventNotifications: Boolean(req.body.eventNotifications ?? previous.eventNotifications ?? true),
            resourceNotifications: Boolean(req.body.resourceNotifications ?? previous.resourceNotifications ?? true),
            accountNotifications: Boolean(req.body.accountNotifications ?? previous.accountNotifications ?? true),
            systemNotifications: Boolean(req.body.systemNotifications ?? previous.systemNotifications ?? true),
            language: String(req.body.language || previous.language || 'en').trim() || 'en'
        };
        const updatedUser = await User.update({ where: { id: user.id }, data: { preferences } });

        res.json({
            message: 'Notification settings updated successfully.',
            settings: buildUserSettingsPayload(updatedUser)
        });
    } catch (err) {
        res.status(500).json({ message: 'Notification settings could not be updated.' });
    }
});

app.put('/api/user/settings/appearance', authenticate, async (req, res) => {
    try {
        const user = await User.findUnique({ where: { id: req.user.id } });
        if (!user) {
            return res.status(404).json({ message: 'User not found.' });
        }

        const previous = user.preferences || {};
        const preferences = {
            ...previous,
            darkMode: Boolean(req.body.darkMode ?? previous.darkMode ?? false),
            compactSidebar: Boolean(req.body.compactSidebar ?? previous.compactSidebar ?? false)
        };
        const updatedUser = await User.update({ where: { id: user.id }, data: { preferences } });

        res.json({
            message: 'Appearance settings updated successfully.',
            settings: buildUserSettingsPayload(updatedUser)
        });
    } catch (err) {
        res.status(500).json({ message: 'Appearance settings could not be updated.' });
    }
});

app.put('/api/user/settings/language', authenticate, async (req, res) => {
    try {
        const user = await User.findUnique({ where: { id: req.user.id } });
        if (!user) {
            return res.status(404).json({ message: 'User not found.' });
        }

        const language = String(req.body.language || '').trim().toLowerCase();
        if (!['en', 'om'].includes(language)) {
            return res.status(400).json({ message: 'Language preference is invalid.' });
        }

        const previous = user.preferences || {};
        const preferences = {
            ...previous,
            language
        };
        const updatedUser = await User.update({ where: { id: user.id }, data: { preferences } });

        res.json({
            message: 'Language preference updated successfully.',
            settings: buildUserSettingsPayload(updatedUser)
        });
    } catch (err) {
        res.status(500).json({ message: 'Language preference could not be updated.' });
    }
});

app.get('/api/admin/settings', authenticate, requireAdmin, async (req, res) => {
    try {
        const user = await User.findUnique({ where: { id: req.user.id } });
        if (!user) {
            return res.status(404).json({ message: 'Admin user not found.' });
        }
        res.json({
            message: 'Settings loaded successfully.',
            settings: buildAdminSettingsPayload(user)
        });
    } catch (err) {
        res.status(500).json({ message: 'Admin settings could not be loaded.' });
    }
});

app.get('/api/admin/settings/registration', authenticate, requireAdmin, async (req, res) => {
    try {
        res.json(await getRegistrationSettings());
    } catch (err) {
        console.error('Admin registration settings load error:', err);
        res.status(500).json({ message: 'Registration settings could not be loaded.' });
    }
});

app.put('/api/admin/settings/registration', authenticate, requireAdmin, async (req, res) => {
    try {
        const { registrationOpen, closedMessage } = req.body || {};
        if (typeof registrationOpen !== 'boolean') {
            return res.status(400).json({ message: 'Registration status must be open or closed.' });
        }
        if (closedMessage !== undefined && typeof closedMessage !== 'string') {
            return res.status(400).json({ message: 'The closed registration message must be text.' });
        }

        const message = String(closedMessage || '').trim();
        if (message.length > 500) {
            return res.status(400).json({ message: 'The closed registration message must be 500 characters or fewer.' });
        }
        const savedMessage = message || DEFAULT_REGISTRATION_CLOSED_MESSAGE;

        await prisma.$transaction([
            SiteSetting.upsert({
                where: { key: 'registrationOpen' },
                update: { value: String(registrationOpen) },
                create: { key: 'registrationOpen', value: String(registrationOpen) }
            }),
            SiteSetting.upsert({
                where: { key: 'registrationClosedMessage' },
                update: { value: savedMessage },
                create: { key: 'registrationClosedMessage', value: savedMessage }
            })
        ]);
        invalidateSiteSettingCache();
        res.json({
            message: 'Registration settings saved successfully.',
            registrationOpen,
            closedMessage: savedMessage
        });
    } catch (err) {
        console.error('Admin registration settings update error:', err);
        res.status(500).json({ message: 'Registration settings could not be saved.' });
    }
});

app.get('/api/public/registration-status', registrationStatusLimiter, async (req, res) => {
    try {
        res.json(await getRegistrationSettings());
    } catch (err) {
        console.error('Public registration status load error:', err);
        res.status(500).json({ message: 'Registration status could not be loaded.' });
    }
});

app.get('/api/id-qr-payload', authenticate, requireAdmin, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const studentId = String(req.query.studentId || '').trim();
    if (!studentId || studentId.length > 80) return res.status(400).json({ message: 'A valid member ID is required.' });
    try {
        const rows = await prisma.$queryRaw`SELECT studentId, status FROM User WHERE LOWER(TRIM(studentId)) = LOWER(${studentId}) OR LOWER(TRIM(_id)) = LOWER(${studentId}) LIMIT 1`;
        const user = rows[0];
        if (!user) return res.status(404).json({ message: 'Member ID was not found.' });
        const expiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
        const sig = createCompactQrSignature(user.studentId, expiresAt);
        return res.json({ sig, expiresAt, cardVersion: 1 });
    } catch (err) {
        console.error('Signed ID payload generation error:', err);
        return res.status(500).json({ message: 'A signed ID payload could not be generated.' });
    }
});

const verifyPublicMemberId = async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    let routeStudentId = '';
    try {
        routeStudentId = req.params.studentId ? decodeURIComponent(req.params.studentId) : '';
    } catch {
        return res.status(400).json({ message: 'Member ID contains invalid URL encoding.' });
    }
    let studentId = String(req.query.studentId || routeStudentId || '').trim();
    let signatureReason = 'invalid_signature';
    const hasSignature = Boolean(req.query.sig || req.query.payload);
    if (hasSignature) {
        try {
            const encoded = String(req.query.payload || '');
            const signature = String(req.query.sig || '');
            if (encoded) {
                if (!verifyQrSignature(encoded, signature)) return res.status(200).json({ verified: false, reason: 'invalid_signature' });
                const signedPayload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
                if (!signedPayload || String(signedPayload.studentId || '').trim() !== studentId) return res.json({ verified: false, reason: 'invalid_signature' });
                if (!Number.isFinite(Date.parse(signedPayload.expiresAt)) || Date.parse(signedPayload.expiresAt) <= Date.now()) return res.json({ verified: false, reason: 'expired' });
            } else {
                const signed = verifyCompactQrSignature(studentId, signature);
                if (!signed.valid) return res.json({ verified: false, reason: 'invalid_signature' });
                if (signed.expired) return res.json({ verified: false, reason: 'expired' });
            }
        } catch { return res.json({ verified: false, reason: 'invalid_signature' }); }
    }
    if (!studentId || studentId.length > 80) {
        return res.status(400).json({ message: 'A valid member ID is required.' });
    }

    try {
        const rows = await prisma.$queryRaw`
            SELECT studentId, name, department, yearOfEntry, status, profilePic
            FROM User
            WHERE LOWER(TRIM(studentId)) = LOWER(${studentId})
               OR LOWER(TRIM(_id)) = LOWER(${studentId})
            LIMIT 1
        `;
        const user = rows[0] || null;
        if (!user) {
            return res.status(200).json({ verified: false, reason: 'not_found' });
        }

        if (hasSignature && user.status !== 'active') return res.json({ verified: false, reason: 'revoked' });

        return res.json({
            verified: hasSignature,
            reason: hasSignature ? 'valid' : signatureReason,
            studentId: user.studentId,
            fullName: user.name,
            department: user.department,
            yearOfEntry: user.yearOfEntry,
            status: user.status === 'active' ? 'ACTIVE' : 'INACTIVE',
            photoUrl: user.profilePic || '',
            verifiedAt: new Date().toISOString()
        });
    } catch (err) {
        console.error('Public ID verification error:', err);
        return res.status(500).json({ message: 'ID verification could not be completed.' });
    }
};

app.get('/api/public/verify-id', publicVerificationLimiter, verifyPublicMemberId);
app.get('/api/public/verify-id/:studentId', publicVerificationLimiter, verifyPublicMemberId);
app.get('/api/verify-id', publicVerificationLimiter, verifyPublicMemberId);

app.get('/api/public/id-qr', publicVerificationLimiter, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const studentId = String(req.query.studentId || '').trim();
    if (!studentId || studentId.length > 80) {
        return res.status(400).json({ message: 'A valid member ID is required.' });
    }

    try {
        const verificationUrl = new URL(
            '/verify-id.html',
            process.env.PUBLIC_SITE_URL || 'https://auwcmsj.com.et'
        );
        verificationUrl.searchParams.set('studentId', studentId);
        for (const key of ['sig']) {
            const value = String(req.query[key] || '').trim();
            if (value) verificationUrl.searchParams.set(key, value);
        }
        const image = await QRCode.toBuffer(verificationUrl.toString(), {
            type: 'png',
            errorCorrectionLevel: 'M',
            margin: 4,
            width: 512,
            color: { dark: '#000000', light: '#ffffff' }
        });
        return res.type('png').send(image);
    } catch (err) {
        console.error('Digital ID QR generation error:', err);
        return res.status(500).json({ message: 'The ID verification QR code could not be generated.' });
    }
});

app.get('/api/settings/contact', async (req, res) => {
    try {
        const settings = await getSiteSettingValues(['contactPhone']);
        res.json({
            email: DEFAULT_CONTACT_EMAIL,
            phone: settings.get('contactPhone') || DEFAULT_CONTACT_PHONE
        });
    } catch (err) {
        console.error('Public contact settings load error:', err);
        res.status(500).json({ message: 'Contact information could not be loaded.' });
    }
});

app.get('/api/about', async (req, res) => {
    try {
        const savedValues = await getSiteSettingValues(ABOUT_CONTENT_KEYS.map((key) => `about_${key}`));
        const about = Object.fromEntries(ABOUT_CONTENT_KEYS.map((key) => {
            const value = savedValues.get(`about_${key}`);
            return [key, typeof value === 'string' && value.trim() ? value : DEFAULT_ABOUT_CONTENT[key]];
        }));
        res.json(about);
    } catch (err) {
        console.error('Public About content load error:', err);
        res.status(500).json({ message: 'About content could not be loaded.' });
    }
});

app.put('/api/admin/about', authenticate, requireAdmin, async (req, res) => {
    try {
        const entries = Object.entries(req.body || {});
        if (entries.length === 0 || entries.some(([key]) => !ABOUT_CONTENT_KEYS.includes(key))) {
            return res.status(400).json({ message: 'Provide one or more valid About sections to save.' });
        }

        const updates = [];
        for (const [key, value] of entries) {
            if (typeof value !== 'string') {
                return res.status(400).json({ message: `The ${key} content must be text.` });
            }
            if (value.length > 20000) {
                return res.status(400).json({ message: `The ${key} content must be 20,000 characters or fewer.` });
            }
            updates.push(SiteSetting.upsert({
                where: { key: `about_${key}` },
                update: { value },
                create: { key: `about_${key}`, value }
            }));
        }

        await prisma.$transaction(updates);
        invalidateSiteSettingCache();
        const savedValues = await getSiteSettingValues(ABOUT_CONTENT_KEYS.map((key) => `about_${key}`));
        const about = Object.fromEntries(ABOUT_CONTENT_KEYS.map((key) => {
            const value = savedValues.get(`about_${key}`);
            return [key, typeof value === 'string' && value.trim() ? value : DEFAULT_ABOUT_CONTENT[key]];
        }));
        res.json({ message: 'About content saved successfully.', about });
    } catch (err) {
        console.error('Admin About content update error:', err);
        res.status(500).json({ message: 'About content could not be saved.' });
    }
});

app.put('/api/admin/settings/contact', authenticate, requireAdmin, async (req, res) => {
    try {
        const phone = String(req.body.phone || '').trim();
        if (!phone) {
            return res.status(400).json({ message: 'Contact phone number is required.' });
        }
        if (phone.length > 40) {
            return res.status(400).json({ message: 'Contact phone number must be 40 characters or fewer.' });
        }

        const setting = await SiteSetting.upsert({
            where: { key: 'contactPhone' },
            update: { value: phone },
            create: { key: 'contactPhone', value: phone }
        });
        invalidateSiteSettingCache();
        res.json({
            message: 'Contact information saved successfully.',
            contact: { email: DEFAULT_CONTACT_EMAIL, phone: setting.value }
        });
    } catch (err) {
        console.error('Admin contact settings update error:', err);
        res.status(500).json({ message: 'Contact information could not be saved.' });
    }
});

app.put('/api/admin/settings/profile', authenticate, requireAdmin, async (req, res) => {
    try {
        const user = await User.findUnique({ where: { id: req.user.id } });
        if (!user) {
            return res.status(404).json({ message: 'Admin user not found.' });
        }

        const fullName = String(req.body.fullName || req.body.name || user.profile?.fullName || user.name || '').trim();
        const phone = String(req.body.phone || user.profile?.phone || user.phone || '').trim();
        const profileImage = String(req.body.profileImage || req.body.profilePic || user.profile?.profileImage || user.profilePic || '').trim();

        if (!fullName) {
            return res.status(400).json({ message: 'Admin full name is required.' });
        }
        if (profileImage && !profileImage.startsWith('data:image/') && !/^https?:\/\//i.test(profileImage)) {
            return res.status(400).json({ message: 'Profile image must be a valid image URL or base64 image.' });
        }

        const nextProfile = {
            ...(user.profile || {}),
            fullName,
            phone,
            profileImage
        };

        const updateData = {
            name: fullName,
            phone,
            profilePic: profileImage,
            profile: nextProfile,
            ...(phone || !user.phone ? {} : {})
        };

        const updatedUser = await User.update({
            where: { id: req.user.id },
            data: updateData
        });
        res.json({
            message: 'Profile updated successfully.',
            settings: buildAdminSettingsPayload(updatedUser)
        });
    } catch (err) {
        res.status(500).json({ message: 'Profile could not be updated.' });
    }
});

app.put('/api/admin/settings/password', authenticate, requireAdmin, async (req, res) => {
    try {
        const currentPassword = String(req.body.currentPassword || '');
        const newPassword = String(req.body.newPassword || '');
        const confirmPassword = String(req.body.confirmPassword || '');

        if (!currentPassword || !newPassword || !confirmPassword) {
            return res.status(400).json({ message: 'Current password, new password, and confirm password are required.' });
        }
        if (newPassword !== confirmPassword) {
            return res.status(400).json({ message: 'New password and confirm password do not match.' });
        }
        if (!isStrongPassword(newPassword)) {
            return res.status(400).json({ message: 'New password must be at least 8 characters and include a letter and a number.' });
        }

        const user = await User.findUnique({ where: { id: req.user.id } });
        if (!user) {
            return res.status(404).json({ message: 'Admin user not found.' });
        }

        const isMatch = await bcrypt.compare(currentPassword, user.password);
        if (!isMatch) {
            return res.status(400).json({ message: 'Current password is incorrect.' });
        }

        const updatedUser = await User.update({
            where: { id: user.id },
            data: {
                password: await bcrypt.hash(newPassword, BCRYPT_ROUNDS),
                tokenVersion: { increment: 1 }
            }
        });

        const token = signUserToken(updatedUser);
        res.json({ message: 'Password changed successfully.', token });
    } catch (err) {
        res.status(500).json({ message: 'Password could not be changed.' });
    }
});

app.put('/api/admin/settings/notifications', authenticate, requireAdmin, async (req, res) => {
    try {
        const user = await User.findUnique({ where: { id: req.user.id } });
        if (!user) {
            return res.status(404).json({ message: 'Admin user not found.' });
        }

        const preferences = user.preferences || {};
        const updates = {
            registrationNotifications: Boolean(req.body.registrationNotifications ?? preferences.registrationNotifications ?? true),
            approvalNotifications: Boolean(req.body.approvalNotifications ?? preferences.approvalNotifications ?? true),
            systemNotifications: Boolean(req.body.systemNotifications ?? preferences.systemNotifications ?? true)
        };

        const nextPreferences = {
            ...preferences,
            ...updates
        };
        const updatedUser = await User.update({
            where: { id: user.id },
            data: { preferences: nextPreferences }
        });

        res.json({
            message: 'Notification settings updated.',
            settings: buildAdminSettingsPayload(updatedUser)
        });
    } catch (err) {
        res.status(500).json({ message: 'Notification settings could not be updated.' });
    }
});

app.put('/api/admin/settings/appearance', authenticate, requireAdmin, async (req, res) => {
    try {
        const user = await User.findUnique({ where: { id: req.user.id } });
        if (!user) {
            return res.status(404).json({ message: 'Admin user not found.' });
        }

        const preferences = user.preferences || {};
        const nextPreferences = {
            ...preferences,
            darkMode: Boolean(req.body.darkMode ?? preferences.darkMode ?? false),
            compactSidebar: Boolean(req.body.compactSidebar ?? preferences.compactSidebar ?? false)
        };

        const updatedUser = await User.update({
            where: { id: user.id },
            data: { preferences: nextPreferences }
        });

        res.json({
            message: 'Appearance settings updated.',
            settings: buildAdminSettingsPayload(updatedUser)
        });
    } catch (err) {
        res.status(500).json({ message: 'Appearance settings could not be updated.' });
    }
});

app.put('/api/admin/settings/logout-all-sessions', authenticate, requireAdmin, async (req, res) => {
    try {
        const user = await User.findUnique({ where: { id: req.user.id } });
        if (!user) {
            return res.status(404).json({ message: 'Admin user not found.' });
        }

        await User.update({
            where: { id: user.id },
            data: { tokenVersion: { increment: 1 } }
        });

        res.json({ message: 'All sessions were logged out successfully.' });
    } catch (err) {
        res.status(500).json({ message: 'Sessions could not be logged out.' });
    }
});

app.put('/api/user/profile-photo', authenticate, requireActive, async (req, res) => {
    try {
        const profilePic = String(req.body?.profilePic || '').trim();
        if (!profilePic) {
            return res.status(400).json({ message: 'Profile image is required.' });
        }
        if (profilePic.length > 800000) {
            return res.status(400).json({ message: 'Profile image is too large.' });
        }
        const imageMatch = profilePic.match(/^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/]+={0,2})$/i);
        if (!imageMatch) {
            return res.status(400).json({ message: 'Profile image must be a PNG, JPEG, or WebP image.' });
        }
        const imageBuffer = Buffer.from(imageMatch[2], 'base64');
        if (!imageBuffer.length || imageBuffer.length > 550 * 1024 || imageBuffer.toString('base64') !== imageMatch[2]) {
            return res.status(400).json({ message: 'Profile image must be 550 KB or smaller and contain valid image data.' });
        }

        const updatedUser = await User.update({
            where: { id: req.user.id },
            data: { profilePic },
            select: { profilePic: true }
        });

        if (!updatedUser) {
            return res.status(404).json({ message: 'User not found.' });
        }
        res.json({ message: 'Profile photo updated.', profilePic: updatedUser.profilePic || '' });
    } catch (err) {
        res.status(500).json({ message: 'Profile photo could not be updated.' });
    }
});

app.put('/api/user/change-password', authenticate, async (req, res) => {
    try {
        const currentPassword = String(req.body.currentPassword || '');
        const newPassword = String(req.body.newPassword || '');

        if (!currentPassword || !newPassword) {
            return res.status(400).json({ message: 'Current password and new password are required.' });
        }
        if (!isStrongPassword(newPassword)) {
            return res.status(400).json({ message: 'New password must be at least 8 characters and include a letter and a number.' });
        }

        const user = await User.findUnique({ where: { id: req.user.id } });
        if (!user) {
            return res.status(404).json({ message: 'User not found.' });
        }

        const isMatch = await bcrypt.compare(currentPassword, user.password);
        if (!isMatch) {
            return res.status(400).json({ message: 'Current password is incorrect.' });
        }

        const updatedUser = await User.update({
            where: { id: user.id },
            data: {
                password: await bcrypt.hash(newPassword, BCRYPT_ROUNDS),
                tokenVersion: { increment: 1 }
            }
        });

        const token = signUserToken(updatedUser);
        res.json({ message: 'Password changed successfully.', token });
    } catch (err) {
        res.status(500).json({ message: 'Password could not be changed.' });
    }
});

app.post('/api/user/messages', authenticate, requireActive, async (req, res) => {
    try {
        const studentId = String(req.user.studentId || '').trim();
        const studentName = String(req.user.name || '').trim();
        const content = String(req.body.content || '').trim();

        if (!studentId || !content) {
            return res.status(400).json({ message: 'Student ID and message content are required.' });
        }
        if (content.length > 4000) {
            return res.status(400).json({ message: 'Message is too long.' });
        }

        const created = await Message.create({
            data: {
                studentId,
                studentName,
                content,
                isReadByUser: false
            }
        });

        res.status(201).json({ message: 'Comment sent to admin.', messageId: created.id });
    } catch (err) {
        res.status(500).json({ message: 'Message could not be sent.' });
    }
});

app.get('/api/user/messages', authenticate, requireActive, async (req, res) => {
    try {
        const studentId = String(req.user.studentId || '').trim();
        const rows = await Message.findMany({ where: { studentId }, orderBy: { createdAt: 'desc' } });
        const notifications = rows.filter((item) => item.reply && !item.isReadByUser);

        res.json({
            messages: rows.map(toApiRecord),
            unreadCount: notifications.length,
            notifications: notifications.map((item) => ({
                id: String(item.id),
                text: `Admin replied: ${item.reply}`,
                repliedAt: item.repliedAt || item.createdAt
            }))
        });
    } catch (err) {
        res.status(500).json({ message: 'Messages could not be loaded.' });
    }
});

app.put('/api/user/messages/mark-read', authenticate, requireActive, async (req, res) => {
    try {
        const studentId = String(req.user.studentId || '').trim();
        await Message.updateMany({
            where: { studentId, isReadByUser: false },
            data: { isReadByUser: true }
        });
        res.json({ message: 'Notifications marked as read.' });
    } catch (err) {
        res.status(500).json({ message: 'Could not update notifications.' });
    }
});

async function deleteOwnedUserMessage(req, res) {
    try {
        const studentId = String(req.user.studentId || '').trim();
        const messageId = String(req.params.messageId || req.body?.messageId || '').trim();

        if (!studentId || !messageId) {
            return res.status(400).json({ message: 'Message ID is required.' });
        }
        const deleted = await Message.deleteMany({
            where: {
                id: messageId,
                studentId
            }
        });

        if (deleted.count === 0) {
            return res.status(404).json({ message: 'Message not found or access denied.' });
        }

        res.json({ message: 'Message deleted.' });
    } catch (err) {
        console.error('deleteOwnedUserMessage:', err);
        res.status(500).json({ message: 'Message could not be deleted.' });
    }
}

app.post('/api/user/messages/delete', authenticate, requireActive, deleteOwnedUserMessage);
app.delete('/api/user/messages/:messageId', authenticate, requireActive, deleteOwnedUserMessage);

app.get('/api/admin/messages', authenticate, requireAdmin, async (req, res) => {
    try {
        const rows = await Message.findMany({ orderBy: { createdAt: 'desc' } });
        res.json({ messages: rows.map(toApiRecord) });
    } catch (err) {
        res.status(500).json({ message: 'Messages could not be loaded.' });
    }
});

app.put('/api/admin/messages/reply', authenticate, requireAdmin, async (req, res) => {
    try {
        const messageId = String(req.body.messageId || '').trim();
        const reply = String(req.body.reply || '').trim();
        if (!messageId || !reply) {
            return res.status(400).json({ message: 'Message ID and reply are required.' });
        }
        if (reply.length > 4000) {
            return res.status(400).json({ message: 'Reply is too long.' });
        }

        const updated = await Message.updateMany({
            where: { id: messageId },
            data: { reply, isReadByUser: false, repliedAt: new Date() }
        });

        if (updated.count === 0) {
            return res.status(404).json({ message: 'Message not found.' });
        }

        res.json({ message: 'Reply sent successfully.' });
    } catch (err) {
        res.status(500).json({ message: 'Reply could not be sent.' });
    }
});

function buildAdminStudentFilters(query = {}) {
    const filters = {};
    const department = String(query.department || '').trim();
    const search = String(query.search || '').trim();
    const status = String(query.status || '').trim().toLowerCase();
    const role = String(query.role || '').trim().toLowerCase();
    const year = String(query.year || '').trim();

    if (department) filters.department = { equals: department };
    if (status && ALLOWED_STATUS.includes(status)) filters.status = status;
    if (role && ALLOWED_ROLES.includes(role)) filters.role = role;
    if (year) filters.yearOfEntry = { equals: year };
    if (search) {
        filters.OR = [
            { studentId: { contains: search } },
            { name: { contains: search } },
            { phone: { contains: search } }
        ];
    }

    return filters;
}

app.get('/api/admin/departments', authenticate, requireAdmin, async (req, res) => {
    try {
        const users = await User.findMany({ select: { department: true } });
        const departmentsByName = new Map();
        users.forEach(({ department }) => {
            const name = String(department || '').trim();
            if (!name) return;
            const key = name.toLowerCase();
            const entry = departmentsByName.get(key);
            if (entry) entry.count += 1;
            else departmentsByName.set(key, { department: name, count: 1 });
        });
        const departments = [...departmentsByName.values()]
            .sort((left, right) => left.department.localeCompare(right.department));

        res.json(departments);
    } catch (err) {
        console.error('Department aggregation error:', err);
        res.status(500).json({ message: 'Departments could not be loaded.' });
    }
});

app.get('/api/admin/departments/:department/students', authenticate, requireAdmin, async (req, res) => {
    try {
        const department = decodeURIComponent(String(req.params.department || '')).trim();
        if (!department) {
            return res.status(400).json({ message: 'Department is required.' });
        }

        const filters = buildAdminStudentFilters({ ...req.query, department });
        const students = await User.findMany({
            where: filters,
            orderBy: { createdAt: 'desc' },
            select: { id: true, studentId: true, name: true, phone: true, yearOfEntry: true, status: true }
        });
        res.json(students.map(toApiRecord));
    } catch (err) {
        console.error('Department students load error:', err);
        res.status(500).json({ message: 'Department students could not be loaded.' });
    }
});

app.get('/api/admin/students/export', authenticate, requireAdmin, async (req, res) => {
    try {
        if (!ExcelJS) {
            return res.status(503).json({ message: 'Excel export is unavailable. Run npm install in the backend directory.' });
        }
        const students = await User.findMany({
            where: buildAdminStudentFilters(req.query),
            orderBy: { createdAt: 'desc' },
            select: {
                studentId: true, name: true, phone: true, department: true, yearOfEntry: true,
                eName: true, ePhone: true, eRel: true, fName: true, fPhone: true, fRel: true,
                academicSkill: true, spiritualSkill: true, contribution: true, role: true,
                status: true, createdAt: true
            }
        });
        const contactIds = students
            .filter((student) => !student.eName && !student.ePhone && !student.fName && !student.fPhone)
            .map((student) => student.studentId)
            .filter(Boolean);
        const contacts = contactIds.length
            ? await ContactEmergency.findMany({ where: { universityId: { in: contactIds } } })
            : [];
        const contactsById = new Map(contacts.map((contact) => [String(contact.universityId), contact]));
        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet('Students', { views: [{ state: 'frozen', ySplit: 1 }] });
        worksheet.columns = [
            { header: 'Student ID', key: 'studentId' },
            { header: 'Full Name', key: 'fullName' },
            { header: 'Phone', key: 'phone' },
            { header: 'Department', key: 'department' },
            { header: 'Year of Entry', key: 'year' },
            { header: 'Family Contact', key: 'familyContact' },
            { header: 'Emergency Contact', key: 'emergencyContact' },
            { header: 'Academic Skills', key: 'academicSkills' },
            { header: 'Spiritual Skills', key: 'spiritualSkills' },
            { header: 'Contribution', key: 'contribution' },
            { header: 'Role', key: 'role' },
            { header: 'Status', key: 'status' },
            { header: 'Registration Date', key: 'registrationDate' }
        ];
        students.forEach((student) => {
            const contact = contactsById.get(String(student.studentId)) || {};
            worksheet.addRow({
                studentId: student.studentId || '',
                fullName: student.name || '',
                phone: student.phone || '',
                department: String(student.department || '').trim(),
                year: student.yearOfEntry || '',
                familyContact: [student.fName || contact.fName, student.fPhone || contact.fPhone, student.fRel || contact.fRel].filter(Boolean).join(' '),
                emergencyContact: [student.eName || contact.eName, student.ePhone || contact.ePhone, student.eRel || contact.eRel].filter(Boolean).join(' '),
                academicSkills: student.academicSkill || '',
                spiritualSkills: student.spiritualSkill || '',
                contribution: student.contribution || '',
                role: student.role || '',
                status: student.status || '',
                registrationDate: student.createdAt || null
            });
        });
        worksheet.autoFilter = { from: 'A1', to: `M${Math.max(students.length + 1, 1)}` };
        worksheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        worksheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B5E20' } };
        worksheet.getColumn('registrationDate').numFmt = 'yyyy-mm-dd hh:mm';
        worksheet.columns.forEach((column) => {
            let width = column.header.length + 2;
            column.eachCell({ includeEmpty: true }, (cell) => {
                width = Math.min(Math.max(width, String(cell.value || '').length + 2), 45);
                cell.alignment = { vertical: 'top', wrapText: true };
            });
            column.width = width;
        });
        const department = String(req.query.department || '').trim();
        const filenamePart = department ? department.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') : 'All';
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="AUWCMSJ_${filenamePart || 'All'}_Students_${new Date().toISOString().slice(0, 10)}.xlsx"`);
        await workbook.xlsx.write(res);
        res.end();
    } catch (err) {
        console.error('Student export error:', err);
        res.status(500).json({ message: 'Students could not be exported.' });
    }
});

app.get('/api/admin/students', authenticate, requireAdmin, async (req, res) => {
    try {
        const students = await User.findMany({
            where: buildAdminStudentFilters(req.query),
            orderBy: { createdAt: 'desc' },
            select: {
                id: true, studentId: true, name: true, gender: true, profilePic: true, department: true, yearOfEntry: true,
                phone: true, role: true, status: true, eName: true, ePhone: true, eRel: true,
                fName: true, fPhone: true, fRel: true, academicSkill: true,
                spiritualSkill: true, contribution: true, createdAt: true
            }
        });

        const contactIds = students
            .filter((student) => !student.eName && !student.ePhone && !student.fName && !student.fPhone)
            .map((student) => student.studentId)
            .filter(Boolean);
        const contacts = contactIds.length
            ? await ContactEmergency.findMany({
                where: { universityId: { in: contactIds } },
                select: {
                    universityId: true, eName: true, ePhone: true, eRel: true,
                    fName: true, fPhone: true, fRel: true
                }
            })
            : [];
        const contactsById = new Map(contacts.map((contact) => [String(contact.universityId), contact]));
        const merged = students.map((student) => {
            const contact = contactsById.get(String(student.studentId)) || {};
            return {
                ...student,
                eName: student.eName || contact.eName || '',
                ePhone: student.ePhone || contact.ePhone || '',
                eRel: student.eRel || contact.eRel || '',
                fName: student.fName || contact.fName || '',
                fPhone: student.fPhone || contact.fPhone || '',
                fRel: student.fRel || contact.fRel || ''
            };
        });

        res.json(merged.map(toApiRecord));
    } catch (err) {
        res.status(500).json({ message: "Ragaa fiduun hin danda'amne" });
    }
});

app.put('/api/admin/students/:id', authenticate, requireAdmin, async (req, res) => {
    const editableFieldLimits = {
        studentId: 80,
        name: 160,
        gender: 191,
        department: 191,
        yearOfEntry: 191,
        phone: 191,
        eName: 160,
        ePhone: 160,
        eRel: 160,
        fName: 160,
        fPhone: 160,
        fRel: 160,
        academicSkill: 4000,
        spiritualSkill: 4000,
        contribution: 4000,
        status: 20
    };
    const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        return res.status(400).json({ message: 'A user update object is required.' });
    }

    const unknownField = Object.keys(req.body).find((field) => !hasOwn(editableFieldLimits, field));
    if (unknownField) {
        return res.status(400).json({ message: `The field "${unknownField}" cannot be edited here.` });
    }

    const updateData = {};
    for (const [field, maxLength] of Object.entries(editableFieldLimits)) {
        if (!hasOwn(req.body, field)) continue;
        if (typeof req.body[field] !== 'string') {
            return res.status(400).json({ message: `${field} must be a string.` });
        }
        const value = req.body[field].trim();
        if (value.length > maxLength) {
            return res.status(400).json({ message: `${field} must be ${maxLength} characters or fewer.` });
        }
        updateData[field] = value;
    }

    if (!Object.keys(updateData).length) {
        return res.status(400).json({ message: 'Provide at least one field to update.' });
    }
    if (hasOwn(updateData, 'studentId') && !updateData.studentId) {
        return res.status(400).json({ message: 'Student ID is required.' });
    }
    if (hasOwn(updateData, 'name') && !updateData.name) {
        return res.status(400).json({ message: 'Full name is required.' });
    }
    if (hasOwn(updateData, 'status') && !ALLOWED_STATUS.includes(updateData.status)) {
        return res.status(400).json({ message: 'Invalid status.' });
    }

    try {
        const userId = String(req.params.id || '').trim();
        if (!userId) {
            return res.status(400).json({ message: 'User ID is required.' });
        }
        const user = await User.findUnique({ where: { id: userId } });
        if (!user) {
            return res.status(404).json({ message: 'User not found.' });
        }
        if (String(user.id) === String(req.user.id) &&
            hasOwn(updateData, 'status') && updateData.status !== user.status) {
            return res.status(400).json({ message: 'You cannot change your own account status from this screen.' });
        }

        const nextStudentId = updateData.studentId || user.studentId;
        const studentIdChanged = nextStudentId !== user.studentId;
        const nameChanged = hasOwn(updateData, 'name') && updateData.name !== user.name;
        const statusChanged = hasOwn(updateData, 'status') && updateData.status !== user.status;
        if (String(user.id) !== String(req.user.id) && (studentIdChanged || statusChanged)) {
            updateData.tokenVersion = { increment: 1 };
        }

        const contactFields = ['eName', 'ePhone', 'eRel', 'fName', 'fPhone', 'fRel'];
        const syncContacts = studentIdChanged || contactFields.some((field) => hasOwn(updateData, field));
        const updatedUser = await prisma.$transaction(async (transaction) => {
            const existingContact = syncContacts
                ? await transaction.contactEmergency.findUnique({ where: { universityId: user.studentId } })
                : null;
            const updated = await transaction.user.update({
                where: { id: user.id },
                data: updateData,
                select: {
                    id: true, studentId: true, name: true, gender: true, department: true,
                    yearOfEntry: true, phone: true, status: true, eName: true, ePhone: true,
                    eRel: true, fName: true, fPhone: true, fRel: true, academicSkill: true,
                    spiritualSkill: true, contribution: true
                }
            });

            if (syncContacts) {
                const contactData = {};
                contactFields.forEach((field) => {
                    contactData[field] = hasOwn(updateData, field)
                        ? updateData[field]
                        : user[field] || existingContact?.[field] || '';
                });
                await transaction.contactEmergency.upsert({
                    where: { universityId: nextStudentId },
                    update: contactData,
                    create: { universityId: nextStudentId, ...contactData }
                });
                if (studentIdChanged) {
                    await transaction.contactEmergency.deleteMany({ where: { universityId: user.studentId } });
                }
            }

            if (studentIdChanged || nameChanged) {
                const messageData = {};
                const progressData = {};
                if (studentIdChanged) {
                    messageData.studentId = nextStudentId;
                    progressData.studentId = nextStudentId;
                }
                if (nameChanged) {
                    messageData.studentName = updateData.name;
                    progressData.student = updateData.name;
                }
                await transaction.message.updateMany({
                    where: { studentId: user.studentId },
                    data: messageData
                });
                await transaction.progressEntry.updateMany({
                    where: { studentId: user.studentId },
                    data: progressData
                });
            }

            return updated;
        });

        return res.json({
            message: 'User information updated successfully.',
            user: toApiRecord(updatedUser)
        });
    } catch (err) {
        if (err.code === 'P2002') {
            return res.status(409).json({ message: 'That student ID is already in use.' });
        }
        if (err.code === 'P2025') {
            return res.status(404).json({ message: 'User not found.' });
        }
        console.error('Admin student update error:', err);
        return res.status(500).json({ message: 'User information could not be updated.' });
    }
});

async function deleteAdminStudentHandler(req, res) {
    try {
        const rawId = String(req.body?.studentId || req.query.studentId || req.params.id || '').trim();
        if (!rawId) {
            return res.status(400).json({ message: 'Student ID is required.' });
        }
        const target = await User.findFirst({ where: { studentId: rawId } });

        if (!target) {
            return res.status(404).json({ message: 'Student not found.' });
        }
        if (String(target.id) === String(req.user.id)) {
            return res.status(400).json({ message: 'You cannot delete your own account from this screen.' });
        }
        if (target.role === 'admin' && (await countAdmins()) <= 1) {
            return res.status(400).json({ message: 'Cannot delete the last admin account.' });
        }

        await User.delete({ where: { id: target.id } });
        res.json({ message: 'Student ID ' + target.studentId + ' was deleted successfully.' });
    } catch (err) {
        res.status(500).json({ message: 'The student could not be deleted.' });
    }
}

app.delete('/api/admin/delete', authenticate, requireAdmin, deleteAdminStudentHandler);
app.delete('/api/admin/delete/:id', authenticate, requireAdmin, deleteAdminStudentHandler);

async function approveStudentHandler(req, res) {
    try {
        const studentId = String(req.query.studentId || req.body?.studentId || '').trim();
        if (!studentId) {
            return res.status(400).json({ message: 'Student ID is required.' });
        }

        const target = await User.findFirst({ where: { studentId } });
        if (!target) {
            return res.status(404).json({ message: 'Student not found.' });
        }
        const updatedUser = await User.update({
            where: { id: target.id },
            data: { status: 'active', tokenVersion: { increment: 1 } }
        });

        res.json({ message: 'Student approved successfully.', user: sanitizeUser(updatedUser) });
    } catch (err) {
        res.status(500).json({ message: 'Error: ' + err.message });
    }
}

app.put('/api/admin/approve', authenticate, requireAdmin, approveStudentHandler);
app.post('/api/admin/approve', authenticate, requireAdmin, approveStudentHandler);

app.post('/api/admin/block', authenticate, requireAdmin, async (req, res) => {
    try {
        const studentId = String(req.body.studentId || '').trim();
        if (!studentId) {
            return res.status(400).json({ message: 'Student ID is required.' });
        }

        const target = await User.findUnique({ where: { studentId } });
        if (!target) {
            return res.status(404).json({ message: 'Student not found.' });
        }
        if (String(target.id) === String(req.user.id)) {
            return res.status(400).json({ message: 'You cannot block your own account.' });
        }

        const updatedUser = await User.update({
            where: { id: target.id },
            data: { status: 'blocked', tokenVersion: { increment: 1 } }
        });

        res.json({ message: 'Member blocked successfully!', user: sanitizeUser(updatedUser) });
    } catch (err) {
        res.status(500).json({ message: 'Error: ' + err.message });
    }
});

app.post('/api/admin/add-student', authenticate, requireAdmin, async (req, res) => {
    try {
        const studentId = String(req.body.studentId || '').trim();
        const name = String(req.body.name || '').trim();
        const password = String(req.body.password || '');
        const status = ALLOWED_STATUS.includes(req.body.status) ? req.body.status : 'active';
        const role = ALLOWED_ROLES.includes(req.body.role) ? req.body.role : 'student';

        if (!studentId || !name || !password) {
            return res.status(400).json({ error: 'Student ID, name, and password are required.' });
        }
        if (!isStrongPassword(password)) {
            return res.status(400).json({ error: 'Password must be at least 8 characters and include a letter and a number.' });
        }

        const existingUser = await User.findUnique({ where: { studentId } });
        if (existingUser) {
            return res.status(400).json({ error: 'Student ID already exists.' });
        }

        const hashedPassword = await bcrypt.hash(password, BCRYPT_ROUNDS);
        await User.create({
            data: {
                studentId,
                name,
                password: hashedPassword,
                status,
                role
            }
        });
        res.status(200).json({ message: 'Student registered successfully.' });
    } catch (err) {
        res.status(500).json({ error: 'Student could not be added.' });
    }
});

let latestNews = "there is no announcement.";

app.post('/api/admin/news', authenticate, requireAdmin, (req, res) => {
    latestNews = String(req.body.news || '');
    res.json({ message: 'News updated' });
});

app.get('/api/news', authenticate, requireActive, (req, res) => {
    res.json({ news: latestNews });
});

app.get('/api/admin/stats', authenticate, requireAdmin, async (req, res) => {
    try {
        res.json(await getStudentStatistics(true));
    } catch (err) {
        console.error('Admin statistics error:', err);
        res.status(500).json({ message: 'Statistics could not be loaded.' });
    }
});

app.get('/api/statistics', authenticate, requireActive, async (req, res) => {
    try {
        res.json(await getStudentStatistics(false));
    } catch (err) {
        res.status(500).json({ message: "Statistics hin fe'amne" });
    }
});

async function getStudentStatistics(includePending) {
    const where = { role: 'student' };
    const [total, active, pending, genderCounts] = await Promise.all([
        User.count({ where }),
        User.count({ where: { ...where, status: 'active' } }),
        includePending ? User.count({ where: { ...where, status: 'pending' } }) : Promise.resolve(0),
        User.groupBy({ by: ['gender'], where, _count: { _all: true } })
    ]);
    const countsByGender = new Map(genderCounts.map((row) => [row.gender, row._count._all]));
    return {
        total,
        active,
        ...(includePending ? { pending } : {}),
        male: countsByGender.get('Male') || 0,
        female: countsByGender.get('Female') || 0
    };
}

app.post('/api/progress', authenticate, requireActive, async (req, res) => {
    try {
        const level = String(req.body.level || '').trim();
        const detail = String(req.body.detail || '').trim();
        const student = String(req.user.name || req.user.studentId || '').trim();
        const studentId = String(req.user.studentId || '').trim();

        if (!student || !studentId || !level || !detail) {
            return res.status(400).json({ message: 'Student, level, and detail are required.' });
        }

        const progress = await ProgressEntry.create({
            data: {
                student,
                studentId,
                level,
                detail
            }
        });

        res.status(201).json({
            message: 'Progress submitted successfully.',
            progress
        });
    } catch (err) {
        console.error('Progress submission error:', err);
        res.status(500).json({ message: 'Progress could not be saved.' });
    }
});

app.get('/api/progress', authenticate, requireAdmin, async (req, res) => {
    try {
        const progress = await ProgressEntry.findMany({
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
        });
        res.json(progress);
    } catch (err) {
        console.error('Progress list error:', err);
        res.status(500).json({ message: 'Progress messages could not be loaded.' });
    }
});

app.delete('/api/progress/:id', authenticate, requireAdmin, async (req, res) => {
    try {
        const id = String(req.params.id || '').trim();
        if (!id) {
            return res.status(400).json({ message: 'Progress ID is required.' });
        }

        const result = await ProgressEntry.deleteMany({ where: { id } });
        if (result.count === 0) {
            return res.status(404).json({ message: 'Progress entry not found.' });
        }

        res.json({ message: 'Progress deleted successfully.' });
    } catch (err) {
        console.error('Progress delete error:', err);
        res.status(500).json({ message: 'Progress could not be deleted.' });
    }
});

async function deleteProfilePhotoHandler(req, res) {
    try {
        await User.update({
            where: { id: req.user.id },
            data: { profilePic: '' }
        });
        res.json({ message: 'Profile photo deleted successfully.' });
    } catch (err) {
        console.error('Profile photo deletion error:', err);
        res.status(500).json({ message: 'Error deleting profile photo: ' + err.message });
    }
}

app.post('/api/user/delete-profile-photo', authenticate, requireActive, deleteProfilePhotoHandler);
app.delete('/api/user/delete-profile-photo', authenticate, requireActive, deleteProfilePhotoHandler);

app.put('/api/admin/change-role', authenticate, requireAdmin, async (req, res) => {
    try {
        const studentId = String(req.body?.studentId || '').trim();
        const newRole = String(req.body?.newRole || req.body?.role || '').trim().toLowerCase();

        if (!studentId || !newRole) {
            return res.status(400).json({ message: 'Student ID and new role are required.' });
        }
        if (!ALLOWED_ROLES.includes(newRole)) {
            return res.status(400).json({ message: 'Invalid role. Must be student, admin, or teacher.' });
        }

        const user = await User.findUnique({ where: { studentId } });
        if (!user) {
            return res.status(404).json({ message: 'User not found.' });
        }
        if (String(user.id) === String(req.user.id) && newRole !== 'admin') {
            return res.status(400).json({ message: 'You cannot remove your own admin role.' });
        }
        if (user.role === 'admin' && newRole !== 'admin' && (await countAdmins()) <= 1) {
            return res.status(400).json({ message: 'Cannot demote the last admin.' });
        }

        const updatedUser = await User.update({
            where: { id: user.id },
            data: { role: newRole, tokenVersion: { increment: 1 } },
            select: { id: true, studentId: true, name: true, role: true, status: true }
        });

        res.json({
            message: `Role changed to ${newRole} successfully.`,
            user: toApiRecord(updatedUser)
        });
    } catch (err) {
        console.error('Role change error:', err);
        res.status(500).json({ message: 'Error changing role: ' + err.message });
    }
});

app.put('/api/admin/update-user', authenticate, requireAdmin, async (req, res) => {
    try {
        const studentId = String(req.body.studentId || '').trim();
        const name = req.body.name;
        const status = req.body.status;
        const role = req.body.role;

        if (!studentId) {
            return res.status(400).json({ message: 'Student ID is required.' });
        }

        const user = await User.findUnique({ where: { studentId } });
        if (!user) {
            return res.status(404).json({ message: 'User not found.' });
        }

        const updateData = {};
        if (name) updateData.name = String(name).trim();
        if (status) {
            if (!ALLOWED_STATUS.includes(status)) {
                return res.status(400).json({ message: 'Invalid status.' });
            }
            updateData.status = status;
        }
        if (role) {
            if (!ALLOWED_ROLES.includes(role)) {
                return res.status(400).json({ message: 'Invalid role.' });
            }
            if (String(user.id) === String(req.user.id) && role !== 'admin') {
                return res.status(400).json({ message: 'You cannot remove your own admin role.' });
            }
            if (user.role === 'admin' && role !== 'admin' && (await countAdmins()) <= 1) {
                return res.status(400).json({ message: 'Cannot demote the last admin.' });
            }
            updateData.role = role;
        }

        if (updateData.role || updateData.status === 'blocked') {
            updateData.tokenVersion = Number(user.tokenVersion || 0) + 1;
        }

        if (Object.keys(updateData).length > 0) {
            await User.update({
                where: { studentId },
                data: updateData
            });
        }
        res.json({ message: 'User information updated successfully.' });
    } catch (err) {
        console.error('Update user error:', err);
        res.status(500).json({ message: 'Error updating user information: ' + err.message });
    }
});

app.put('/api/admin/reset-password', authenticate, requireAdmin, async (req, res) => {
    try {
        const studentId = String(req.body.studentId || '').trim();
        if (!studentId) {
            return res.status(400).json({ message: 'Student ID is required.' });
        }

        const generatedPassword = cryptoRandomPassword();
        const hashedPassword = await bcrypt.hash(generatedPassword, BCRYPT_ROUNDS);
        const user = await User.update({
            where: { studentId },
            data: { password: hashedPassword, tokenVersion: { increment: 1 } },
            select: { studentId: true }
        });
        if (!user) {
            return res.status(404).json({ message: 'User not found.' });
        }

        res.json({
            message: 'Password reset successfully.',
            generatedPassword
        });
    } catch (err) {
        console.error('Admin reset password error:', err);
        res.status(500).json({ message: 'Error resetting password: ' + err.message });
    }
});

app.get('/api/admin/spam-protection', authenticate, requireAdmin, (req, res) => {
    res.json({ enabled: spamProtectionEnabled });
});

app.put('/api/admin/spam-protection', authenticate, requireAdmin, (req, res) => {
    spamProtectionEnabled = Boolean(req.body?.enabled);
    res.json({
        message: `Spam protection ${spamProtectionEnabled ? 'enabled' : 'disabled'}.`,
        enabled: spamProtectionEnabled
    });
});

app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    console.error('Unhandled Server Error:', err);
    const status = Number(err.status);
    const safeStatus = Number.isInteger(status) && status >= 400 && status < 500 ? status : 500;
    const error = safeStatus === 413
        ? 'PAYLOAD_TOO_LARGE'
        : safeStatus === 400
            ? 'INVALID_REQUEST'
            : 'INTERNAL_SERVER_ERROR';
    res.setHeader('X-AUWCMS-Error', error);
    res.status(safeStatus).json({
        error,
        message: safeStatus === 500 ? 'An unexpected server error occurred.' : err.message
    });
});

// Export app for Phusion Passenger
module.exports = app;

// Only listen locally if run directly (e.g., node server.js)
if (require.main === module) {
    const PORT = process.env.PORT || 3000;
    prisma.$connect()
        .then(initializeAdminAccount)
        .then(() => {
            app.listen(PORT, () => {
                console.log(`Server running on port ${PORT}`);
            });
        })
        .catch((err) => {
            console.error('Server startup failed:', err.message);
            process.exitCode = 1;
        });
}
