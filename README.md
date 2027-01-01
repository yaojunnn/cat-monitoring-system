# CatMon — Cat Monitoring System

An AI-powered cat monitoring system built as a Final Year Project. It uses a CCTV/IP camera to detect, track, and classify cat behaviour in real time, and delivers live updates to a mobile app.

## System Architecture

```
IP Camera (RTSP)
      │
      ▼
go2rtc (RTSP proxy)
      │
      ▼
Python Camera Manager  ──────────────────────────────────┐
  • YOLOv8n cat detection (conf=0.20)                     │  MJPEG stream
  • Custom NMS (removes glass-reflection duplicates)      │  http://localhost:5002/stream/<cameraId>
  • CentroidTracker (consistent track IDs across frames)  │
  • TFLite CNN behaviour classification                   │
  • Auto cat-identity assignment                          │
      │  REST + WebSocket                                 │
      ▼                                                   ▼
Node.js Backend Server                           Flutter Mobile App (Android/iOS)
  • MongoDB (user/cat/camera/monitoring data)      • Real-time WebSocket feed
  • JWT authentication                             • Live MJPEG camera viewer
  • WebSocket broadcast                            • Activity charts (fl_chart)
  • Alert management                               • Alert management + video clips
  • Push notifications (FCM)                       • Cat & camera CRUD
  • Email-to-vet (SMTP)                            • PDF activity reports
  • REST API                                       • Track-to-cat mapping UI
```

## Repository Structure

```
cat-monitoring-system/
├── cat-monitoring-backend/      # Node.js server + Python AI detector
│   ├── server-with-behavior.js  # Main Node.js API + WebSocket server
│   ├── camera_manager.py        # Python RTSP → YOLO → behaviour pipeline
│   ├── motion_detector.py       # CentroidTracker, NMS, TFLite inference
│   ├── fcm.js                   # Firebase Cloud Messaging push helper
│   ├── vision-analyzer.js       # Claude AI vision frame analysis
│   ├── train_model.py           # CNN model training script
│   ├── prepare_dataset.py       # Training data preparation
│   ├── evaluate.py              # Per-class accuracy evaluation
│   ├── dataset_processor.py     # Behaviour knowledge base generator
│   ├── cat_activity_model_best.tflite  # Trained TFLite model
│   ├── yolov8n.pt               # YOLOv8 nano weights
│   ├── requirements.txt         # Python dependencies
│   ├── package.json             # Node.js dependencies
│   └── .env.example             # Environment variable template
│
├── cat-monitoring-flutter/      # Flutter mobile app (Android/iOS/Windows)
│   ├── lib/main.dart            # Entire Flutter application (single-file)
│   ├── pubspec.yaml             # Flutter dependencies
│   └── assets/                  # App icon and assets
│
├── cat-monitoring-frontend/     # React web dashboard (optional)
│   ├── src/                     # React source files
│   └── package.json
│
├── go2rtc.exe                   # RTSP proxy binary (Windows)
├── go2rtc.yaml                  # go2rtc stream configuration
├── docker-compose.yml           # Docker deployment configuration
├── CatMon.apk                   # Pre-built Android APK
└── README.md                    # This file
```

## Run with Docker

Starts the database, backend, AI cat detection, go2rtc and website together. Needs only Docker Desktop.

```bash
cp cat-monitoring-backend/.env.example cat-monitoring-backend/.env   # first time only: fill in JWT_SECRET
docker compose up -d --build
```

1. Open http://localhost:3000, register, and add your cat and camera (`rtsp://...`).
2. Detection starts within about 10 seconds. It watches every user's cameras at the same time and keeps running after logout or a restart.

Useful commands: `docker compose logs -f backend` shows the detection messages, `docker compose down` stops everything and keeps the data.

Docker uses its own database, not Atlas. USB webcams do not work in Docker on Windows or Mac; use an RTSP camera, or run without Docker as below.

## Run without Docker

### Prerequisites

- Node.js 18+
- Python 3.10+
- Flutter 3.x (for mobile app)
- MongoDB Atlas account (free tier works)
- An IP camera with RTSP stream

### 1 — Backend (Node.js)

```bash
cd cat-monitoring-backend
cp .env.example .env        # fill in MONGODB_URI and JWT_SECRET at minimum
npm install
npm run dev                 # starts on port 5000
```

### 2 — Python Camera Manager

Install it once. The backend starts it by itself for every user's cameras, so there is no command to run.

```bash
cd cat-monitoring-backend
python -m venv venv
venv\Scripts\activate       # Windows
pip install -r requirements.txt
```

### 3 — go2rtc RTSP Proxy (optional, for IP cameras)

Download `go2rtc.exe` from https://github.com/AlexxIT/go2rtc/releases into this folder, and copy `go2rtc.example.yaml` to `go2rtc.yaml`. The backend starts it by itself.

### 4 — Flutter Mobile App

```bash
cd cat-monitoring-flutter
flutter pub get
# Update kApiBase in lib/main.dart to your machine's IP address
flutter run                 # or install CatMon.apk directly on Android
```

## Testing

Needs Docker Desktop running, Google Chrome, Flutter, and `npm install` done in the backend and frontend folders.

```bash
run-tests.bat               # everything (Windows)
```

Or one part at a time, from the project root:

```bash
docker compose -f docker-compose.test.yml up -d --wait    # throwaway test database

cd cat-monitoring-backend && npm test                     # API tests
cd e2e && npm install && npm test                         # browser tests (Playwright)
cd e2e && npm run test:ui                                 # watch the browser tests run
cd cat-monitoring-flutter && flutter test                 # phone app tests, no phone needed

docker compose -f docker-compose.test.yml down            # stop the test database
```

Tests run a temporary copy of the server against a local database. They never read `.env` or connect to Atlas.

## AI Model

The behaviour classifier is a MobileNetV2-based CNN trained on the Roboflow *Cat Behaviour* dataset with 7 classes:

| Class | Description |
|---|---|
| `cat_drinking` | Drinking from a bowl |
| `cat_eating` | Eating |
| `cat_fighting` | Fighting or rough play |
| `cat_laying` | Sleeping / resting |
| `cat_playing` | Playing |
| `cat_sitting` | Sitting still |
| `cat_stratching` | Scratching surfaces |

To retrain the model from scratch:

```bash
cd cat-monitoring-backend
python download_datasets.py
python prepare_dataset.py
python train_model.py --data_dir ./training_data --epochs 30 --backbone efficientnet
python evaluate.py
```

## Cat Identity Tracking

The system uses a `CentroidTracker` (in `motion_detector.py`) to assign stable integer track IDs across frames using Euclidean centroid distance matching. Identity assignment works as follows:

1. On startup the server clears all camera mappings.
2. When a new track ID appears, `try_auto_assign` checks if exactly one registered cat is unaccounted for — if so, it assigns automatically.
3. If multiple cats are unaccounted for, the app shows a banner to prompt manual assignment.
4. Every 10 seconds the detector re-fetches mappings from the server to pick up app-side changes.

## Alerts

| Alert Type | Condition | Severity |
|---|---|---|
| `sleeping_too_long` | Sleeping > 2 hours continuously | Low |
| `no_eating` | No eating detected > 12 hours | High |
| `abnormal_behavior` | Scratching > 5 minutes continuously | Medium |
| `disappeared` | Cat not seen > 30 minutes | High |

## Environment Variables

Copy `cat-monitoring-backend/.env.example` to `.env` and fill in:

| Variable | Required | Description |
|---|---|---|
| `MONGODB_URI` | Yes | MongoDB Atlas connection string |
| `JWT_SECRET` | Yes | Secret for signing JWT tokens |
| `SMTP_USER` / `SMTP_PASS` | Optional | Gmail address + App Password for email alerts |
| `ANTHROPIC_API_KEY` | Optional | Enables Claude AI frame analysis |
| `FCM_ENABLED` | Optional | Set `true` + add Firebase service account for push notifications |
