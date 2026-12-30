# CatMon — Backend

Node.js API server and Python AI detection pipeline for the CatMon cat monitoring system.

## Components

| File | Role |
|---|---|
| `server-with-behavior.js` | Main Node.js server — REST API, WebSocket, MongoDB, alerts |
| `camera_manager.py` | Connects to IP cameras, runs AI detection on each RTSP stream |
| `motion_detector.py` | CentroidTracker, YOLO+NMS detection, TFLite behaviour inference |
| `fcm.js` | Firebase Cloud Messaging push notification helper |
| `vision-analyzer.js` | Claude AI vision frame analysis (optional) |

## Quick Start

```bash
# 1. Install Node dependencies
npm install

# 2. Configure environment
cp .env.example .env
# Edit MONGODB_URI and JWT_SECRET at minimum

# 3. Start the Node server
npm run dev

# 4. (Optional) Load behaviour knowledge base from HuggingFace dataset
python dataset_processor.py

# 5. Start go2rtc RTSP proxy (for IP cameras)
./go2rtc.exe -config ../go2rtc.yaml

# 6. Start the Python camera manager
python -m venv venv
venv\Scripts\activate        # Windows
pip install -r requirements.txt
python camera_manager.py --username <your-username> --password <your-password>
```

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `5000` | HTTP + WebSocket port |
| `MONGODB_URI` | — | MongoDB Atlas connection string |
| `JWT_SECRET` | — (required) | Secret for JWT signing; the server will not start without it |
| `CORS_ORIGIN` | `http://localhost:3000,http://localhost:8081` | Allowed CORS origins |
| `SMTP_HOST/USER/PASS` | — | Gmail SMTP for email alerts |
| `ANTHROPIC_API_KEY` | — | Claude vision API (optional) |
| `FCM_ENABLED` | `false` | Enable Firebase push notifications |
| `DETECTOR_TOKEN` | — | Shared secret for Python detector |
| `BACKEND_URL` | `http://localhost:5000` | URL Python detector uses to reach the server |

## API Reference

All endpoints except `/api/auth/*` require `Authorization: Bearer <token>`.

### Auth
| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/auth/register` | Register a new user |
| POST | `/api/auth/login` | Login (returns JWT) |
| GET | `/api/auth/me` | Get current user profile |
| PUT | `/api/auth/profile` | Update username, email, or password |

### Cats
| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/cats` | List all cats for current user |
| POST | `/api/cats` | Add a cat |
| GET | `/api/cats/:id` | Get cat by ID |
| PUT | `/api/cats/:id` | Update cat |
| DELETE | `/api/cats/:id` | Delete cat |
| PUT | `/api/cats/:id/photo` | Upload reference photo (base64) |

### Cameras
| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/cameras` | List cameras for current user |
| POST | `/api/cameras` | Add a camera (RTSP URL) |
| PUT | `/api/cameras/:id` | Update camera name or RTSP source |
| DELETE | `/api/cameras/:id` | Delete a camera |
| GET | `/api/cameras/:id/mappings` | Get trackId→catId mappings |
| POST | `/api/cameras/:id/mappings` | Save a trackId→catId mapping |

### Monitoring
| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/monitoring/:catId` | Latest monitoring data (100 records) |
| POST | `/api/monitoring/batch` | Submit batch detections from Python detector |
| GET | `/api/history/:catId?hours=24` | Historical data by time window |
| DELETE | `/api/monitoring/:catId` | Clear all monitoring data for a cat |

### Alerts
| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/alerts` | All alerts (`?resolved=false` to filter) |
| GET | `/api/alerts/:catId` | Alerts for a specific cat |
| POST | `/api/alerts` | Create alert (used by Python AlertManager) |
| POST | `/api/alerts/:alertId/resolve` | Resolve an alert |

### AI Frame Analysis (Claude vision)
| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/analyze-frame` | Single-cat mode |
| POST | `/api/analyze-frame-multi` | Multi-cat / auto-identify mode |

## WebSocket Events

Connect to `ws://localhost:5000?token=<JWT>`

### Server → Client
| Event type | Payload |
|---|---|
| `monitoring_update` | Latest monitoring record for a cat |
| `alert` | New alert fired |
| `alert_resolved` | Alert resolved |
| `cat_added/updated/deleted` | Cat CRUD |
| `camera_updated` | Camera mapping changed |
| `unmapped_track` | New track ID without an assigned cat |

## Python Camera Manager (`camera_manager.py`)

Connects to all cameras registered for the logged-in user, runs AI detection on each RTSP stream, and serves MJPEG output at `http://localhost:5002/stream/<cameraId>`.

```bash
python camera_manager.py \
  --username <your-username> \
  --password <your-password> \
  --backend http://localhost:5000 \
  --stream-port 5002
```

**Identity assignment** — on each new track ID the detector calls `try_auto_assign`: if exactly one registered cat is not yet visible, it assigns automatically. Otherwise the Flutter app shows a prompt for manual assignment. Mappings are refreshed from the server every 10 seconds.

## Python Motion Detector (`motion_detector.py`)

Core detection module used by `camera_manager.py`. Key subsystems:

- **YOLOv8n** (`conf=0.20`, class = cat only) for bounding box detection
- **Custom NMS** (IOU threshold 0.4) to remove duplicate boxes caused by glass reflections
- **CentroidTracker** — greedy nearest-centroid matching across frames; `MAX_DISAPPEARED=200` frames (~10 s) before a track is dropped
- **TFLite CNN** (MobileNetV2) for per-crop behaviour classification
- **AlertManager** — posts alerts to the server when thresholds are exceeded

Activity classification thresholds:
| Activity | Condition |
|---|---|
| `sleeping/sitting` | velocity < 8 px/s and motion_score < 0.10 |
| `eating/drinking` | velocity < 18 px/s and rhythmic concentrated motion |
| `grooming/scratching` | velocity < 18 px/s |
| `walking` | velocity < 35 px/s |
| `playing/fighting` | velocity ≥ 35 px/s |

## Training the AI Model

```bash
# Download datasets (Roboflow Cat Behaviour dataset)
python download_datasets.py

# Prepare training data
python prepare_dataset.py

# Train (MobileNetV2 / EfficientNetB0)
python train_model.py --data_dir ./training_data --epochs 30 --backbone efficientnet

# Evaluate per-class accuracy
python evaluate.py
```

The best checkpoint is saved as `cat_activity_model_best.tflite`.

## Docker

```bash
# From repo root
docker-compose up --build
```

Starts the Node.js server and Python detector in separate containers. See `docker-compose.yml` and `Dockerfile` / `Dockerfile.detector` for details.
