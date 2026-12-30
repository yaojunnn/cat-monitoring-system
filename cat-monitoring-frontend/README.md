# CatMon — React Web Dashboard

Real-time web dashboard for cat monitoring with AI-powered behavior analysis, live camera streams, alert management, activity reports, and vet report sharing.

## Quick Start

```bash
cp .env.example .env
npm install
npm start
```

Open [http://localhost:3000](http://localhost:3000)

## Build

```bash
npm run build
```

Serves the optimised production build from the `build/` folder. Configure a reverse proxy (nginx, etc.) to serve `build/` alongside the backend on port `5000`.

## Environment Variables

```
REACT_APP_API_URL=http://localhost:5000
REACT_APP_WS_URL=ws://localhost:5000
REACT_APP_STREAM_URL=http://localhost:5002
```

## Features

- User authentication — register, login, JWT with remember-me
- Live WebSocket updates with auto-reconnect indicator
- Activity line chart and pie chart (Recharts)
- AI behavior analysis panel with confidence score
- Alert management — severity levels (low / medium / high), resolve, view 15-second video clips
- Cat CRUD — add, edit, delete with reference photo upload; name and breed validate letters only
- Camera management — add/edit/delete IP/CCTV cameras by RTSP URL
- Track-to-cat mapping — map centroid tracker IDs to registered cats
- MJPEG live stream viewer per camera
- Activity reports — daily, weekly, monthly with PDF export and Send to Vet
- In-app toast notifications (no browser popups)
- Settings — edit username, email, password, SMTP email notifications
- Onboarding flow for first-time setup
- Dark mode support

## Navigation

| Tab | Description |
|---|---|
| Monitor | Live WebSocket feed, activity charts, behavior panel |
| Live Camera | MJPEG stream per camera |
| Cats | Cat CRUD with reference photos |
| Alerts | Active and resolved alerts with video clip links |
| Reports | Historical reports, PDF export, Send to Vet |
| Settings | User profile and email notification config |

## AI Behavior Classes

| Class | Display Name |
|---|---|
| `cat_drinking` | Drinking |
| `cat_eating` | Eating |
| `cat_fighting` | Fighting |
| `cat_laying` | Sleeping / Laying |
| `cat_playing` | Playing |
| `cat_sitting` | Sitting |
| `cat_stratching` | Scratching |

## Automatic Alerts

| Alert Type | Condition | Severity | Video Clip |
|---|---|---|---|
| `sleeping_too_long` | Sleeping > 2 hours continuously | Low | No |
| `no_eating` | No eating detected > 12 hours | High | Yes |
| `abnormal_behavior` | Scratching > 5 minutes continuously | Medium | Yes |
| `disappeared` | Cat not detected > 30 minutes | High | Yes |

## Send to Vet

- **Automatic** — backend emails the vet immediately on serious alerts, then re-sends with the 15-second video clip attached after 20 seconds
- **Manual** — from the Reports tab, generates a PDF activity report client-side (jsPDF) and posts it to the backend which emails it to the cat's vet email
- PDF generation failures and send failures show separate in-app error messages

## Key Dependencies

| Package | Purpose |
|---|---|
| `react` | UI framework |
| `axios` | HTTP API calls |
| `recharts` | Activity and distribution charts |
| `jspdf` | Client-side PDF generation |
| `lucide-react` | Icons |
