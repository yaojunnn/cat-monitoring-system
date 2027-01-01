"""
Multi-Camera Manager
Runs detection for every user's cameras, each in its own thread, and serves all
MJPEG streams from a single Flask server on one port. Cameras that are added,
changed or deleted in the app are picked up within SYNC_SECONDS.

The backend starts this by itself. To run it by hand for one account only:
  python camera_manager.py --username <user> --password <pass>

Stream URLs:
  http://localhost:5002/stream/<camera_id>
  http://localhost:5002/streams          ← list active camera IDs
"""

import argparse
import json
import os
import re
import sys
import time
import datetime
import threading
import logging

# Suppress h264/ffmpeg SEI warnings — must be set before cv2 import
os.environ['OPENCV_LOG_LEVEL'] = 'OFF'
os.environ['OPENCV_FFMPEG_LOGLEVEL'] = '-8'
# OpenCV's default RTSP mode connects to some cameras but never gets a picture
os.environ.setdefault('OPENCV_FFMPEG_CAPTURE_OPTIONS', 'rtsp_transport;tcp')
os.environ['TF_ENABLE_ONEDNN_OPTS'] = '0'  # suppress oneDNN messages too

try:
    import cv2, dotenv, flask, numpy, pandas, requests, ultralytics  # noqa: F401,E401
except ImportError as e:
    print(f"AI detection is off: {e}. Run: pip install -r requirements.txt")
    sys.exit(3)   # tells the backend not to keep restarting this

import numpy as np
import cv2

# Suppress C-level stderr (ffmpeg writes directly to fd 2, bypassing Python)
def _suppress_c_stderr():
    try:
        devnull = os.open(os.devnull, os.O_WRONLY)
        old_fd = os.dup(2)
        os.dup2(devnull, 2)
        os.close(devnull)
        return old_fd
    except Exception:
        return None

def _restore_c_stderr(old_fd):
    try:
        if old_fd is not None:
            os.dup2(old_fd, 2)
            os.close(old_fd)
    except Exception:
        pass
import requests
from dotenv import load_dotenv

# Reuse detection utilities from motion_detector
from motion_detector import (
    CentroidTracker,
    EventLogger,
    create_bg_subtractor,
    detect_boxes_fallback,
    detect_cats_yolo,
    load_yolo,
    load_tflite_model,
    classify_crop,
    auth_headers,
    fetch_camera_mappings,
    fetch_cat_names,
    update_backend_mapping,
    post_batch,
    ACTIVITY_MAP,
    MODEL_PATH,
    MIN_FRAMES_BETWEEN_INFER,
    MIN_CONFIDENCE,
)

load_dotenv()

SYNC_SECONDS = 10   # how often to check the backend for added, changed or deleted cameras


def hide_login(source) -> str:
    """Camera address without its username and password, for log messages."""
    return re.sub(r"//[^/]*@", "//", str(source))

# ── Shared frame store ────────────────────────────────────────────────────────
# { camera_id: bytes (JPEG) }
_frames: dict = {}
_frames_lock = threading.Lock()

# ── Flask MJPEG server ────────────────────────────────────────────────────────

try:
    from flask import Flask, Response, jsonify, request as flask_request
    _stream_app = Flask(__name__)
    logging.getLogger('werkzeug').setLevel(logging.ERROR)

    @_stream_app.after_request
    def _add_cors(response):
        response.headers['Access-Control-Allow-Origin'] = '*'
        response.headers['Access-Control-Allow-Methods'] = 'GET, OPTIONS'
        return response

    @_stream_app.route('/stream/<camera_id>')
    def stream(camera_id):
        def generate():
            last_seen = time.time()
            while time.time() - last_seen < 15:   # give up when the camera has no video
                with _frames_lock:
                    jpg = _frames.get(camera_id)
                if jpg is not None:
                    last_seen = time.time()
                    yield b'--frame\r\nContent-Type: image/jpeg\r\n\r\n' + jpg + b'\r\n'
                time.sleep(0.033)
        return Response(generate(), mimetype='multipart/x-mixed-replace; boundary=frame')

    @_stream_app.route('/streams')
    def list_streams():
        with _frames_lock:
            active = list(_frames.keys())
        return jsonify({'active': active})

    @_stream_app.route('/snapshot/<camera_id>')
    def snapshot(camera_id):
        """Return the latest JPEG frame for a camera as a single image."""
        with _frames_lock:
            jpg = _frames.get(camera_id)
        if jpg is None:
            return Response('Stream not ready', status=503)
        return Response(jpg, mimetype='image/jpeg')

    @_stream_app.route('/detect-cameras')
    def detect_cameras():
        available = []
        for i in range(10):
            cap = cv2.VideoCapture(i)
            if cap.isOpened():
                label = f'Camera {i}' + (' (Built-in / first)' if i == 0 else f' (USB #{i})')
                available.append({'index': i, 'label': label})
                cap.release()
        return jsonify({'cameras': available})

    _FLASK_AVAILABLE = True
except ImportError:
    _FLASK_AVAILABLE = False


def _push_frame(camera_id: str, frame_bgr: np.ndarray):
    _, buf = cv2.imencode('.jpg', frame_bgr, [cv2.IMWRITE_JPEG_QUALITY, 75])
    with _frames_lock:
        _frames[camera_id] = buf.tobytes()


def _profile_path(camera_id: str) -> str:
    return os.path.join(os.path.dirname(__file__), f"cat_profiles_{camera_id}.json")

def load_cat_profiles(camera_id: str) -> dict:
    """Load saved bbox-size profiles for this camera. Returns {} if none saved yet."""
    path = _profile_path(camera_id)
    try:
        with open(path) as f:
            return json.load(f)
    except Exception:
        return {}

def save_cat_profiles(camera_id: str, profiles: dict):
    try:
        with open(_profile_path(camera_id), 'w') as f:
            json.dump(profiles, f)
    except Exception:
        pass

def update_cat_profile(profiles: dict, cat_id: str, w: int, h: int):
    """Update running average bbox size for a cat (called when track is confirmed mapped)."""
    p = profiles.setdefault(cat_id, {'avg_area': 0.0, 'avg_w': 0.0, 'avg_h': 0.0, 'n': 0})
    n = p['n']
    area = float(w * h)
    p['avg_area'] = (p['avg_area'] * n + area) / (n + 1)
    p['avg_w']    = (p['avg_w']    * n + w)    / (n + 1)
    p['avg_h']    = (p['avg_h']    * n + h)    / (n + 1)
    p['n'] = n + 1

def match_by_profile(profiles: dict, w: int, h: int, active_cat_ids: set):
    """
    Match a bounding box to a known cat by size similarity.
    Returns cat_id if one cat clearly fits best, None if ambiguous.
    """
    area = w * h
    best_id, best_err = None, float('inf')
    second_err = float('inf')
    for cat_id, p in profiles.items():
        if cat_id in active_cat_ids or p.get('n', 0) < 5:
            continue  # skip already-assigned or under-sampled profiles
        err = abs(area - p['avg_area']) / max(p['avg_area'], 1)
        if err < best_err:
            second_err, best_err, best_id = best_err, err, cat_id
        elif err < second_err:
            second_err = err
    # Confident if within 35% of the best profile AND clearly better than next
    if best_id and best_err < 0.35 and (second_err - best_err) > 0.10:
        return best_id
    return None


def try_auto_assign(backend_url: str, camera_id: str, track_id: int,
                    cat_map: dict, token: str = "",
                    current_tids: set = None) -> tuple:
    """
    If exactly one registered cat has no active track on this camera,
    automatically assign track_id to it via the backend API.
    Returns (cat_id, cat_name) on success, (None, None) otherwise.
    """
    if not backend_url or not camera_id:
        return None, None
    headers = auth_headers(token)
    try:
        r = requests.get(f"{backend_url}/api/cameras/{camera_id}/cats", headers=headers, timeout=5)
        r.raise_for_status()
        all_cats = {c["_id"]: c.get("name", "Cat") for c in r.json()}
        if not all_cats:
            return None, None
        # Only count cats whose track is currently visible as "active".
        # Stale cat_map entries (track left frame) should not block assignment.
        if current_tids is not None:
            active_cat_ids = {cid for tid, cid in cat_map.items() if tid in current_tids and cid}
        else:
            active_cat_ids = {cid for cid in cat_map.values() if cid}
        unassigned = {cid: name for cid, name in all_cats.items() if cid not in active_cat_ids}
        if len(unassigned) != 1:
            return None, None
        cat_id, cat_name = next(iter(unassigned.items()))
        r2 = requests.post(
            f"{backend_url}/api/cameras/{camera_id}/mappings",
            json={"trackId": track_id, "catId": cat_id},
            headers=headers,
            timeout=5,
        )
        r2.raise_for_status()
        print(f"[AUTO] Track {track_id} auto-assigned to {cat_name}")
        return cat_id, cat_name
    except Exception as e:
        print(f"[WARN] Auto-assign failed: {e}")
        return None, None


# ── Per-camera detection thread ───────────────────────────────────────────────

def run_camera(cam: dict, backend_url: str, model_path: str, token: str, stop: threading.Event):
    camera_id = str(cam['_id'])
    name = cam.get('name', camera_id)
    source_raw = str(cam.get('source', '0'))
    source = int(source_raw) if source_raw.isdigit() else source_raw

    print(f"[{name}] Starting — source: {hide_login(source)}")

    use_yolo = load_yolo()
    if use_yolo:
        print(f"[{name}] YOLO loaded — cats only, humans ignored")
    else:
        print(f"[{name}] YOLO unavailable — falling back to motion detection (detects all movement)")

    interpreter = None
    if os.path.exists(model_path):
        interpreter = load_tflite_model(model_path)
        print(f"[{name}] TFLite model loaded")
    else:
        print(f"[{name}] No model found — motion-only mode")

    log_path = os.path.join(os.path.dirname(__file__), f"detection_log_{camera_id}.csv")
    logger = EventLogger(log_path)

    while not stop.is_set():
        cap = cv2.VideoCapture(source)
        if not cap.isOpened():
            print(f"[{name}] Cannot open source {hide_login(source)}, retrying in 10s…")
            stop.wait(10)
            continue

        # Request higher resolution from the camera
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, 1280)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 720)

        bg_sub = create_bg_subtractor() if not use_yolo else None
        tracker = CentroidTracker()
        # Track IDs from the centroid tracker reset to 1 on every session,
        # so stored trackId→catId mappings from the DB are always stale after
        # a restart. Start empty and let profile matching + auto-assign rebuild
        # them live. Profiles persist across restarts via a local JSON file.
        # Clear DB mappings on startup so the session starts with a clean slate
        # and the periodic refresh can trust that any mapping in the DB was made
        # during THIS session (not carried over from a previous one).
        try:
            requests.delete(f"{backend_url}/api/cameras/{camera_id}/mappings",
                            headers=auth_headers(token), timeout=5).raise_for_status()
            print(f"[{name}] Cleared stale catMappings for fresh session")
        except Exception as _e:
            print(f"[{name}] Warning: could not clear catMappings: {_e}")
        cat_map: dict        = {}
        name_map: dict       = {}
        session_cats: set    = set()   # catIds confirmed assigned this session
        cat_profiles: dict   = load_cat_profiles(camera_id)
        profile_save_counter = 0
        track_frame_counter: dict = {}
        notified_unmapped: set = set()        # track IDs already notified this session
        last_unmapped_notify: float = 0.0    # timestamp of last unmapped-track notification (any track)
        track_last_result: dict = {}
        track_activity_history: dict = {}  # tid → recent activity list for smoothing
        track_bg: dict = {}                # tid → running average background (float32)
        track_motion_scores: dict = {}     # tid → rolling list of recent motion scores
        track_prev_centroid: dict = {}     # tid → (cx, cy) from previous inference
        track_velocities: dict = {}        # tid → rolling list of centroid velocities
        last_save = time.time()
        last_mapping_refresh = time.time()
        frame_count = 0
        cached_boxes: list = []
        DETECT_EVERY = 8        # run YOLO every N frames to reduce lag
        TARGET_FPS = 20
        HEARTBEAT_INTERVAL = 20   # heartbeat when activity unchanged (20 s)
        CHANGE_COOLDOWN    = 5    # min seconds between recording the same change
        SMOOTH_WINDOW = 5       # majority vote over last N activity readings
        MIN_REPORT_CONF = 0.40  # below this → treat as idle
        frame_interval = 1.0 / TARGET_FPS
        last_frame_time = 0.0
        track_last_sent     = {}  # tid → last time we posted to backend
        track_last_activity = {}  # tid → last activity string that was recorded
        track_last_known    = {}  # tid → (activity, confidence) — persists even when conf drops

        print(f"[{name}] Detection loop started — cat mappings: {cat_map}")

        while not stop.is_set():
            ret, frame = cap.read()
            if not ret:
                print(f"[{name}] Stream lost, reconnecting in 5s…")
                with _frames_lock:
                    _frames.pop(camera_id, None)   # do not keep showing an old picture as live
                stop.wait(5)
                break  # break inner loop → reconnect

            # FPS cap — skip processing if too soon since last frame
            now = time.time()
            if now - last_frame_time < frame_interval:
                continue
            last_frame_time = now
            frame_count += 1

            # Refresh name_map periodically so newly registered cats appear
            # but do NOT reload cat_map from DB — it holds stale trackIds from
            # previous sessions and would overwrite this session's auto-assignments.
            if time.time() - last_mapping_refresh > 10:
                name_map = fetch_cat_names(backend_url, camera_id, list(cat_map.values()), token)
                # Pick up manual assignments made via the app DURING this session.
                # A mapping is "fresh" if its catId differs from what was in the
                # DB at startup — meaning the user changed it this session.
                # This avoids pulling in stale trackId→catId rows from old sessions.
                # DB was cleared at startup so any mapping here was saved this
                # session — safe to trust it for currently-active tracks.
                db_map = fetch_camera_mappings(backend_url, camera_id, token)
                for db_tid, db_cid in db_map.items():
                    if db_tid not in current_tids or not db_cid or db_tid in cat_map:
                        continue
                    cat_map[db_tid] = db_cid
                    session_cats.add(db_cid)
                    track_last_sent[db_tid] = 0
                    notified_unmapped.discard(db_tid)
                    print(f"[{name}] ✅ Track {db_tid} picked up from app assignment")
                # Retry auto-assign for tracks that previously failed — now that
                # another cat may have been assigned there might be exactly 1 left.
                for stuck_tid in list(notified_unmapped):
                    if stuck_tid not in current_tids or stuck_tid in cat_map:
                        notified_unmapped.discard(stuck_tid)
                        continue
                    auto_id, auto_nm = try_auto_assign(backend_url, camera_id, stuck_tid, cat_map, token, current_tids)
                    if auto_id:
                        cat_map[stuck_tid] = auto_id
                        name_map[auto_id] = auto_nm
                        session_cats.add(auto_id)
                        track_last_sent[stuck_tid] = 0
                        notified_unmapped.discard(stuck_tid)
                        print(f"[{name}] 🔁 Track {stuck_tid} retry auto-assigned to {auto_nm}")
                    elif now - last_unmapped_notify >= 60:
                        # Re-notify so user doesn't miss the assignment prompt
                        last_unmapped_notify = now
                        try:
                            requests.post(
                                f"{backend_url}/api/unmapped-track",
                                json={"cameraId": camera_id, "cameraName": name, "trackId": stuck_tid},
                                headers=auth_headers(token),
                                timeout=3,
                            )
                        except Exception:
                            pass
                last_mapping_refresh = time.time()

            # Cat detection — run YOLO on a downscaled frame every N frames
            if frame_count % DETECT_EVERY == 0:
                h, w = frame.shape[:2]
                scale = min(1.0, 640 / w)
                small = cv2.resize(frame, (int(w * scale), int(h * scale))) if scale < 1.0 else frame
                if use_yolo:
                    raw_boxes = detect_cats_yolo(small)
                    if scale < 1.0:
                        cached_boxes = [
                            (int(x / scale), int(y / scale), int(bw / scale), int(bh / scale))
                            for x, y, bw, bh in raw_boxes
                        ]
                    else:
                        cached_boxes = raw_boxes
                else:
                    fg_mask = bg_sub.apply(frame)
                    cached_boxes = detect_boxes_fallback(fg_mask)
            boxes = cached_boxes

            # Centroid tracking
            tracks = tracker.update(boxes)

            current_tids = set(tracks.keys())
            # Drop notified_unmapped entries for tracks no longer visible.
            notified_unmapped &= current_tids

            # Auto-remap: if only 1 cat in frame and only 1 mapping exists
            # and no current track matches any mapping → reassign the mapping to current track
            active_tids = list(tracks.keys())
            mapped_tids = set(cat_map.keys())
            if (len(active_tids) == 1 and len(cat_map) == 1
                    and active_tids[0] not in mapped_tids):
                old_tid = next(iter(cat_map))
                new_tid = active_tids[0]
                cat_id_val = cat_map.pop(old_tid)
                cat_map[new_tid] = cat_id_val
                print(f"[{name}] 🔄 Auto-remapped track {old_tid} → {new_tid} ({cat_id_val})")
                # Persist the new track ID to backend so the 30s refresh doesn't overwrite it
                update_backend_mapping(backend_url, camera_id, new_tid, cat_id_val, token)

            # Motion-based activity detection (throttled per track)
            batch_detections = []
            for tid, (cx, cy, x, y, w, h) in tracks.items():
                track_frame_counter[tid] = track_frame_counter.get(tid, 0) + 1

                if track_frame_counter[tid] >= MIN_FRAMES_BETWEEN_INFER:
                    x1, y1 = max(0, x), max(0, y)
                    x2, y2 = min(frame.shape[1], x + w), min(frame.shape[0], y + h)
                    crop = frame[y1:y2, x1:x2]
                    if crop.size > 0:
                        # ── Signal 1: centroid velocity ──────────────────────────────
                        prev_c = track_prev_centroid.get(tid)
                        if prev_c is not None:
                            raw_vel = ((cx - prev_c[0])**2 + (cy - prev_c[1])**2) ** 0.5
                        else:
                            raw_vel = 0.0
                        track_prev_centroid[tid] = (cx, cy)
                        vels = track_velocities.setdefault(tid, [])
                        vels.append(raw_vel)
                        if len(vels) > 8:
                            vels.pop(0)
                        velocity = float(np.median(vels))  # pixels/inference, median-smoothed

                        # ── Signal 2: pixel motion vs running-average background ─────
                        gray = cv2.GaussianBlur(
                            cv2.cvtColor(cv2.resize(crop, (64, 64)), cv2.COLOR_BGR2GRAY),
                            (7, 7), 0
                        )
                        gray_f = gray.astype(np.float32)

                        if tid not in track_bg:
                            track_bg[tid] = gray_f.copy()
                            activity, confidence = 'idle', 0.0
                        else:
                            bg_uint8 = cv2.convertScaleAbs(track_bg[tid])
                            diff = cv2.absdiff(gray, bg_uint8)

                            # ── Signal 3: spatial motion asymmetry (halves) ──────────
                            # Eating: head at food = one side much more active than other
                            # Grooming: motion spread across body = halves roughly equal
                            q = diff > 30
                            left_m  = float(q[:, :32].mean())
                            right_m = float(q[:, 32:].mean())
                            top_m   = float(q[:32, :].mean())
                            bot_m   = float(q[32:, :].mean())
                            # Asymmetry ratio: 1.0 = perfectly even, higher = one-sided
                            h_asym = max(left_m, right_m) / (min(left_m, right_m) + 1e-6)
                            v_asym = max(top_m, bot_m)   / (min(top_m, bot_m)   + 1e-6)
                            concentration = max(h_asym, v_asym)

                            raw_score = float(np.count_nonzero(q)) / diff.size
                            scores = track_motion_scores.setdefault(tid, [])
                            scores.append(raw_score)
                            if len(scores) > 10:
                                scores.pop(0)
                            motion_score = float(np.median(scores))

                            # ── Signal 4: motion rhythm (eating is periodic, grooming varies) ─
                            # Coefficient of variation: high = rhythmic bursts, low = steady
                            motion_cv = (float(np.std(scores)) / (float(np.mean(scores)) + 1e-6)
                                         if len(scores) >= 5 else 0.0)

                            # ── Classification ────────────────────────────────────────
                            truly_still  = velocity < 8   # completely stationary → sleeping
                            mostly_still = velocity < 18  # slight body shift ok → eating/grooming
                            low_motion   = motion_score < 0.10
                            rhythmic_concentrated = concentration > 2.0 and motion_cv > 0.20

                            if truly_still and low_motion:
                                activity, confidence = 'sleeping/sitting',    0.93
                            elif mostly_still and rhythmic_concentrated:
                                activity, confidence = 'eating/drinking',     0.82
                            elif mostly_still:
                                activity, confidence = 'grooming/scratching', 0.84
                            elif velocity < 35:
                                activity, confidence = 'walking',             0.82
                            else:
                                activity, confidence = 'playing/fighting',    0.88

                            cv2.accumulateWeighted(gray_f, track_bg[tid], 0.05)

                        # Smoothing: keep last N activities, use majority vote
                        hist = track_activity_history.setdefault(tid, [])
                        hist.append(activity)
                        if len(hist) > SMOOTH_WINDOW:
                            hist.pop(0)
                        smoothed = max(set(hist), key=hist.count)

                        track_last_result[tid] = (smoothed, confidence)
                        track_frame_counter[tid] = 0
                        if confidence > 0:
                            track_last_known[tid] = (smoothed, confidence)

                activity, confidence = track_last_result.get(tid, ("idle", 0.0))

                # No baseline yet (first crop seen) — fall back to last known or skip
                if confidence == 0.0:
                    if tid in track_last_known:
                        activity, confidence = track_last_known[tid]
                    else:
                        continue

                cat_id = cat_map.get(tid, "")
                last_sent = track_last_sent.get(tid, 0)
                activity_changed = activity != track_last_activity.get(tid)
                due_for_heartbeat = (now - last_sent) >= HEARTBEAT_INTERVAL
                # Record on activity change (with a small cooldown to avoid
                # flicker) or as a periodic heartbeat to confirm unchanged state.
                should_record = cat_id and (
                    (activity_changed and (now - last_sent) >= CHANGE_COOLDOWN)
                    or due_for_heartbeat
                )

                if should_record:
                    logger.log(tid, cat_id, activity, confidence, camera_id)
                    batch_detections.append({
                        "trackId": tid,
                        "catId": cat_id,
                        "activity": activity,
                        "confidence": confidence,
                    })
                    track_last_sent[tid] = now
                    track_last_activity[tid] = activity

                if cat_id:
                    # Update size profile every 30 confirmed frames per cat
                    if track_frame_counter.get(tid, 0) % 30 == 0:
                        update_cat_profile(cat_profiles, cat_id, w, h)
                        profile_save_counter += 1
                        if profile_save_counter >= 150:
                            save_cat_profiles(camera_id, cat_profiles)
                            profile_save_counter = 0
                else:
                    if tid not in notified_unmapped:
                        notified_unmapped.add(tid)
                        active_ids = {cid for t, cid in cat_map.items() if t in current_tids and cid}

                        # Auto-assign — reliable when exactly 1 cat is unaccounted for
                        auto_cat_id, auto_cat_name = try_auto_assign(
                            backend_url, camera_id, tid, cat_map, token, current_tids
                        )
                        if auto_cat_id:
                            cat_map[tid] = auto_cat_id
                            name_map[auto_cat_id] = auto_cat_name
                            session_cats.add(auto_cat_id)
                            notified_unmapped.discard(tid)
                            track_last_sent[tid] = 0
                            print(f"[{name}] ✅ Track {tid} auto-assigned → {auto_cat_name}")
                        elif now - last_unmapped_notify >= 60:
                            # Cannot determine — ask user to pick manually
                            last_unmapped_notify = now
                            try:
                                requests.post(
                                    f"{backend_url}/api/unmapped-track",
                                    json={"cameraId": camera_id, "cameraName": name, "trackId": tid},
                                    headers=auth_headers(token),
                                    timeout=3,
                                )
                            except Exception:
                                pass
                    # Do NOT update track_last_sent for unmapped tracks —
                    # keeps the timer at 0 so data flows immediately once a mapping is assigned

            if batch_detections:
                post_batch(backend_url, camera_id, batch_detections, token)

            # Draw annotations + push to stream (resize to 1280px wide)
            sh, sw = frame.shape[:2]
            stream_scale = min(1.0, 1280 / sw)
            annotated = cv2.resize(frame, (int(sw * stream_scale), int(sh * stream_scale))) if stream_scale < 1.0 else frame.copy()
            for tid, (cx, cy, x, y, w, h) in tracks.items():
                activity, confidence = track_last_result.get(tid, ("idle", 0.0))
                cat_id = cat_map.get(tid, "?")
                mapped = cat_id != "?"
                # Skip drawing only if mapped cat has no baseline yet
                if confidence == 0.0 and mapped:
                    continue
                colour = (0, 255, 0) if mapped else (0, 165, 255)
                sx = int(x * stream_scale)
                sy = int(y * stream_scale)
                sw2 = int(w * stream_scale)
                sh2 = int(h * stream_scale)
                cv2.rectangle(annotated, (sx, sy), (sx + sw2, sy + sh2), colour, 2)

                if mapped:
                    # Mapped cat — show cat name + activity + confidence above box
                    cat_name = name_map.get(cat_id, "Cat")
                    label = f"{cat_name}: {activity} {confidence:.0%}"
                    (lw, lh), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, 0.5, 2)
                    ly = max(sy - 4, lh + 4)
                    cv2.rectangle(annotated, (sx, ly - lh - 4), (sx + lw + 4, ly + 2), colour, -1)
                    cv2.putText(annotated, label, (sx + 2, ly),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 2)
                else:
                    # Unmapped cat — show Track ID prominently so user knows what to assign
                    track_label = f"Track {tid}"
                    hint_label  = "Assign in app"
                    (tw, th), _ = cv2.getTextSize(track_label, cv2.FONT_HERSHEY_SIMPLEX, 0.65, 2)
                    (hw, hh), _ = cv2.getTextSize(hint_label,  cv2.FONT_HERSHEY_SIMPLEX, 0.45, 1)
                    ty = max(sy - 6, th + 6)
                    # Solid orange background for Track label
                    cv2.rectangle(annotated, (sx, ty - th - 6), (sx + tw + 8, ty + 4), colour, -1)
                    cv2.putText(annotated, track_label, (sx + 4, ty),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.65, (255, 255, 255), 2)
                    # Hint below in white on dark background
                    hy = ty + hh + 6
                    cv2.rectangle(annotated, (sx, ty + 6), (sx + hw + 8, hy + 4), (40, 40, 40), -1)
                    cv2.putText(annotated, hint_label, (sx + 4, hy),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 255), 1)
            _push_frame(camera_id, annotated)

            # Periodic CSV save
            if time.time() - last_save > 60:
                logger.save()
                last_save = time.time()

        cap.release()
        logger.save()
        save_cat_profiles(camera_id, cat_profiles)
        with _frames_lock:
            _frames.pop(camera_id, None)
    print(f"[{name}] Stopped")


# ── Keep the running cameras in step with the backend ─────────────────────────

def sync_cameras(running: dict, cameras: list, start):
    """
    Start, restart and stop camera threads so they match the backend's list.
    running: { camera_id: (thread, stop_event, name, source) }, updated in place.
    """
    wanted = {str(c['_id']): c for c in cameras}
    for cid, (thread, stop, name, source) in list(running.items()):
        cam = wanted.get(cid)
        if cam and thread.is_alive() and (cam.get('name'), cam.get('source')) == (name, source):
            continue
        stop.set()
        del running[cid]
    for cid, cam in wanted.items():
        if cid not in running:
            stop = threading.Event()
            running[cid] = (start(cam, stop), stop, cam.get('name'), cam.get('source'))


def watch_cameras(backend_url: str, model_path: str, token: str):
    def start(cam, stop):
        thread = threading.Thread(target=run_camera, args=(cam, backend_url, model_path, token, stop),
                                  daemon=True, name=f"cam-{cam['_id']}")
        thread.start()
        return thread

    running: dict = {}
    while True:
        try:
            r = requests.get(f"{backend_url}/api/cameras", headers=auth_headers(token), timeout=5)
            if r.status_code == 401:
                print("The backend no longer accepts this login. Stopping.")
                os._exit(1)   # also ends the camera threads and the stream server
            r.raise_for_status()
            sync_cameras(running, r.json(), start)
        except Exception as e:
            print(f"[WARN] Could not update the camera list, trying again: {e}")
        time.sleep(SYNC_SECONDS)


# ── Entry point ───────────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(description="Multi-camera manager")
    parser.add_argument("--backend", default=os.getenv("BACKEND_URL", "http://localhost:5000"),
                        help="Node.js backend URL")
    parser.add_argument("--model", default=MODEL_PATH,
                        help="Path to .tflite model")
    parser.add_argument("--port", type=int, default=int(os.getenv("STREAM_PORT", "5002")),
                        help="Port for MJPEG stream server (default 5002)")
    parser.add_argument("--token", default=os.getenv("DETECTOR_TOKEN", ""),
                        help="Detector shared secret (DETECTOR_TOKEN env var)")
    parser.add_argument("--username", default=os.getenv("DETECTOR_USERNAME", ""),
                        help="App username to fetch only that user's cameras")
    parser.add_argument("--password", default=os.getenv("DETECTOR_PASSWORD", ""),
                        help="App password for the given username")
    parser.add_argument("--host", default="127.0.0.1",
                        help="Who may reach the streams. They have no login, so keep this local: "
                             "the backend checks access and passes the video on")
    args = parser.parse_args()

    if not _FLASK_AVAILABLE:
        print("Flask is required: pip install flask")
        return

    # One account when a username is given, otherwise every user's cameras
    token = args.token
    if args.username and args.password:
        try:
            r = requests.post(f"{args.backend}/api/auth/login",
                              json={"identifier": args.username, "password": args.password},
                              timeout=5)
            r.raise_for_status()
            token = r.json()["token"]
            print(f"Logged in — watching the cameras of {args.username} only")
        except Exception as e:
            print(f"Login failed: {e}")
            return
    elif token:
        print("Watching the cameras of all users")
    else:
        print("No credentials provided. Use --username and --password, or set DETECTOR_TOKEN.")
        return

    threading.Thread(target=watch_cameras, args=(args.backend, args.model, token), daemon=True).start()
    _stream_app.run(host=args.host, port=args.port, threaded=True, use_reloader=False)


if __name__ == "__main__":
    main()
