import { useRef, useState } from 'react';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';

// ── Colours matching the app ──────────────────────────────────────────────────
const COLORS = {
  // grouped keys
  'sleeping/sitting':    '#6366f1',
  'eating/drinking':     '#10b981',
  'grooming/scratching': '#f59e0b',
  'playing/fighting':    '#ef4444',
  'walking':             '#3b82f6',
  'idle':                '#6b7280',
  // individual keys — distinct colour per activity
  sleeping:   '#6366f1',
  playing:    '#ef4444',
  grooming:   '#f59e0b',
  eating:     '#10b981',
  fighting:   '#f97316',
  scratching: '#8b5cf6',
  drinking:   '#06b6d4',
  distressed: '#dc2626',
};
const LABELS = {
  'sleeping/sitting':    'Sleeping / Sitting',
  'eating/drinking':     'Eating / Drinking',
  'grooming/scratching': 'Grooming / Scratching',
  'playing/fighting':    'Playing / Fighting',
  'walking':             'Walking',
  'idle':                'Idle',
};
const ICONS = {
  'sleeping/sitting':    '😴',
  'eating/drinking':     '🍽️',
  'grooming/scratching': '✨',
  'playing/fighting':    '⚡',
  'walking':             '🚶',
  'idle':                '💤',
};
const ALERT_ICONS = {
  sleeping_too_long: '😴',
  no_eating:         '🍽️',
  disappeared:       '👻',
  abnormal_behavior: '⚠️',
  health_emergency:  '🚑',
};
const ALERT_LABELS = {
  sleeping_too_long: 'Sleeping Too Long',
  no_eating:         'Not Eating',
  disappeared:       'Disappeared',
  abnormal_behavior: 'Abnormal Behavior',
  health_emergency:  'Health Emergency',
};

function fmt(key) {
  if (!key) return '—';
  const label = LABELS[key] || key;
  return label.replace(/\b\w/g, (c) => c.toUpperCase());
}
function color(key) { return COLORS[key] || '#9ca3af'; }

// ── Mini donut chart (pure SVG, renders well in html2canvas) ─────────────────
function DonutChart({ data, size = 160 }) {
  const total = data.reduce((s, d) => s + d.value, 0);
  if (total === 0) return null;
  const cx = size / 2, cy = size / 2, r = size * 0.36, stroke = size * 0.16;
  let cumulative = 0;
  const slices = data.map((d) => {
    const pct   = d.value / total;
    const start = cumulative;
    cumulative += pct;
    return { ...d, pct, start };
  });

  function describeArc(startPct, endPct) {
    const startAngle = startPct * 2 * Math.PI - Math.PI / 2;
    const endAngle   = endPct   * 2 * Math.PI - Math.PI / 2;
    const x1 = cx + r * Math.cos(startAngle);
    const y1 = cy + r * Math.sin(startAngle);
    const x2 = cx + r * Math.cos(endAngle);
    const y2 = cy + r * Math.sin(endAngle);
    const large = endPct - startPct > 0.5 ? 1 : 0;
    return `M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2}`;
  }

  return (
    <svg width={size} height={size}>
      {slices.map((s, i) => (
        <path
          key={i}
          d={describeArc(s.start, s.start + s.pct)}
          fill="none"
          stroke={color(s.name)}
          strokeWidth={stroke}
          strokeLinecap="butt"
        />
      ))}
      {/* Center label */}
      <text x={cx} y={cy - 6} textAnchor="middle" fontSize={20} fontWeight="800" fill="#1a2035">{total}</text>
      <text x={cx} y={cy + 12} textAnchor="middle" fontSize={9} fill="#6b7fa0" fontWeight="600">READINGS</text>
    </svg>
  );
}

// ── Activity horizontal bar ───────────────────────────────────────────────────
function ActivityBar({ label, value, total, col, icon }) {
  const pct = total > 0 ? Math.round((value / total) * 100) : 0;
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, alignItems: 'center' }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: '#1a2035', display: 'flex', alignItems: 'center', gap: 6 }}>
          <span>{icon}</span>{label}
        </span>
        <span style={{ fontSize: 12, fontWeight: 800, color: col }}>{value} <span style={{ fontWeight: 400, color: '#6b7fa0' }}>({pct}%)</span></span>
      </div>
      <div style={{ height: 10, background: '#e4eaf8', borderRadius: 6, overflow: 'hidden' }}>
        <div style={{ width: `${pct}%`, height: '100%', background: col, borderRadius: 6, transition: 'width 0s' }} />
      </div>
    </div>
  );
}

// ── Daily heatmap row ─────────────────────────────────────────────────────────
const ACTIVITIES = ['sleeping/sitting', 'eating/drinking', 'grooming/scratching', 'playing/fighting', 'walking'];

function DailyHeatRow({ day }) {
  const max = Math.max(...ACTIVITIES.map((a) => day.activities[a] || 0), 1);
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 0, marginBottom: 3 }}>
      <div style={{ width: 76, fontSize: 10, color: '#6b7fa0', fontWeight: 600, flexShrink: 0 }}>{day.date}</div>
      {ACTIVITIES.map((a) => {
        const v   = day.activities[a] || 0;
        const pct = v / max;
        const bg  = v === 0 ? '#f0f5ff' : color(a);
        const opacity = v === 0 ? 1 : 0.25 + 0.75 * pct;
        return (
          <div key={a} style={{ flex: 1, height: 22, margin: '0 2px', borderRadius: 4, background: bg, opacity, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {v > 0 && <span style={{ fontSize: 9, fontWeight: 700, color: '#fff', opacity: opacity > 0.5 ? 1 : 0.9 }}>{v}</span>}
          </div>
        );
      })}
    </div>
  );
}

// ── The printable report component ────────────────────────────────────────────
function ReportDocument({ cat, report, period, generatedAt }) {
  const activityEntries = Object.entries(report.activityFrequency)
    .filter(([, v]) => v > 0)
    .sort(([, a], [, b]) => b - a);
  const totalReadings  = report.totalReadings;
  const donutData      = activityEntries.map(([k, v]) => ({ name: k, value: v }));
  const knownAlerts    = report.recentAlerts.filter((a) => ALERT_LABELS[a.type]);

  const periodLabel = { daily: 'Today', weekly: 'Last 7 Days', monthly: 'Last 30 Days' }[period] || period;

  return (
    <div style={{ width: 794, fontFamily: "'Helvetica Neue', Arial, sans-serif", background: '#ffffff', color: '#1a2035' }}>

      {/* ── HEADER ── */}
      <div style={{ background: 'linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)', padding: '32px 40px 28px', color: '#fff' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 2, opacity: 0.75, marginBottom: 6 }}>CAT MONITOR · ACTIVITY REPORT</div>
            <div style={{ fontSize: 30, fontWeight: 800, letterSpacing: -0.5, marginBottom: 4 }}>{cat.name}</div>
            <div style={{ fontSize: 13, fontWeight: 500, color: 'rgba(255,255,255,0.80)', marginTop: 2, letterSpacing: 0.2, textTransform: 'capitalize' }}>
              {cat.breed || 'Unknown Breed'}{cat.age ? ` · ${cat.age} Year${cat.age !== 1 ? 's' : ''}` : ''}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: 13, fontWeight: 700, opacity: 0.9 }}>{periodLabel}</div>
            <div style={{ fontSize: 11, opacity: 0.7, marginTop: 4 }}>Generated {generatedAt}</div>
          </div>
        </div>

        {/* Status row */}
        <div style={{ display: 'flex', gap: 10, marginTop: 20 }}>
          {[
            { label: 'Total Readings', value: totalReadings },
            { label: 'Total Alerts',   value: report.alertSummary.total },
            { label: 'Unresolved',     value: report.alertSummary.unresolved },
            { label: 'Most Common',    value: fmt(report.mostCommonActivity) || '—' },
          ].map(({ label, value }) => (
            <div key={label} style={{ flex: 1, background: 'rgba(255,255,255,0.15)', borderRadius: 10, padding: '10px 14px' }}>
              <div style={{ fontSize: 9, fontWeight: 700, opacity: 0.75, letterSpacing: 1, marginBottom: 4 }}>{label.toUpperCase()}</div>
              <div style={{ fontSize: 16, fontWeight: 800, lineHeight: 1 }}>{value}</div>
            </div>
          ))}
        </div>
      </div>

      <div style={{ padding: '28px 40px' }}>

        {/* ── ACTIVITY OVERVIEW ── */}
        <div style={{ display: 'flex', gap: 28, marginBottom: 28 }}>
          {/* Donut */}
          <div style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: '#f0f5ff', borderRadius: 14, padding: '20px 24px' }}>
            <DonutChart data={donutData} size={160} />
            <div style={{ fontSize: 10, fontWeight: 700, color: '#6b7fa0', letterSpacing: 1, marginTop: 8 }}>DISTRIBUTION</div>
          </div>

          {/* Activity bars */}
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7fa0', letterSpacing: 1, marginBottom: 14 }}>ACTIVITY FREQUENCY</div>
            {activityEntries.map(([k, v]) => (
              <ActivityBar key={k} label={fmt(k)} value={v} total={totalReadings} col={color(k)} icon={ICONS[k] || '🐾'} />
            ))}
            {activityEntries.length === 0 && (
              <div style={{ color: '#6b7fa0', fontSize: 13 }}>No activity data for this period.</div>
            )}
          </div>
        </div>

        {/* ── DAILY HEATMAP ── */}
        {report.dailyBreakdown.length > 0 && (
          <div style={{ marginBottom: 28 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7fa0', letterSpacing: 1, marginBottom: 12 }}>DAILY ACTIVITY HEATMAP</div>

            {/* Legend */}
            <div style={{ display: 'flex', gap: 0, marginBottom: 6 }}>
              <div style={{ width: 76 }} />
              {ACTIVITIES.map((a) => (
                <div key={a} style={{ flex: 1, margin: '0 2px', fontSize: 8, fontWeight: 700, color: color(a), textAlign: 'center' }}>
                  {ICONS[a]}
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 0, marginBottom: 8 }}>
              <div style={{ width: 76 }} />
              {ACTIVITIES.map((a) => (
                <div key={a} style={{ flex: 1, margin: '0 2px', fontSize: 7.5, color: '#6b7fa0', textAlign: 'center', lineHeight: 1.2 }}>
                  {fmt(a).split(' / ')[0]}
                </div>
              ))}
            </div>

            {report.dailyBreakdown.map((d) => <DailyHeatRow key={d.date} day={d} />)}

            {/* Scale hint */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
              <span style={{ fontSize: 9, color: '#6b7fa0' }}>Intensity:</span>
              {[0.2, 0.5, 0.8, 1].map((o, i) => (
                <div key={i} style={{ width: 16, height: 8, borderRadius: 2, background: '#2563eb', opacity: o }} />
              ))}
              <span style={{ fontSize: 9, color: '#6b7fa0' }}>Low → High</span>
            </div>
          </div>
        )}

        {/* ── ALERT SUMMARY ── */}
        {Object.keys(report.alertSummary.byType).some((t) => ALERT_LABELS[t]) && (
          <div style={{ marginBottom: 28 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7fa0', letterSpacing: 1, marginBottom: 12 }}>ALERT SUMMARY</div>

            {/* By type count */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
              {Object.entries(report.alertSummary.byType)
                .filter(([t]) => ALERT_LABELS[t])
                .map(([type, count]) => {
                  const isHigh = type === 'health_emergency' || type === 'disappeared';
                  const bg  = isHigh ? 'rgba(220,38,38,0.07)' : 'rgba(217,119,6,0.07)';
                  const col = isHigh ? '#dc2626' : '#d97706';
                  return (
                    <div key={type} style={{ padding: '8px 14px', borderRadius: 8, background: bg, border: `1px solid ${col}30`, display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 14 }}>{ALERT_ICONS[type]}</span>
                      <div>
                        <div style={{ fontSize: 10, color: '#6b7fa0' }}>{ALERT_LABELS[type]}</div>
                        <div style={{ fontSize: 18, fontWeight: 800, color: col, lineHeight: 1 }}>{count}×</div>
                      </div>
                    </div>
                  );
                })}
            </div>

            {/* Recent alerts list */}
            {knownAlerts.length > 0 && (
              <div>
                <div style={{ fontSize: 10, fontWeight: 700, color: '#6b7fa0', marginBottom: 6 }}>RECENT ALERTS</div>
                {knownAlerts.slice(0, 8).map((a, i) => {
                  const isHigh = a.type === 'health_emergency' || a.type === 'disappeared';
                  const col    = isHigh ? '#dc2626' : a.type === 'no_eating' ? '#d97706' : '#2563eb';
                  return (
                    <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 12px', borderRadius: 7, marginBottom: 4, background: '#f0f5ff', borderLeft: `3px solid ${col}` }}>
                      <span style={{ fontSize: 13 }}>{ALERT_ICONS[a.type]}</span>
                      <span style={{ flex: 1, fontSize: 11, fontWeight: 600 }}>{ALERT_LABELS[a.type]}</span>
                      <span style={{ fontSize: 10, color: '#6b7fa0' }}>{new Date(a.createdAt).toLocaleDateString()}</span>
                      {a.resolved && (
                        <span style={{ fontSize: 9, fontWeight: 700, color: '#059669', background: 'rgba(5,150,105,0.1)', padding: '2px 7px', borderRadius: 20 }}>✓ Resolved</span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ── FOOTER ── */}
        <div style={{ borderTop: '1px solid #dde5f5', paddingTop: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ fontSize: 10, color: '#6b7fa0' }}>
            🐱 CatMon · Automated Activity Report
          </div>
          <div style={{ fontSize: 10, color: '#6b7fa0' }}>
            Generated {generatedAt} · {periodLabel}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Export button component ───────────────────────────────────────────────────
export function ExportPdfButton({ cat, report, period }) {
  const ref        = useRef(null);
  const [busy, setBusy] = useState(false);

  async function exportPdf() {
    if (!ref.current) return;
    setBusy(true);
    try {
      const canvas = await html2canvas(ref.current, {
        scale: 2,
        useCORS: true,
        backgroundColor: '#ffffff',
        logging: false,
      });

      const imgData = canvas.toDataURL('image/png');
      const pdf     = new jsPDF({ orientation: 'portrait', unit: 'px', format: 'a4' });

      const pageW   = pdf.internal.pageSize.getWidth();
      const pageH   = pdf.internal.pageSize.getHeight();
      const imgW    = canvas.width;
      const imgH    = canvas.height;

      const ratio   = pageW / imgW;
      const scaledH = imgH * ratio;

      // Split into pages if content is taller than one A4 page
      let yOffset = 0;
      while (yOffset < scaledH) {
        if (yOffset > 0) pdf.addPage();
        pdf.addImage(imgData, 'PNG', 0, -yOffset, pageW, scaledH);
        yOffset += pageH;
      }

      const filename = `${cat.name.toLowerCase().replace(/\s+/g, '-')}-report-${period}.pdf`;
      pdf.save(filename);
    } catch (e) {
      console.error('PDF export error', e);
    } finally {
      setBusy(false);
    }
  }

  const generatedAt = new Date().toLocaleDateString('en-GB', {
    day: 'numeric', month: 'long', year: 'numeric',
  });

  return (
    <>
      {/* Trigger button */}
      <button
        onClick={exportPdf}
        disabled={busy || !report}
        title={!report ? 'Report is still loading…' : 'Export as PDF'}
        style={{
          display: 'flex', alignItems: 'center', gap: 7,
          padding: '8px 16px', borderRadius: 8, border: 'none', cursor: busy ? 'wait' : 'pointer',
          background: busy ? '#c8d5ee' : 'linear-gradient(135deg, #2563eb, #1d4ed8)',
          color: '#fff', fontSize: 13, fontWeight: 700, transition: 'all 0.15s',
          boxShadow: busy ? 'none' : '0 2px 10px rgba(37,99,235,0.3)',
        }}
      >
        {busy ? (
          <>
            <span style={{ width: 14, height: 14, borderRadius: '50%', border: '2px solid rgba(255,255,255,0.3)', borderTopColor: '#fff', display: 'inline-block', animation: 'spin 0.7s linear infinite' }} />
            Generating…
          </>
        ) : (
          <>
            📄 Export PDF
          </>
        )}
      </button>

      {/* Hidden render target — only mount when report data is ready */}
      {report && (
        <div style={{ position: 'fixed', left: -9999, top: 0, zIndex: -1 }}>
          <div ref={ref}>
            <ReportDocument cat={cat} report={report} period={period} generatedAt={generatedAt} />
          </div>
        </div>
      )}
    </>
  );
}
