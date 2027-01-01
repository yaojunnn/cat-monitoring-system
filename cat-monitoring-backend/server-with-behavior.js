const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const cors = require('cors');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const nodemailer = require('nodemailer');
const crypto = require('crypto');
const { spawn } = require('child_process');
const rateLimit = require('express-rate-limit');
const { sendPush } = require('./fcm');
const { analyzeFrame, identifyAndAnalyzeFrame, analyzeAllCatsInFrame } = require('./vision-analyzer');

dotenv.config();

// ==================== RATE LIMITING ====================

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,  // 15-minute window
  max: 10,                     // max 10 attempts per window per IP
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please try again in 15 minutes.' },
});

// ==================== CHILD PROCESS MANAGER ====================

const _children = [];

function spawnChild(label, cmd, args, opts = {}) {
  const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  _children.push(proc);
  proc.stdout.on('data', (d) => process.stdout.write(`[${label}] ${d}`));
  proc.stderr.on('data', (d) => process.stderr.write(`[${label}] ${d}`));
  proc.on('exit', (code) => console.log(`[${label}] exited (code ${code})`));
  proc.on('error', (err) => console.error(`[${label}] failed to start: ${err.message}`));
  console.log(`[${label}] started (pid ${proc.pid})`);
  return proc;
}

function killChildren() {
  _children.forEach((p) => { try { p.kill(); } catch (_) {} });
}

process.on('exit', killChildren);
process.on('SIGINT',  () => { killChildren(); process.exit(0); });
process.on('SIGTERM', () => { killChildren(); process.exit(0); });

// ==================== CAMERA MANAGER LIFECYCLE ====================

// One AI process watches every user's cameras for as long as the server runs,
// whether or not anyone is logged in. It follows camera changes by itself.
function startCameraManager() {
  const venvPython    = path.join(__dirname, 'venv', 'Scripts', 'python.exe');
  const python        = fs.existsSync(venvPython) ? venvPython : 'python';
  const cameraManager = path.join(__dirname, 'camera_manager.py');
  if (!fs.existsSync(cameraManager)) {
    console.warn('[camera_manager] camera_manager.py not found — skipping');
    return;
  }

  const proc = spawnChild('camera_manager', python, [cameraManager], {
    cwd: __dirname,
    env: {
      ...process.env,
      BACKEND_URL: `http://localhost:${PORT}`,
      DETECTOR_TOKEN,
      DETECTOR_USERNAME: '', // all users, not one account
      PYTHONUTF8: '1',       // its messages contain emoji, which Windows cannot print otherwise
      PYTHONUNBUFFERED: '1',
    },
  });
  proc.on('exit', (code) => {
    if (code === 3) return; // its Python packages are not installed
    console.log('[camera_manager] stopped unexpectedly, restarting in 10s…');
    setTimeout(startCameraManager, 10000);
  });
}

// ==================== ALERT CLIP RECORDING ====================

const CLIPS_DIR = path.join(__dirname, 'clips');
if (!fs.existsSync(CLIPS_DIR)) fs.mkdirSync(CLIPS_DIR, { recursive: true });

async function recordAlertClip(catId, alertId, duration = 15) {
  try {
    // Find a camera that has this cat in its catMappings
    const Camera = mongoose.model('Camera');
    const camera = await Camera.findOne({ 'catMappings.catId': catId });
    if (!camera) return; // no camera mapped to this cat

    const clipFile = `alert_${alertId}.mp4`;
    const clipPath  = path.join(CLIPS_DIR, clipFile);
    const rtspUrl   = `${process.env.GO2RTC_RTSP_URL || 'rtsp://localhost:8554'}/cam_${camera._id}`;

    await new Promise((resolve, reject) => {
      const ffmpeg = spawn('ffmpeg', [
        '-rtsp_transport', 'tcp',
        '-i', rtspUrl,
        '-t', String(duration),
        '-c:v', 'copy',
        '-an',          // no audio
        '-y', clipPath,
      ], { stdio: 'ignore' });

      const timer = setTimeout(() => { ffmpeg.kill(); reject(new Error('timeout')); }, (duration + 15) * 1000);
      ffmpeg.on('exit', (code) => {
        clearTimeout(timer);
        code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}`));
      });
      ffmpeg.on('error', reject);
    });

    await mongoose.model('Alert').findByIdAndUpdate(alertId, { clipPath: clipFile });
    console.log(`[clip] Saved ${clipFile}`);
  } catch (err) {
    console.warn('[clip] Recording failed (is ffmpeg installed?):', err.message);
  }
}

// ==================== DATA BACKUP ====================

const BACKUPS_DIR = path.join(__dirname, 'backups');
if (!fs.existsSync(BACKUPS_DIR)) fs.mkdirSync(BACKUPS_DIR, { recursive: true });

async function runBackup() {
  try {
    const [cats, alerts, monitoring, cameras] = await Promise.all([
      mongoose.model('Cat').find().lean(),
      mongoose.model('Alert').find().lean(),
      mongoose.model('MonitoringData').find().lean(),
      mongoose.model('Camera').find().lean(),
    ]);
    const date     = new Date().toISOString().slice(0, 10);
    const file     = path.join(BACKUPS_DIR, `backup-${date}.json`);
    const payload  = { exportedAt: new Date(), cats, alerts, monitoring, cameras };
    fs.writeFileSync(file, JSON.stringify(payload, null, 2));
    console.log(`[backup] Saved backup-${date}.json`);

    // Keep only last 7 backups
    const files = fs.readdirSync(BACKUPS_DIR)
      .filter(f => f.startsWith('backup-') && f.endsWith('.json'))
      .sort();
    files.slice(0, Math.max(0, files.length - 7))
      .forEach(f => fs.unlinkSync(path.join(BACKUPS_DIR, f)));
  } catch (err) {
    console.error('[backup] Failed:', err.message);
  }
}

// ==================== GO2RTC SYNC ====================
// go2rtc REST API — add/remove streams without restarting or editing yaml

const GO2RTC_URL = process.env.GO2RTC_URL || 'http://localhost:1984';

// Stream name = camera MongoDB _id (unique per user, no collisions)
function go2rtcStreamName(cameraId) {
  return `cam_${cameraId}`;
}

async function go2rtcAddStream(cameraId, rtspUrl) {
  if (!rtspUrl || !rtspUrl.startsWith('rtsp')) return; // only RTSP sources
  try {
    const name = go2rtcStreamName(cameraId);
    const url = `${GO2RTC_URL}/api/streams?name=${encodeURIComponent(name)}&src=${encodeURIComponent(rtspUrl)}`;
    await fetch(url, { method: 'PUT' });
    console.log(`[go2rtc] registered stream: ${name}`); // not the address: it contains the camera login
  } catch (e) {
    console.warn('[go2rtc] could not register stream (go2rtc may not be running):', e.message);
  }
}

async function go2rtcRemoveStream(cameraId) {
  try {
    const name = go2rtcStreamName(cameraId);
    await fetch(`${GO2RTC_URL}/api/streams?name=${encodeURIComponent(name)}`, { method: 'DELETE' });
    console.log(`[go2rtc] removed stream: ${name}`);
  } catch (e) {
    console.warn('[go2rtc] could not remove stream:', e.message);
  }
}

// On startup — re-register all existing RTSP cameras so go2rtc is always in sync
async function go2rtcSyncAll() {
  try {
    const cameras = await Camera.find({ source: /^rtsp/i });
    for (const cam of cameras) {
      await go2rtcAddStream(cam._id, cam.source);
    }
    if (cameras.length) console.log(`[go2rtc] synced ${cameras.length} camera(s) on startup`);
  } catch (e) {
    console.warn('[go2rtc] startup sync failed:', e.message);
  }
}

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// Middleware
app.use(cors({
  origin: process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.split(',')
    : ['http://localhost:3000', 'http://localhost:8081'],
}));
app.use(express.json());

// ==================== MONGODB ====================

mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/cat-monitoring', {
  useNewUrlParser: true,
  useUnifiedTopology: true,
}).then(() => {
  console.log('MongoDB connected');
  go2rtcSyncAll(); // re-register all RTSP cameras in go2rtc on startup
}).catch((err) => {
  console.error('MongoDB connection error:', err.message);
});

// ==================== SCHEMAS ====================

const catSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  name: { type: String, required: true },
  breed: String,
  age: Number,
  microchipId: { type: String, unique: true, sparse: true },
  location: String,
  status: { type: String, enum: ['active', 'inactive', 'missing'], default: 'active' },
  referencePhoto: { type: String },
  referencePhotoType: { type: String, default: 'image/jpeg' },
  lastSeen: Date,
  createdAt: { type: Date, default: Date.now },
  alertThresholds: {
    sleepingTooLongHours: { type: Number, default: 4, min: 1, max: 24 },
    noEatingHours:        { type: Number, default: 12, min: 1, max: 48 },
    disappearedHours:     { type: Number, default: 2, min: 1, max: 24 },
  },
  vetEmail: { type: String, default: null },
});

const monitoringDataSchema = new mongoose.Schema({
  catId: { type: mongoose.Schema.Types.ObjectId, ref: 'Cat', required: true },
  cameraId: { type: mongoose.Schema.Types.ObjectId, ref: 'Camera' }, // which camera saw this
  trackId: { type: Number },                                          // centroid tracker ID within that camera
  timestamp: { type: Date, default: Date.now },
  location: {
    latitude: Number,
    longitude: Number,
    accuracy: Number,
  },
  activity: {
    type: String,
    enum: ['sleeping', 'playing', 'eating', 'walking', 'grooming', 'idle',
           'drinking', 'fighting', 'scratching',
           // Sent by camera_manager.py
           'sleeping/sitting', 'eating/drinking', 'grooming/scratching', 'playing/fighting'],
  },
  zone: { type: String, default: 'Unknown' },
  posture: { type: String, enum: ['curled', 'stretched', 'upright', 'crouched', 'sitting', 'unknown'], default: 'unknown' },
  proximity: [String],
  alertLevel: { type: String, enum: ['normal', 'warning', 'critical'], default: 'normal' },
  behaviorAnalysis: {
    detectedBehavior: String,
    confidence: Number,
    description: String,
    indicators: [String],
    recommendation: String,
  },
  notes: String,
});

// Camera — stores one entry per physical camera with track→cat mappings
const cameraSchema = new mongoose.Schema({
  userId:  { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  name:    { type: String, required: true },   // e.g. "Living Room"
  source:  { type: String, default: '0' },     // camera index or RTSP URL
  // User manually maps centroid-tracker track IDs to registered cats
  catMappings: [{
    trackId: { type: Number, required: true }, // 1, 2, 3 … assigned by Python tracker
    catId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Cat', required: true },
    label:   { type: String, default: '' },    // optional display hint e.g. "orange cat"
  }],
  createdAt: { type: Date, default: Date.now },
});

const alertSchema = new mongoose.Schema({
  catId: { type: mongoose.Schema.Types.ObjectId, ref: 'Cat', required: true },
  type: {
    type: String,
    enum: ['sleeping_too_long', 'no_eating', 'disappeared', 'abnormal_behavior', 'health_emergency'],
  },
  severity: { type: String, enum: ['low', 'medium', 'high'] },
  message: String,
  resolved: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
  resolvedAt: Date,
  clipPath: { type: String, default: null },  // filename of recorded video clip
});

const behaviorKnowledgeSchema = new mongoose.Schema({
  behavior: { type: String, required: true, unique: true },
  group: String,
  description: String,
  indicators: [String],
  recommendation: String,
  severity: { type: String, enum: ['normal', 'warning', 'critical'], default: 'normal' },
});

const userSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true, trim: true },
  email:    { type: String, required: true, unique: true, trim: true, lowercase: true },
  password: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
  emailNotifications: { type: Boolean, default: false },
  notificationEmail:  { type: String, trim: true, lowercase: true },
  fcmToken:           { type: String, default: null }, // Android/iOS push token
});

const shareSchema = new mongoose.Schema({
  catId:         { type: mongoose.Schema.Types.ObjectId, ref: 'Cat', required: true },
  ownerId:       { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  viewerEmail:   { type: String, trim: true, lowercase: true },
  viewerUserId:  { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  token:         { type: String, required: true, unique: true },
  accepted:      { type: Boolean, default: false },
  createdAt:     { type: Date, default: Date.now },
});
const User = mongoose.model('User', userSchema);
const Cat = mongoose.model('Cat', catSchema);
const MonitoringData = mongoose.model('MonitoringData', monitoringDataSchema);
const Alert = mongoose.model('Alert', alertSchema);
const BehaviorKnowledge = mongoose.model('BehaviorKnowledge', behaviorKnowledgeSchema);
const Camera = mongoose.model('Camera', cameraSchema);
const Share = mongoose.model('Share', shareSchema);

// ==================== EMAIL SERVICE ====================

const emailTransporter = process.env.SMTP_USER ? nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.gmail.com',
  port: parseInt(process.env.SMTP_PORT || '587'),
  secure: false,
  auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
}) : null;

async function sendAlertEmail(toEmail, catName, alertType, message) {
  const transporter = emailTransporter || global._emailTransporter;
  if (!transporter) return;
  const typeLabel = {
    sleeping_too_long: 'Sleeping Too Long',
    no_eating:         'Not Eating',
    disappeared:       'Disappeared',
    abnormal_behavior: 'Abnormal Behavior',
    health_emergency:  'Health Emergency',
  }[alertType] || alertType;
  try {
    await transporter.sendMail({
      from: `"Cat Monitor" <${process.env.SMTP_USER}>`,
      to: toEmail,
      subject: `🐱 Alert: ${catName} — ${typeLabel}`,
      html: `
        <div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #dde5f5;border-radius:12px">
          <h2 style="color:#2563eb;margin:0 0 8px">Cat Monitor Alert</h2>
          <p style="font-size:13px;color:#6b7fa0;margin:0 0 20px">Your cat needs attention</p>
          <div style="background:#f0f5ff;border-left:4px solid #2563eb;padding:14px 16px;border-radius:8px;margin-bottom:20px">
            <strong style="color:#1a2035">${catName}</strong>
            <span style="margin-left:8px;background:#2563eb;color:#fff;font-size:11px;padding:2px 8px;border-radius:20px">${typeLabel}</span>
            <p style="margin:8px 0 0;color:#1a2035;font-size:14px">${message}</p>
          </div>
          <p style="font-size:12px;color:#6b7fa0">Open the Cat Monitor app to view details and resolve this alert.</p>
        </div>`,
    });
  } catch (e) {
    console.warn('[email] failed to send alert email:', e.message);
  }
}

async function sendVetAlertEmail(vetEmail, catName, alertType, message, clipFilePath) {
  const transporter = emailTransporter || global._emailTransporter;
  if (!transporter || !vetEmail) return;
  const typeLabel = {
    sleeping_too_long: 'Sleeping Too Long', no_eating: 'Not Eating',
    disappeared: 'Disappeared', abnormal_behavior: 'Abnormal Behavior',
    health_emergency: 'Health Emergency',
  }[alertType] || alertType;

  const attachments = [];
  if (clipFilePath && fs.existsSync(clipFilePath)) {
    attachments.push({
      filename: `alert_${catName}_${Date.now()}.mp4`,
      path: clipFilePath,
      contentType: 'video/mp4',
    });
  }
  try {
    await transporter.sendMail({
      from: `"Cat Monitor" <${process.env.SMTP_USER}>`,
      to: vetEmail,
      subject: `[Cat Monitor] Alert: ${catName} — ${typeLabel}`,
      html: `
        <div style="font-family:sans-serif;max-width:500px;margin:0 auto;padding:24px;border:1px solid #fca5a5;border-radius:12px">
          <h2 style="color:#ef4444;margin:0 0 8px">Vet Alert — Cat Monitor</h2>
          <p style="color:#6b7fa0;font-size:13px;margin:0 0 16px">An abnormal activity has been detected for your patient.</p>
          <div style="background:#fef2f2;border-left:4px solid #ef4444;padding:14px 16px;border-radius:8px;margin-bottom:16px">
            <strong style="color:#1a2035">${catName}</strong>
            <span style="margin-left:8px;background:#ef4444;color:#fff;font-size:11px;padding:2px 8px;border-radius:20px">${typeLabel}</span>
            <p style="margin:8px 0 0;color:#1a2035;font-size:14px">${message}</p>
          </div>
          ${attachments.length > 0
            ? '<p style="font-size:13px;color:#1a2035">A video clip of the incident is attached.</p>'
            : '<p style="font-size:13px;color:#6b7fa0">A video clip is being processed and will be sent shortly.</p>'}
          <p style="font-size:12px;color:#9ca3af;margin-top:16px">Automated alert from Cat Monitor · ${new Date().toLocaleString()}</p>
        </div>`,
      attachments,
    });
    console.log(`[vet-email] sent to ${vetEmail} for ${catName} (${alertType})`);
  } catch (e) {
    console.warn('[vet-email] failed:', e.message);
  }
}

// ==================== AUTH MIDDLEWARE ====================

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error('JWT_SECRET is not set. Add it to cat-monitoring-backend/.env (see .env.example).');
  process.exit(1);
}

function authMiddleware(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided' });
  }
  try {
    const token = header.slice(7);
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// ==================== AUTH ROUTES ====================

app.post('/api/auth/register', async (req, res) => {
  try {
    const { username, email, password } = req.body;
    if (!username || !email || !password) {
      return res.status(400).json({ error: 'Username, email and password are required' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    const exists = await User.findOne({ $or: [{ email }, { username }] });
    if (exists) {
      return res.status(400).json({ error: 'Username or email already taken' });
    }
    const hashed = await bcrypt.hash(password, 10);
    const user = await User.create({ username, email, password: hashed });
    const token = jwt.sign({ id: user._id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
    res.status(201).json({ token, user: { id: user._id, username: user.username, email: user.email } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/login', loginLimiter, async (req, res) => {
  try {
    const { identifier, email, password } = req.body;
    const login = (identifier || email || '').trim();
    if (!login || !password) {
      return res.status(400).json({ error: 'Username/email and password are required' });
    }
    const user = await User.findOne({ $or: [{ email: login }, { username: login }] });
    if (!user) return res.status(401).json({ error: 'Invalid username/email or password' });
    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.status(401).json({ error: 'Invalid username/email or password' });
    const token = jwt.sign({ id: user._id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: user._id, username: user.username, email: user.email } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Register / update FCM device token
app.post('/api/auth/fcm-token', authMiddleware, async (req, res) => {
  const { token } = req.body;
  if (!token) return res.status(400).json({ error: 'token required' });
  await User.findByIdAndUpdate(req.user.id, { fcmToken: token });
  res.json({ ok: true });
});

app.post('/api/auth/logout', authMiddleware, (req, res) => {
  res.json({ ok: true });
});

app.put('/api/auth/profile', authMiddleware, async (req, res) => {
  try {
    const { username, email, currentPassword, newPassword } = req.body;
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    if (username && username !== user.username) {
      const taken = await User.findOne({ username, _id: { $ne: user._id } });
      if (taken) return res.status(400).json({ error: 'Username already taken' });
      user.username = username;
    }
    if (email && email !== user.email) {
      const taken = await User.findOne({ email, _id: { $ne: user._id } });
      if (taken) return res.status(400).json({ error: 'Email already taken' });
      user.email = email;
    }
    if (newPassword) {
      if (!currentPassword) return res.status(400).json({ error: 'Current password required to set a new password' });
      const match = await bcrypt.compare(currentPassword, user.password);
      if (!match) return res.status(401).json({ error: 'Current password is incorrect' });
      if (newPassword.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' });
      user.password = await bcrypt.hash(newPassword, 10);
    }
    await user.save();
    const token = jwt.sign({ id: user._id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: user._id, username: user.username, email: user.email } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/auth/me', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-password');
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({
      id: user._id, username: user.username, email: user.email,
      emailNotifications: user.emailNotifications,
      notificationEmail: user.notificationEmail,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== NOTIFICATION SETTINGS ====================

// Write/update a key=value line in the .env file and update process.env at runtime
function updateEnvValue(key, value) {
  const envPath = path.join(__dirname, '.env');
  let content = '';
  try { content = fs.readFileSync(envPath, 'utf8'); } catch {}
  const regex = new RegExp(`^${key}=.*$`, 'm');
  if (regex.test(content)) {
    content = content.replace(regex, `${key}=${value}`);
  } else {
    content = content.trimEnd() + `\n${key}=${value}\n`;
  }
  fs.writeFileSync(envPath, content, 'utf8');
  process.env[key] = value;
}

// Reinitialise the transporter after credentials change
function reinitTransporter() {
  if (process.env.SMTP_USER && process.env.SMTP_PASS) {
    const t = nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port: parseInt(process.env.SMTP_PORT || '587'),
      secure: false,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
    // Replace module-level reference
    Object.assign(emailTransporter || {}, t);
    if (!emailTransporter) {
      // emailTransporter was null, can't reassign const — use the global
      global._emailTransporter = t;
    }
  }
}

app.put('/api/auth/notifications', authMiddleware, async (req, res) => {
  try {
    const { emailNotifications, notificationEmail, smtpPass } = req.body;
    const update = {};
    if (typeof emailNotifications === 'boolean') update.emailNotifications = emailNotifications;
    if (notificationEmail !== undefined) update.notificationEmail = notificationEmail.trim().toLowerCase() || '';
    const user = await User.findByIdAndUpdate(req.user.id, update, { new: true }).select('-password');

    // Auto-save SMTP_USER as account email + SMTP_PASS if provided
    updateEnvValue('SMTP_HOST', process.env.SMTP_HOST || 'smtp.gmail.com');
    updateEnvValue('SMTP_PORT', process.env.SMTP_PORT || '587');
    updateEnvValue('SMTP_USER', user.email);
    if (smtpPass && smtpPass.trim()) {
      updateEnvValue('SMTP_PASS', smtpPass.trim());
      reinitTransporter();
    }

    res.json({
      emailNotifications: user.emailNotifications,
      notificationEmail: user.notificationEmail,
      smtpConfigured: !!(process.env.SMTP_USER && process.env.SMTP_PASS),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Test email
app.post('/api/auth/notifications/test', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('email notificationEmail');
    const toEmail = user.notificationEmail || user.email;
    const transporter = emailTransporter || global._emailTransporter;
    if (!transporter || !process.env.SMTP_PASS) {
      return res.status(400).json({ error: 'App password not set. Enter your Gmail App Password and click Save first.' });
    }
    await sendAlertEmail(toEmail, 'Whiskers', 'no_eating', 'This is a test notification from Cat Monitor.');
    res.json({ message: `Test email sent to ${toEmail}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== SHARING ====================

// Owner creates a share link for a cat
app.post('/api/share', authMiddleware, async (req, res) => {
  try {
    const { catId, viewerEmail } = req.body;
    if (!catId) return res.status(400).json({ error: 'catId required' });
    const cat = await Cat.findOne({ _id: catId, userId: req.user.id });
    if (!cat) return res.status(404).json({ error: 'Cat not found or not yours' });

    // Check for existing pending share for this cat+email
    const existing = await Share.findOne({ catId, ownerId: req.user.id, viewerEmail, accepted: false });
    if (existing) return res.json({ token: existing.token, share: existing });

    const token = crypto.randomBytes(16).toString('hex');
    const share = await Share.create({
      catId, ownerId: req.user.id,
      viewerEmail: viewerEmail?.trim().toLowerCase() || '',
      token,
    });
    res.status(201).json({ token, share });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Viewer accepts a share token
app.post('/api/share/accept', authMiddleware, async (req, res) => {
  try {
    const { token } = req.body;
    if (!token || typeof token !== 'string') return res.status(400).json({ error: 'token required' });
    const share = await Share.findOne({ token });
    if (!share) return res.status(404).json({ error: 'Invalid or expired share token' });
    if (share.ownerId.toString() === req.user.id) return res.status(400).json({ error: 'You already own this cat' });
    if (share.viewerUserId && share.viewerUserId.toString() !== req.user.id) {
      return res.status(403).json({ error: 'This share link was created for a different user' });
    }
    share.viewerUserId = req.user.id;
    share.accepted = true;
    await share.save();
    const cat = await Cat.findById(share.catId).select('name breed age status');
    res.json({ message: 'Access granted', cat });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// List shares owned by the current user
app.get('/api/share', authMiddleware, async (req, res) => {
  try {
    const shares = await Share.find({ ownerId: req.user.id })
      .populate('catId', 'name')
      .populate('viewerUserId', 'username email')
      .sort({ createdAt: -1 });
    res.json(shares);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete (revoke) a share
app.delete('/api/share/:shareId', authMiddleware, async (req, res) => {
  try {
    await Share.deleteOne({ _id: req.params.shareId, ownerId: req.user.id });
    res.json({ message: 'Share revoked' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== BEHAVIOR ENGINE ====================

let behaviorKnowledgeCache = [];

async function loadBehaviorKnowledge() {
  try {
    const datasetPath = path.join(__dirname, 'behavior_data.json');
    if (fs.existsSync(datasetPath)) {
      const raw = fs.readFileSync(datasetPath, 'utf8');
      behaviorKnowledgeCache = JSON.parse(raw);
      console.log(`Loaded ${behaviorKnowledgeCache.length} behavior records from local cache`);
    } else {
      // Seed default behaviors if no dataset available
      behaviorKnowledgeCache = getDefaultBehaviors();
      console.log('Using default behavior knowledge base');
    }

    // Sync to MongoDB
    for (const record of behaviorKnowledgeCache) {
      await BehaviorKnowledge.findOneAndUpdate(
        { behavior: record.behavior },
        record,
        { upsert: true, new: true }
      );
    }
  } catch (err) {
    console.error('Behavior knowledge load error:', err.message);
    behaviorKnowledgeCache = getDefaultBehaviors();
  }
}

function getDefaultBehaviors() {
  return [
    {
      behavior: 'sleeping',
      group: 'rest',
      description: 'Cat is in a rest state, normal for 12-16 hrs/day',
      indicators: ['curled or stretched posture', 'rest spot zone', 'minimal movement'],
      recommendation: 'No action needed',
      severity: 'normal',
    },
    {
      behavior: 'playing',
      group: 'activity',
      description: 'Cat is engaged in play, healthy physical activity',
      indicators: ['elevated heart rate', 'rapid movement', 'bursts of speed'],
      recommendation: 'Ensure safe play environment',
      severity: 'normal',
    },
    {
      behavior: 'eating',
      group: 'feeding',
      description: 'Cat is consuming food',
      indicators: ['stationary position', 'regular feeding time', 'low activity'],
      recommendation: 'Monitor portion sizes',
      severity: 'normal',
    },
    {
      behavior: 'grooming',
      group: 'hygiene',
      description: 'Cat is self-grooming, normal and healthy behavior',
      indicators: ['stationary', 'repetitive movements', 'normal heart rate'],
      recommendation: 'Check for excessive grooming as stress indicator',
      severity: 'normal',
    },
    {
      behavior: 'walking',
      group: 'activity',
      description: 'Cat is moving around exploring territory',
      indicators: ['upright posture', 'moving between zones', 'steady movement'],
      recommendation: 'Ensure safe boundaries',
      severity: 'normal',
    },
    {
      behavior: 'idle',
      group: 'rest',
      description: 'Cat is awake but not active',
      indicators: ['normal heart rate', 'minimal movement', 'alert posture'],
      recommendation: 'Engage with play if prolonged',
      severity: 'normal',
    },
    {
      behavior: 'distressed',
      group: 'stress',
      description: 'Cat shows signs of stress or discomfort',
      indicators: ['crouched posture', 'near door zone', 'restless movement', 'abnormal zone for time of day'],
      recommendation: 'Investigate cause immediately, consult vet if persists',
      severity: 'warning',
    },
    {
      behavior: 'aggressive',
      group: 'behavior',
      description: 'Cat is showing aggressive behavior',
      indicators: ['high heart rate', 'erratic movement', 'vocalising loudly'],
      recommendation: 'Remove stressors, isolate from other pets',
      severity: 'warning',
    },
    {
      behavior: 'hiding',
      group: 'stress',
      description: 'Cat is hiding, may indicate illness or stress',
      indicators: ['extended stillness', 'unusual location', 'not responding to stimuli'],
      recommendation: 'Check for illness, veterinary visit recommended',
      severity: 'warning',
    },
    {
      behavior: 'seizure',
      group: 'medical',
      description: 'Cat may be experiencing a seizure',
      indicators: ['erratic movement', 'collapsed posture', 'unresponsive to zone changes'],
      recommendation: 'EMERGENCY: Contact vet immediately',
      severity: 'critical',
    },
  ];
}

// Infer posture from activity detected by CV model
function inferPosture(activity) {
  const map = {
    sleeping:   'curled',
    eating:     'upright',
    drinking:   'upright',
    playing:    'crouched',
    fighting:   'crouched',
    walking:    'upright',
    grooming:   'sitting',
    scratching: 'sitting',
    idle:       'sitting',
    sitting:    'sitting',
    // Every activity camera_manager.py sends needs a posture here:
    // 'unknown' is reported as a possible seizure and 'crouched' as distress
    'sleeping/sitting':    'curled',
    'eating/drinking':     'upright',
    'grooming/scratching': 'sitting',
    'playing/fighting':    'stretched',
  };
  return map[activity] || 'unknown';
}

function analyzeBehavior(monitoringData) {
  const { activity, posture } = monitoringData;

  // Detect distress based on activity and posture
  if (activity === 'distressed' || posture === 'crouched') {
    const knowledge = behaviorKnowledgeCache.find((b) => b.behavior === 'distressed') || {};
    return {
      detectedBehavior: 'distressed',
      confidence: 0.75,
      description: knowledge.description || 'Cat appears distressed',
      indicators: knowledge.indicators || [],
      recommendation: knowledge.recommendation || 'Investigate cause',
    };
  }

  // Detect possible medical issue: unknown posture
  if (posture === 'unknown') {
    const knowledge = behaviorKnowledgeCache.find((b) => b.behavior === 'seizure') || {};
    return {
      detectedBehavior: 'seizure',
      confidence: 0.65,
      description: knowledge.description || 'Abnormal posture detected — check on cat',
      indicators: knowledge.indicators || [],
      recommendation: knowledge.recommendation || 'Contact vet if unresponsive',
    };
  }

  // Map new CV activity names to knowledge-base entries
  const ACTIVITY_KB_MAP = {
    drinking: 'eating', scratching: 'grooming', fighting: 'aggressive',
    'sleeping/sitting': 'sleeping', 'eating/drinking': 'eating',
    'grooming/scratching': 'grooming', 'playing/fighting': 'playing',
  };
  const lookupActivity = ACTIVITY_KB_MAP[activity] || activity;

  // Match by activity to knowledge base
  const knowledge = behaviorKnowledgeCache.find((b) => b.behavior === lookupActivity);
  if (knowledge) {
    return {
      detectedBehavior: knowledge.behavior,
      confidence: 0.9,
      description: knowledge.description,
      indicators: knowledge.indicators,
      recommendation: knowledge.recommendation,
    };
  }

  return {
    detectedBehavior: activity || 'unknown',
    confidence: 0.5,
    description: 'Behavior pattern observed',
    indicators: [],
    recommendation: 'Continue monitoring',
  };
}

function determineAlertLevel(monitoringData, behaviorAnalysis) {
  if (behaviorAnalysis.detectedBehavior === 'seizure') return 'critical';
  if (behaviorAnalysis.detectedBehavior === 'distressed') return 'warning';

  return 'normal';
}

// ==================== SMART ALERT ENGINE ====================

// Thresholds (can be moved to .env for configurability)
const ALERT_THRESHOLDS = {
  sleepingTooLongMs: 4 * 60 * 60 * 1000,    // 4 hours
  noEatingMs: 12 * 60 * 60 * 1000,           // 12 hours
  disappearedMs: 2 * 60 * 60 * 1000,         // 2 hours without camera detection
  minPointsForSleepCheck: 4,                 // need at least 4 readings before flagging sleep
};

// Behaviors that always trigger an alert when detected by camera
const ABNORMAL_BEHAVIORS = ['distressed', 'aggressive', 'hiding', 'seizure'];

// Create alert only if no unresolved alert of the same type exists for this cat
async function createAlertIfNotExists(catId, userId, type, severity, message) {
  const existing = await Alert.findOne({ catId, type, resolved: false });
  if (existing) return null;
  const alertDoc = await Alert.create({ catId, type, severity, message });
  broadcastToUser(userId, { type: 'alert', alert: alertDoc.toObject(), timestamp: new Date() });

  // Record a 15-second clip for medium+ alerts (fire-and-forget)
  if (severity === 'medium' || severity === 'high') {
    recordAlertClip(catId, alertDoc._id).catch(() => {});
  }

  // Send email + push if user has notifications enabled
  if (severity === 'high' || severity === 'medium') {
    try {
      const [user, cat] = await Promise.all([
        User.findById(userId).select('email emailNotifications notificationEmail fcmToken'),
        Cat.findById(catId).select('name vetEmail'),
      ]);
      if (user?.emailNotifications) {
        const toEmail = user.notificationEmail || user.email;
        await sendAlertEmail(toEmail, cat?.name || 'Your cat', type, message);
      }
      // FCM push — always sent regardless of emailNotifications setting
      if (user?.fcmToken) {
        const catName = cat?.name || 'Your cat';
        await sendPush(user.fcmToken, `🐱 ${catName} Alert`, message);
      }
      // Send to vet for abnormal/health_emergency alerts
      if (cat?.vetEmail && ['abnormal_behavior', 'health_emergency'].includes(type)) {
        // Send immediate alert (no clip yet)
        await sendVetAlertEmail(cat.vetEmail, cat.name, type, message, null);
        // Send follow-up with clip after 20s (clip recording takes ~15s)
        if (severity === 'medium' || severity === 'high') {
          setTimeout(async () => {
            try {
              const updatedAlert = await Alert.findById(alertDoc._id);
              const clipFilePath = updatedAlert?.clipPath
                ? path.join(CLIPS_DIR, updatedAlert.clipPath) : null;
              if (clipFilePath && fs.existsSync(clipFilePath)) {
                await sendVetAlertEmail(cat.vetEmail, cat.name, type, message, clipFilePath);
              }
            } catch (e) { console.warn('[vet-clip-email] failed:', e.message); }
          }, 20000);
        }
      }
    } catch (e) {
      console.warn('[alert] notification failed:', e.message);
    }
  }

  return alertDoc;
}

async function checkAlertConditions(cat) {
  const now = Date.now();
  const userId = cat.userId;

  // Use per-cat thresholds if set, fall back to global defaults
  const thresholds = cat.alertThresholds || {};
  const disappearedMs      = (thresholds.disappearedHours     || ALERT_THRESHOLDS.disappearedMs / 3600000)     * 3600000;
  const sleepingTooLongMs  = (thresholds.sleepingTooLongHours || ALERT_THRESHOLDS.sleepingTooLongMs / 3600000) * 3600000;
  const noEatingMs         = (thresholds.noEatingHours        || ALERT_THRESHOLDS.noEatingMs / 3600000)        * 3600000;

  // 1. DISAPPEARED
  if (cat.lastSeen) {
    const timeSinceLastSeen = now - new Date(cat.lastSeen).getTime();
    if (timeSinceLastSeen > disappearedMs) {
      const hrs = Math.round(timeSinceLastSeen / 3600000);
      await createAlertIfNotExists(
        cat._id, userId, 'disappeared', 'high',
        `${cat.name} has not been detected for ${hrs} hour(s). Check camera or verify cat location.`
      );
    }
  }

  // 2. SLEEPING TOO LONG
  const recentData = await MonitoringData.find({ catId: cat._id })
    .sort({ timestamp: -1 }).limit(30);

  if (recentData.length >= ALERT_THRESHOLDS.minPointsForSleepCheck) {
    const allSleeping = recentData.every((d) =>
      d.activity === 'sleeping' || d.activity === 'sleeping/sitting'
    );
    if (allSleeping) {
      const oldestTs = new Date(recentData[recentData.length - 1].timestamp).getTime();
      const sleepDurationMs = now - oldestTs;
      if (sleepDurationMs > sleepingTooLongMs) {
        const hrs = Math.round(sleepDurationMs / 3600000);
        await createAlertIfNotExists(
          cat._id, userId, 'sleeping_too_long', 'medium',
          `${cat.name} has been sleeping for ${hrs}+ hour(s). May need food, water, or veterinary attention.`
        );
      }
    }
  }

  // 3. NO EATING
  const since = new Date(now - noEatingMs);
  const [hasRecentData, hasRecentEating] = await Promise.all([
    MonitoringData.findOne({ catId: cat._id, timestamp: { $gte: since } }),
    MonitoringData.findOne({
      catId: cat._id,
      activity: { $in: ['eating', 'drinking', 'eating/drinking'] },
      timestamp: { $gte: since },
    }),
  ]);
  if (hasRecentData && !hasRecentEating) {
    const hrs = Math.round(noEatingMs / 3600000);
    await createAlertIfNotExists(
      cat._id, userId, 'no_eating', 'medium',
      `${cat.name} has not been observed eating for ${hrs}+ hours. Check food bowl and appetite.`
    );
  }
}

// Run condition checks for all active cats every 10 minutes
let conditionCheckInterval = null;
function startConditionChecks() {
  if (conditionCheckInterval) return;
  conditionCheckInterval = setInterval(async () => {
    try {
      const cats = await Cat.find({ status: 'active' });
      for (const cat of cats) await checkAlertConditions(cat);
    } catch (err) {
      console.error('Alert condition check error:', err.message);
    }
  }, 10 * 60 * 1000); // every 10 minutes
  console.log('Smart alert condition checks started');
}

// ==================== WEBSOCKET ====================

const clients = new Set();

wss.on('connection', (ws, req) => {
  // Verify JWT from ?token= query param
  try {
    const url = new URL(req.url, 'http://localhost');
    const token = url.searchParams.get('token');
    if (!token) { ws.close(1008, 'No token'); return; }
    const payload = jwt.verify(token, JWT_SECRET);
    ws.userId = payload.id;
  } catch {
    ws.close(1008, 'Invalid token');
    return;
  }
  console.log('Client connected');
  clients.add(ws);

  ws.send(JSON.stringify({
    type: 'connection',
    message: 'Connected to cat monitoring server',
    timestamp: new Date(),
  }));

  ws.on('message', async (message) => {
    try {
      const data = JSON.parse(message);

      if (data.type === 'subscribe') {
        ws.catId = data.catId;
        console.log(`Client subscribed to cat: ${data.catId}`);
      }

      if (data.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', timestamp: new Date() }));
      }
    } catch (err) {
      console.error('WS message parse error:', err.message);
    }
  });

  ws.on('close', () => {
    clients.delete(ws);
    console.log('Client disconnected');
  });

  ws.on('error', (error) => {
    console.error('WebSocket error:', error);
    clients.delete(ws);
  });
});

// Send to all clients of a specific user
function broadcastToUser(userId, data) {
  const payload = JSON.stringify(data);
  const uid = userId.toString();
  clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN && client.userId === uid) {
      client.send(payload);
    }
  });
}

function broadcast(data) {
  const payload = JSON.stringify(data);
  clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

function broadcastToCat(catId, userId, data) {
  const payload = JSON.stringify(data);
  const uid = userId.toString();
  clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN && client.userId === uid) {
      if (!client.catId || client.catId === catId.toString()) {
        client.send(payload);
      }
    }
  });
}

// ==================== CLIP AND VIDEO LINKS ====================
// A browser tab or <img> cannot send the login header, so apps ask for a short-lived link to
// one clip or camera. Each kind has its own secret, so a link can never be used to log in.
const CLIP_LINK_SECRET = `${JWT_SECRET}:clip-link`;
const STREAM_LINK_SECRET = `${JWT_SECRET}:stream-link`;

function sendClip(res, alert) {
  const file = alert?.clipPath && path.join(CLIPS_DIR, path.basename(alert.clipPath));
  if (!file || !fs.existsSync(file)) return res.status(404).json({ error: 'Clip file not found' });
  res.sendFile(file);
}

// Must stay above the login check below: the link itself is the permission.
app.get('/api/clips/:key', async (req, res) => {
  let alertId;
  try { ({ alertId } = jwt.verify(req.params.key, CLIP_LINK_SECRET)); }
  catch { return res.status(401).json({ error: 'This clip link has expired. Open it again from the app.' }); }
  try {
    sendClip(res, await Alert.findById(alertId));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Live video: passes on the MJPEG stream from camera_manager until the viewer leaves
app.get('/api/streams/:key', async (req, res) => {
  let cameraId;
  try { ({ cameraId } = jwt.verify(req.params.key, STREAM_LINK_SECRET)); }
  catch { return res.status(401).send('This video link has expired'); }

  const upstream = new AbortController();
  res.on('close', () => upstream.abort());
  try {
    const streamBase = process.env.STREAM_BASE || 'http://localhost:5002';
    const video = await fetch(`${streamBase}/stream/${cameraId}`, { signal: upstream.signal });
    if (!video.ok) return res.status(502).send('Stream unavailable');
    res.setHeader('Content-Type', video.headers.get('content-type') || 'multipart/x-mixed-replace; boundary=frame');
    res.setHeader('Cache-Control', 'no-cache');
    await pipeline(Readable.fromWeb(video.body), res);
  } catch {
    // The viewer left, or the camera manager is off or stopped
    if (!res.headersSent && !res.destroyed) res.status(502).send('Stream unavailable');
  }
});

// ==================== PROTECT ALL /api/* EXCEPT /api/auth/* ====================

// Shared with camera_manager.py only. A new random one per start unless set in .env.
const DETECTOR_TOKEN = process.env.DETECTOR_TOKEN || crypto.randomBytes(32).toString('hex');

app.use('/api', (req, res, next) => {
  if (req.path.startsWith('/auth/')) return next();
  // Allow the Python detector to access camera list + mappings with a shared secret
  if (DETECTOR_TOKEN && req.headers['x-detector-token'] === DETECTOR_TOKEN) {
    req.user = { id: null, isDetector: true };
    return next();
  }
  return authMiddleware(req, res, next);
});

// ==================== ROUTES ====================

// --- Cats ---

app.get('/api/cats', async (req, res) => {
  try {
    // Own cats
    const ownCats = await Cat.find({ userId: req.user.id }).sort({ createdAt: -1 });
    const ownWithRole = ownCats.map((c) => ({ ...c.toObject(), _role: 'owner' }));

    // Shared cats (viewer access)
    const shares = await Share.find({ viewerUserId: req.user.id, accepted: true })
      .populate('catId');
    const sharedWithRole = shares
      .filter((s) => s.catId)
      .map((s) => ({ ...s.catId.toObject(), _role: 'viewer', _shareId: s._id }));

    res.json([...ownWithRole, ...sharedWithRole]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/cats', async (req, res) => {
  try {
    const body = { ...req.body, userId: req.user.id };
    // Strip empty strings so sparse unique indexes (microchipId) don't conflict
    Object.keys(body).forEach((k) => { if (body[k] === '') delete body[k]; });
    if (!body.microchipId) delete body.microchipId; // the phone app sends null, which also counts as a duplicate
    const cat = await Cat.create(body);
    broadcastToUser(req.user.id, { type: 'cat_added', cat, timestamp: new Date() });
    res.status(201).json(cat);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Cats that have a reference photo. Must stay above /api/cats/:id, which would catch it.
app.get('/api/cats/with-photos', async (req, res) => {
  try {
    const cats = await Cat.find({ userId: req.user.id, referencePhoto: { $exists: true, $ne: null } })
      .select('name breed referencePhoto referencePhotoType')
      .sort({ createdAt: -1 });
    res.json(cats);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/cats/:id', async (req, res) => {
  try {
    const cat = await Cat.findOne({ _id: req.params.id, userId: req.user.id });
    if (!cat) return res.status(404).json({ error: 'Cat not found' });
    res.json(cat);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/cats/:id', async (req, res) => {
  try {
    const fields = editableFields(req.body);
    const update = { $set: fields };
    if ('microchipId' in fields && !fields.microchipId) {
      delete fields.microchipId;
      update.$unset = { microchipId: 1 }; // a stored blank would clash with other cats without a chip
    }
    const cat = await Cat.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.id },
      update,
      { new: true }
    );
    if (!cat) return res.status(404).json({ error: 'Cat not found' });
    broadcastToUser(req.user.id, { type: 'cat_updated', cat, timestamp: new Date() });
    res.json(cat);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/cats/:id', async (req, res) => {
  try {
    const cat = await Cat.findOneAndDelete({ _id: req.params.id, userId: req.user.id });
    if (!cat) return res.status(404).json({ error: 'Cat not found' });
    broadcastToUser(req.user.id, { type: 'cat_deleted', catId: req.params.id, timestamp: new Date() });
    res.json({ message: 'Cat deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Upload / replace reference photo for auto-identification
app.put('/api/cats/:id/photo', async (req, res) => {
  try {
    const { photo, photoType } = req.body;
    if (!photo) return res.status(400).json({ error: 'No photo provided' });
    const cat = await Cat.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.id },
      { referencePhoto: photo, referencePhotoType: photoType || 'image/jpeg' },
      { new: true, select: '-referencePhoto' }
    );
    if (!cat) return res.status(404).json({ error: 'Cat not found' });
    broadcastToUser(req.user.id, { type: 'cat_updated', cat, timestamp: new Date() });
    res.json({ message: 'Reference photo saved', catId: req.params.id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Monitoring Data ---

app.get('/api/monitoring/:catId', requireCatAccess, async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 100;
    const data = await MonitoringData.find({ catId: req.params.catId })
      .sort({ timestamp: -1 })
      .limit(limit);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/monitoring/:catId', async (req, res) => {
  try {
    const { role } = await canAccessCat(req.params.catId, req.user.id);
    if (role !== 'owner') return res.status(403).json({ error: 'Only the cat owner can clear history' });
    const result = await MonitoringData.deleteMany({ catId: req.params.catId });
    res.json({ message: `Deleted ${result.deletedCount} monitoring records` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/monitoring', async (req, res) => {
  try {
    if (!(await canWriteCat(req.user, req.body.catId))) return res.status(404).json({ error: 'Cat not found' });
    const behaviorAnalysis = analyzeBehavior(req.body);
    const alertLevel = determineAlertLevel(req.body, behaviorAnalysis);

    const data = await MonitoringData.create({ ...req.body, behaviorAnalysis, alertLevel });

    broadcastToCat(req.body.catId, req.user.id, {
      type: 'monitoring_update',
      catId: req.body.catId,
      data,
      timestamp: new Date(),
    });

    res.status(201).json(data);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// --- Alerts ---

// POST /api/alerts — receives alerts from Python motion_detector AlertManager
app.post('/api/alerts', async (req, res) => {
  try {
    const { catId, alertType, message } = req.body;
    if (!catId || !alertType || !message) {
      return res.status(400).json({ error: 'catId, alertType and message are required' });
    }

    if (!(await canWriteCat(req.user, catId))) return res.status(404).json({ error: 'Cat not found' });

    // Map Python alert types to backend severity
    const severityMap = {
      sleeping_too_long: 'low',
      no_eating:         'high',
      abnormal_behavior: 'medium',
    };
    const type     = alertType;
    const severity = severityMap[alertType] || 'medium';

    const cat = await Cat.findById(catId).select('userId');
    if (!cat) return res.status(404).json({ error: 'Cat not found' });

    const alert = await createAlertIfNotExists(catId, cat.userId.toString(), type, severity, message);
    res.json(alert || { skipped: true, reason: 'duplicate unresolved alert' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/alerts', async (req, res) => {
  try {
    const userCatIds = await Cat.find({ userId: req.user.id }).distinct('_id');
    const filter = { catId: { $in: userCatIds } };
    if (req.query.resolved !== undefined) {
      filter.resolved = req.query.resolved === 'true';
    }
    const alerts = await Alert.find(filter)
      .populate('catId', 'name breed')
      .sort({ createdAt: -1 })
      .limit(100);
    res.json(alerts);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/alerts/:catId', requireCatAccess, async (req, res) => {
  try {
    const alerts = await Alert.find({ catId: req.params.catId }).sort({ createdAt: -1 });
    res.json(alerts);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create a demo alert with a pre-generated clip (for presentations)
app.post('/api/alerts/demo', authMiddleware, async (req, res) => {
  try {
    const { catId, type, severity, message, clipFile } = req.body;
    const cat = await Cat.findOne({ _id: catId, userId: req.user.id });
    if (!cat) return res.status(404).json({ error: 'Cat not found' });
    const alertDoc = await Alert.create({
      catId,
      type:     type     || 'abnormal_behavior',
      severity: !severity || severity === 'critical' ? 'high' : severity, // alerts have no 'critical' level
      message:  message  || `${cat.name} — Cat fighting detected (demo)`,
      clipPath: clipFile ? path.basename(String(clipFile)) : null,
    });
    broadcastToUser(req.user.id, { type: 'alert', alert: alertDoc.toObject(), timestamp: new Date() });
    res.status(201).json(alertDoc);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Serve a recorded alert clip
app.get('/api/alerts/:alertId/clip', authMiddleware, async (req, res) => {
  try {
    const alert = await Alert.findById(req.params.alertId);
    if (!alert?.clipPath || !(await canAccessCat(alert.catId, req.user.id)).access) {
      return res.status(404).json({ error: 'No clip for this alert' });
    }
    sendClip(res, alert);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Get a link to a clip that works for 5 minutes without logging in
app.post('/api/alerts/:alertId/clip-link', async (req, res) => {
  try {
    const alert = await Alert.findById(req.params.alertId);
    if (!alert?.clipPath || !(await canAccessCat(alert.catId, req.user.id)).access) {
      return res.status(404).json({ error: 'No clip for this alert' });
    }
    const key = jwt.sign({ alertId: alert._id.toString() }, CLIP_LINK_SECRET, { expiresIn: '5m' });
    res.json({ path: `/api/clips/${key}` });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Send PDF report to vet via email
app.post('/api/cats/:id/send-vet-report', authMiddleware, async (req, res) => {
  try {
    const cat = await Cat.findOne({ _id: req.params.id, userId: req.user.id });
    if (!cat) return res.status(404).json({ error: 'Cat not found' });
    if (!cat.vetEmail) return res.status(400).json({ error: 'No vet email set for this cat' });
    const transporter = emailTransporter || global._emailTransporter;
    if (!transporter) return res.status(503).json({ error: 'Email not configured — set SMTP credentials in Settings' });
    const { pdfBase64, period, dateLabel } = req.body;
    if (!pdfBase64) return res.status(400).json({ error: 'pdfBase64 required' });
    const pdfBuffer = Buffer.from(pdfBase64, 'base64');
    const filename = `CatMon_${cat.name}_${period || 'report'}_${new Date().toISOString().split('T')[0]}.pdf`;
    await transporter.sendMail({
      from: `"Cat Monitor" <${process.env.SMTP_USER}>`,
      to: cat.vetEmail,
      subject: `[Cat Monitor] Activity Report — ${cat.name} (${dateLabel || period})`,
      html: `
        <div style="font-family:sans-serif;max-width:500px;margin:0 auto;padding:24px;border:1px solid #dde5f5;border-radius:12px">
          <h2 style="color:#2563eb;margin:0 0 8px">Cat Monitor — Activity Report</h2>
          <p style="color:#1a2035;font-size:14px;margin:0 0 16px">Please find attached the activity report for <strong>${cat.name}</strong> (${dateLabel || period}).</p>
          <p style="font-size:12px;color:#9ca3af;margin-top:16px">Generated by Cat Monitor · ${new Date().toLocaleString()}</p>
        </div>`,
      attachments: [{ filename, content: pdfBuffer, contentType: 'application/pdf' }],
    });
    res.json({ ok: true, sentTo: cat.vetEmail });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Manual backup download
app.get('/api/backup/download', authMiddleware, async (req, res) => {
  try {
    const [cats, alerts, monitoring, cameras] = await Promise.all([
      Cat.find({ userId: req.user.id }).lean(),
      Alert.find({ catId: { $in: await Cat.find({ userId: req.user.id }).distinct('_id') } }).lean(),
      MonitoringData.find({ catId: { $in: await Cat.find({ userId: req.user.id }).distinct('_id') } }).lean(),
      Camera.find({ userId: req.user.id }).lean(),
    ]);
    const payload = { exportedAt: new Date(), user: req.user.id, cats, alerts, monitoring, cameras };
    res.setHeader('Content-Disposition', `attachment; filename="catmon-backup-${new Date().toISOString().slice(0,10)}.json"`);
    res.setHeader('Content-Type', 'application/json');
    res.json(payload);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/alerts/:alertId/resolve', async (req, res) => {
  try {
    const alert = await Alert.findById(req.params.alertId);
    if (!alert) return res.status(404).json({ error: 'Alert not found' });
    // Only the cat owner can resolve alerts
    const { role } = await canAccessCat(alert.catId, req.user.id);
    if (role !== 'owner') return res.status(403).json({ error: 'Only the cat owner can resolve alerts' });
    alert.resolved = true;
    alert.resolvedAt = new Date();
    await alert.save();
    broadcastToUser(req.user.id, { type: 'alert_resolved', alertId: req.params.alertId, timestamp: new Date() });
    res.json(alert);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Owners and accepted viewers may read a cat's data. The detector token may read any cat.
async function requireCatAccess(req, res, next) {
  try {
    if (req.user.isDetector || (await canAccessCat(req.params.catId, req.user.id)).access) return next();
    res.status(404).json({ error: 'Cat not found' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// Only the owner (or the detector) may add data to a cat; viewers are read-only.
async function canWriteCat(user, catId) {
  if (user.isDetector) return true;
  return !!catId && (await canAccessCat(catId, user.id)).role === 'owner';
}

// Limits a camera lookup to the user's own cameras. The detector may use any camera.
function cameraFilter(user, cameraId) {
  return user.isDetector ? { _id: cameraId } : { _id: cameraId, userId: user.id };
}

// Fields a user may change: never the owner or id, and no MongoDB operators or paths.
function editableFields(body) {
  return Object.fromEntries(Object.entries(body)
    .filter(([key]) => !['userId', '_id'].includes(key) && !/[$.]/.test(key)));
}

// True if every cat in the mappings belongs to the user or was already on the camera.
async function canMapCats(userId, mappings, existing = []) {
  if (!mappings) return true;
  const idOf = (m) => String(m?.catId?._id || m?.catId);
  const known = new Set(existing.map(idOf));
  const added = [...new Set([].concat(mappings).map(idOf))].filter((id) => !known.has(id));
  return (await Cat.countDocuments({ _id: { $in: added }, userId })) === added.length;
}

// Helper — returns true if userId owns the cat OR has an accepted share for it
async function canAccessCat(catId, userId) {
  const owned = await Cat.findOne({ _id: catId, userId });
  if (owned) return { access: true, role: 'owner' };
  const share = await Share.findOne({ catId, viewerUserId: userId, accepted: true });
  if (share) return { access: true, role: 'viewer' };
  return { access: false, role: null };
}

// --- Stats & Analytics ---

app.get('/api/stats/:catId', requireCatAccess, async (req, res) => {
  try {
    const catId = new mongoose.Types.ObjectId(req.params.catId);

    const [latestData, activities, zoneStats, alertCounts] = await Promise.all([
      MonitoringData.findOne({ catId }).sort({ timestamp: -1 }),
      MonitoringData.aggregate([
        { $match: { catId } },
        { $group: { _id: '$activity', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      MonitoringData.aggregate([
        { $match: { catId } },
        { $group: { _id: '$zone', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      Alert.aggregate([
        { $match: { catId } },
        { $group: { _id: '$severity', count: { $sum: 1 } } },
      ]),
    ]);

    res.json({
      latestData,
      activities,
      zoneStats,
      alertCounts,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// History with time filter
app.get('/api/history/:catId', requireCatAccess, async (req, res) => {
  try {
    const hours = parseInt(req.query.hours) || 24;
    const since = new Date(Date.now() - hours * 60 * 60 * 1000);

    const data = await MonitoringData.find({
      catId: req.params.catId,
      timestamp: { $gte: since },
    }).sort({ timestamp: 1 });

    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Reports ---

app.get('/api/report/:catId', requireCatAccess, async (req, res) => {
  try {
    const { period = 'weekly', startDate, endDate } = req.query;
    let since, until;
    if (startDate && endDate) {
      since = new Date(startDate); since.setHours(0, 0, 0, 0);
      until = new Date(endDate);   until.setHours(23, 59, 59, 999);
    } else {
      until = new Date();
      if (period === 'daily') {
        since = new Date(); since.setHours(0, 0, 0, 0);
      } else {
        const days = period === 'monthly' ? 30 : 7;
        since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      }
    }

    const timeFilter = until ? { $gte: since, $lte: until } : { $gte: since };
    const [data, alerts] = await Promise.all([
      MonitoringData.find({ catId: req.params.catId, timestamp: timeFilter }).sort({ timestamp: 1 }),
      Alert.find({ catId: req.params.catId, createdAt: timeFilter }).sort({ createdAt: -1 }),
    ]);

    // Activity & zone frequency counts
    const activityFrequency = {};
    const zoneFrequency = {};
    for (const d of data) {
      if (d.activity) activityFrequency[d.activity] = (activityFrequency[d.activity] || 0) + 1;
      if (d.zone)     zoneFrequency[d.zone]         = (zoneFrequency[d.zone]     || 0) + 1;
    }

    // Daily breakdown
    const dailyMap = {};
    for (const d of data) {
      const day = new Date(d.timestamp).toISOString().split('T')[0];
      if (!dailyMap[day]) dailyMap[day] = { activities: {}, zones: {}, postures: {} };
      const db = dailyMap[day];
      if (d.activity) db.activities[d.activity] = (db.activities[d.activity] || 0) + 1;
      if (d.zone)     db.zones[d.zone]           = (db.zones[d.zone]     || 0) + 1;
      if (d.posture)  db.postures[d.posture]      = (db.postures[d.posture]  || 0) + 1;
    }

    const dailyBreakdown = Object.entries(dailyMap).map(([date, d]) => ({
      date,
      activities: d.activities,
      topZone:    Object.entries(d.zones).sort((a, b) => b[1] - a[1])[0]?.[0] || null,
      topPosture: Object.entries(d.postures).sort((a, b) => b[1] - a[1])[0]?.[0] || null,
    }));

    const mostCommonActivity = Object.entries(activityFrequency).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    const abnormalAlerts = alerts.filter((a) => ['abnormal_behavior', 'health_emergency'].includes(a.type));

    res.json({
      period,
      since,
      totalReadings: data.length,
      activityFrequency,
      zoneFrequency,
      dailyBreakdown,
      mostCommonActivity,
      alertSummary: {
        total: alerts.length,
        unresolved: alerts.filter((a) => !a.resolved).length,
        byType: alerts.reduce((acc, a) => { acc[a.type] = (acc[a.type] || 0) + 1; return acc; }, {}),
        abnormal: abnormalAlerts.length,
      },
      recentAlerts: alerts.slice(0, 10).map((a) => ({
        type: a.type, severity: a.severity, message: a.message,
        createdAt: a.createdAt, resolved: a.resolved,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Activity Trends (current period vs previous period) ---

app.get('/api/trends/:catId', requireCatAccess, async (req, res) => {
  try {
    const days = Math.min(parseInt(req.query.days) || 7, 90);
    const now          = new Date();
    const currentStart = new Date(now - days * 24 * 60 * 60 * 1000);
    const prevStart    = new Date(now - 2 * days * 24 * 60 * 60 * 1000);

    const [currentData, prevData, currentAlerts, prevAlerts] = await Promise.all([
      MonitoringData.find({ catId: req.params.catId, timestamp: { $gte: currentStart } }),
      MonitoringData.find({ catId: req.params.catId, timestamp: { $gte: prevStart, $lt: currentStart } }),
      Alert.find({ catId: req.params.catId, createdAt: { $gte: currentStart } }),
      Alert.find({ catId: req.params.catId, createdAt: { $gte: prevStart, $lt: currentStart } }),
    ]);

    function countActivities(data) {
      const counts = {};
      for (const d of data) {
        if (d.activity) counts[d.activity] = (counts[d.activity] || 0) + 1;
      }
      return counts;
    }

    function pctChange(curr, prev) {
      if (prev === 0) return curr > 0 ? 100 : 0;
      return Math.round(((curr - prev) / prev) * 100);
    }

    const currCounts = countActivities(currentData);
    const prevCounts = countActivities(prevData);
    const allActivities = [...new Set([...Object.keys(currCounts), ...Object.keys(prevCounts)])];

    const activityTrends = {};
    for (const act of allActivities) {
      const curr = currCounts[act] || 0;
      const prev = prevCounts[act] || 0;
      activityTrends[act] = { current: curr, previous: prev, change: pctChange(curr, prev) };
    }

    // Per-day counts for sparkline (current period only)
    const dailyActivity = {};
    for (const d of currentData) {
      const day = new Date(d.timestamp).toISOString().split('T')[0];
      if (!dailyActivity[day]) dailyActivity[day] = {};
      if (d.activity) dailyActivity[day][d.activity] = (dailyActivity[day][d.activity] || 0) + 1;
    }

    res.json({
      periodDays: days,
      activityTrends,
      alertTrend: {
        current: currentAlerts.length,
        previous: prevAlerts.length,
        change: pctChange(currentAlerts.length, prevAlerts.length),
      },
      dataTrend: {
        current: currentData.length,
        previous: prevData.length,
        change: pctChange(currentData.length, prevData.length),
      },
      dailyActivity,  // { "2025-03-20": { eating: 3, sleeping: 10 }, ... }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Behavior Knowledge ---

app.get('/api/behaviors', async (req, res) => {
  try {
    const behaviors = await BehaviorKnowledge.find().sort({ severity: 1 });
    res.json(behaviors);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/behaviors/:behavior', async (req, res) => {
  try {
    const knowledge = await BehaviorKnowledge.findOne({ behavior: req.params.behavior });
    if (!knowledge) return res.status(404).json({ error: 'Behavior not found' });
    res.json(knowledge);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Cameras ---

app.get('/api/cameras', async (req, res) => {
  try {
    const filter = req.user.isDetector ? {} : { userId: req.user.id };
    const cameras = await Camera.find(filter)
      .populate('catMappings.catId', 'name breed')
      .sort({ createdAt: -1 });
    // Attach go2rtc stream URLs for RTSP cameras
    const result = cameras.map((c) => {
      const obj = c.toObject();
      if (c.source && c.source.startsWith('rtsp')) {
        const name = go2rtcStreamName(c._id);
        obj.streamUrls = {
          webrtc: `${GO2RTC_URL}/api/webrtc?src=${name}`,
          hls:    `${GO2RTC_URL}/hls/${name}/index.m3u8`,
          mjpeg:  `${GO2RTC_URL}/api/frame.jpeg?src=${name}`,
        };
      }
      return obj;
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Live cameras for viewer (own + shared) ──────────────────────────────────

app.get('/api/live-cameras', async (req, res) => {
  try {
    // Own cameras
    const ownCameras = await Camera.find({ userId: req.user.id })
      .populate('catMappings.catId', 'name').sort({ createdAt: -1 });
    const ownResult = ownCameras.map((c) => ({ ...c.toObject(), _role: 'owner' }));

    // Cameras where viewer has share access to at least one mapped cat
    const acceptedShares = await Share.find({ viewerUserId: req.user.id, accepted: true });
    const sharedCatIds = acceptedShares.map((s) => s.catId.toString());

    const sharedCameras = sharedCatIds.length > 0
      ? await Camera.find({ 'catMappings.catId': { $in: sharedCatIds } })
          .populate('catMappings.catId', 'name').sort({ createdAt: -1 })
      : [];

    // Deduplicate — don't include own cameras twice
    const ownIds = new Set(ownCameras.map((c) => c._id.toString()));
    const sharedResult = sharedCameras
      .filter((c) => !ownIds.has(c._id.toString()))
      .map((c) => {
        // The source can contain the camera's address and password, so viewers never get it
        const { source, ...camera } = c.toObject();
        return { ...camera, _role: 'viewer' };
      });

    res.json([...ownResult, ...sharedResult]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// The owner may watch a camera, and so may viewers of a cat that is linked to it
async function canViewCamera(camera, userId) {
  if (camera.userId.toString() === userId) return true;
  const catIds = camera.catMappings.map((m) => m.catId);
  return !!(await Share.exists({ catId: { $in: catIds }, viewerUserId: userId, accepted: true }));
}

// Get a link that starts this camera's video within the next minute without logging in
app.post('/api/live/:cameraId/stream-link', async (req, res) => {
  try {
    const camera = await Camera.findById(req.params.cameraId);
    if (!camera || !(await canViewCamera(camera, req.user.id))) return res.status(404).json({ error: 'Camera not found' });
    const key = jwt.sign({ cameraId: camera._id.toString() }, STREAM_LINK_SECRET, { expiresIn: '1m' });
    res.json({ path: `/api/streams/${key}` });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Single JPEG snapshot — used by Flutter (polls frames via Authorization header) ──
app.get('/api/live/:cameraId/snapshot', async (req, res) => {
  try {
    const camera = await Camera.findById(req.params.cameraId);
    if (!camera) return res.status(404).send('Camera not found');

    if (!(await canViewCamera(camera, req.user.id))) return res.status(403).send('Access denied');

    const streamBase = process.env.STREAM_BASE || 'http://localhost:5002';
    const upstream = await fetch(`${streamBase}/snapshot/${req.params.cameraId}`);
    if (!upstream.ok) return res.status(502).send('Stream unavailable');

    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-cache');
    const buf = await upstream.arrayBuffer();
    res.send(Buffer.from(buf));
  } catch (err) {
    if (!res.headersSent) res.status(500).send(err.message);
  }
});

app.post('/api/cameras', async (req, res) => {
  try {
    const { source } = req.body;
    if (source !== undefined && source !== '') {
      const existing = await Camera.findOne({ userId: req.user.id, source: String(source) });
      if (existing) {
        return res.status(400).json({ error: `Camera source "${source}" is already used by "${existing.name}". Each camera source must be unique.` });
      }
    }
    if (!(await canMapCats(req.user.id, req.body.catMappings))) return res.status(403).json({ error: 'You can only map your own cats' });
    const camera = await Camera.create({ ...req.body, userId: req.user.id });
    await go2rtcAddStream(camera._id, camera.source); // register in go2rtc
    res.status(201).json(camera);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/cameras/:id', async (req, res) => {
  try {
    const { source } = req.body;
    if (source !== undefined && source !== '') {
      const existing = await Camera.findOne({
        userId: req.user.id,
        source: String(source),
        _id: { $ne: req.params.id },
      });
      if (existing) {
        return res.status(400).json({ error: `Camera source "${source}" is already used by "${existing.name}". Each camera source must be unique.` });
      }
    }
    const current = await Camera.findOne({ _id: req.params.id, userId: req.user.id });
    if (!current) return res.status(404).json({ error: 'Camera not found' });
    const changes = editableFields(req.body);
    if (!(await canMapCats(req.user.id, changes.catMappings, current.catMappings))) {
      return res.status(403).json({ error: 'You can only map your own cats' });
    }
    const camera = await Camera.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.id },
      { $set: changes },
      { new: true }
    ).populate('catMappings.catId', 'name breed');
    if (!camera) return res.status(404).json({ error: 'Camera not found' });
    await go2rtcAddStream(camera._id, camera.source); // re-register with new URL if source changed
    res.json(camera);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/cameras/:id', async (req, res) => {
  try {
    const camera = await Camera.findOneAndDelete({ _id: req.params.id, userId: req.user.id });
    if (!camera) return res.status(404).json({ error: 'Camera not found' });
    await go2rtcRemoveStream(camera._id); // remove from go2rtc
    res.json({ message: 'Camera deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get camera mappings for the Python detector (camera owner or detector token)
app.get('/api/cameras/:id/mappings', async (req, res) => {
  try {
    const camera = await Camera.findOne(cameraFilter(req.user, req.params.id))
      .populate('catMappings.catId', 'name');
    if (!camera) return res.status(404).json({ error: 'Camera not found' });
    res.json({ cameraId: camera._id, name: camera.name, catMappings: camera.catMappings });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Cats the detector may match to this camera: those of the camera's owner
app.get('/api/cameras/:id/cats', async (req, res) => {
  try {
    const camera = await Camera.findOne(cameraFilter(req.user, req.params.id)).select('userId');
    if (!camera) return res.status(404).json({ error: 'Camera not found' });
    res.json(await Cat.find({ userId: camera.userId }).select('name'));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// The detector forgets its track numbers when it (re)connects, so old mappings are wrong
app.delete('/api/cameras/:id/mappings', async (req, res) => {
  try {
    const camera = await Camera.findOneAndUpdate(cameraFilter(req.user, req.params.id), { $set: { catMappings: [] } });
    if (!camera) return res.status(404).json({ error: 'Camera not found' });
    res.json({ message: 'Mappings cleared' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Auto-remap: camera_manager updates a track→cat mapping when track ID changes
app.post('/api/cameras/:id/mappings', async (req, res) => {
  try {
    const { trackId, catId } = req.body;
    if (!trackId || !catId) return res.status(400).json({ error: 'trackId and catId required' });
    const camera = await Camera.findOne(cameraFilter(req.user, req.params.id));
    if (!camera) return res.status(404).json({ error: 'Camera not found' });
    if (!(await canMapCats(camera.userId, [{ catId }], camera.catMappings))) {
      return res.status(403).json({ error: "Only the camera owner's cats can be mapped" });
    }
    // Remove any existing mapping for this catId, then add new one
    camera.catMappings = camera.catMappings.filter(
      (m) => m.catId.toString() !== catId.toString()
    );
    camera.catMappings.push({ trackId: Number(trackId), catId });
    await camera.save();
    broadcastToUser(camera.userId.toString(), { type: 'camera_updated', cameraId: camera._id });
    res.json({ message: 'Mapping updated', trackId, catId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Unmapped track — Python posts once per new unknown track; we push a WS event to the owner
app.post('/api/unmapped-track', async (req, res) => {
  try {
    const { cameraId, cameraName, trackId } = req.body;
    const camera = await Camera.findOne(cameraFilter(req.user, cameraId)).select('userId');
    if (!camera) return res.json({ ok: false });
    broadcastToUser(camera.userId, { type: 'unmapped_track', cameraId, cameraName, trackId });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Batch monitoring — receive multiple cat detections from one camera frame
app.post('/api/monitoring/batch', async (req, res) => {
  try {
    const { cameraId, detections } = req.body;
    // detections: [{ trackId, activity, confidence, bbox }]
    if (!cameraId || !Array.isArray(detections)) {
      return res.status(400).json({ error: 'cameraId and detections[] required' });
    }

    const camera = await Camera.findOne(cameraFilter(req.user, cameraId));
    if (!camera) return res.status(404).json({ error: 'Camera not found' });

    // Notify user about unmapped tracks so they can assign them in the app
    const unmappedTracks = detections.filter(
      (det) => !camera.catMappings.find((m) => m.trackId === det.trackId)
    );
    if (unmappedTracks.length > 0) {
      broadcastToUser(camera.userId.toString(), {
        type: 'unmapped_cat',
        cameraId: camera._id.toString(),
        cameraName: camera.name,
        trackIds: unmappedTracks.map((d) => d.trackId),
        timestamp: new Date(),
      });
    }

    const created = [];
    for (const det of detections) {
      // Prefer catId sent directly by the Python detector (already resolved in
      // cat_map). Fall back to the DB mapping lookup for backwards compatibility.
      let resolvedCatId = det.catId;
      if (!resolvedCatId) {
        const mapping = camera.catMappings.find((m) => m.trackId === det.trackId);
        if (!mapping) continue;
        resolvedCatId = mapping.catId;
      }
      // A camera may only record activity for its owner's cats
      if (!(await Cat.exists({ _id: resolvedCatId, userId: camera.userId }))) continue;

      const rawData = {
        catId: resolvedCatId,
        cameraId,
        trackId: det.trackId,
        activity: det.activity,
        zone: camera.name,
        posture: inferPosture(det.activity),
        alertLevel: det.confidence < 0.5 ? 'warning' : 'normal',
        notes: `Camera CV (${(det.confidence * 100).toFixed(0)}% conf)`,
      };

      const behaviorAnalysis = analyzeBehavior(rawData);
      const alertLevel = determineAlertLevel(rawData, behaviorAnalysis);

      const doc = await MonitoringData.create({ ...rawData, behaviorAnalysis, alertLevel });
      await Cat.findByIdAndUpdate(resolvedCatId, { lastSeen: new Date() });

      broadcastToCat(resolvedCatId, camera.userId, {
        type: 'monitoring_update',
        catId: resolvedCatId.toString(),
        data: doc,
        source: 'camera',
        timestamp: new Date(),
      });

      if (ABNORMAL_BEHAVIORS.includes(behaviorAnalysis.detectedBehavior)) {
        const type = behaviorAnalysis.detectedBehavior === 'seizure' ? 'health_emergency' : 'abnormal_behavior';
        await createAlertIfNotExists(
          resolvedCatId, camera.userId, type,
          type === 'health_emergency' ? 'high' : 'medium',
          `🚨 [Camera ${camera.name}] Track ${det.trackId}: ${behaviorAnalysis.detectedBehavior} — ${behaviorAnalysis.recommendation}`
        );
      }

      created.push(doc);
    }

    res.status(201).json({ created: created.length, records: created });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// --- Camera Vision Analysis ---

app.post('/api/analyze-frame', async (req, res) => {
  try {
    const { catId, frame, mediaType, autoIdentify } = req.body;

    if (!frame) return res.status(400).json({ error: 'No frame provided' });
    if (catId && !(await canWriteCat(req.user, catId))) return res.status(404).json({ error: 'Cat not found' });
    if (!process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY === 'your_anthropic_api_key_here') {
      return res.status(400).json({ error: 'ANTHROPIC_API_KEY not configured in .env' });
    }

    let analysis;
    let resolvedCatId = catId;

    if (autoIdentify) {
      // Load the user's cats that have reference photos
      const catsWithPhotos = await Cat.find({ ...(!req.user.isDetector && { userId: req.user.id }), referencePhoto: { $exists: true, $ne: null } })
        .select('_id name breed referencePhoto referencePhotoType').lean();

      analysis = await identifyAndAnalyzeFrame(frame, mediaType || 'image/jpeg', catsWithPhotos);

      // Use the identified cat's ID if found
      if (analysis.identifiedCatId) resolvedCatId = analysis.identifiedCatId;
    } else {
      // Known cat — just analyze behavior
      let catName = 'the cat';
      if (catId) {
        const cat = await Cat.findById(catId).select('name').lean();
        if (cat) catName = cat.name;
      }
      analysis = await analyzeFrame(frame, mediaType || 'image/jpeg', catName);
    }

    // Save to MonitoringData if we have a catId and a cat was detected
    if (resolvedCatId && analysis.catDetected) {
      const monitoringDoc = await MonitoringData.create({
        catId: resolvedCatId,
        activity: analysis.activity,
        zone: analysis.zone || 'Unknown',
        posture: analysis.posture || 'unknown',
        alertLevel: analysis.alertLevel,
        behaviorAnalysis: {
          detectedBehavior: analysis.activity,
          confidence: analysis.confidence,
          description: analysis.description,
          indicators: analysis.indicators,
          recommendation: analysis.recommendation,
        },
        notes: analysis.notes,
      });

      await Cat.findByIdAndUpdate(resolvedCatId, { lastSeen: new Date() });

      const resolvedCat = await Cat.findById(resolvedCatId).lean();
      const catUserId = resolvedCat?.userId ?? req.user.id;

      // Broadcast live update
      broadcastToCat(resolvedCatId, catUserId, {
        type: 'monitoring_update',
        catId: resolvedCatId.toString(),
        data: monitoringDoc,
        source: 'camera',
        timestamp: new Date(),
      });

      // Only alert for genuinely abnormal behaviors detected by camera
      if (ABNORMAL_BEHAVIORS.includes(analysis.activity)) {
        const type = analysis.activity === 'seizure' ? 'health_emergency' : 'abnormal_behavior';
        const severity = type === 'health_emergency' ? 'high' : 'medium';
        await createAlertIfNotExists(
          resolvedCatId, catUserId, type, severity,
          `🚨 [Camera] ${catName}: ${analysis.activity} detected — ${analysis.recommendation || 'Investigate immediately'}`
        );
      }

      // Run time-based checks after each camera reading
      if (resolvedCat) await checkAlertConditions(resolvedCat);
    }

    res.json({ analysis, timestamp: new Date() });
  } catch (err) {
    console.error('Vision analysis error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// --- Multi-Cat Frame Analysis ---

app.post('/api/analyze-frame-multi', async (req, res) => {
  try {
    const { frame, mediaType } = req.body;
    if (!frame) return res.status(400).json({ error: 'No frame provided' });
    if (!process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY === 'your_anthropic_api_key_here') {
      return res.status(400).json({ error: 'ANTHROPIC_API_KEY not configured in .env' });
    }

    const catsWithPhotos = await Cat.find({ ...(!req.user.isDetector && { userId: req.user.id }), referencePhoto: { $exists: true, $ne: null } })
      .select('_id name breed referencePhoto referencePhotoType userId').lean();

    const analyses = await analyzeAllCatsInFrame(frame, mediaType || 'image/jpeg', catsWithPhotos);

    // Save a MonitoringData record for each identified cat
    for (const analysis of analyses) {
      if (!analysis.identifiedCatId) continue;
      const monitoringDoc = await MonitoringData.create({
        catId: analysis.identifiedCatId,
        activity: analysis.activity,
        zone: analysis.zone || 'Unknown',
        posture: analysis.posture || 'unknown',
        alertLevel: analysis.alertLevel,
        behaviorAnalysis: {
          detectedBehavior: analysis.activity,
          confidence: analysis.confidence,
          description: analysis.description,
          indicators: analysis.indicators,
          recommendation: analysis.recommendation,
        },
        notes: analysis.notes,
      });

      await Cat.findByIdAndUpdate(analysis.identifiedCatId, { lastSeen: new Date() });

      const resolvedCat = catsWithPhotos.find((c) => c._id.toString() === analysis.identifiedCatId);
      if (resolvedCat) {
        broadcastToCat(analysis.identifiedCatId, resolvedCat.userId, {
          type: 'monitoring_update',
          catId: analysis.identifiedCatId,
          data: monitoringDoc,
          source: 'camera',
          timestamp: new Date(),
        });

        if (ABNORMAL_BEHAVIORS.includes(analysis.activity)) {
          const type = analysis.activity === 'seizure' ? 'health_emergency' : 'abnormal_behavior';
          await createAlertIfNotExists(
            analysis.identifiedCatId, resolvedCat.userId, type, 'medium',
            `🚨 [Camera] ${analysis.identifiedCatName}: ${analysis.activity} detected — ${analysis.recommendation}`
          );
        }

        await checkAlertConditions(resolvedCat);
      }
    }

    res.json({ analyses, timestamp: new Date() });
  } catch (err) {
    console.error('Multi-cat vision analysis error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// --- Health ---

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    clients: clients.size,
    timestamp: new Date(),
  });
});

// ==================== START ====================

const PORT = process.env.PORT || 5000;

server.listen(PORT, async () => {
  console.log(`Server running on port ${PORT}`);

  // ── Auto-start go2rtc ──────────────────────────────────────
  const go2rtcExe  = path.join(__dirname, '..', 'go2rtc.exe');
  const go2rtcYaml = path.join(__dirname, '..', 'go2rtc.yaml');
  if (fs.existsSync(go2rtcExe)) {
    spawnChild('go2rtc', go2rtcExe, ['-config', go2rtcYaml], { cwd: path.dirname(go2rtcExe) });
  } else {
    console.warn('[go2rtc] go2rtc.exe not found at', go2rtcExe, '— skipping');
  }

  startCameraManager();

  await loadBehaviorKnowledge();

  // One-time migration: delete all cats/monitoring/alerts that pre-date per-user scoping
  try {
    const orphanCats = await Cat.find({ userId: { $exists: false } }).distinct('_id');
    if (orphanCats.length > 0) {
      await MonitoringData.deleteMany({ catId: { $in: orphanCats } });
      await Alert.deleteMany({ catId: { $in: orphanCats } });
      await Cat.deleteMany({ userId: { $exists: false } });
      console.log(`Cleaned up ${orphanCats.length} legacy cat(s) and their data`);
    }
  } catch (err) {
    console.error('Migration cleanup error:', err.message);
  }

  // Start smart alert condition checks (runs every 10 minutes)
  startConditionChecks();

  // Run initial backup then schedule daily (24h)
  runBackup();
  setInterval(runBackup, 24 * 60 * 60 * 1000);

});

module.exports = { app, server, wss, broadcast };
