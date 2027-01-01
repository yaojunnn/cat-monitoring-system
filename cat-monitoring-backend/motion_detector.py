"""
Cat Motion Detector & Multi-Cat Activity Classifier
- YOLOv8 (pre-trained on COCO) detects cat bounding boxes — ignores people, dogs, hands etc.
- Each cat box is classified individually by TFLite EfficientNetB0 CNN
- CentroidTracker assigns consistent track IDs across frames
- Track IDs are resolved to registered cat IDs via the camera's catMappings
- All detections are posted to the Node.js backend as a batch per frame

Falls back to OpenCV MOG2 background subtraction if ultralytics is not installed.

Usage:
  python motion_detector.py --camera_id <mongoId> [--source 0] [--backend http://localhost:5000]

Arguments:
  --camera_id   MongoDB _id of the Camera document (created in the app)
  --source      Camera index (0) or RTSP URL
  --backend     Base URL of the Node.js backend
  --model       Path to cat_activity_model.tflite
  --headless    Run without GUI window
"""

import argparse
import os
import time
import datetime
import threading
import logging
from collections import OrderedDict

import numpy as np
import pandas as pd
import cv2
import requests
from dotenv import load_dotenv

load_dotenv()

# ── MJPEG Stream Server ───────────────────────────────────────────────────────

_latest_frame: bytes = None
_frame_lock = threading.Lock()

try:
    from flask import Flask as _Flask, Response as _Response
    _stream_app = _Flask(__name__)
    logging.getLogger('werkzeug').setLevel(logging.ERROR)

    @_stream_app.route('/stream')
    def _stream():
        def _generate():
            while True:
                with _frame_lock:
                    jpg = _latest_frame
                if jpg is not None:
                    yield b'--frame\r\nContent-Type: image/jpeg\r\n\r\n' + jpg + b'\r\n'
                time.sleep(0.033)
        return _Response(_generate(), mimetype='multipart/x-mixed-replace; boundary=frame')

    def start_stream_server(port: int):
        _stream_app.run(host='0.0.0.0', port=port, threaded=True, use_reloader=False)

    _FLASK_AVAILABLE = True
except ImportError:
    _FLASK_AVAILABLE = False
    def start_stream_server(port: int):
        print('[WARN] Flask not installed — MJPEG stream disabled. Run: pip install flask')


def _push_frame(frame_bgr: np.ndarray):
    """Encode a BGR frame as JPEG and store it for the MJPEG stream."""
    global _latest_frame
    _, buf = cv2.imencode('.jpg', frame_bgr, [cv2.IMWRITE_JPEG_QUALITY, 70])
    with _frame_lock:
        _latest_frame = buf.tobytes()


# ── Config ───────────────────────────────────────────────────────────────────

# Map Roboflow dataset class names → backend activity enum values
ACTIVITY_MAP = {
    "cat_eating":    "eating",
    "cat_drinking":  "drinking",
    "cat_fighting":  "fighting",
    "cat_laying":    "sleeping",
    "cat_playing":   "playing",
    "cat_sitting":   "idle",
    "cat_stratching":"scratching",
}

# ── Alert thresholds (overrideable via env vars) ──────────────────────────────
ALERT_LAYING_MINUTES     = int(os.getenv("ALERT_LAYING_MINUTES",     "120"))  # sleeping alert
ALERT_NO_EAT_HOURS       = int(os.getenv("ALERT_NO_EAT_HOURS",       "12"))   # no eating alert
ALERT_SCRATCHING_MINUTES = int(os.getenv("ALERT_SCRATCHING_MINUTES", "5"))    # scratching alert
ALERT_DISAPPEARED_MINUTES= int(os.getenv("ALERT_DISAPPEARED_MINUTES","30"))   # disappeared alert
ALERT_COOLDOWN_MINUTES   = int(os.getenv("ALERT_COOLDOWN_MINUTES",   "60"))   # min gap between same alert
CLASSES = list(ACTIVITY_MAP.keys())  # must match training order

IMG_SIZE = (224, 224)
MODEL_PATH   = os.path.join(os.path.dirname(__file__), "cat_activity_model_best.tflite")
LOG_CSV      = os.path.join(os.path.dirname(__file__), "detection_log.csv")

# Motion / tracking thresholds
MOTION_THRESHOLD        = 500    # min contour area (px²) to count as a region
MAX_MOTION_AREA         = 60000  # max contour area (px²) — filters out humans/large objects
MIN_FRAMES_BETWEEN_INFER = 10   # run CNN at most every N frames per track
MAX_DISAPPEARED          = 200  # frames before a lost track is removed — ~10s at 20fps, reduces ID resets
MAX_DISTANCE             = 220  # max centroid distance (px) — larger = survives bigger jumps between frames
MIN_CONFIDENCE           = 0.15  # minimum CNN confidence to report a detection


# ── Centroid Tracker ─────────────────────────────────────────────────────────

class CentroidTracker:
    """
    Assigns a consistent integer track ID to each detected bounding box
    across frames using Euclidean centroid distance matching.
    Tracks that are missing for MAX_DISAPPEARED frames are deregistered.
    """

    def __init__(self, max_disappeared: int = MAX_DISAPPEARED,
                 max_distance: int = MAX_DISTANCE):
        self.next_id      = 1
        self.objects      = OrderedDict()   # trackId → centroid (cx, cy)
        self.disappeared  = OrderedDict()   # trackId → frames unseen
        self.max_disappeared = max_disappeared
        self.max_distance    = max_distance

    def _register(self, centroid):
        tid = self.next_id
        self.objects[tid] = centroid
        self.disappeared[tid] = 0
        self.next_id += 1
        return tid

    def _deregister(self, tid):
        del self.objects[tid]
        del self.disappeared[tid]

    def update(self, boxes: list) -> dict:
        """
        boxes: list of (x, y, w, h) from OpenCV
        Returns: dict { trackId: (cx, cy, x, y, w, h) }
        """
        if not boxes:
            for tid in list(self.disappeared):
                self.disappeared[tid] += 1
                if self.disappeared[tid] > self.max_disappeared:
                    self._deregister(tid)
            return {}

        # Compute new centroids from boxes
        input_centroids = np.array(
            [(x + w // 2, y + h // 2) for (x, y, w, h) in boxes], dtype="float"
        )

        if not self.objects:
            for i, (x, y, w, h) in enumerate(boxes):
                self._register(input_centroids[i])
        else:
            tids       = list(self.objects.keys())
            old_cents  = np.array(list(self.objects.values()), dtype="float")

            # Distance matrix: rows=existing tracks, cols=new detections
            D = np.linalg.norm(old_cents[:, None] - input_centroids[None, :], axis=2)

            # Greedy matching: sort by min distance
            rows = D.min(axis=1).argsort()
            cols = D.argmin(axis=1)[rows]

            used_rows, used_cols = set(), set()
            for r, c in zip(rows, cols):
                if r in used_rows or c in used_cols:
                    continue
                if D[r, c] > self.max_distance:
                    continue
                tid = tids[r]
                self.objects[tid] = input_centroids[c]
                self.disappeared[tid] = 0
                used_rows.add(r)
                used_cols.add(c)

            # Unmatched old tracks → disappeared
            for r in range(len(tids)):
                if r not in used_rows:
                    tid = tids[r]
                    self.disappeared[tid] += 1
                    if self.disappeared[tid] > self.max_disappeared:
                        self._deregister(tid)

            # Unmatched new detections → new tracks
            for c in range(len(input_centroids)):
                if c not in used_cols:
                    self._register(input_centroids[c])

        # Build result: trackId → (cx, cy, x, y, w, h)
        result = {}
        all_cents = list(self.objects.values())
        all_tids  = list(self.objects.keys())
        for i, (x, y, w, h) in enumerate(boxes):
            cx, cy = x + w // 2, y + h // 2
            # Find closest track centroid to this box centre
            dists = [np.linalg.norm(np.array([cx, cy]) - np.array(c)) for c in all_cents]
            best  = int(np.argmin(dists))
            result[all_tids[best]] = (cx, cy, x, y, w, h)

        return result


# ── TFLite loader ─────────────────────────────────────────────────────────────

def load_tflite_model(model_path: str):
    try:
        import tflite_runtime.interpreter as tflite  # type: ignore
        interp = tflite.Interpreter(model_path=model_path)
    except ImportError:
        try:
            # Newer name of tflite_runtime, used in the Docker image
            from ai_edge_litert.interpreter import Interpreter  # type: ignore
        except ImportError:
            import tensorflow as tf
            Interpreter = tf.lite.Interpreter
        interp = Interpreter(model_path=model_path)
    interp.allocate_tensors()
    return interp


def classify_crop(interpreter, crop_bgr: np.ndarray) -> tuple:
    """Classify a single cat crop. Returns (roboflow_class, confidence)."""
    inp  = interpreter.get_input_details()
    out  = interpreter.get_output_details()
    rgb  = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2RGB)
    # Model includes mobilenet_v2.preprocess_input internally, so pass raw [0-255] pixels
    img  = cv2.resize(rgb, IMG_SIZE).astype(np.float32)
    interpreter.set_tensor(inp[0]["index"], np.expand_dims(img, 0))
    interpreter.invoke()
    probs     = interpreter.get_tensor(out[0]["index"])[0]
    class_idx = int(np.argmax(probs))
    return CLASSES[class_idx], float(probs[class_idx])


# ── YOLO cat detector ─────────────────────────────────────────────────────────

_YOLO_MODEL  = None
_YOLO_AVAILABLE = False
_YOLO_LOCK = threading.Lock()   # one model shared by every camera thread; it is not thread-safe
CAT_CLASS_ID = 15   # COCO class 15 = "cat"

def load_yolo():
    """Load YOLOv8n (downloads ~6 MB on first run). Returns True if successful."""
    global _YOLO_MODEL, _YOLO_AVAILABLE
    with _YOLO_LOCK:
        if _YOLO_MODEL is None:
            _load_yolo_model()
    return _YOLO_AVAILABLE


def _load_yolo_model():
    global _YOLO_MODEL, _YOLO_AVAILABLE
    try:
        from ultralytics import YOLO
        _YOLO_MODEL = YOLO("yolov8n.pt")   # nano = fastest, good enough for detection
        _YOLO_AVAILABLE = True
        print("YOLO cat detector loaded (YOLOv8n) — only cats will be tracked.")
    except ImportError:
        print("[WARN] ultralytics not installed — falling back to background subtraction.")
        print("       Install with: pip install ultralytics")
        _YOLO_AVAILABLE = False


def _iou(a, b) -> float:
    """Intersection-over-Union for two (x, y, w, h) boxes."""
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    ix = max(ax, bx); iy = max(ay, by)
    ix2 = min(ax + aw, bx + bw); iy2 = min(ay + ah, by + bh)
    if ix2 <= ix or iy2 <= iy:
        return 0.0
    inter = (ix2 - ix) * (iy2 - iy)
    union = aw * ah + bw * bh - inter
    return inter / union if union > 0 else 0.0


def _nms(boxes_conf: list, iou_thresh: float = 0.4) -> list:
    """Simple NMS: keep highest-confidence box when two overlap too much."""
    boxes_conf = sorted(boxes_conf, key=lambda x: x[1], reverse=True)
    kept = []
    for box, conf in boxes_conf:
        if all(_iou(box, k) < iou_thresh for k, _ in kept):
            kept.append((box, conf))
    return [b for b, _ in kept]


def detect_cats_yolo(frame: np.ndarray, conf: float = 0.4) -> list:
    """
    Use YOLOv8 to find cat bounding boxes in the frame.
    Returns list of (x, y, w, h). Ignores all non-cat detections.
    Applies NMS to remove duplicate detections (e.g. glass reflections).
    """
    with _YOLO_LOCK:
        results = _YOLO_MODEL(frame, classes=[CAT_CLASS_ID], conf=0.20, verbose=False)
    raw = []
    for r in results:
        for box in r.boxes:
            x1, y1, x2, y2 = map(int, box.xyxy[0])
            x1, y1 = max(0, x1), max(0, y1)
            x2 = min(frame.shape[1], x2)
            y2 = min(frame.shape[0], y2)
            if (x2 - x1) > 30 and (y2 - y1) > 30:
                raw.append(((x1, y1, x2 - x1, y2 - y1), float(box.conf[0])))
    return _nms(raw, iou_thresh=0.4)


# ── Background subtractor (fallback if YOLO unavailable) ──────────────────────

def create_bg_subtractor():
    return cv2.createBackgroundSubtractorMOG2(
        history=500, varThreshold=16, detectShadows=True
    )


def detect_boxes_fallback(fg_mask: np.ndarray) -> list:
    """Fallback: return (x,y,w,h) for foreground regions within cat-sized area."""
    _, binary = cv2.threshold(fg_mask, 200, 255, cv2.THRESH_BINARY)
    contours, _ = cv2.findContours(binary, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    return [cv2.boundingRect(c) for c in contours
            if MOTION_THRESHOLD < cv2.contourArea(c) < MAX_MOTION_AREA]


# ── Event logger (Pandas) ─────────────────────────────────────────────────────

class EventLogger:
    COLS = ["timestamp", "track_id", "cat_id", "activity", "confidence", "camera_id"]

    def __init__(self, path: str):
        self.path = path
        if os.path.exists(path) and os.path.getsize(path) > 0:
            try:
                self.df = pd.read_csv(path, parse_dates=["timestamp"])
            except Exception:
                self.df = pd.DataFrame(columns=self.COLS)
        else:
            self.df = pd.DataFrame(columns=self.COLS)

    def log(self, track_id: int, cat_id: str, activity: str,
            confidence: float, camera_id: str):
        row = {
            "timestamp":  datetime.datetime.now(),
            "track_id":   track_id,
            "cat_id":     cat_id,
            "activity":   activity,
            "confidence": round(confidence, 4),
            "camera_id":  camera_id,
        }
        self.df = pd.concat([self.df, pd.DataFrame([row])], ignore_index=True)

    def save(self):
        self.df.to_csv(self.path, index=False)

    def daily_summary(self) -> pd.DataFrame:
        today = datetime.date.today()
        mask  = pd.to_datetime(self.df["timestamp"]).dt.date == today
        if self.df[mask].empty:
            return pd.DataFrame()
        return (
            self.df[mask]
            .groupby(["cat_id", "activity"])
            .agg(count=("activity", "size"),
                 avg_conf=("confidence", "mean"))
            .reset_index()
            .sort_values(["cat_id", "count"], ascending=[True, False])
        )


# ── Alert Manager ────────────────────────────────────────────────────────────

class AlertManager:
    """
    Tracks behavior durations per cat and fires alerts when thresholds are exceeded.

    Alert conditions:
      - sleeping/laying too long  (default: 2 hours)
      - no eating detected        (default: 12 hours)
      - scratching too long       (default: 5 minutes)
    """

    def __init__(self, backend_url: str, camera_id: str, token: str = ""):
        self.backend_url = backend_url
        self.camera_id   = camera_id
        self.token       = token

        # cat_id → {activity: start_time}
        self._behavior_start: dict = {}
        # cat_id → last time eating was detected
        self._last_eat: dict = {}
        # cat_id → last datetime any detection was received
        self._last_seen: dict = {}
        # (cat_id, alert_type) → last time alert was sent
        self._last_alert: dict = {}

    def update(self, cat_id: str, activity: str):
        """Call once per detection with the cat's current activity."""
        if not cat_id:
            return

        now = datetime.datetime.now()
        self._last_seen[cat_id] = now

        # Track eating time
        if activity == "eating":
            self._last_eat[cat_id] = now

        # Reset behavior start if activity changed
        prev = self._behavior_start.get(cat_id, {})
        if prev.get("activity") != activity:
            self._behavior_start[cat_id] = {"activity": activity, "start": now}

        start = self._behavior_start[cat_id]["start"]
        duration_min = (now - start).total_seconds() / 60

        # ── Check: sleeping/laying too long ──────────────────────────────
        if activity == "sleeping" and duration_min >= ALERT_LAYING_MINUTES:
            self._fire(cat_id, "sleeping_too_long",
                       f"Cat has been sleeping/laying for {int(duration_min)} minutes")

        # ── Check: scratching too long ────────────────────────────────────
        if activity == "scratching" and duration_min >= ALERT_SCRATCHING_MINUTES:
            self._fire(cat_id, "abnormal_behavior",
                       f"Cat has been scratching for {int(duration_min)} minutes — may need vet check")

        # ── Check: no eating for too long ─────────────────────────────────
        last_eat = self._last_eat.get(cat_id)
        if last_eat:
            hours_no_eat = (now - last_eat).total_seconds() / 3600
            if hours_no_eat >= ALERT_NO_EAT_HOURS:
                self._fire(cat_id, "no_eating",
                           f"Cat has not eaten for {int(hours_no_eat)} hours")

    def _fire(self, cat_id: str, alert_type: str, message: str):
        """Send alert if cooldown has passed."""
        now = datetime.datetime.now()
        key = (cat_id, alert_type)
        last = self._last_alert.get(key)

        if last and (now - last).total_seconds() / 60 < ALERT_COOLDOWN_MINUTES:
            return  # still in cooldown

        self._last_alert[key] = now
        print(f"[ALERT] Cat {cat_id}: {message}")

        # Post alert to backend
        if self.backend_url and self.camera_id:
            headers = auth_headers(self.token)
            try:
                requests.post(
                    f"{self.backend_url}/api/alerts",
                    json={
                        "cameraId":  self.camera_id,
                        "catId":     cat_id,
                        "alertType": alert_type,
                        "message":   message,
                        "timestamp": now.isoformat(),
                    },
                    headers=headers,
                    timeout=3,
                )
            except requests.RequestException:
                pass  # alert still printed locally

    def check_disappeared(self, all_mapped_cat_ids: set):
        """
        Fire a 'disappeared' alert for any mapped cat that hasn't been seen
        for ALERT_DISAPPEARED_MINUTES. Call once per frame from the main loop.
        Only fires for cats that were seen at least once (so newly mapped cats
        that haven't appeared on camera yet are ignored).
        """
        now = datetime.datetime.now()
        for cat_id in all_mapped_cat_ids:
            last = self._last_seen.get(cat_id)
            if last is None:
                continue  # never seen on camera — no baseline to compare
            minutes_gone = (now - last).total_seconds() / 60
            if minutes_gone >= ALERT_DISAPPEARED_MINUTES:
                self._fire(cat_id, "disappeared",
                           f"Cat has not been detected for {int(minutes_gone)} minutes")


# ── Backend communication ─────────────────────────────────────────────────────

def auth_headers(token: str) -> dict:
    """A user's login token (JWT) goes in Authorization, the detector's shared secret in its own header."""
    if not token:
        return {}
    if token.startswith("eyJ") and token.count(".") == 2:
        return {"Authorization": f"Bearer {token}"}
    return {"x-detector-token": token}


def fetch_camera_mappings(backend_url: str, camera_id: str, token: str = "") -> dict:
    """
    Load trackId→catId mappings from the backend for this camera.
    Returns: { trackId(int): catId(str) }
    """
    if not camera_id or not backend_url:
        return {}
    headers = auth_headers(token)
    try:
        r = requests.get(f"{backend_url}/api/cameras/{camera_id}/mappings",
                         headers=headers, timeout=5)
        r.raise_for_status()
        data = r.json()
        return {m["trackId"]: m["catId"]["_id"] if isinstance(m["catId"], dict)
                else str(m["catId"])
                for m in data.get("catMappings", [])}
    except Exception as e:
        print(f"[WARN] Could not fetch camera mappings: {e}")
        return {}


def fetch_cat_names(backend_url: str, camera_id: str, cat_ids: list, token: str = "") -> dict:
    """
    Fetch the names of these cats, which belong to the camera's owner.
    Returns: { catId(str): name(str) }
    """
    if not backend_url or not cat_ids:
        return {}
    headers = auth_headers(token)
    names = {}
    try:
        r = requests.get(f"{backend_url}/api/cameras/{camera_id}/cats", headers=headers, timeout=5)
        r.raise_for_status()
        for cat in r.json():
            cid = cat.get("_id", "")
            if cid in cat_ids:
                names[cid] = cat.get("name", "Cat")
    except Exception:
        pass
    return names


def update_backend_mapping(backend_url: str, camera_id: str, track_id: int,
                           cat_id: str, token: str = ""):
    """Update a single track→cat mapping on the backend so it persists across refreshes."""
    if not backend_url or not camera_id:
        return
    headers = auth_headers(token)
    try:
        requests.post(
            f"{backend_url}/api/cameras/{camera_id}/mappings",
            json={"trackId": track_id, "catId": cat_id},
            headers=headers,
            timeout=3,
        )
    except requests.RequestException:
        pass


def post_batch(backend_url: str, camera_id: str, detections: list,
               token: str = ""):
    """
    POST /api/monitoring/batch with all detections from the current frame.
    detections: [{ trackId, activity, confidence }]
    """
    if not backend_url or not camera_id or not detections:
        return
    headers = auth_headers(token)
    try:
        requests.post(
            f"{backend_url}/api/monitoring/batch",
            json={"cameraId": camera_id, "detections": detections},
            headers=headers,
            timeout=3,
        )
    except requests.RequestException:
        pass  # stored locally in CSV regardless


# ── Main loop ─────────────────────────────────────────────────────────────────

def run(source, backend_url: str, camera_id: str, model_path: str,
        headless: bool, token: str, stream_port: int = 5001):

    # Start MJPEG stream server in background thread
    t = threading.Thread(target=start_stream_server, args=(stream_port,), daemon=True)
    t.start()
    print(f"MJPEG stream → http://localhost:{stream_port}/stream")

    cap = cv2.VideoCapture(source)
    if not cap.isOpened():
        raise RuntimeError(f"Cannot open video source: {source}")

    print(f"OpenCV  {cv2.__version__}  |  NumPy {np.__version__}")

    use_yolo = load_yolo()
    bg_sub   = create_bg_subtractor() if not use_yolo else None
    tracker  = CentroidTracker()
    logger   = EventLogger(LOG_CSV)
    alerts   = AlertManager(backend_url, camera_id, token)

    # Load camera→cat mappings (refresh every 5 min)
    cat_map: dict = fetch_camera_mappings(backend_url, camera_id, token)
    cat_names: dict = fetch_cat_names(backend_url, camera_id, list(cat_map.values()), token)
    print(f"Camera mappings loaded: {cat_map}")

    interpreter = None
    if os.path.exists(model_path):
        interpreter = load_tflite_model(model_path)
        print(f"TFLite model loaded: {model_path}")
    else:
        print("No TFLite model found — running motion-only mode.")

    # Per-track inference throttle
    track_frame_counter: dict = {}  # trackId → frames since last inference
    track_last_result:   dict = {}  # trackId → (activity, confidence)

    last_save        = time.time()
    last_mapping_refresh = time.time()

    print("Starting detection loop. Press 'q' to quit.")

    while True:
        ret, frame = cap.read()
        if not ret:
            break

        # Refresh camera mappings every 5 minutes
        if time.time() - last_mapping_refresh > 300:
            cat_map = fetch_camera_mappings(backend_url, camera_id, token)
            cat_names = fetch_cat_names(backend_url, camera_id, list(cat_map.values()), token)
            last_mapping_refresh = time.time()

        # ── Cat detection ────────────────────────────────────────────────
        # YOLO: only returns boxes where a cat is actually detected
        # Fallback: background subtraction (detects any moving object)
        if use_yolo:
            boxes = detect_cats_yolo(frame)
        else:
            fg_mask = bg_sub.apply(frame)
            boxes   = detect_boxes_fallback(fg_mask)

        # ── Centroid tracking ────────────────────────────────────────────
        tracks = tracker.update(boxes)
        # tracks: { trackId: (cx, cy, x, y, w, h) }

        # ── Per-track TFLite inference ───────────────────────────────────
        batch_detections = []

        for tid, (cx, cy, x, y, w, h) in tracks.items():
            track_frame_counter[tid] = track_frame_counter.get(tid, 0) + 1

            # Run CNN only every MIN_FRAMES_BETWEEN_INFER frames per track
            if (interpreter is not None
                    and track_frame_counter[tid] >= MIN_FRAMES_BETWEEN_INFER):

                # Crop the bounding box for this individual cat
                x1 = max(0, x)
                y1 = max(0, y)
                x2 = min(frame.shape[1], x + w)
                y2 = min(frame.shape[0], y + h)
                crop = frame[y1:y2, x1:x2]

                if crop.size > 0:
                    raw_class, confidence = classify_crop(interpreter, crop)
                    activity = ACTIVITY_MAP.get(raw_class, "idle")
                    track_last_result[tid] = (activity, confidence)
                    track_frame_counter[tid] = 0

            activity, confidence = track_last_result.get(tid, ("idle", 0.0))
            # Skip reporting if confidence is too low (likely not a cat)
            if confidence < MIN_CONFIDENCE:
                continue
            cat_id = cat_map.get(tid, "")

            if cat_id:
                logger.log(tid, cat_id, activity, confidence, camera_id)
                alerts.update(cat_id, activity)
                batch_detections.append({
                    "trackId":    tid,
                    "activity":   activity,
                    "confidence": confidence,
                })

        # Post all detections for this frame in one request
        if batch_detections:
            post_batch(backend_url, camera_id, batch_detections, token)

        # Check for mapped cats that have vanished from camera
        all_mapped = {cid for cid in cat_map.values() if cid}
        alerts.check_disappeared(all_mapped)

        # ── Annotate frame (always — for MJPEG stream) ───────────────────
        annotated = frame.copy()
        for tid, (cx, cy, x, y, w, h) in tracks.items():
            activity, confidence = track_last_result.get(tid, ("idle", 0.0))
            # Don't draw boxes for low-confidence / non-cat detections
            if confidence < MIN_CONFIDENCE:
                continue
            cat_id  = cat_map.get(tid, "?")
            colour  = (0, 255, 0) if cat_id != "?" else (0, 165, 255)
            display_name = cat_names.get(cat_id, f"Track {tid}") if cat_id != "?" else f"Track {tid}"

            cv2.rectangle(annotated, (x, y), (x + w, y + h), colour, 2)
            cv2.putText(
                annotated,
                f"{display_name} | {activity} {confidence:.0%}",
                (x, max(y - 10, 15)),
                cv2.FONT_HERSHEY_SIMPLEX, 0.55, colour, 2,
            )

        # Push annotated frame to MJPEG stream
        _push_frame(annotated)

        # ── Optional GUI window ──────────────────────────────────────────
        if not headless:
            cv2.imshow("Cat Monitor — Multi-Cat", annotated)
            if cv2.waitKey(1) & 0xFF == ord("q"):
                break

        # ── Periodic CSV save & summary ──────────────────────────────────
        if time.time() - last_save > 60:
            logger.save()
            summary = logger.daily_summary()
            if not summary.empty:
                print("\n── Today's activity summary ──")
                print(summary.to_string(index=False))
            last_save = time.time()

    cap.release()
    if not headless:
        cv2.destroyAllWindows()

    logger.save()
    print(f"\nDetection log saved → {LOG_CSV}")
    summary = logger.daily_summary()
    if not summary.empty:
        print(summary.to_string(index=False))


# ── Entry point ───────────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(description="Multi-cat detector + classifier")
    parser.add_argument("--camera_id", default=os.getenv("CAMERA_ID", ""),
                        help="MongoDB _id of the Camera document")
    parser.add_argument("--source", default=0,
                        help="Camera index (0) or RTSP URL")
    parser.add_argument("--backend",
                        default=os.getenv("BACKEND_URL", "http://localhost:5000"),
                        help="Node.js backend base URL")
    parser.add_argument("--model", default=MODEL_PATH,
                        help="Path to .tflite model file")
    parser.add_argument("--token", default=os.getenv("DETECTOR_TOKEN", ""),
                        help="JWT token for authenticated batch POST")
    parser.add_argument("--headless", action="store_true",
                        help="Run without GUI window")
    parser.add_argument("--stream_port", type=int,
                        default=int(os.getenv("STREAM_PORT", "5001")),
                        help="Port for MJPEG stream (default 5001)")
    args = parser.parse_args()

    source = int(args.source) if str(args.source).isdigit() else args.source
    run(source, args.backend, args.camera_id, args.model, args.headless, args.token, args.stream_port)


if __name__ == "__main__":
    main()
