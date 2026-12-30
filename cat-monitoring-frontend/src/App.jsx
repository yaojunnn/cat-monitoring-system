import { useState, useEffect, useRef, useCallback } from 'react';
import axios from 'axios';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid,
  Tooltip, ResponsiveContainer, PieChart, Pie, Cell, Legend,
} from 'recharts';
import {
  LayoutDashboard, Video, PawPrint, Camera, Bell, ClipboardList,
  Settings, Plus, Trash2, Pencil, LogOut, Wifi, WifiOff,
  MapPin, Activity, AlertCircle, Moon, Utensils,
  Sparkles, Zap, PersonStanding, Ghost, Stethoscope, CheckCircle2,
  ChevronRight, User, Lock, Mail, Eye, EyeOff, Cat,
  BrainCircuit, Lightbulb, X, Copy, Check, Satellite,
  CalendarDays, CalendarCheck,
} from 'lucide-react';
import { ExportPdfButton } from './PdfReport';
import './App.css';

const API = process.env.REACT_APP_API_URL || 'http://localhost:5000';
const WS_URL = process.env.REACT_APP_WS_URL || 'ws://localhost:5000';

// ==================== AUTH HELPERS ====================
// If 'cm_remember' flag is set → use localStorage (persists across restarts)
// Otherwise             → use sessionStorage (cleared when tab/browser closes)

function _isRemembered() { return !!localStorage.getItem('cm_remember'); }
// Opens an alert clip in a new tab. The tab is opened first so popup blockers allow it.
async function openClip(alertId) {
  const tab = window.open('', '_blank');
  try {
    const { data } = await axios.post(`${API}/api/alerts/${alertId}/clip-link`);
    if (tab) tab.location.href = `${API}${data.path}`;
  } catch {
    if (tab) tab.close();
    window.alert('Could not open this clip.');
  }
}

function getToken() { return _isRemembered() ? localStorage.getItem('cm_token') : sessionStorage.getItem('cm_token'); }
function setToken(t, remember) {
  if (remember) {
    localStorage.setItem('cm_remember', '1');
    localStorage.setItem('cm_token', t);
  } else {
    localStorage.removeItem('cm_remember');
    localStorage.removeItem('cm_token');
    sessionStorage.setItem('cm_token', t);
  }
}
function clearToken() {
  ['cm_token', 'cm_user', 'cm_remember'].forEach((k) => localStorage.removeItem(k));
  ['cm_token', 'cm_user'].forEach((k) => sessionStorage.removeItem(k));
}
function getUser() {
  try { return JSON.parse((_isRemembered() ? localStorage : sessionStorage).getItem('cm_user') || 'null'); } catch { return null; }
}
function setUser(u, remember) {
  (_isRemembered() || remember ? localStorage : sessionStorage).setItem('cm_user', JSON.stringify(u));
}

// Attach JWT to every axios request
axios.interceptors.request.use((config) => {
  const token = getToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// ==================== LOGIN PAGE ====================

function LoginPage({ onLogin }) {
  const [tab, setTab] = useState('login');
  const [form, setForm] = useState({ username: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);

  function handle(e) { setForm({ ...form, [e.target.name]: e.target.value }); }

  async function submit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const url = tab === 'login' ? `${API}/api/auth/login` : `${API}/api/auth/register`;
      const payload = tab === 'login'
        ? { identifier: form.email, password: form.password }
        : { username: form.username, email: form.email, password: form.password };
      const r = await axios.post(url, payload);
      setToken(r.data.token, rememberMe);
      setUser(r.data.user, rememberMe);
      onLogin(r.data.user);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-bg-orb login-bg-orb--1" />
      <div className="login-bg-orb login-bg-orb--2" />

      <div className="login-card">
        {/* Header */}
        <div className="login-header">
          <div className="login-icon-wrap">
            <Cat size={36} strokeWidth={1.8} style={{ color: 'var(--primary)' }} />
          </div>
          <h1 className="login-title">CatMon</h1>
          <p className="login-subtitle">Real-time Cat Behavior Tracking</p>
        </div>

        {/* Tabs */}
        <div className="login-tabs">
          <button
            type="button"
            className={`login-tab ${tab === 'login' ? 'active' : ''}`}
            onClick={() => { setTab('login'); setError(''); setForm({ username: '', email: '', password: '' }); }}
          >
            Sign In
          </button>
          <button
            type="button"
            className={`login-tab ${tab === 'register' ? 'active' : ''}`}
            onClick={() => { setTab('register'); setError(''); setForm({ username: '', email: '', password: '' }); }}
          >
            Create Account
          </button>
          <span className="login-tab-indicator" style={{ transform: `translateX(${tab === 'register' ? '100%' : '0%'})` }} />
        </div>

        {/* Form */}
        <form onSubmit={submit} className="login-form">
          {tab === 'register' && (
            <div className="login-field">
              <label className="login-label">Username</label>
              <div className="login-input-wrap">
                <span className="login-input-icon"><User size={15} /></span>
                <input
                  className="login-input"
                  name="username"
                  value={form.username}
                  onChange={handle}
                  placeholder="e.g. johndoe"
                  autoComplete="username"
                  required
                />
              </div>
            </div>
          )}

          <div className="login-field">
            <label className="login-label">{tab === 'login' ? 'Username or Email' : 'Email address'}</label>
            <div className="login-input-wrap">
              <span className="login-input-icon">{tab === 'login' ? <User size={15} /> : <Mail size={15} />}</span>
              <input
                className="login-input"
                name="email"
                type={tab === 'register' ? 'email' : 'text'}
                value={form.email}
                onChange={handle}
                placeholder={tab === 'login' ? 'Username or email' : 'you@example.com'}
                autoComplete="email"
                required
              />
            </div>
          </div>

          <div className="login-field">
            <label className="login-label">Password</label>
            <div className="login-input-wrap">
              <span className="login-input-icon"><Lock size={15} /></span>
              <input
                className="login-input login-input--pass"
                name="password"
                type={showPass ? 'text' : 'password'}
                value={form.password}
                onChange={handle}
                placeholder={tab === 'register' ? 'Min 6 characters' : 'Your password'}
                autoComplete={tab === 'register' ? 'new-password' : 'current-password'}
                required
              />
              <button
                type="button"
                className="login-pass-toggle"
                onClick={() => setShowPass((v) => !v)}
                tabIndex={-1}
              >
                {showPass ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </div>

          <label className="login-remember">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
            />
            <span>Remember me</span>
          </label>

          {error && (
            <div className="login-error">
              <AlertCircle size={15} /> {error}
            </div>
          )}

          <button type="submit" className="login-submit-btn" disabled={loading}>
            {loading ? (
              <span className="login-spinner" />
            ) : (
              tab === 'login' ? 'Sign In' : 'Create Account'
            )}
          </button>
        </form>

        <p className="login-footer">
          {tab === 'login'
            ? <>Don&apos;t have an account? <button type="button" className="login-link" onClick={() => { setTab('register'); setError(''); }}>Register free</button></>
            : <>Already have an account? <button type="button" className="login-link" onClick={() => { setTab('login'); setError(''); }}>Sign in</button></>}
        </p>
      </div>
    </div>
  );
}

const ACTIVITY_LABELS = {
  'sleeping/sitting':    'Sleeping / Sitting',
  'eating/drinking':     'Eating / Drinking',
  'grooming/scratching': 'Grooming / Scratching',
  'playing/fighting':    'Playing / Fighting',
  'walking':             'Walking',
  'idle':                'Idle',
  // legacy keys (backwards compat with old DB records)
  sleeping:   'Sleeping / Sitting',
  playing:    'Playing / Fighting',
  eating:     'Eating / Drinking',
  grooming:   'Grooming / Scratching',
  drinking:   'Eating / Drinking',
  fighting:   'Playing / Fighting',
  scratching: 'Grooming / Scratching',
};

const formatActivity = (raw) =>
  ACTIVITY_LABELS[raw] || (raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : 'Unknown');

const ACTIVITY_COLORS = {
  'sleeping/sitting':    '#6366f1',
  'eating/drinking':     '#10b981',
  'grooming/scratching': '#f59e0b',
  'playing/fighting':    '#ef4444',
  'walking':             '#3b82f6',
  'idle':                '#6b7280',
  // individual keys — each activity has a distinct colour
  sleeping:   '#6366f1', // indigo
  playing:    '#ef4444', // red
  grooming:   '#f59e0b', // amber
  eating:     '#10b981', // emerald
  fighting:   '#f97316', // orange  (≠ red playing)
  scratching: '#8b5cf6', // violet  (≠ amber grooming)
  drinking:   '#06b6d4', // cyan    (≠ green eating)
  distressed: '#dc2626', // dark red
  unknown:    '#9ca3af',
};

// ==================== CAMERA MANAGER TAB ====================

function CameraManagerTab({ cats }) {
  const [cameras, setCameras] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newCam, setNewCam] = useState({ name: '', source: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');

  async function load() {
    setLoading(true);
    try {
      const r = await axios.get(`${API}/api/cameras`);
      setCameras(r.data);
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  const duplicateSource = newCam.source && cameras.find((c) => c.source === newCam.source);

  async function addCamera(e) {
    e.preventDefault();
    if (!newCam.name.trim() || !newCam.source.trim()) return;
    if (duplicateSource) {
      setError(`Source already used by "${duplicateSource.name}".`);
      return;
    }
    setSaving(true);
    try {
      const r = await axios.post(`${API}/api/cameras`, { name: newCam.name, source: newCam.source });
      setCameras((prev) => [r.data, ...prev]);
      setNewCam({ name: '', source: '' });
      setShowAddForm(false);
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally {
      setSaving(false);
    }
  }

  async function deleteCamera(id) {
    if (!window.confirm('Delete this camera and all its mappings?')) return;
    try {
      await axios.delete(`${API}/api/cameras/${id}`);
      setCameras((prev) => prev.filter((c) => c._id !== id));
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    }
  }

  function copy(text, key) {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(key);
      setTimeout(() => setCopied(''), 1500);
    });
  }

  if (loading) return <div className="empty-state"><p>Loading cameras…</p></div>;

  return (
    <div className="cats-tab">
      <div className="tab-header">
        <div>
          <h2>Cameras</h2>
          <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 2 }}>
            {cameras.length} IP / CCTV camera{cameras.length !== 1 ? 's' : ''} connected via RTSP
          </p>
        </div>
        <button className="btn-primary" onClick={() => { setShowAddForm((v) => !v); setError(''); }}>
          {showAddForm ? '✕ Cancel' : '+ Add Camera'}
        </button>
      </div>

      {error && <div className="camera-error" style={{ marginBottom: 16 }}>⚠️ {error}</div>}

      {showAddForm && (
        <div className="cam-add-panel">
          <div className="cam-add-panel__title">
            <Satellite size={18} />
            Add IP / CCTV Camera
          </div>
          <form onSubmit={addCamera}>
            <div className="cam-add-fields">
              <div className="form-row" style={{ flex: '0 0 200px' }}>
                <label>Camera Name *</label>
                <input
                  value={newCam.name}
                  onChange={(e) => setNewCam({ ...newCam, name: e.target.value })}
                  placeholder="e.g. Living Room"
                  required
                />
              </div>
              <div className="form-row" style={{ flex: 1 }}>
                <label>RTSP URL *</label>
                <input
                  value={newCam.source}
                  onChange={(e) => setNewCam({ ...newCam, source: e.target.value })}
                  placeholder="rtsp://username:password@192.168.1.x:554/stream1"
                  required
                />
              </div>
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 14, lineHeight: 1.5 }}>
              💡 Find the RTSP URL in your camera's app settings. For Tapo: <em>Settings → Advanced → Camera Account</em>, then use{' '}
              <code style={{ color: 'var(--primary)', background: 'rgba(37,99,235,0.08)', padding: '1px 5px', borderRadius: 4 }}>rtsp://user:pass@ip:554/stream1</code>
            </div>
            {duplicateSource && (
              <div className="cam-warn">⚠️ This RTSP URL is already used by "{duplicateSource.name}".</div>
            )}
            <button type="submit" className="btn-primary" disabled={saving || !!duplicateSource}>
              {saving ? 'Adding…' : 'Add Camera'}
            </button>
          </form>
        </div>
      )}

      {cameras.length === 0 && !showAddForm && (
        <div className="empty-state">
          <div className="empty-icon">📷</div>
          <h2>No cameras yet</h2>
          <p>Add your first IP or CCTV camera using its RTSP stream URL.</p>
          <button className="btn-primary" onClick={() => setShowAddForm(true)}>+ Add Camera</button>
        </div>
      )}

      <div className="cam-list">
        {cameras.map((cam) => (
          <CameraCard
            key={cam._id}
            camera={cam}
            cats={cats}
            onDelete={() => deleteCamera(cam._id)}
            onUpdate={(updated) => setCameras((prev) => prev.map((c) => c._id === updated._id ? updated : c))}
            onCopy={copy}
            copied={copied}
          />
        ))}
      </div>
    </div>
  );
}

function CameraCard({ camera, cats, onDelete, onUpdate, onCopy, copied }) {
  const [mappings, setMappings] = useState(camera.catMappings || []);
  const [newTrack, setNewTrack] = useState({ trackId: '', catId: '', label: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [editFields, setEditFields] = useState({ name: camera.name, source: camera.source });
  const [showMappingForm, setShowMappingForm] = useState(false);

  async function saveMappings(updatedMappings) {
    setSaving(true);
    setError('');
    try {
      const r = await axios.put(`${API}/api/cameras/${camera._id}`, { catMappings: updatedMappings });
      setMappings(r.data.catMappings || []);
      onUpdate(r.data);
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally {
      setSaving(false);
    }
  }

  async function saveDetails(e) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const r = await axios.put(`${API}/api/cameras/${camera._id}`, {
        name: editFields.name,
        source: editFields.source,
      });
      onUpdate(r.data);
      setEditing(false);
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally {
      setSaving(false);
    }
  }

  function addMapping(e) {
    e.preventDefault();
    const tid = parseInt(newTrack.trackId);
    if (!tid || !newTrack.catId) return;
    if (mappings.some((m) => m.trackId === tid)) {
      setError(`Track ${tid} is already mapped on this camera.`);
      return;
    }
    const updated = [...mappings, { trackId: tid, catId: newTrack.catId, label: newTrack.label }];
    setNewTrack({ trackId: '', catId: '', label: '' });
    setShowMappingForm(false);
    saveMappings(updated);
  }

  function removeMapping(trackId) {
    saveMappings(mappings.filter((m) => m.trackId !== trackId));
  }

  function catName(catId) {
    if (!catId) return '?';
    const id = typeof catId === 'object' ? catId._id : catId;
    const cat = cats.find((c) => c._id === id);
    return cat ? cat.name : id;
  }

  const assignedCatIds = mappings.map((m) => typeof m.catId === 'object' ? m.catId._id : m.catId);
  const availableCats = cats.filter((c) => !assignedCatIds.includes(c._id));

  return (
    <div className="cam-card">
      {/* ── Card Header ── */}
      <div className="cam-card__header">
        <div className="cam-card__icon"><Camera size={20} color="var(--primary)" /></div>
        <div className="cam-card__info">
          {editing ? (
            <form onSubmit={saveDetails} className="cam-edit-form">
              <input
                className="cam-edit-name"
                value={editFields.name}
                onChange={(e) => setEditFields({ ...editFields, name: e.target.value })}
                placeholder="Camera name"
                required
              />
              <input
                className="cam-edit-source"
                value={editFields.source}
                onChange={(e) => setEditFields({ ...editFields, source: e.target.value })}
                placeholder="rtsp://..."
                required
              />
              <div className="cam-edit-actions">
                <button type="submit" className="btn-primary" style={{ fontSize: 12, padding: '5px 14px' }} disabled={saving}>
                  {saving ? 'Saving…' : 'Save'}
                </button>
                <button type="button" className="btn-secondary" style={{ fontSize: 12, padding: '5px 14px' }}
                  onClick={() => { setEditing(false); setEditFields({ name: camera.name, source: camera.source }); }}>
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <>
              <div className="cam-card__name">{camera.name}</div>
              <div className="cam-card__source">
                <span className="cam-source-badge">RTSP</span>
                <span className="cam-source-url">{camera.source}</span>
              </div>
            </>
          )}
        </div>
        {!editing && (
          <div className="cam-card__actions">
            <button className="cam-action-btn" onClick={() => setEditing(true)} title="Edit camera" style={{ display:'flex', alignItems:'center', gap:5 }}>
              <Pencil size={13} /> Edit
            </button>
            <button className="cam-action-btn cam-action-btn--danger" onClick={onDelete} title="Delete camera" style={{ display:'flex', alignItems:'center', gap:5 }}>
              <Trash2 size={13} />
            </button>
          </div>
        )}
      </div>

      {/* ── Camera ID ── */}
      <div className="cam-id-row">
        <span className="cam-id-label">CAMERA_ID</span>
        <code className="cam-id-value">{camera._id}</code>
        <button
          className="cam-copy-btn"
          onClick={() => onCopy(camera._id, camera._id)}
        >
          {copied === camera._id ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy</>}
        </button>
      </div>

      {/* ── Track → Cat Mappings ── */}
      <div className="cam-mappings">
        <div className="cam-mappings__header">
          <div>
            <span className="cam-section-title">Track → Cat Mappings</span>
            <span className="cam-section-hint">
              Track IDs are assigned by the AI detector per-camera
            </span>
          </div>
          <button
            className="cam-action-btn"
            onClick={() => { setShowMappingForm((v) => !v); setError(''); }}
            disabled={availableCats.length === 0}
            title={availableCats.length === 0 ? 'All cats already mapped' : 'Add a mapping'}
            style={{ display:'flex', alignItems:'center', gap:5 }}
          >
            {showMappingForm ? <><X size={12} /> Cancel</> : <><Plus size={12} /> Map</>}
          </button>
        </div>

        {mappings.length === 0 && !showMappingForm && (
          <div className="cam-empty-mappings">
            No mappings yet — run the camera manager first, then map each track ID to a cat.
          </div>
        )}

        <div className="cam-mapping-list">
          {mappings.map((m) => (
            <div key={m.trackId} className="cam-mapping-row">
              <span className="cam-track-badge">Track {m.trackId}</span>
              <span className="cam-arrow">→</span>
              <span className="cam-cat-name">{catName(m.catId)}</span>
              {m.label && <span className="cam-mapping-hint">{m.label}</span>}
              <button
                className="cam-remove-btn"
                onClick={() => removeMapping(m.trackId)}
                disabled={saving}
                title="Remove mapping"
              >✕</button>
            </div>
          ))}
        </div>

        {showMappingForm && (
          <form onSubmit={addMapping} className="cam-mapping-form">
            <div className="cam-mapping-form__fields">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <label className="cam-field-label">Track ID</label>
                <input
                  type="number" min="1"
                  value={newTrack.trackId}
                  onChange={(e) => setNewTrack({ ...newTrack, trackId: e.target.value })}
                  placeholder="1"
                  className="cam-field-input cam-field-input--sm"
                  required
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <label className="cam-field-label">Cat</label>
                <select
                  value={newTrack.catId}
                  onChange={(e) => setNewTrack({ ...newTrack, catId: e.target.value })}
                  className="cam-field-input"
                  required
                >
                  <option value="">— select cat —</option>
                  {availableCats.map((c) => (
                    <option key={c._id} value={c._id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <label className="cam-field-label">Hint (optional)</label>
                <input
                  value={newTrack.label}
                  onChange={(e) => setNewTrack({ ...newTrack, label: e.target.value })}
                  placeholder="e.g. orange cat"
                  className="cam-field-input"
                />
              </div>
              <button type="submit" className="btn-primary" style={{ alignSelf: 'flex-end', fontSize: 13 }} disabled={saving}>
                {saving ? '…' : 'Add'}
              </button>
            </div>
          </form>
        )}
      </div>

      {error && <div className="camera-error" style={{ margin: '8px 0 0' }}>⚠️ {error}</div>}
    </div>
  );
}


// ==================== PROFILE PANEL ====================

function ProfilePanel({ user, cats, onProfileUpdate, showNotif }) {
  const [form, setForm] = useState({ username: user.username, email: user.email, currentPassword: '', newPassword: '', confirmPassword: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // Email notifications
  const [notifEnabled, setNotifEnabled] = useState(user.emailNotifications || false);
  const [notifEmail, setNotifEmail] = useState(user.notificationEmail || '');
  const [smtpPass, setSmtpPass] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [notifSaving, setNotifSaving] = useState(false);
  const [testSending, setTestSending] = useState(false);
  // Sharing
  const [shares, setShares] = useState([]);
  const [shareLoading, setShareLoading] = useState(true);
  const [shareCatId, setShareCatId] = useState('');
  const [shareViewerEmail, setShareViewerEmail] = useState('');
  const [shareToken, setShareToken] = useState('');
  const [acceptToken, setAcceptToken] = useState('');
  const [shareCreating, setShareCreating] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);

  useEffect(() => {
    axios.get(`${API}/api/share`).then(r => setShares(r.data)).catch(() => {}).finally(() => setShareLoading(false));
  }, []);

  function handle(e) { setForm({ ...form, [e.target.name]: e.target.value }); }

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (form.newPassword && form.newPassword !== form.confirmPassword) { setError('New passwords do not match'); return; }
    setSaving(true);
    try {
      const payload = { username: form.username, email: form.email };
      if (form.newPassword) { payload.currentPassword = form.currentPassword; payload.newPassword = form.newPassword; }
      const r = await axios.put(`${API}/api/auth/profile`, payload);
      setToken(r.data.token, _isRemembered());
      setUser(r.data.user, _isRemembered());
      onProfileUpdate(r.data.user);
      setForm((f) => ({ ...f, currentPassword: '', newPassword: '', confirmPassword: '' }));
      showNotif('Profile updated successfully', 'success');
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally { setSaving(false); }
  }

  async function saveNotifications() {
    setNotifSaving(true);
    try {
      await axios.put(`${API}/api/auth/notifications`, {
        emailNotifications: notifEnabled,
        notificationEmail: notifEmail,
        ...(smtpPass && { smtpPass }),
      });
      if (smtpPass) setSmtpPass('');
      showNotif('Notification settings saved', 'success');
    } catch (err) { showNotif(err.response?.data?.error || err.message, 'danger'); }
    finally { setNotifSaving(false); }
  }

  async function sendTestEmail() {
    setTestSending(true);
    try {
      const r = await axios.post(`${API}/api/auth/notifications/test`);
      showNotif(r.data.message, 'success');
    } catch (err) { showNotif(err.response?.data?.error || err.message, 'danger'); }
    finally { setTestSending(false); }
  }

  async function createShare() {
    if (!shareCatId) return;
    setShareCreating(true);
    try {
      const r = await axios.post(`${API}/api/share`, { catId: shareCatId, viewerEmail: shareViewerEmail });
      setShareToken(r.data.token);
      setShares(prev => prev.find(s => s._id === r.data.share._id) ? prev : [r.data.share, ...prev]);
    } catch (err) { showNotif(err.response?.data?.error || err.message, 'danger'); }
    finally { setShareCreating(false); }
  }

  async function revokeShare(shareId) {
    try {
      await axios.delete(`${API}/api/share/${shareId}`);
      setShares(prev => prev.filter(s => s._id !== shareId));
      showNotif('Share revoked', 'info');
    } catch (err) { showNotif(err.response?.data?.error || err.message, 'danger'); }
  }

  async function acceptShare() {
    if (!acceptToken.trim()) return;
    try {
      const r = await axios.post(`${API}/api/share/accept`, { token: acceptToken.trim() });
      showNotif(`Access granted to ${r.data.cat?.name}! Refresh to see the cat.`, 'success');
      setAcceptToken('');
    } catch (err) { showNotif(err.response?.data?.error || err.message, 'danger'); }
  }

  const ownCats = cats.filter(c => c._role !== 'viewer');

  const sectionStyle = { background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 24 };
  const sectionTitle = { margin: '0 0 18px', fontSize: 15, fontWeight: 700, color: 'var(--primary)', display: 'flex', alignItems: 'center', gap: 8 };

  return (
    <div className="cats-tab">
      <div className="tab-header">
        <h2 style={{ display:'flex', alignItems:'center', gap:8 }}><Settings size={20} /> Settings</h2>
      </div>
      <div style={{ maxWidth: 540, display: 'flex', flexDirection: 'column', gap: 20 }}>

        {/* ── Account Details ── */}
        <div style={sectionStyle}>
          <h3 style={sectionTitle}><User size={15} /> Account Details</h3>
          <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="form-row"><label>Username</label><input name="username" value={form.username} onChange={handle} required /></div>
            <div className="form-row"><label>Email</label><input name="email" type="email" value={form.email} onChange={handle} required /></div>

            {/* Change Password divider */}
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.6px' }}>Change Password</span>
              <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.4px' }}>(Leave Blank To Keep Current)</span>
            </div>
            <div className="form-row"><label>Current Password</label><input name="currentPassword" type="password" value={form.currentPassword} onChange={handle} placeholder="Required to change password" /></div>
            <div className="form-row"><label>New Password</label><input name="newPassword" type="password" value={form.newPassword} onChange={handle} placeholder="Min 6 characters" /></div>
            <div className="form-row"><label>Confirm New Password</label><input name="confirmPassword" type="password" value={form.confirmPassword} onChange={handle} placeholder="Repeat new password" /></div>

            {error && <div style={{ color: 'var(--danger)', fontSize: 13, padding: '8px 12px', background: 'rgba(220,38,38,0.08)', borderRadius: 6, border: '1px solid rgba(220,38,38,0.2)', display:'flex', gap:8, alignItems:'center' }}><AlertCircle size={14} />{error}</div>}
            <div className="form-actions"><button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save Changes'}</button></div>
          </form>
        </div>

        {/* ── Email Notifications ── */}
        <div style={sectionStyle}>
          <h3 style={sectionTitle}><Bell size={15} /> Email Notifications</h3>

          {/* Toggle */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, padding: '12px 14px', background: 'var(--bg3)', borderRadius: 10, border: '1px solid var(--border)' }}>
            <div>
              <div style={{ fontWeight: 600, fontSize: 13 }}>Alert Emails</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>Receive An Email When A Medium Or High Severity Alert Fires</div>
            </div>
            <label style={{ position: 'relative', display: 'inline-block', width: 44, height: 24, flexShrink: 0, cursor: 'pointer' }}>
              <input type="checkbox" checked={notifEnabled} onChange={e => setNotifEnabled(e.target.checked)} style={{ opacity: 0, width: 0, height: 0 }} />
              <span style={{ position: 'absolute', inset: 0, borderRadius: 24, transition: 'background 0.2s', background: notifEnabled ? 'var(--primary)' : 'var(--border2)' }}>
                <span style={{ position: 'absolute', width: 18, height: 18, borderRadius: '50%', background: '#fff', top: 3, left: notifEnabled ? 23 : 3, transition: 'left 0.2s', boxShadow: '0 1px 4px rgba(0,0,0,0.2)' }} />
              </span>
            </label>
          </div>

          {/* Notification email (receiver) */}
          <div className="form-row">
            <label>Send Alerts To <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(Leave Blank To Use Account Email)</span></label>
            <input type="email" value={notifEmail} onChange={e => setNotifEmail(e.target.value)} placeholder={user.email} />
          </div>

          {/* Gmail App Password */}
          <div className="form-row">
            <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              Gmail App Password
              <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 20, background: 'rgba(37,99,235,0.08)', color: 'var(--primary)', border: '1px solid rgba(37,99,235,0.2)' }}>Required</span>
            </label>
            <div style={{ position: 'relative', width: '100%' }}>
              <input
                type={showPass ? 'text' : 'password'}
                value={smtpPass}
                onChange={e => setSmtpPass(e.target.value)}
                placeholder="xxxx xxxx xxxx xxxx"
                style={{ width: '100%', paddingRight: 40, boxSizing: 'border-box' }}
              />
              <button type="button" onClick={() => setShowPass(v => !v)}
                style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', display: 'flex' }}>
                {showPass ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </div>

          {/* Tutorial */}
          <div style={{ padding: '12px 14px', background: 'rgba(37,99,235,0.04)', border: '1px solid rgba(37,99,235,0.12)', borderRadius: 10, fontSize: 12 }}>
            <div style={{ fontWeight: 700, color: 'var(--primary)', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
              <Lightbulb size={13} /> How to get a Gmail App Password
            </div>
            <ol style={{ margin: 0, paddingLeft: 18, color: 'var(--text-muted)', lineHeight: 1.8 }}>
              <li>Go to your Google Account → <strong style={{ color: 'var(--text)' }}>Security</strong></li>
              <li>Enable <strong style={{ color: 'var(--text)' }}>2-Step Verification</strong> (required)</li>
              <li>Search for <strong style={{ color: 'var(--text)' }}>"App passwords"</strong> in Google Account</li>
              <li>Create one named <strong style={{ color: 'var(--text)' }}>CatMon</strong></li>
              <li>Copy the <strong style={{ color: 'var(--text)' }}>16-character password</strong> and paste above</li>
            </ol>
            <div style={{ marginTop: 8, color: 'var(--text-muted)' }}>
              Your account email (<strong style={{ color: 'var(--primary)' }}>{user.email}</strong>) is automatically used as the sender.
            </div>
          </div>

          <div className="form-actions">
            <button className="btn-primary" onClick={saveNotifications} disabled={notifSaving} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {notifSaving ? 'Saving…' : <><Check size={13} /> Save</>}
            </button>
            <button className="btn-secondary" onClick={sendTestEmail} disabled={testSending || !notifEnabled}>
              {testSending ? 'Sending…' : 'Send Test Email'}
            </button>
          </div>
        </div>

        {/* ── Multi-user Sharing ── */}
        <div style={sectionStyle}>
          <h3 style={sectionTitle}><User size={15} /> Cat Sharing</h3>

          {/* Accept a share — styled like the Alert Emails toggle row */}
          <div style={{ marginBottom: 16, padding: '12px 14px', background: 'var(--bg3)', borderRadius: 10, border: '1px solid var(--border)' }}>
            <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 10 }}>Accept A Share Token</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input value={acceptToken} onChange={e => setAcceptToken(e.target.value)} placeholder="Paste share token here…"
                style={{ flex: 1, padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13, background: 'var(--bg2)', color: 'var(--text)' }} />
              <button className="btn-primary" style={{ padding: '9px 16px', fontSize: 13 }} onClick={acceptShare} disabled={!acceptToken.trim()}>Accept</button>
            </div>
          </div>

          {/* Create a share */}
          {ownCats.length > 0 && (
            <div style={{ marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="form-row">
                <label>Share One Of Your Cats</label>
                <select value={shareCatId} onChange={e => { setShareCatId(e.target.value); setShareToken(''); }}
                  style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13, background: 'var(--bg3)', color: 'var(--text)', fontWeight: 600 }}>
                  <option value="" style={{ fontWeight: 600 }}>— Select A Cat —</option>
                  {ownCats.map(c => <option key={c._id} value={c._id} style={{ fontWeight: 600 }}>{c.name}</option>)}
                </select>
              </div>
              <div className="form-row">
                <label>Viewer's Email <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(Optional)</span></label>
                <input value={shareViewerEmail} onChange={e => setShareViewerEmail(e.target.value)} placeholder="family@example.com" type="email" />
              </div>
              <button className="btn-primary" style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                onClick={createShare} disabled={!shareCatId || shareCreating}>
                {shareCreating ? 'Creating…' : <><Plus size={14} /> Generate Share Token</>}
              </button>

              {shareToken && (
                <div style={{ marginTop: 12, padding: '12px 14px', background: 'rgba(5,150,105,0.08)', border: '1px solid rgba(5,150,105,0.2)', borderRadius: 10 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--success)', marginBottom: 6, display:'flex', alignItems:'center', gap:6 }}><CheckCircle2 size={13} /> Share Token Created</div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <code style={{ flex: 1, fontSize: 12, wordBreak: 'break-all', color: 'var(--text)' }}>{shareToken}</code>
                    <button className="btn-secondary" style={{ fontSize: 11, padding: '4px 10px', display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}
                      onClick={() => { navigator.clipboard.writeText(shareToken); setShareCopied(true); setTimeout(() => setShareCopied(false), 1500); }}>
                      {shareCopied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy</>}
                    </button>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>Send this token to the viewer. They paste it under "Accept A Share Token" in their Settings.</div>
                </div>
              )}
            </div>
          )}

          {/* Active shares list */}
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.6px', marginBottom: 10 }}>Active Shares</div>
          {shareLoading
            ? <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Loading…</div>
            : shares.length === 0
              ? <div style={{ fontSize: 13, color: 'var(--text-muted)', fontStyle: 'italic', padding: '10px 14px', background: 'var(--bg3)', borderRadius: 8 }}>No Shares Yet</div>
              : shares.map(s => (
                <div key={s._id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: 'var(--bg3)', border: '1px solid var(--border)', borderRadius: 8, marginBottom: 6, fontSize: 13 }}>
                  <PawPrint size={13} color="var(--primary)" />
                  <span style={{ fontWeight: 600 }}>{s.catId?.name || '—'}</span>
                  <span style={{ color: 'var(--text-muted)', flex: 1 }}>→ {s.viewerUserId?.username || s.viewerEmail || 'Pending'}</span>
                  <span style={{ fontSize: 10, fontWeight: 700, padding: '3px 9px', borderRadius: 20, background: s.accepted ? 'rgba(5,150,105,0.1)' : 'rgba(217,119,6,0.1)', color: s.accepted ? 'var(--success)' : 'var(--warning)' }}>
                    {s.accepted ? 'Active' : 'Pending'}
                  </span>
                  <button onClick={() => revokeShare(s._id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: 4, display:'flex' }} title="Revoke"><X size={14} /></button>
                </div>
              ))
          }
        </div>

        {/* ── Account Info ── */}
        <div style={sectionStyle}>
          <h3 style={{ ...sectionTitle, marginBottom: 14 }}><Settings size={15} /> Account Info</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 0, fontSize: 13 }}>
            {[['Username', user.username], ['Email', user.email]].map(([label, val]) => (
              <div key={label} style={{ display: 'flex', justifyContent: 'space-between', padding: '9px 0', borderBottom: '1px solid var(--border)' }}>
                <span style={{ color: 'var(--text-muted)' }}>{label}</span>
                <span style={{ fontWeight: 600 }}>{val}</span>
              </div>
            ))}
            <div style={{ display: 'flex', justifyContent: 'space-between', padding: '9px 0', borderBottom: '1px solid var(--border)' }}>
              <span style={{ color: 'var(--text-muted)' }}>Account ID</span>
              <code style={{ fontSize: 11, color: 'var(--primary)' }}>{user.id}</code>
            </div>
          </div>
        </div>

      </div>
    </div>
  );
}

// ==================== UTILITY ====================

function titleCase(str) {
  if (!str) return '—';
  return str.replace(/\b\w/g, (c) => c.toUpperCase());
}

function timeAgo(date) {
  if (!date) return 'Never';
  const diff = Math.floor((Date.now() - new Date(date)) / 1000);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

// ==================== HOOKS ====================

function useWebSocket(onMessage) {
  const wsRef = useRef(null);
  const [connected, setConnected] = useState(false);
  const reconnectTimer = useRef(null);

  const connect = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return;

    const token = getToken();
    const ws = new WebSocket(`${WS_URL}?token=${token}`);
    wsRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      console.log('WebSocket connected');
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
    };

    ws.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        onMessage(data);
      } catch {}
    };

    ws.onclose = () => {
      setConnected(false);
      reconnectTimer.current = setTimeout(connect, 3000);
    };

    ws.onerror = () => {
      ws.close();
    };
  }, [onMessage]);

  useEffect(() => {
    connect();
    return () => {
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      wsRef.current?.close();
    };
  }, [connect]);

  const send = useCallback((data) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(data));
    }
  }, []);

  return { connected, send };
}

// ==================== COMPONENTS ====================

function StatusBadge({ level }) {
  const map = {
    normal: 'badge-normal',
    warning: 'badge-warning',
    critical: 'badge-critical',
    active: 'badge-normal',
    inactive: 'badge-inactive',
    missing: 'badge-critical',
  };
  return <span className={`badge ${map[level] || 'badge-inactive'}`}>{level}</span>;
}

function StatCard({ label, value, unit, icon, color }) {
  const bg = color ? `${color}18` : 'rgba(37,99,235,0.10)';
  return (
    <div className="stat-card" style={{ '--stat-color': color, '--stat-bg': bg }}>
      <div className="stat-top">
        <div className="stat-label">{label}</div>
        <div className="stat-icon-wrap">{icon}</div>
      </div>
      <div>
        <div className="stat-value">
          {value || '—'}<span className="stat-unit">{unit}</span>
        </div>
      </div>
    </div>
  );
}

function CatForm({ initial, onSave, onCancel }) {
  const [form, setForm] = useState(
    initial
      ? { ...initial, age: initial.age ?? 0 }
      : { name: '', breed: '', age: 0, microchipId: '', location: '', vetEmail: '', status: 'active',
          alertThresholds: { sleepingTooLongHours: 4, noEatingHours: 12, disappearedHours: 2 } }
  );
  const [photoPreview, setPhotoPreview] = useState(
    initial?.referencePhoto ? `data:${initial.referencePhotoType || 'image/jpeg'};base64,${initial.referencePhoto}` : null
  );
  const [photoData, setPhotoData] = useState(null);
  const [photoType, setPhotoType] = useState('image/jpeg');

  const [formError, setFormError] = useState('');

  function handle(e) {
    const { name, value } = e.target;
    if ((name === 'name' || name === 'breed') && /\d/.test(value)) return;
    if (name === 'age') {
      const num = value === '' ? 0 : parseInt(value, 10);
      if (isNaN(num) || num < 0) return;
      setForm({ ...form, age: num });
      return;
    }
    setForm({ ...form, [name]: value });
  }

  function handlePhoto(e) {
    const file = e.target.files[0];
    if (!file) return;
    setPhotoType(file.type || 'image/jpeg');
    const reader = new FileReader();
    reader.onload = (ev) => {
      const dataUrl = ev.target.result;
      setPhotoPreview(dataUrl);
      setPhotoData(dataUrl.split(',')[1]);
    };
    reader.readAsDataURL(file);
  }

  function submit(e) {
    e.preventDefault();
    if (!form.name.trim()) { setFormError('Name is required.'); return; }
    if (/\d/.test(form.name)) { setFormError('Name must contain letters only, no numbers.'); return; }
    if (!form.breed.trim()) { setFormError('Breed is required.'); return; }
    if (/\d/.test(form.breed)) { setFormError('Breed must contain letters only, no numbers.'); return; }
    const age = typeof form.age === 'number' ? form.age : parseInt(form.age, 10);
    if (isNaN(age) || age < 0) { setFormError('Age must be 0 or a positive number.'); return; }
    setFormError('');
    onSave({
      ...form,
      age,
      ...(photoData && { referencePhoto: photoData, referencePhotoType: photoType }),
    });
  }

  return (
    <form className="cat-form" onSubmit={submit}>
      <h3>{initial ? 'Edit Cat' : 'Add New Cat'}</h3>
      {formError && <div style={{ color: '#ef4444', fontSize: 13, marginBottom: 8 }}>{formError}</div>}
      <div className="form-row">
        <label>Name *</label>
        <input name="name" value={form.name} onChange={handle} placeholder="e.g. Whiskers" required />
      </div>
      <div className="form-row">
        <label>Breed *</label>
        <input name="breed" value={form.breed} onChange={handle} placeholder="e.g. Persian" required />
      </div>
      <div className="form-row">
        <label>Age (years)</label>
        <input name="age" type="number" min="0" max="30" value={form.age} onChange={handle} />
      </div>
      <div className="form-row">
        <label>Microchip ID</label>
        <input name="microchipId" value={form.microchipId} onChange={handle} placeholder="Optional" />
      </div>
      <div className="form-row">
        <label>Location</label>
        <input name="location" value={form.location} onChange={handle} placeholder="e.g. Garden" />
      </div>
      <div className="form-row">
        <label>Vet Email</label>
        <input name="vetEmail" type="email" value={form.vetEmail || ''} onChange={handle} placeholder="vet@clinic.com (optional)" />
      </div>
      <div className="form-row">
        <label>
          Reference Photo
          <span style={{ color: '#8888aa', fontWeight: 400, marginLeft: 6, fontSize: 11 }}>
            (enables auto-identification)
          </span>
        </label>
        <div className="photo-upload-row">
          {photoPreview && (
            <img src={photoPreview} alt="preview" className="photo-preview" />
          )}
          <label className="photo-upload-btn" style={{ display:'inline-flex', alignItems:'center', gap:6 }}>
            <Camera size={13} /> {photoPreview ? 'Change Photo' : 'Upload Photo'}
            <input type="file" accept="image/*" onChange={handlePhoto} style={{ display: 'none' }} />
          </label>
          {photoPreview && (
            <button type="button" className="btn-secondary" style={{ fontSize: 11, padding: '4px 8px' }}
              onClick={() => { setPhotoPreview(null); setPhotoData(null); }}>
              Remove
            </button>
          )}
        </div>
        <span style={{ fontSize: 11, color: '#8888aa' }}>
          Clear photo of the cat — used by AI to identify this cat automatically in camera frames
        </span>
      </div>
      <div className="form-row">
        <label>Status</label>
        <select name="status" value={form.status} onChange={handle}>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
          <option value="missing">Missing</option>
        </select>
      </div>

      {/* Alert Thresholds */}
      <div style={{ borderTop: '1px solid var(--border)', paddingTop: 16, marginTop: 4 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--primary)', textTransform: 'uppercase', letterSpacing: '0.6px', marginBottom: 12, display:'flex', alignItems:'center', gap:6 }}>
          <Bell size={12} /> Alert Thresholds
        </div>
        {[
          { key: 'sleepingTooLongHours', label: 'Sleeping too long (hours)', min: 1, max: 24, icon: '😴' },
          { key: 'noEatingHours',        label: 'No eating alert after (hours)', min: 1, max: 48, icon: '🍽️' },
          { key: 'disappearedHours',     label: 'Disappeared alert after (hours)', min: 1, max: 24, icon: '👻' },
        ].map(({ key, label, min, max }) => (
          <div key={key} className="form-row" style={{ marginBottom: 10 }}>
            <label>{label}</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input type="range" min={min} max={max} value={form.alertThresholds?.[key] ?? (key === 'noEatingHours' ? 12 : key === 'sleepingTooLongHours' ? 4 : 2)}
                onChange={e => setForm(f => ({ ...f, alertThresholds: { ...f.alertThresholds, [key]: parseInt(e.target.value) } }))}
                style={{ flex: 1, accentColor: 'var(--primary)' }} />
              <span style={{ width: 36, textAlign: 'center', fontWeight: 700, fontSize: 14, color: 'var(--primary)' }}>
                {form.alertThresholds?.[key] ?? (key === 'noEatingHours' ? 12 : key === 'sleepingTooLongHours' ? 4 : 2)}h
              </span>
            </div>
          </div>
        ))}
      </div>

      <div className="form-actions">
        <button type="submit" className="btn-primary">{initial ? 'Update' : 'Add Cat'}</button>
        <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function CatCard({ cat, selected, onSelect, onEdit, onDelete }) {
  const isViewer = cat._role === 'viewer';
  return (
    <div className={`cat-card ${selected ? 'selected' : ''}`} onClick={() => onSelect(cat)}>
      <div className="cat-avatar">{cat.name[0].toUpperCase()}</div>
      <div className="cat-info">
        <div className="cat-name" style={{ display:'flex', alignItems:'center', gap:7 }}>
          {cat.name}
          {isViewer && <span style={{ fontSize: 9, fontWeight: 700, padding: '2px 7px', borderRadius: 20, background: 'rgba(217,119,6,0.1)', color: 'var(--warning)', border: '1px solid rgba(217,119,6,0.2)' }}>SHARED</span>}
        </div>
        <div className="cat-meta">{cat.breed || 'Unknown breed'} · {cat.age ? `${cat.age}y` : '?'}</div>
        <div className="cat-footer">
          <StatusBadge level={cat.status} />
          <span className="cat-lastseen">Seen {timeAgo(cat.lastSeen)}</span>
        </div>
      </div>
      {!isViewer && (
        <div className="cat-actions">
          <button className="icon-btn" title="Edit" onClick={(e) => { e.stopPropagation(); onEdit(cat); }}><Pencil size={13} /></button>
          <button className="icon-btn danger" title="Delete" onClick={(e) => { e.stopPropagation(); onDelete(cat._id); }}><Trash2 size={13} /></button>
        </div>
      )}
    </div>
  );
}

// ==================== ZONE HISTORY TIMELINE ====================

function ZoneTimeline({ history, zoneColors }) {
  // Collapse consecutive readings in the same zone into one entry
  const segments = [];
  for (const pt of [...history].reverse()) {
    if (!pt.zone || pt.zone === 'Unknown') continue;
    const last = segments[segments.length - 1];
    if (last && last.zone === pt.zone) {
      last.count++;
      last.endTime = pt.timestamp;
      // track postures and activities seen in this zone visit
      if (pt.posture && !last.postures.includes(pt.posture)) last.postures.push(pt.posture);
      if (pt.activity && !last.activities.includes(pt.activity)) last.activities.push(pt.activity);
    } else {
      segments.push({
        zone: pt.zone,
        startTime: pt.timestamp,
        endTime: pt.timestamp,
        count: 1,
        postures: pt.posture ? [pt.posture] : [],
        activities: pt.activity ? [pt.activity] : [],
      });
    }
  }

  if (segments.length === 0) return null;

  function elapsed(start, end) {
    const secs = Math.round((new Date(start) - new Date(end)) / 1000);
    if (secs < 60) return `${secs}s`;
    if (secs < 3600) return `${Math.floor(secs / 60)}m`;
    return `${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m`;
  }

  return (
    <div className="zone-timeline-card">
      <h4 style={{ display:'flex', alignItems:'center', gap:7 }}><MapPin size={14} /> Zone History</h4>
      <div className="zone-timeline">
        {segments.slice(0, 10).map((seg, i) => {
          const color = zoneColors[seg.zone] || '#6b7280';
          const isCurrent = i === 0;
          const duration = seg.count > 1 ? elapsed(seg.startTime, seg.endTime) : null;
          return (
            <div key={i} className={`zt-item ${isCurrent ? 'zt-item--current' : ''}`}>
              <div className="zt-dot-col">
                <div className="zt-dot" style={{ background: color, boxShadow: isCurrent ? `0 0 8px ${color}` : 'none' }} />
                {i < segments.slice(0, 10).length - 1 && <div className="zt-line" />}
              </div>
              <div className="zt-content">
                <div className="zt-top">
                  <span className="zt-zone" style={{ color }}>{seg.zone}</span>
                  {isCurrent && <span className="zt-now-badge">Now</span>}
                  {duration && <span className="zt-duration">⏱ {duration}</span>}
                </div>
                <div className="zt-meta">
                  <span className="zt-time">{new Date(seg.startTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                  {seg.activities.length > 0 && <span className="zt-tag" style={{ display:'inline-flex', alignItems:'center', gap:4 }}><Activity size={10} /> {seg.activities.map(titleCase).join(', ')}</span>}
                  {seg.postures.length > 0 && <span className="zt-tag" style={{ display:'inline-flex', alignItems:'center', gap:4 }}><Cat size={10} /> {seg.postures.map(titleCase).join(', ')}</span>}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Alert Threshold Panel ────────────────────────────────────────────────────

const THRESHOLD_CONFIG = [
  { key: 'sleepingTooLongHours', label: 'Sleeping too long',   icon: <Moon size={14} />,     min: 1, max: 24, color: '#6c63ff', unit: 'h' },
  { key: 'noEatingHours',        label: 'No eating alert',     icon: <Utensils size={14} />, min: 1, max: 48, color: '#10b981', unit: 'h' },
  { key: 'disappearedHours',     label: 'Disappeared alert',   icon: <Ghost size={14} />,    min: 1, max: 24, color: '#ef4444', unit: 'h' },
];

function AlertThresholdPanel({ cat, onSaved }) {
  const defaults = { sleepingTooLongHours: 4, noEatingHours: 12, disappearedHours: 2 };
  const [thresholds, setThresholds] = useState({
    sleepingTooLongHours: cat.alertThresholds?.sleepingTooLongHours ?? defaults.sleepingTooLongHours,
    noEatingHours:        cat.alertThresholds?.noEatingHours        ?? defaults.noEatingHours,
    disappearedHours:     cat.alertThresholds?.disappearedHours     ?? defaults.disappearedHours,
  });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved]   = useState(false);
  const [open, setOpen]     = useState(false);

  async function save() {
    setSaving(true);
    try {
      await axios.put(`${API}/api/cats/${cat._id}`, { alertThresholds: thresholds });
      onSaved?.(thresholds);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      console.error(e);
    } finally { setSaving(false); }
  }

  return (
    <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', marginTop: 0, overflow: 'hidden' }}>
      {/* Header — click to toggle */}
      <button
        onClick={() => setOpen(o => !o)}
        style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ width: 32, height: 32, borderRadius: 8, background: 'rgba(220,38,38,0.08)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Bell size={15} color="var(--danger)" />
          </div>
          <div>
            <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--text)' }}>Alert Thresholds</div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1 }}>
              Sleep {thresholds.sleepingTooLongHours}h · No eating {thresholds.noEatingHours}h · Disappeared {thresholds.disappearedHours}h
            </div>
          </div>
        </div>
        <ChevronRight size={16} color="var(--text-muted)" style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 0.2s' }} />
      </button>

      {/* Sliders */}
      {open && (
        <div style={{ padding: '0 20px 20px', borderTop: '1px solid var(--border)' }}>
          <div style={{ paddingTop: 16, display: 'flex', flexDirection: 'column', gap: 18 }}>
            {THRESHOLD_CONFIG.map(({ key, label, icon, min, max, color, unit }) => {
              const val = thresholds[key];
              return (
                <div key={key}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>
                      <span style={{ color }}>{icon}</span>
                      {label}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontWeight: 800, fontSize: 20, color, lineHeight: 1 }}>{val}</span>
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{unit}</span>
                    </div>
                  </div>
                  <div style={{ position: 'relative' }}>
                    <input
                      type="range" min={min} max={max} value={val}
                      onChange={e => setThresholds(t => ({ ...t, [key]: parseInt(e.target.value) }))}
                      style={{ width: '100%', accentColor: color, height: 4, cursor: 'pointer' }}
                    />
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--text-muted)', marginTop: 2 }}>
                      <span>{min}{unit}</span>
                      <span>{max}{unit}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div style={{ marginTop: 20, display: 'flex', alignItems: 'center', gap: 12 }}>
            <button
              className="btn-primary"
              onClick={save}
              disabled={saving}
              style={{ display: 'flex', alignItems: 'center', gap: 6 }}
            >
              {saving ? 'Saving…' : saved ? <><CheckCircle2 size={14} /> Saved!</> : <><Check size={14} /> Save Thresholds</>}
            </button>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Alerts fire every 10 minutes if conditions are met
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ==================== ONBOARDING MODAL ====================

function OnboardingModal({ onClose, onAddCat, onGoToCameras }) {
  const [step, setStep] = useState(0);
  const steps = [
    {
      icon: <PawPrint size={48} color="var(--primary)" />,
      title: 'Welcome to CatMon!',
      body: 'Your all-in-one system for monitoring your cats with AI-powered cameras. Let\'s get you set up in two quick steps.',
      primary: { label: 'Get Started →', action: () => setStep(1) },
      secondary: { label: 'Skip for now', action: onClose },
    },
    {
      icon: <PawPrint size={48} color="var(--primary)" />,
      title: 'Step 1 — Add Your First Cat',
      body: 'Register your cat so the system can track its activity, send alerts, and generate reports.',
      primary: { label: '+ Add Cat', action: () => { onClose(); onAddCat(); } },
      secondary: { label: 'Skip', action: () => setStep(2) },
    },
    {
      icon: <Camera size={48} color="var(--primary)" />,
      title: 'Step 2 — Add a Camera',
      body: 'Connect an IP camera or CCTV (RTSP stream) so the AI can start detecting your cat\'s movements.',
      primary: { label: 'Go to Cameras →', action: () => { onClose(); onGoToCameras(); } },
      secondary: { label: 'Done', action: onClose },
    },
  ];
  const s = steps[step];
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 420, textAlign: 'center' }} onClick={e => e.stopPropagation()}>
        <div style={{ marginBottom: 20 }}>{s.icon}</div>
        <h2 style={{ fontSize: 20, fontWeight: 800, marginBottom: 12 }}>{s.title}</h2>
        <p style={{ color: 'var(--text-muted)', fontSize: 14, lineHeight: 1.6, marginBottom: 24 }}>{s.body}</p>
        {/* Step dots */}
        <div style={{ display: 'flex', justifyContent: 'center', gap: 6, marginBottom: 24 }}>
          {steps.map((_, i) => (
            <div key={i} style={{ width: 8, height: 8, borderRadius: '50%', background: i === step ? 'var(--primary)' : 'var(--border2)' }} />
          ))}
        </div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
          <button className="btn-secondary" onClick={s.secondary.action}>{s.secondary.label}</button>
          <button className="btn-primary" onClick={s.primary.action}>{s.primary.label}</button>
        </div>
      </div>
    </div>
  );
}

// ==================== ALL-CATS DASHBOARD ====================

function AllCatsDashboard({ cats, liveData, onViewDetail }) {
  if (cats.length === 0) {
    return (
      <div className="empty-state">
        <div className="empty-icon"><PawPrint size={52} color="var(--primary)" /></div>
        <h2>No cats yet</h2>
        <p>Add a cat from the Cats tab to start monitoring.</p>
      </div>
    );
  }
  return (
    <div className="cats-tab">
      <div className="tab-header">
        <h2 style={{ display:'flex', alignItems:'center', gap:8 }}><LayoutDashboard size={20} /> Live Monitor</h2>
        <span style={{ color:'var(--text-muted)', fontSize:13 }}>{cats.length} cat{cats.length !== 1 ? 's' : ''} monitored</span>
      </div>
      <div className="cat-summary-grid">
        {cats.map(cat => {
          const data  = liveData[cat._id] || {};
          const latest = data.latest || {};
          const alertLevel = latest.alertLevel || cat.status || 'normal';
          const activity   = latest.activity ? formatActivity(latest.activity) : '—';
          const zone       = latest.zone || '—';
          const isLive     = !!latest.timestamp;
          return (
            <div key={cat._id} className="cat-summary-card" onClick={() => onViewDetail(cat)}>
              {/* Header */}
              <div style={{ display:'flex', alignItems:'center', gap:12, marginBottom:12 }}>
                <div className="cat-avatar" style={{ flexShrink:0 }}>{cat.name[0].toUpperCase()}</div>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ fontWeight:700, fontSize:15, color:'var(--text)', display:'flex', alignItems:'center', gap:6, marginBottom:2, flexWrap:'wrap' }}>
                    {cat.name}
                    {isLive && <span style={{ fontSize:9, fontWeight:700, padding:'2px 6px', borderRadius:20, background:'rgba(5,150,105,0.15)', color:'var(--success)', border:'1px solid rgba(5,150,105,0.3)' }}>LIVE</span>}
                    {cat._role === 'viewer' && <span style={{ fontSize:9, fontWeight:700, padding:'2px 6px', borderRadius:20, background:'rgba(217,119,6,0.1)', color:'var(--warning)', border:'1px solid rgba(217,119,6,0.2)' }}>SHARED</span>}
                  </div>
                  <div style={{ fontSize:12, color:'var(--text-muted)' }}>{cat.breed || 'Unknown breed'}{cat.age ? ` · ${cat.age}y` : ''}</div>
                </div>
                <StatusBadge level={alertLevel} />
              </div>
              {/* Stats */}
              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:8, marginBottom:12 }}>
                <div style={{ padding:'8px 10px', background:'var(--bg3)', borderRadius:8 }}>
                  <div style={{ fontSize:10, color:'var(--text-muted)', textTransform:'uppercase', letterSpacing:'0.5px', marginBottom:3 }}>Zone</div>
                  <div style={{ fontSize:13, fontWeight:600, color:'var(--text)', display:'flex', alignItems:'center', gap:4 }}>
                    <MapPin size={11} color="var(--primary)" /> {zone}
                  </div>
                </div>
                <div style={{ padding:'8px 10px', background:'var(--bg3)', borderRadius:8 }}>
                  <div style={{ fontSize:10, color:'var(--text-muted)', textTransform:'uppercase', letterSpacing:'0.5px', marginBottom:3 }}>Activity</div>
                  <div style={{ fontSize:13, fontWeight:600, color: ACTIVITY_COLORS[latest.activity] || 'var(--text)' }}>{activity}</div>
                </div>
              </div>
              {/* Footer */}
              <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between' }}>
                <span style={{ fontSize:11, color:'var(--text-muted)' }}>Seen {latest.timestamp ? timeAgo(latest.timestamp) : timeAgo(cat.lastSeen)}</span>
                <button className="btn-secondary" style={{ fontSize:11, padding:'4px 10px', display:'flex', alignItems:'center', gap:4 }}>
                  View Details <ChevronRight size={12} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ==================== LIVE MONITOR PANEL ====================

function LiveMonitorPanel({ cat, liveData, cats, onClearHistory, onBack, onSwitchCat }) {
  const data = liveData[cat._id] || {};
  const history = data.history || [];
  const latest = data.latest || {};
  const behavior = latest.behaviorAnalysis || {};

  // Only today's data for monitor charts
  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
  const todayHistory = history.filter((d) => new Date(d.timestamp) >= todayStart);

  // Zone distribution — today only
  const zoneData = todayHistory.reduce((acc, d) => {
    if (!d.zone) return acc;
    const existing = acc.find((a) => a.name === d.zone);
    if (existing) existing.value++;
    else acc.push({ name: d.zone, value: 1 });
    return acc;
  }, []);

  const ZONE_PALETTE = ['#6c63ff','#3b82f6','#10b981','#f59e0b','#ec4899','#ef4444','#8b5cf6'];
  const ZONE_COLORS = {};
  [...new Set((history || []).map(h => h.zone).filter(Boolean))].forEach((z, i) => {
    ZONE_COLORS[z] = ZONE_PALETTE[i % ZONE_PALETTE.length];
  });

  // Activity distribution — today only
  const activityData = todayHistory.reduce((acc, d) => {
    const raw = d.activity || 'unknown';
    const key = formatActivity(raw);
    const existing = acc.find((a) => a.name === key);
    if (existing) existing.value++;
    else acc.push({ name: key, value: 1, rawName: raw });
    return acc;
  }, []);

  return (
    <div className="monitor-panel">
      {/* Back + cat switcher bar */}
      <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:14, flexWrap:'wrap' }}>
        {onBack && (
          <button className="btn-secondary" style={{ fontSize:12, padding:'5px 12px', display:'flex', alignItems:'center', gap:5 }}
            onClick={onBack}>
            <ChevronRight size={13} style={{ transform:'rotate(180deg)' }} /> All Cats
          </button>
        )}
        {cats.length > 1 && cats.map(c => (
          <button key={c._id}
            className={c._id === cat._id ? 'btn-primary' : 'btn-secondary'}
            style={{ fontSize:12, padding:'5px 12px' }}
            onClick={() => onSwitchCat && onSwitchCat(c)}>
            {c.name}
          </button>
        ))}
      </div>
      <div className="panel-header">
        <div className="panel-title">
          <span className="panel-cat-avatar">{cat.name[0]}</span>
          <div>
            <h2>{cat.name}</h2>
            <span className="panel-subtitle">{cat.breed} · Live Monitoring</span>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <StatusBadge level={latest.alertLevel || 'normal'} />
          {cat._role !== 'viewer' && (
            <button
              className="btn-secondary"
              style={{ fontSize: 11, padding: '4px 10px', display:'flex', alignItems:'center', gap:5 }}
              onClick={() => onClearHistory && onClearHistory(cat._id)}
              title="Delete all monitoring history for this cat"
            >
              <Trash2 size={12} /> Clear History
            </button>
          )}
        </div>
      </div>

      {/* Stats Row */}
      <div className="stats-row">
        <StatCard
          label="Zone"
          value={latest.zone || '—'}
          unit=""
          icon={<MapPin size={16} />}
          color={ZONE_COLORS[latest.zone] || '#6b7280'}
        />
        <StatCard
          label="Posture"
          value={latest.posture || '—'}
          unit=""
          icon={<Cat size={16} />}
          color="#6366f1"
        />
        <StatCard
          label="Activity"
          value={latest.activity ? formatActivity(latest.activity) : '—'}
          unit=""
          icon={<Activity size={16} />}
          color={ACTIVITY_COLORS[latest.activity] || '#6b7280'}
        />
        <StatCard
          label="Alert Level"
          value={latest.alertLevel || '—'}
          unit=""
          icon={<Bell size={16} />}
          color={latest.alertLevel === 'critical' ? '#ef4444' : latest.alertLevel === 'warning' ? '#f59e0b' : '#10b981'}
        />
      </div>

      {/* Behavior Analysis */}
      {behavior.detectedBehavior && (
        <div className={`behavior-card severity-${behavior.confidence > 0.7 ? 'high' : 'medium'}`}>
          <div className="behavior-header">
            <span className="behavior-label">
              <BrainCircuit size={13} />
              Behavior Analysis
            </span>
            <span className="behavior-confidence">
              {Math.round((behavior.confidence || 0) * 100)}% confidence
            </span>
          </div>
          <div className="behavior-detected">
            {titleCase(behavior.detectedBehavior)}
          </div>
          <p className="behavior-desc">{titleCase(behavior.description)}</p>
          {behavior.indicators?.length > 0 && (
            <div className="behavior-indicators">
              {behavior.indicators.map((ind, i) => (
                <span key={i} className="indicator-tag">{titleCase(ind)}</span>
              ))}
            </div>
          )}
          {behavior.recommendation && (
            <div className="behavior-recommendation">
              <Lightbulb size={14} style={{ flexShrink: 0, marginTop: 1 }} />
              {titleCase(behavior.recommendation)}
            </div>
          )}
        </div>
      )}

      {/* Charts — today only */}
      <div className="charts-grid">
        <div className="chart-card">
          <h4>Zone Distribution <span style={{ fontWeight: 400, color: '#6b7280', textTransform: 'none', letterSpacing: 0 }}>· Today</span></h4>
          {zoneData.length === 0 ? (
            <div style={{ height: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#6b7280', fontSize: 13 }}>No zone data today</div>
          ) : (
            <ResponsiveContainer width="100%" height={300}>
              <PieChart margin={{ top: 10, right: 80, bottom: 10, left: 80 }}>
                <Pie
                  data={zoneData}
                  cx="50%" cy="44%"
                  outerRadius={70}
                  dataKey="value"
                  label={({ cx, cy, midAngle, outerRadius, name, percent, fill }) => {
                    if (percent < 0.02) return null;
                    const RADIAN = Math.PI / 180;
                    const sx = cx + (outerRadius + 10) * Math.cos(-midAngle * RADIAN);
                    const sy = cy + (outerRadius + 10) * Math.sin(-midAngle * RADIAN);
                    const mx = cx + (outerRadius + 32) * Math.cos(-midAngle * RADIAN);
                    const my = cy + (outerRadius + 32) * Math.sin(-midAngle * RADIAN);
                    const ex = cx + (outerRadius + 45) * Math.cos(-midAngle * RADIAN);
                    const ey = cy + (outerRadius + 45) * Math.sin(-midAngle * RADIAN);
                    const anchor = ex > cx ? 'start' : 'end';
                    return (
                      <g>
                        <path d={`M${sx},${sy}L${mx},${my}L${ex},${ey}`} stroke={fill} fill="none" strokeWidth={1.2} />
                        <circle cx={ex} cy={ey} r={2} fill={fill} />
                        <text x={ex + (anchor === 'start' ? 5 : -5)} y={ey} fill={fill} textAnchor={anchor} dominantBaseline="central" fontSize={12} fontWeight="700">
                          {`${name} ${(percent * 100).toFixed(0)}%`}
                        </text>
                      </g>
                    );
                  }}
                >
                  {zoneData.map((entry) => (
                    <Cell key={entry.name} fill={ZONE_COLORS[entry.name] || '#6b7280'} />
                  ))}
                </Pie>
                <Legend iconSize={10} wrapperStyle={{ fontSize: 12, fontWeight: 700, paddingTop: 6 }} />
                <Tooltip contentStyle={{ background: '#ffffff', border: '1px solid #dde5f5', borderRadius: 8, color: '#1a2035', boxShadow: '0 4px 16px rgba(37,99,235,0.10)' }} />
              </PieChart>
            </ResponsiveContainer>
          )}
        </div>

        <div className="chart-card">
          <h4>Activity Distribution <span style={{ fontWeight: 400, color: '#6b7280', textTransform: 'none', letterSpacing: 0 }}>· Today</span></h4>
          {activityData.length > 0 ? (
            <ResponsiveContainer width="100%" height={300}>
              <PieChart margin={{ top: 10, right: 80, bottom: 10, left: 80 }}>
                <Pie data={activityData} dataKey="value" nameKey="name" cx="50%" cy="44%" outerRadius={70}
                  label={({ cx, cy, midAngle, outerRadius, name, percent, fill }) => {
                    if (percent < 0.02) return null;
                    const RADIAN = Math.PI / 180;
                    const sx = cx + (outerRadius + 10) * Math.cos(-midAngle * RADIAN);
                    const sy = cy + (outerRadius + 10) * Math.sin(-midAngle * RADIAN);
                    const mx = cx + (outerRadius + 32) * Math.cos(-midAngle * RADIAN);
                    const my = cy + (outerRadius + 32) * Math.sin(-midAngle * RADIAN);
                    const ex = cx + (outerRadius + 45) * Math.cos(-midAngle * RADIAN);
                    const ey = cy + (outerRadius + 45) * Math.sin(-midAngle * RADIAN);
                    const anchor = ex > cx ? 'start' : 'end';
                    return (
                      <g>
                        <path d={`M${sx},${sy}L${mx},${my}L${ex},${ey}`} stroke={fill} fill="none" strokeWidth={1.2} />
                        <circle cx={ex} cy={ey} r={2} fill={fill} />
                        <text x={ex + (anchor === 'start' ? 5 : -5)} y={ey} fill={fill} textAnchor={anchor} dominantBaseline="central" fontSize={12} fontWeight="700">
                          {`${name} ${(percent * 100).toFixed(0)}%`}
                        </text>
                      </g>
                    );
                  }}
                  labelLine={false}>
                  {activityData.map((entry, i) => (
                    <Cell key={i} fill={ACTIVITY_COLORS[entry.rawName || entry.name.toLowerCase()] || '#6b7280'} />
                  ))}
                </Pie>
                <Tooltip contentStyle={{ background: '#ffffff', border: '1px solid #dde5f5', borderRadius: 8, color: '#1a2035', boxShadow: '0 4px 16px rgba(37,99,235,0.10)' }} />
                <Legend iconSize={10} wrapperStyle={{ fontSize: 12, fontWeight: 700, paddingTop: 6 }} />
              </PieChart>
            </ResponsiveContainer>
          ) : (
            <div className="no-data">No activity data yet</div>
          )}
        </div>
      </div>

      {/* Zone History Timeline */}
      {history.length > 0 && <ZoneTimeline history={history} zoneColors={ZONE_COLORS} />}

      {/* Alert Threshold Settings */}
      {cat._role !== 'viewer' && (
        <AlertThresholdPanel cat={cat} onSaved={(updated) => {
          // merge updated thresholds back into local cat ref for immediate UI feedback
          cat.alertThresholds = updated;
        }} />
      )}
    </div>
  );
}

// ==================== REPORTS ====================

const ALERT_TYPE_LABELS = {
  sleeping_too_long: 'Sleeping Too Long',
  no_eating: 'Not Eating',
  disappeared: 'Disappeared',
  abnormal_behavior: 'Abnormal Behavior',
  health_emergency: 'Health Emergency',
};

// ── date helpers ──────────────────────────────────────────────────────────────
function getInitialDates(period) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (period === 'daily') return { start: today, end: today };
  if (period === 'monthly') {
    const s = new Date(today.getFullYear(), today.getMonth(), 1);
    const e = new Date(today.getFullYear(), today.getMonth() + 1, 0);
    return { start: s, end: e };
  }
  // weekly
  const e = new Date(today);
  const s = new Date(today); s.setDate(s.getDate() - 6);
  return { start: s, end: e };
}

function fmtDateInput(d) {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

function dateRangeLabel(period, start, end) {
  const opts = { month: 'short', day: 'numeric' };
  const optsY = { month: 'short', day: 'numeric', year: 'numeric' };
  if (period === 'daily') {
    const label = start.toLocaleDateString(undefined, optsY);
    return isCurrentPeriod(period, start, end) ? `Today  •  ${label}` : label;
  }
  if (period === 'monthly') return start.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  return `${start.toLocaleDateString(undefined, opts)} – ${end.toLocaleDateString(undefined, optsY)}`;
}

function isCurrentPeriod(period, start, end) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (period === 'daily') return start.getTime() === today.getTime();
  if (period === 'monthly') return start.getMonth() === today.getMonth() && start.getFullYear() === today.getFullYear();
  return end >= today;
}

const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function MonthPickerDialog({ currentDate, onConfirm, onCancel }) {
  const today = new Date();
  const [step, setStep] = useState(0); // 0 = year, 1 = month
  const [selYear, setSelYear] = useState(currentDate.getFullYear());
  const [selMonth, setSelMonth] = useState(currentDate.getMonth());
  const years = Array.from({ length: today.getFullYear() - 2019 }, (_, i) => 2020 + i);
  const btnBase = { borderRadius: 10, fontSize: 13, fontWeight: 500, border: '1.5px solid var(--border)', background: 'transparent', color: 'var(--text)', cursor: 'pointer', padding: '10px 0', transition: 'all 0.15s' };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ background: '#fff', borderRadius: 20, padding: '22px 20px 16px', width: 300, boxShadow: '0 20px 60px rgba(0,0,0,0.18)' }}>

        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
          {step === 1 && (
            <button onClick={() => setStep(0)}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary)', padding: '2px 4px', fontSize: 16, display: 'flex', alignItems: 'center' }}>
              ‹
            </button>
          )}
          <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>
            {step === 0 ? 'Select Year' : 'Select Month'}
          </span>
          {step === 1 && (
            <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--primary)' }}>· {selYear}</span>
          )}
        </div>

        {/* Step 0: Year grid */}
        {step === 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 20 }}>
            {years.map(y => (
              <button key={y} onClick={() => { setSelYear(y); setStep(1); }}
                style={{ ...btnBase, fontWeight: y === selYear ? 700 : 500,
                  border: `1.5px solid ${y === selYear ? 'var(--primary)' : 'var(--border)'}`,
                  background: y === selYear ? 'var(--primary)' : 'transparent',
                  color: y === selYear ? '#fff' : 'var(--text)' }}>
                {y}
              </button>
            ))}
          </div>
        )}

        {/* Step 1: Month grid */}
        {step === 1 && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 20 }}>
            {MONTH_NAMES.map((m, i) => {
              const dis = selYear === today.getFullYear() && i > today.getMonth();
              const sel = i === selMonth;
              return (
                <button key={i} onClick={() => { if (!dis) setSelMonth(i); }} disabled={dis}
                  style={{ ...btnBase, fontWeight: sel ? 700 : 500,
                    border: `1.5px solid ${sel ? 'var(--primary)' : 'var(--border)'}`,
                    background: sel ? 'var(--primary)' : 'transparent',
                    color: dis ? 'var(--border2)' : sel ? '#fff' : 'var(--text)',
                    cursor: dis ? 'default' : 'pointer' }}>
                  {m}
                </button>
              );
            })}
          </div>
        )}

        {/* Actions */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button onClick={onCancel}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 13, padding: '8px 12px' }}>
            Cancel
          </button>
          {step === 1 && (
            <button onClick={() => onConfirm(selYear, selMonth)}
              style={{ background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 10, padding: '8px 22px', cursor: 'pointer', fontWeight: 700, fontSize: 13 }}>
              OK
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

const DAY_HEADERS = ['Su','Mo','Tu','We','Th','Fr','Sa'];

function DatePicker3StepDialog({ initialDate, maxDate, onConfirm, onCancel }) {
  const today = maxDate || new Date();
  const [step, setStep] = useState(0);
  const [selYear, setSelYear] = useState(initialDate.getFullYear());
  const [selMonth, setSelMonth] = useState(initialDate.getMonth());
  const [selDay, setSelDay] = useState(initialDate.getDate());
  const years = Array.from({ length: today.getFullYear() - 2019 }, (_, i) => 2020 + i);
  const daysInMonth = new Date(selYear, selMonth + 1, 0).getDate();
  const firstDow = new Date(selYear, selMonth, 1).getDay();
  const isDisabledDay = (d) => new Date(selYear, selMonth, d) > today;
  const btnBase = { borderRadius: 10, fontSize: 13, border: '1.5px solid var(--border)', background: 'transparent', color: 'var(--text)', cursor: 'pointer', padding: '10px 0', transition: 'all 0.15s' };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ background: '#fff', borderRadius: 20, padding: '22px 20px 16px', width: 320, boxShadow: '0 20px 60px rgba(0,0,0,0.18)' }}>
        {/* Header breadcrumb */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
          {step > 0 && <button onClick={() => setStep(s => s - 1)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary)', fontSize: 18, lineHeight: 1, padding: 0 }}>‹</button>}
          <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>
            {['Select Year', 'Select Month', 'Select Date'][step]}
          </span>
          {step >= 1 && <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--primary)' }}>· {selYear}</span>}
          {step === 2 && <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--primary)' }}>{MONTH_NAMES[selMonth]}</span>}
        </div>

        {/* Step 0: Year grid */}
        {step === 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 20 }}>
            {years.map(y => (
              <button key={y} onClick={() => { setSelYear(y); setStep(1); }}
                style={{ ...btnBase, fontWeight: y === selYear ? 700 : 500, border: `1.5px solid ${y === selYear ? 'var(--primary)' : 'var(--border)'}`, background: y === selYear ? 'var(--primary)' : 'transparent', color: y === selYear ? '#fff' : 'var(--text)' }}>
                {y}
              </button>
            ))}
          </div>
        )}

        {/* Step 1: Month grid */}
        {step === 1 && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 20 }}>
            {MONTH_NAMES.map((m, i) => {
              const dis = selYear === today.getFullYear() && i > today.getMonth();
              const sel = i === selMonth;
              return (
                <button key={i} onClick={() => { if (!dis) { setSelMonth(i); setSelDay(1); setStep(2); } }} disabled={dis}
                  style={{ ...btnBase, fontWeight: sel ? 700 : 500, border: `1.5px solid ${sel ? 'var(--primary)' : 'var(--border)'}`, background: sel ? 'var(--primary)' : 'transparent', color: dis ? 'var(--border2)' : sel ? '#fff' : 'var(--text)', cursor: dis ? 'default' : 'pointer' }}>
                  {m}
                </button>
              );
            })}
          </div>
        )}

        {/* Step 2: Day grid */}
        {step === 2 && (
          <div style={{ marginBottom: 16 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', marginBottom: 6 }}>
              {DAY_HEADERS.map(d => <div key={d} style={{ textAlign: 'center', fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', padding: '2px 0' }}>{d}</div>)}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2 }}>
              {Array.from({ length: firstDow }, (_, i) => <div key={`e${i}`} />)}
              {Array.from({ length: daysInMonth }, (_, i) => {
                const d = i + 1; const dis = isDisabledDay(d); const sel = d === selDay;
                return (
                  <button key={d} onClick={() => { if (!dis) setSelDay(d); }} disabled={dis}
                    style={{ aspectRatio: '1', borderRadius: '50%', border: 'none', background: sel ? 'var(--primary)' : 'transparent', color: dis ? 'var(--border2)' : sel ? '#fff' : 'var(--text)', cursor: dis ? 'default' : 'pointer', fontSize: 13, fontWeight: sel ? 700 : 400, display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%' }}>
                    {d}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Actions */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button onClick={onCancel} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 13, padding: '8px 12px' }}>Cancel</button>
          {step === 2 && (
            <button onClick={() => onConfirm(new Date(selYear, selMonth, selDay))}
              style={{ background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 10, padding: '8px 22px', cursor: 'pointer', fontWeight: 700, fontSize: 13 }}>
              OK
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ReportsPanel({ cat }) {
  const [period, setPeriod] = useState('weekly');
  const [dates, setDates] = useState(() => getInitialDates('weekly'));
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const dateInputRef = useRef(null);
  const [showMonthPicker, setShowMonthPicker] = useState(false);
  const [showDatePicker3Step, setShowDatePicker3Step] = useState(false);
  const [sendingToVet, setSendingToVet] = useState(false);
  const [toast, setToast] = useState(null);

  const showToast = (msg, type = 'info') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 4000);
  };

  const sendToVet = async () => {
    if (!report) return;
    if (!cat?.vetEmail) {
      showToast('No vet email set — go to Cats, edit this cat profile, and add a Vet Email.', 'danger');
      return;
    }
    setSendingToVet(true);

    let pdfBase64;
    try {
      const { jsPDF } = await import('jspdf');
      const doc = new jsPDF();
      doc.setFontSize(20); doc.setTextColor(37, 99, 235);
      doc.text(`${cat.name} — Activity Report`, 20, 25);
      doc.setFontSize(11); doc.setTextColor(100, 100, 120);
      doc.text(`Period: ${dateRangeLabel(period, dates.start, dates.end)}`, 20, 35);
      doc.text(`Generated: ${new Date().toLocaleDateString()}`, 20, 42);
      doc.setFontSize(12); doc.setTextColor(30, 30, 50);
      doc.text(`Total Readings: ${report.totalReadings}`, 20, 55);
      doc.text(`Most Common: ${report.mostCommonActivity || '—'}`, 20, 63);
      doc.text(`Total Alerts: ${report.alertSummary?.total ?? 0}`, 20, 71);
      doc.text(`Unresolved: ${report.alertSummary?.unresolved ?? 0}`, 20, 79);
      let y = 92;
      doc.setFontSize(13); doc.setTextColor(37, 99, 235);
      doc.text('Activity Frequency', 20, y); y += 8;
      doc.setFontSize(11); doc.setTextColor(30, 30, 50);
      Object.entries(report.activityFrequency).sort((a,b)=>b[1]-a[1]).forEach(([k,v]) => {
        const pct = report.totalReadings > 0 ? Math.round(v/report.totalReadings*100) : 0;
        doc.text(`${k.charAt(0).toUpperCase()+k.slice(1)}: ${v} (${pct}%)`, 20, y); y += 7;
      });
      pdfBase64 = doc.output('datauristring').split(',')[1];
    } catch (e) {
      showToast('PDF generation failed — please try again.', 'danger');
      setSendingToVet(false);
      return;
    }

    try {
      await axios.post(`${API}/api/cats/${cat._id}/send-vet-report`, {
        pdfBase64,
        period,
        dateLabel: dateRangeLabel(period, dates.start, dates.end),
      });
      showToast(`Report sent to ${cat.vetEmail}`, 'success');
    } catch (e) {
      showToast(`Failed to send report: ${e.response?.data?.error || e.message}`, 'danger');
    } finally {
      setSendingToVet(false);
    }
  };

  const pickDate = () => {
    if (period === 'monthly') {
      setShowMonthPicker(true);
    } else {
      setShowDatePicker3Step(true);
    }
  };

  const handle3StepConfirm = (date) => {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    date.setHours(0, 0, 0, 0);
    if (period === 'daily') {
      setDates({ start: date, end: date });
    } else {
      const end = date > today ? today : date;
      const start = new Date(end); start.setDate(start.getDate() - 6);
      setDates({ start, end });
    }
    setShowDatePicker3Step(false);
  };

  const handleMonthConfirm = (year, month) => {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const s = new Date(year, month, 1);
    const e = new Date(year, month + 1, 0);
    setDates({ start: s, end: e > today ? today : e });
    setShowMonthPicker(false);
  };

  const handleDatePick = (e) => {
    if (!e.target.value) return;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const picked = new Date(e.target.value + 'T00:00:00');
    if (period === 'daily') {
      setDates({ start: picked, end: picked });
    } else if (period === 'monthly') {
      const s = new Date(picked.getFullYear(), picked.getMonth(), 1);
      const en = new Date(picked.getFullYear(), picked.getMonth() + 1, 0);
      setDates({ start: s, end: en > today ? today : en });
    } else {
      const end = picked > today ? today : picked;
      const start = new Date(end); start.setDate(start.getDate() - 6);
      setDates({ start, end });
    }
  };

  useEffect(() => {
    if (!cat) return;
    setLoading(true);
    setError(null);
    const url = `${API}/api/report/${cat._id}?period=${period}&startDate=${fmtDateInput(dates.start)}&endDate=${fmtDateInput(dates.end)}`;
    axios.get(url)
      .then((r) => { setReport(r.data); setLoading(false); })
      .catch((e) => { setError(e.response?.data?.error || e.message); setLoading(false); });
  }, [cat, period, dates]);

  const navigate = (dir) => {
    setDates(prev => {
      const today = new Date(); today.setHours(0, 0, 0, 0);
      if (period === 'daily') {
        const d = new Date(prev.start); d.setDate(d.getDate() + dir);
        if (d > today) return prev;
        return { start: d, end: d };
      }
      if (period === 'monthly') {
        const s = new Date(prev.start.getFullYear(), prev.start.getMonth() + dir, 1);
        const e = new Date(s.getFullYear(), s.getMonth() + 1, 0);
        if (s > today) return prev;
        return { start: s, end: e > today ? today : e };
      }
      // weekly
      const s = new Date(prev.start); s.setDate(s.getDate() + dir * 7);
      const e = new Date(prev.end);   e.setDate(e.getDate() + dir * 7);
      if (s > today) return prev;
      return { start: s, end: e > today ? today : e };
    });
  };

  if (!cat) return <div className="empty-state"><div className="empty-icon">📋</div><p>Select a cat to view reports.</p></div>;

  const activityChartData = report
    ? Object.entries(report.activityFrequency).map(([raw, value]) => ({
        name: raw.charAt(0).toUpperCase() + raw.slice(1),
        rawName: raw,
        value,
      })).sort((a, b) => b.value - a.value)
    : [];

  const POSTURE_COLORS = {
    curled: '#6c63ff', stretched: '#22d3a5', upright: '#3b82f6',
    crouched: '#f59e0b', sitting: '#ec4899', unknown: '#6b7280',
  };

  const ZONE_PALETTE_REPORT = ['#6c63ff','#3b82f6','#10b981','#f59e0b','#ec4899','#ef4444','#8b5cf6'];
  const ZONE_COLORS_REPORT = {};
  (report?.zoneDistribution || []).forEach((z, i) => {
    ZONE_COLORS_REPORT[z._id || z.name] = ZONE_PALETTE_REPORT[i % ZONE_PALETTE_REPORT.length];
  });

  const isCurrent = isCurrentPeriod(period, dates.start, dates.end);

  return (
    <div className="monitor-panel">
      {toast && (
        <div className={`notification notification-${toast.type}`}>{toast.msg}</div>
      )}
      {showMonthPicker && (
        <MonthPickerDialog
          currentDate={dates.start}
          onConfirm={handleMonthConfirm}
          onCancel={() => setShowMonthPicker(false)}
        />
      )}
      {showDatePicker3Step && (
        <DatePicker3StepDialog
          initialDate={period === 'weekly' ? dates.end : dates.start}
          maxDate={new Date()}
          onConfirm={handle3StepConfirm}
          onCancel={() => setShowDatePicker3Step(false)}
        />
      )}
      <div className="panel-header">
        <div className="panel-title">
          <span className="panel-cat-avatar">{cat.name[0]}</span>
          <div>
            <h2>{cat.name} — Activity Report</h2>
            <span className="panel-subtitle">{dateRangeLabel(period, dates.start, dates.end)}</span>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {['daily', 'weekly', 'monthly'].map((p) => (
            <button key={p} className={period === p ? 'btn-primary' : 'btn-secondary'}
              style={{ fontSize: 12, padding: '4px 12px' }}
              onClick={() => { setPeriod(p); setDates(getInitialDates(p)); }}>
              {p.charAt(0).toUpperCase() + p.slice(1)}
            </button>
          ))}
          <div style={{ width: 1, height: 24, background: 'var(--border)', margin: '0 4px' }} />
          <button onClick={sendToVet} disabled={!report || sendingToVet}
            style={{ background: '#059669', color: '#fff', border: 'none', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontWeight: 700, fontSize: 12, display: 'flex', alignItems: 'center', gap: 5, opacity: (!report || sendingToVet) ? 0.6 : 1 }}>
            <span>🏥</span>{sendingToVet ? 'Sending…' : 'Send to Vet'}
          </button>
          <ExportPdfButton cat={cat} report={report} period={period} />
        </div>
      </div>

      {/* Date navigation bar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0 16px', borderBottom: '1px solid var(--border)', marginBottom: 16 }}>
        <button onClick={() => navigate(-1)} style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 8, padding: '4px 10px', cursor: 'pointer', color: 'var(--primary)', fontWeight: 700, fontSize: 16 }}>‹</button>

        {/* Tappable date label — opens native date picker */}
        <button onClick={pickDate} style={{ flex: 1, background: 'rgba(37,99,235,0.07)', border: 'none', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
          <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--text)' }}>
            {dateRangeLabel(period, dates.start, dates.end)}
          </span>
          <CalendarDays size={13} color="var(--primary)" />
        </button>
        <input
          ref={dateInputRef}
          type="date"
          value={fmtDateInput(period === 'weekly' ? dates.end : dates.start)}
          max={fmtDateInput(new Date())}
          onChange={handleDatePick}
          style={{ position: 'absolute', opacity: 0, width: 0, height: 0, pointerEvents: 'none' }}
        />

        {/* Jump-to-current icon — shown only when not on current period */}
        {!isCurrent && (
          <button onClick={() => setDates(getInitialDates(period))} title="Go to current period"
            style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 8, padding: '5px 8px', cursor: 'pointer', color: 'var(--primary)', display: 'flex', alignItems: 'center' }}>
            <CalendarCheck size={14} />
          </button>
        )}

        <button onClick={() => navigate(1)} disabled={isCurrent}
          style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 8, padding: '4px 10px', cursor: isCurrent ? 'default' : 'pointer', color: isCurrent ? 'var(--border2)' : 'var(--primary)', fontWeight: 700, fontSize: 16, opacity: isCurrent ? 0.4 : 1 }}>›</button>
      </div>

      {loading && <div style={{ padding: 32, textAlign: 'center', color: '#8888aa' }}>Loading report…</div>}
      {error && <div style={{ padding: 16, color: '#ef4444' }}>Error: {error}</div>}

      {report && !loading && (
        <>
          {/* Summary cards */}
          <div className="stats-row">
            <StatCard label="Total Readings" value={report.totalReadings} unit="" icon={<ClipboardList size={16} />} color="#2563eb" />
            <StatCard label="Most Common" value={report.mostCommonActivity ? report.mostCommonActivity.charAt(0).toUpperCase() + report.mostCommonActivity.slice(1) : '—'} unit="" icon={<PawPrint size={16} />} color={ACTIVITY_COLORS[report.mostCommonActivity] || '#6b7280'} />
            <StatCard label="Total Alerts" value={report.alertSummary.total} unit="" icon={<Bell size={16} />} color={report.alertSummary.total > 0 ? '#f59e0b' : '#10b981'} />
            <StatCard label="Unresolved" value={report.alertSummary.unresolved} unit="" icon={<AlertCircle size={16} />} color={report.alertSummary.unresolved > 0 ? '#ef4444' : '#10b981'} />
          </div>

          <div className="charts-grid">
            {/* Activity frequency bar chart */}
            <div className="chart-card" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
              <h4 style={{ marginBottom: 0 }}>Activity Frequency</h4>
              {activityChartData.length > 0 ? (
                <div style={{ marginTop: 'auto', marginBottom: 'auto', paddingTop: 12 }}>
                  <ResponsiveContainer width="100%" height={300}>
                    <LineChart data={activityChartData} margin={{ top: 20, right: 30, left: -27, bottom: 20 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#dde5f5" />
                      <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#6b7fa0', fontWeight: 600 }} tickMargin={10} />
                      <YAxis tick={{ fontSize: 12, fill: '#6b7fa0', fontWeight: 600 }} domain={['auto', 'auto']} />
                      <Tooltip contentStyle={{ background: '#ffffff', border: '1px solid #dde5f5', borderRadius: 8, color: '#1a2035', boxShadow: '0 4px 16px rgba(37,99,235,0.10)' }} />
                      <Line type="monotone" dataKey="value" stroke="#6c63ff" strokeWidth={2} dot={{ fill: '#6c63ff', r: 5 }} activeDot={{ r: 7 }} name="Count" />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              ) : <div className="no-data">No activity data for this period</div>}
            </div>

            {/* Activity distribution pie */}
            <div className="chart-card">
              <h4>Activity Distribution</h4>
              {activityChartData.length > 0 ? (
                <ResponsiveContainer width="100%" height={300}>
                  <PieChart margin={{ top: 10, right: 80, bottom: 10, left: 80 }}>
                    <Pie data={activityChartData} dataKey="value" nameKey="name" cx="50%" cy="44%" outerRadius={70}
                      label={({ cx, cy, midAngle, outerRadius, name, percent, fill }) => {
                        if (percent < 0.02) return null;
                        const RADIAN = Math.PI / 180;
                        const sx = cx + (outerRadius + 10) * Math.cos(-midAngle * RADIAN);
                        const sy = cy + (outerRadius + 10) * Math.sin(-midAngle * RADIAN);
                        const mx = cx + (outerRadius + 32) * Math.cos(-midAngle * RADIAN);
                        const my = cy + (outerRadius + 32) * Math.sin(-midAngle * RADIAN);
                        const ex = cx + (outerRadius + 45) * Math.cos(-midAngle * RADIAN);
                        const ey = cy + (outerRadius + 45) * Math.sin(-midAngle * RADIAN);
                        const anchor = ex > cx ? 'start' : 'end';
                        return (
                          <g>
                            <path d={`M${sx},${sy}L${mx},${my}L${ex},${ey}`} stroke={fill} fill="none" strokeWidth={1.2} />
                            <circle cx={ex} cy={ey} r={2} fill={fill} />
                            <text x={ex + (anchor === 'start' ? 5 : -5)} y={ey} fill={fill} textAnchor={anchor} dominantBaseline="central" fontSize={12} fontWeight="700">
                              {`${name} ${(percent * 100).toFixed(0)}%`}
                            </text>
                          </g>
                        );
                      }}
                      labelLine={false}>
                      {activityChartData.map((entry, i) => (
                        <Cell key={i} fill={ACTIVITY_COLORS[entry.rawName || entry.name.toLowerCase()] || '#6b7280'} />
                      ))}
                    </Pie>
                    <Tooltip contentStyle={{ background: '#ffffff', border: '1px solid #dde5f5', borderRadius: 8, color: '#1a2035', boxShadow: '0 4px 16px rgba(37,99,235,0.10)' }} />
                    <Legend iconSize={10} wrapperStyle={{ fontSize: 12, fontWeight: 700, paddingTop: 6 }} />
                  </PieChart>
                </ResponsiveContainer>
              ) : <div className="no-data">No data</div>}
            </div>
          </div>

          {/* Daily activity breakdown table */}
          {report.dailyBreakdown.length > 0 && (
            <div className="chart-card" style={{ marginTop: 16 }}>
              <h4>Daily Activity Breakdown</h4>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'separate', borderSpacing: 0, fontSize: 12 }}>
                  <thead>
                    <tr style={{ background: 'var(--bg3)' }}>
                      <th style={{ padding: '10px 14px', textAlign: 'left', fontWeight: 700, fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.6px', borderBottom: '2px solid var(--border)', borderRadius: '8px 0 0 0' }}>Date</th>
                      {['sleeping/sitting', 'eating/drinking', 'grooming/scratching', 'playing/fighting', 'walking'].map((a, i, arr) => (
                        <th key={a} style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 700, fontSize: 11, color: ACTIVITY_COLORS[a], borderBottom: '2px solid var(--border)', letterSpacing: '0.4px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
                            <span style={{ display:'flex', justifyContent:'center' }}>
                              {a === 'sleeping/sitting' ? <Moon size={14} color={ACTIVITY_COLORS[a]} /> : a === 'eating/drinking' ? <Utensils size={14} color={ACTIVITY_COLORS[a]} /> : a === 'grooming/scratching' ? <Sparkles size={14} color={ACTIVITY_COLORS[a]} /> : a === 'playing/fighting' ? <Zap size={14} color={ACTIVITY_COLORS[a]} /> : <PersonStanding size={14} color={ACTIVITY_COLORS[a]} />}
                            </span>
                            <span>{formatActivity(a)}</span>
                          </div>
                        </th>
                      ))}
                      <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 700, fontSize: 11, color: 'var(--text-muted)', borderBottom: '2px solid var(--border)', letterSpacing: '0.4px' }}>📍 Top Zone</th>
                      <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 700, fontSize: 11, color: 'var(--text-muted)', borderBottom: '2px solid var(--border)', borderRadius: '0 8px 0 0', letterSpacing: '0.4px' }}>🐱 Posture</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.dailyBreakdown.map((d, rowIdx) => (
                      <tr key={d.date} style={{ background: rowIdx % 2 === 0 ? 'var(--bg2)' : 'var(--bg3)', transition: 'background 0.15s' }}
                        onMouseEnter={(e) => e.currentTarget.style.background = 'var(--bg4)'}
                        onMouseLeave={(e) => e.currentTarget.style.background = rowIdx % 2 === 0 ? 'var(--bg2)' : 'var(--bg3)'}
                      >
                        <td style={{ padding: '10px 14px', fontWeight: 700, color: 'var(--text)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }}>{d.date}</td>
                        {['sleeping/sitting', 'eating/drinking', 'grooming/scratching', 'playing/fighting', 'walking'].map((a) => (
                          <td key={a} style={{ padding: '10px 14px', textAlign: 'center', borderBottom: '1px solid var(--border)' }}>
                            {d.activities[a] ? (
                              <span style={{
                                display: 'inline-block',
                                background: `${ACTIVITY_COLORS[a]}18`,
                                color: ACTIVITY_COLORS[a],
                                fontWeight: 700, fontSize: 12,
                                padding: '3px 10px', borderRadius: 20,
                                border: `1px solid ${ACTIVITY_COLORS[a]}40`,
                                minWidth: 32,
                              }}>{d.activities[a]}</span>
                            ) : (
                              <span style={{ color: 'var(--border2)', fontWeight: 400 }}>—</span>
                            )}
                          </td>
                        ))}
                        <td style={{ padding: '10px 14px', textAlign: 'center', borderBottom: '1px solid var(--border)', color: ZONE_COLORS_REPORT[d.topZone] || 'var(--text-muted)', fontWeight: d.topZone ? 600 : 400 }}>
                          {d.topZone || <span style={{ color: 'var(--border2)' }}>—</span>}
                        </td>
                        <td style={{ padding: '10px 14px', textAlign: 'center', borderBottom: '1px solid var(--border)', color: POSTURE_COLORS[d.topPosture] || 'var(--text-muted)', fontWeight: d.topPosture ? 600 : 400, textTransform: 'capitalize' }}>
                          {d.topPosture || <span style={{ color: 'var(--border2)' }}>—</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Alert summary — only show known alert types, filtering out legacy "behavior" records */}
          {Object.keys(report.alertSummary.byType).some((t) => ALERT_TYPE_LABELS[t]) && (
            <div className="chart-card" style={{ marginTop: 16 }}>
              <h4>Alert Summary</h4>

              {/* Alert type count cards */}
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 20 }}>
                {Object.entries(report.alertSummary.byType).filter(([type]) => ALERT_TYPE_LABELS[type]).map(([type, count]) => {
                  const isHigh = type === 'health_emergency' || type === 'disappeared';
                  const isMed = type === 'no_eating' || type === 'sleeping_too_long';
                  const borderColor = isHigh ? 'rgba(220,38,38,0.25)' : isMed ? 'rgba(217,119,6,0.25)' : 'var(--border)';
                  const bgColor = isHigh ? 'rgba(220,38,38,0.06)' : isMed ? 'rgba(217,119,6,0.06)' : 'var(--bg3)';
                  const countColor = isHigh ? 'var(--danger)' : isMed ? 'var(--warning)' : 'var(--primary)';
                  return (
                    <div key={type} style={{
                      background: bgColor, border: `1px solid ${borderColor}`,
                      borderRadius: 10, padding: '10px 16px',
                      display: 'flex', alignItems: 'center', gap: 10,
                      minWidth: 160,
                    }}>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, marginBottom: 2 }}>{ALERT_TYPE_LABELS[type]}</div>
                        <div style={{ fontSize: 20, fontWeight: 800, color: countColor, lineHeight: 1 }}>{count}×</div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Recent alerts list */}
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.7px', marginBottom: 10 }}>Recent Alerts</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {report.recentAlerts.filter((a) => ALERT_TYPE_LABELS[a.type]).map((a, i) => {
                  const isHigh = a.type === 'health_emergency' || a.type === 'disappeared';
                  const isMed = a.type === 'no_eating' || a.type === 'sleeping_too_long';
                  const accentColor = isHigh ? 'var(--danger)' : isMed ? 'var(--warning)' : 'var(--primary)';
                  return (
                    <div key={i} style={{
                      display: 'flex', alignItems: 'center', gap: 12,
                      padding: '9px 14px',
                      background: a.resolved ? 'var(--bg3)' : 'var(--bg2)',
                      border: '1px solid var(--border)',
                      borderLeft: `3px solid ${a.resolved ? 'var(--border)' : accentColor}`,
                      borderRadius: 8,
                      opacity: a.resolved ? 0.65 : 1,
                    }}>
                      <span style={{ flexShrink: 0, display:'flex', alignItems:'center' }}>
                        {a.type === 'health_emergency' ? <Stethoscope size={15} color={accentColor} /> : a.type === 'disappeared' ? <Ghost size={15} color={accentColor} /> : a.type === 'no_eating' ? <Utensils size={15} color={accentColor} /> : a.type === 'sleeping_too_long' ? <Moon size={15} color={accentColor} /> : <AlertCircle size={15} color={accentColor} />}
                      </span>
                      <span style={{ flex: 1, fontSize: 12, fontWeight: 600, color: a.resolved ? 'var(--text-muted)' : 'var(--text)' }}>
                        {ALERT_TYPE_LABELS[a.type]}
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>
                        {new Date(a.createdAt).toLocaleDateString()}
                      </span>
                      {a.resolved && (
                        <span style={{
                          fontSize: 10, fontWeight: 700, color: 'var(--success)',
                          background: 'rgba(5,150,105,0.10)', border: '1px solid rgba(5,150,105,0.20)',
                          borderRadius: 20, padding: '2px 8px', flexShrink: 0,
                        }}>✓ resolved</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {report.totalReadings === 0 && (
            <div className="empty-state" style={{ marginTop: 32 }}>
              <div className="empty-icon">📋</div>
              <p>No monitoring data for this period. Use the camera to start collecting data.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function AlertsPanel({ alerts, cats = [], onResolve }) {
  const unresolved = alerts.filter((a) => !a.resolved);
  const resolved = alerts.filter((a) => a.resolved);
  // Check if a cat is shared (viewer) — can't resolve its alerts
  function isViewer(catId) {
    const cat = cats.find(c => c._id === (catId?._id || catId));
    return cat?._role === 'viewer';
  }

  return (
    <div className="alerts-panel">
      <div className="alerts-header">
        <h3>Alerts</h3>
        <span className="alerts-count">{unresolved.length} active</span>
      </div>

      {unresolved.length === 0 && (
        <div className="no-alerts" style={{ display:'flex', alignItems:'center', justifyContent:'center', gap:8 }}><CheckCircle2 size={16} /> No active alerts</div>
      )}

      {unresolved.map((alert) => (
        <div key={alert._id} className={`alert-item severity-${alert.severity}`}>
          <div className="alert-body">
            <div className="alert-message">{alert.message}</div>
            <div className="alert-meta">
              {alert.catId?.name && <span className="alert-cat" style={{ display:'inline-flex', alignItems:'center', gap:4 }}><Cat size={11} /> {alert.catId.name}</span>}
              <span className="alert-time">{timeAgo(alert.createdAt)}</span>
              <span className="alert-type-tag" style={{ display:'inline-flex', alignItems:'center', gap:4 }}>{
                alert.type === 'sleeping_too_long' ? <><Moon size={11} /> Sleeping Too Long</> :
                alert.type === 'no_eating' ? <><Utensils size={11} /> Not Eating</> :
                alert.type === 'disappeared' ? <><Ghost size={11} /> Disappeared</> :
                alert.type === 'health_emergency' ? <><Stethoscope size={11} /> Health Emergency</> :
                alert.type === 'abnormal_behavior' ? <><AlertCircle size={11} /> Abnormal Behavior</> :
                alert.type
              }</span>
              <StatusBadge level={alert.severity} />
            </div>
          </div>
          <div style={{ display:'flex', flexDirection:'column', gap:6, flexShrink:0 }}>
            {alert.clipPath && (
              <button className="btn-secondary" onClick={() => openClip(alert._id)}
                style={{ fontSize:11, padding:'4px 10px', display:'flex', alignItems:'center', gap:4 }}>
                <Video size={11} /> View Clip
              </button>
            )}
            {!isViewer(alert.catId) && (
              <button className="btn-resolve" onClick={() => onResolve(alert._id)}>Resolve</button>
            )}
          </div>
        </div>
      ))}

      {resolved.length > 0 && (
        <details className="resolved-section">
          <summary>Resolved ({resolved.length})</summary>
          {resolved.slice(0, 10).map((alert) => (
            <div key={alert._id} className="alert-item resolved">
              <div className="alert-message">{alert.message}</div>
              <span className="alert-time">{timeAgo(alert.createdAt)}</span>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

// ==================== LIVE CAMERA TAB ====================

function MjpegPanel({ camera }) {
  const [streamUrl, setStreamUrl] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [failing, setFailing] = useState(false);
  const retryRef = useRef(null);

  const retry = useCallback(() => {
    setFailing(true);
    clearTimeout(retryRef.current);
    retryRef.current = setTimeout(() => setAttempt((n) => n + 1), 3000);
  }, []);

  // Stream through the backend so viewers can also watch. Links expire, so every attempt gets a new one.
  useEffect(() => {
    let active = true;
    axios.post(`${API}/api/live/${camera._id}/stream-link`)
      .then(({ data }) => { if (active) setStreamUrl(`${API}${data.path}`); })
      .catch(() => { if (active) retry(); });
    return () => { active = false; clearTimeout(retryRef.current); };
  }, [camera._id, attempt, retry]);

  return (
    <div style={{ position: 'relative', background: '#000', borderRadius: 8, overflow: 'hidden', minHeight: 200 }}>
      {streamUrl && (
        <img
          key={streamUrl}
          src={streamUrl}
          alt={camera.name}
          onLoad={() => setFailing(false)}
          onError={retry}
          style={{ width: '100%', display: 'block', borderRadius: 8 }}
        />
      )}
      {failing && (
        <div style={{
          position: 'absolute', bottom: 8, right: 8,
          background: 'rgba(0,0,0,0.65)', color: '#f59e0b',
          fontSize: 10, padding: '3px 8px', borderRadius: 10,
        }}>
          Reconnecting…
        </div>
      )}
      {camera._role === 'viewer' && (
        <div style={{
          position: 'absolute', top: 8, left: 8,
          background: 'rgba(217,119,6,0.85)', color: '#fff',
          fontSize: 10, fontWeight: 700, padding: '3px 9px', borderRadius: 20,
        }}>
          SHARED VIEW
        </div>
      )}
    </div>
  );
}

function CatStatusBadges({ camera, cats, liveData }) {
  const mappedCats = cats.filter(cat =>
    camera.catMappings?.some(m => {
      const id = typeof m.catId === 'object' ? m.catId?._id : m.catId;
      return id === cat._id;
    })
  );
  if (mappedCats.length === 0) return null;
  return (
    <div style={{ display:'flex', gap:6, flexWrap:'wrap', padding:'8px 12px 10px', borderTop:'1px solid var(--border)' }}>
      {mappedCats.map(cat => {
        const latest = liveData[cat._id]?.latest || {};
        const alertLevel = latest.alertLevel || 'normal';
        const activity = latest.activity ? formatActivity(latest.activity) : '—';
        const isLive = !!latest.timestamp;
        return (
          <div key={cat._id} style={{ display:'flex', alignItems:'center', gap:6, padding:'4px 10px',
            background:'var(--bg3)', borderRadius:20, border:'1px solid var(--border)', fontSize:11 }}>
            <div style={{ width:7, height:7, borderRadius:'50%',
              background: isLive ? (alertLevel === 'normal' ? 'var(--success)' : alertLevel === 'warning' ? 'var(--warning)' : 'var(--danger)') : 'var(--border2)' }} />
            <span style={{ fontWeight:600, color:'var(--text)' }}>{cat.name}</span>
            {isLive && <span style={{ color:'var(--text-muted)' }}>{activity}</span>}
            {!isLive && <span style={{ color:'var(--text-muted)', fontStyle:'italic' }}>offline</span>}
          </div>
        );
      })}
    </div>
  );
}

function LiveCameraTab({ onSwitchTab, cats = [], liveData = {} }) {
  const [cameras, setCameras] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Use /api/live-cameras — returns own cameras + cameras viewer has share access to
    axios.get(`${API}/api/live-cameras`)
      .then((r) => setCameras(r.data))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const ownCameras    = cameras.filter(c => c._role !== 'viewer');
  const sharedCameras = cameras.filter(c => c._role === 'viewer');

  if (loading) return <div className="empty-state"><p>Loading cameras…</p></div>;

  return (
    <div className="live-camera-tab">
      <div className="tab-header">
        <h2 style={{ display:'flex', alignItems:'center', gap:8 }}><Video size={20} /> Live Cameras</h2>
        <button className="btn-secondary" style={{ fontSize: 13, display:'flex', alignItems:'center', gap:6 }} onClick={() => onSwitchTab('cameras')}>
          <Plus size={13} /> Add Camera
        </button>
      </div>

      {cameras.length === 0 ? (
        <div className="empty-state">
          <div className="empty-icon"><Video size={52} color="var(--primary)" /></div>
          <p>
            No cameras yet.{' '}
            <button className="btn-secondary" style={{ fontSize: 13 }} onClick={() => onSwitchTab('cameras')}>
              Go to Cameras tab
            </button>{' '}
            to add one, then run <code>python camera_manager.py</code>.
          </p>
        </div>
      ) : (
        <>
          {/* Own cameras */}
          {ownCameras.length > 0 && (
            <>
              {sharedCameras.length > 0 && (
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.7px', marginBottom: 10 }}>
                  Your Cameras
                </div>
              )}
              <div className="live-cameras-grid" style={{ marginBottom: sharedCameras.length > 0 ? 24 : 0 }}>
                {ownCameras.map((cam) => (
                  <div key={cam._id} className="live-camera-panel-wrapper">
                    <div className="live-camera-panel-topbar">
                      <span className="live-camera-zone-label" style={{ display:'flex', alignItems:'center', gap:5 }}>
                        <MapPin size={13} /> {cam.name}
                      </span>
                    </div>
                    <MjpegPanel camera={cam} />
                    <CatStatusBadges camera={cam} cats={cats} liveData={liveData} />
                  </div>
                ))}
              </div>
            </>
          )}

          {/* Shared cameras (family member view) */}
          {sharedCameras.length > 0 && (
            <>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.7px', marginBottom: 10, display:'flex', alignItems:'center', gap:6 }}>
                <User size={12} /> Shared With Me
              </div>
              <div className="live-cameras-grid">
                {sharedCameras.map((cam) => (
                  <div key={cam._id} className="live-camera-panel-wrapper">
                    <div className="live-camera-panel-topbar">
                      <span className="live-camera-zone-label" style={{ display:'flex', alignItems:'center', gap:5 }}>
                        <MapPin size={13} /> {cam.name}
                      </span>
                    </div>
                    <MjpegPanel camera={cam} />
                    <CatStatusBadges camera={cam} cats={cats} liveData={liveData} />
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

// ==================== MAIN APP ====================

export default function AppRoot() {
  const [user, setUser] = useState(getUser);

  if (!user || !getToken()) {
    return <LoginPage onLogin={(u) => setUser(u)} />;
  }
  return <App user={user} onLogout={async () => {
    try { await axios.post(`${API}/api/auth/logout`); } catch (_) {}
    clearToken(); setUser(null);
  }} />;
}

function App({ user: initialUser, onLogout }) {
  const [user, setUser] = useState(initialUser);
  const [cats, setCats] = useState([]);
  const [selectedCat, setSelectedCat] = useState(null);
  const [monitorView, setMonitorView] = useState('dashboard'); // 'dashboard' | 'detail'
  const [alerts, setAlerts] = useState([]);
  const [liveData, setLiveData] = useState({});
  const [showForm, setShowForm] = useState(false);
  const [editingCat, setEditingCat] = useState(null);
  const [tab, setTab] = useState('monitor');
  const [notification, setNotification] = useState(null);
  const [unmappedAlerts, setUnmappedAlerts] = useState([]);
  const [showOnboarding, setShowOnboarding] = useState(false); // { cameraId, cameraName, trackIds }
  function showNotif(msg, type = 'info') {
    setNotification({ msg, type });
    setTimeout(() => setNotification(null), 3500);
  }

  // WebSocket handler
  const handleWsMessage = useCallback((data) => {
    if (data.type === 'monitoring_update') {
      setLiveData((prev) => {
        const catId = data.catId;
        const prevEntry = prev[catId] || { history: [], latest: {} };
        const history = [...prevEntry.history, data.data].slice(-50);
        return { ...prev, [catId]: { latest: data.data, history } };
      });
    }

    if (data.type === 'alert') {
      setAlerts((prev) => [data.alert, ...prev].slice(0, 100));
      if (data.alert.severity === 'high') {
        showNotif(`🚨 ${data.alert.message}`, 'danger');
      }
    }

    if (data.type === 'alert_resolved') {
      setAlerts((prev) => prev.map((a) => a._id === data.alertId ? { ...a, resolved: true } : a));
    }

    if (data.type === 'cat_added') {
      setCats((prev) => [data.cat, ...prev]);
    }

    if (data.type === 'cat_updated') {
      setCats((prev) => prev.map((c) => c._id === data.cat._id ? data.cat : c));
    }

    if (data.type === 'cat_deleted') {
      setCats((prev) => prev.filter((c) => c._id !== data.catId));
      setSelectedCat((prev) => prev?._id === data.catId ? null : prev);
    }

    if (data.type === 'unmapped_cat') {
      setUnmappedAlerts((prev) => {
        // Update existing entry for this camera or add new one
        const exists = prev.find((a) => a.cameraId === data.cameraId);
        if (exists) {
          return prev.map((a) => a.cameraId === data.cameraId
            ? { ...a, trackIds: [...new Set([...a.trackIds, ...data.trackIds])] }
            : a);
        }
        return [...prev, { cameraId: data.cameraId, cameraName: data.cameraName, trackIds: data.trackIds }];
      });
    }
  }, []);

  const { connected } = useWebSocket(handleWsMessage);

  // Initial data load
  useEffect(() => {
    axios.get(`${API}/api/cats`).then((r) => {
      setCats(r.data);
      if (r.data.length > 0) setSelectedCat(r.data[0]);
      else setShowOnboarding(true); // first-time user — show onboarding
    }).catch(() => {});

    axios.get(`${API}/api/alerts`).then((r) => setAlerts(r.data)).catch(() => {});
  }, []);

  // Load history when selecting a cat
  const selectedCatId = selectedCat?._id;
  useEffect(() => {
    if (!selectedCatId) return;
    axios.get(`${API}/api/history/${selectedCatId}?hours=1`)
      .then((r) => {
        if (r.data.length > 0) {
          setLiveData((prev) => ({
            ...prev,
            [selectedCatId]: {
              latest: r.data[r.data.length - 1],
              history: r.data,
            },
          }));
        }
      }).catch(() => {});
  }, [selectedCatId]);

  async function addCat(data) {
    try {
      const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== '' && v != null));
      const r = await axios.post(`${API}/api/cats`, clean);
      // State update is handled by the WS cat_added broadcast — don't add manually to avoid duplicates
      setSelectedCat(r.data);
      setShowForm(false);
      showNotif(`${r.data.name} added successfully`, 'success');
    } catch (err) {
      const msg = err.response?.data?.error || err.message;
      showNotif(`Failed to add cat: ${msg}`, 'danger');
    }
  }

  async function updateCat(data) {
    try {
      const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== '' && v != null));
      const r = await axios.put(`${API}/api/cats/${editingCat._id}`, clean);
      setCats((prev) => prev.map((c) => c._id === r.data._id ? r.data : c));
      if (selectedCat?._id === r.data._id) setSelectedCat(r.data);
      setEditingCat(null);
      showNotif(`${r.data.name} updated`, 'success');
    } catch (err) {
      const msg = err.response?.data?.error || err.message;
      showNotif(`Failed to update: ${msg}`, 'danger');
    }
  }

  async function deleteCat(id) {
    if (!window.confirm('Delete this cat?')) return;
    try {
      await axios.delete(`${API}/api/cats/${id}`);
      setCats((prev) => prev.filter((c) => c._id !== id));
      if (selectedCat?._id === id) setSelectedCat(cats.find((c) => c._id !== id) || null);
      showNotif('Cat removed', 'info');
    } catch (err) {
      showNotif(`Failed to delete: ${err.response?.data?.error || err.message}`, 'danger');
    }
  }

  async function resolveAlert(alertId) {
    try {
      await axios.post(`${API}/api/alerts/${alertId}/resolve`);
      setAlerts((prev) => prev.map((a) => a._id === alertId ? { ...a, resolved: true } : a));
      showNotif('Alert resolved', 'success');
    } catch (err) {
      showNotif(`Failed to resolve: ${err.message}`, 'danger');
    }
  }

  async function clearHistory(catId) {
    if (!window.confirm('Clear all monitoring history for this cat?')) return;
    try {
      await axios.delete(`${API}/api/monitoring/${catId}`);
      setLiveData((prev) => ({ ...prev, [catId]: { history: [], latest: {} } }));
      showNotif('Monitoring history cleared', 'info');
    } catch (err) {
      showNotif(`Failed to clear history: ${err.response?.data?.error || err.message}`, 'danger');
    }
  }


  const unresolvedAlerts = alerts.filter((a) => !a.resolved);

  return (
    <div className="app">
      {/* Notification */}
      {notification && (
        <div className={`notification notification-${notification.type}`}>
          {notification.msg}
        </div>
      )}

      {/* Unmapped cat banners */}
      {unmappedAlerts.map((a) => (
        <div key={a.cameraId} className="unmapped-banner">
          <span className="unmapped-banner__icon"><Cat size={20} color="var(--cat)" /></span>
          <span className="unmapped-banner__text">
            Unknown cat detected in <strong>{a.cameraName}</strong> — Track ID: <strong>{a.trackIds.join(', ')}</strong>
          </span>
          <button
            className="unmapped-banner__btn"
            onClick={() => { setTab('cameras'); setUnmappedAlerts((p) => p.filter((x) => x.cameraId !== a.cameraId)); }}
          >
            Assign Cat →
          </button>
          <button
            className="unmapped-banner__dismiss"
            onClick={() => setUnmappedAlerts((p) => p.filter((x) => x.cameraId !== a.cameraId))}
          >
            ✕
          </button>
        </div>
      ))}

      {/* Sidebar */}
      <aside className="sidebar">
        <div className="sidebar-header">
          <div className="logo"><Cat size={18} strokeWidth={2} /> CatMon</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div className={`ws-status ${connected ? 'ws-connected' : 'ws-disconnected'}`}>
              {connected ? <><Wifi size={10} /> Live</> : <><WifiOff size={10} /> Offline</>}
            </div>
          </div>
        </div>
        <div className="sidebar-user" onClick={() => setTab('settings')} style={{ cursor: 'pointer' }} title="Edit profile">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1 }}>
            <div style={{
              width: 34, height: 34, borderRadius: '50%', background: 'var(--primary)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontWeight: 700, fontSize: 15, color: '#fff', flexShrink: 0,
            }}>
              {user.username[0].toUpperCase()}
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{user.username}</div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{user.email}</div>
            </div>
          </div>
          <button className="btn-logout" onClick={(e) => { e.stopPropagation(); onLogout(); }} title="Logout"><LogOut size={13} /></button>
        </div>

        <div className="sidebar-nav">
          {['monitor', 'live', 'cats', 'cameras', 'alerts', 'reports', 'settings'].map((t) => {
            const navIcon = {
              monitor: <LayoutDashboard size={16} />,
              live: <Video size={16} />,
              cats: <PawPrint size={16} />,
              cameras: <Camera size={16} />,
              alerts: <Bell size={16} />,
              reports: <ClipboardList size={16} />,
              settings: <Settings size={16} />,
            }[t];
            const navLabel = t === 'live' ? 'Live Camera' : t === 'settings' ? 'Settings' : t.charAt(0).toUpperCase() + t.slice(1);
            return (
              <button
                key={t}
                className={`nav-item ${tab === t ? 'active' : ''}`}
                onClick={() => setTab(t)}
              >
                <div className="nav-icon">{navIcon}</div>
                {navLabel}
                {t === 'alerts' && unresolvedAlerts.length > 0 && (
                  <span className="nav-badge">{unresolvedAlerts.length}</span>
                )}
              </button>
            );
          })}
        </div>

        {/* Cat List */}
        <div className="cat-list-header">
          <span>Cats ({cats.length})</span>
          <button className="btn-add" onClick={() => setShowForm(true)} style={{ display:'flex', alignItems:'center', gap:4 }}><Plus size={12} /> Add</button>
        </div>
        <div className="cat-list">
          {cats.map((cat) => {
            const isLive = !!liveData[cat._id]?.latest;
            return (
              <div
                key={cat._id}
                className={`cat-list-item ${selectedCat?._id === cat._id ? 'active' : ''}`}
                onClick={() => { setSelectedCat(cat); setTab('monitor'); setMonitorView('detail'); }}
              >
                <div className="cat-list-avatar-wrap">
                  <span className="cat-list-avatar">{cat.name[0]}</span>
                  {isLive && <span className="cat-live-dot" />}
                </div>
                <div className="cat-list-info">
                  <span>{cat.name}</span>
                  <div style={{ display:'flex', gap:4, alignItems:'center', flexWrap:'wrap' }}>
                    <StatusBadge level={(liveData[cat._id]?.latest?.alertLevel) || cat.status} />
                    {cat._role === 'viewer' && <span style={{ fontSize: 9, fontWeight: 700, padding: '2px 6px', borderRadius: 20, background: 'rgba(217,119,6,0.1)', color: 'var(--warning)', border: '1px solid rgba(217,119,6,0.2)' }}>SHARED</span>}
                  </div>
                </div>
              </div>
            );
          })}
          {cats.length === 0 && <div className="empty-list">No cats yet</div>}
        </div>

      </aside>

      {/* Main Content */}
      <main className="main">
        {/* Onboarding wizard — shown to first-time users with no cats */}
        {showOnboarding && (
          <OnboardingModal
            onClose={() => setShowOnboarding(false)}
            onAddCat={() => { setShowOnboarding(false); setShowForm(true); }}
            onGoToCameras={() => { setShowOnboarding(false); setTab('cameras'); }}
          />
        )}

        {/* Add/Edit Form Modal */}
        {(showForm || editingCat) && (
          <div className="modal-overlay" onClick={() => { setShowForm(false); setEditingCat(null); }}>
            <div className="modal" onClick={(e) => e.stopPropagation()}>
              <CatForm
                initial={editingCat}
                onSave={editingCat ? updateCat : addCat}
                onCancel={() => { setShowForm(false); setEditingCat(null); }}
              />
            </div>
          </div>
        )}

        {/* Monitor Tab */}
        {tab === 'monitor' && (
          monitorView === 'detail' && selectedCat
            ? <LiveMonitorPanel cat={selectedCat} liveData={liveData} cats={cats}
                onClearHistory={clearHistory}
                onBack={() => setMonitorView('dashboard')}
                onSwitchCat={(c) => setSelectedCat(c)} />
            : <AllCatsDashboard cats={cats} liveData={liveData}
                onViewDetail={(cat) => { setSelectedCat(cat); setMonitorView('detail'); }} />
        )}

        {/* Live Camera Tab */}
        {tab === 'live' && <LiveCameraTab onSwitchTab={setTab} cats={cats} liveData={liveData} />}

        {/* Cameras Tab */}
        {tab === 'cameras' && <CameraManagerTab cats={cats} />}

        {/* Cats Tab */}
        {tab === 'cats' && (
          <div className="cats-tab">
            <div className="tab-header">
              <h2>All Cats</h2>
              <button className="btn-primary" onClick={() => setShowForm(true)}>+ Add Cat</button>
            </div>
            <div className="cats-grid">
              {cats.map((cat) => (
                <CatCard
                  key={cat._id}
                  cat={cat}
                  selected={selectedCat?._id === cat._id}
                  onSelect={(c) => { setSelectedCat(c); setTab('monitor'); }}
                  onEdit={(c) => setEditingCat(c)}
                  onDelete={deleteCat}
                />
              ))}
            </div>
            {cats.length === 0 && (
              <div className="empty-state">
                <div className="empty-icon">🐾</div>
                <p>No cats registered yet.</p>
              </div>
            )}
          </div>
        )}

        {/* Reports Tab */}
        {tab === 'reports' && (
          <div className="cats-tab">
            <div className="tab-header">
              <h2>Activity Reports</h2>
              {selectedCat && <span style={{ color: '#8888aa', fontSize: 14 }}>Showing: {selectedCat.name}</span>}
            </div>
            {cats.length > 1 && (
              <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
                {cats.map((c) => (
                  <button key={c._id}
                    className={selectedCat?._id === c._id ? 'btn-primary' : 'btn-secondary'}
                    style={{ fontSize: 12, padding: '4px 12px' }}
                    onClick={() => setSelectedCat(c)}>
                    {c.name}
                  </button>
                ))}
              </div>
            )}
            <ReportsPanel cat={selectedCat} />
          </div>
        )}

        {/* Alerts Tab */}
        {tab === 'alerts' && (
          <div className="alerts-tab">
            <div className="tab-header">
              <h2>Alerts</h2>
              <span className="alerts-count-badge">
                {unresolvedAlerts.length} unresolved
              </span>
            </div>
            <AlertsPanel alerts={alerts} cats={cats} onResolve={resolveAlert} />
          </div>
        )}

        {/* Settings Tab */}
        {tab === 'settings' && (
          <ProfilePanel
            user={user}
            cats={cats}
            onProfileUpdate={(updatedUser) => setUser(updatedUser)}
            showNotif={showNotif}
          />
        )}
      </main>
    </div>
  );
}
