"""
generate_demo_clip.py
Generates a realistic-looking demo alert clip for CatMon presentation.
Simulates a camera feed with two cats detected, escalating to a fighting alert.

Usage:
    python generate_demo_clip.py
"""

import cv2
import numpy as np
import os
import math
from datetime import datetime

OUTPUT_DIR   = os.path.join(os.path.dirname(__file__), "clips")
OUTPUT_FILE  = os.path.join(OUTPUT_DIR, "alert_demo_fighting.mp4")
WIDTH, HEIGHT = 1280, 720
FPS          = 20
DURATION_S   = 15   # seconds
TOTAL_FRAMES = FPS * DURATION_S

os.makedirs(OUTPUT_DIR, exist_ok=True)

fourcc = cv2.VideoWriter_fourcc(*'mp4v')
out    = cv2.VideoWriter(OUTPUT_FILE, fourcc, FPS, (WIDTH, HEIGHT))

# ── Colour palette ──────────────────────────────────────────────────────────
GREEN  = (34, 197, 94)
RED    = (60,  60, 220)
ORANGE = (30, 130, 240)
WHITE  = (255, 255, 255)
BLACK  = (0,   0,   0)
DARK   = (18,  24,  38)
GRID   = (28,  36,  52)
BLUE   = (235, 100,  37)   # BGR

def draw_scanlines(frame):
    """Add subtle CRT-style scanlines for a camera feed feel."""
    for y in range(0, HEIGHT, 4):
        cv2.line(frame, (0, y), (WIDTH, y), (0, 0, 0), 1)
        frame[y] = (frame[y] * 0.85).astype(np.uint8)

def draw_grid(frame, alpha=0.06):
    overlay = frame.copy()
    for x in range(0, WIDTH, 80):
        cv2.line(overlay, (x, 0), (x, HEIGHT), GRID, 1)
    for y in range(0, HEIGHT, 80):
        cv2.line(overlay, (0, y), (WIDTH, y), GRID, 1)
    cv2.addWeighted(overlay, alpha, frame, 1 - alpha, 0, frame)

def draw_label_box(frame, text, x, y, colour, font_scale=0.55, thickness=2):
    font = cv2.FONT_HERSHEY_SIMPLEX
    (tw, th), bl = cv2.getTextSize(text, font, font_scale, thickness)
    cv2.rectangle(frame, (x, y - th - 6), (x + tw + 8, y + bl), colour, -1)
    cv2.putText(frame, text, (x + 4, y), font, font_scale, WHITE, thickness, cv2.LINE_AA)

def draw_bbox(frame, x1, y1, x2, y2, colour, label, conf):
    # Animated corner brackets instead of full rectangle
    L = 22
    T = 3
    corners = [
        [(x1,y1),(x1+L,y1),(x1,y1),(x1,y1+L)],
        [(x2,y1),(x2-L,y1),(x2,y1),(x2,y1+L)],
        [(x1,y2),(x1+L,y2),(x1,y2),(x1,y2-L)],
        [(x2,y2),(x2-L,y2),(x2,y2),(x2,y2-L)],
    ]
    for (p1,p2,p3,p4) in corners:
        cv2.line(frame, p1, p2, colour, T, cv2.LINE_AA)
        cv2.line(frame, p3, p4, colour, T, cv2.LINE_AA)
    # Thin full border
    cv2.rectangle(frame, (x1,y1), (x2,y2), (*colour[:3], 80), 1)
    draw_label_box(frame, f"{label}  {conf:.0%}", x1, max(y1-8, 20), colour)

def draw_hud_bar(frame, t, phase):
    """Top HUD bar."""
    cv2.rectangle(frame, (0, 0), (WIDTH, 36), (10, 14, 24), -1)
    # Left: camera name
    cv2.putText(frame, "Living Room", (12, 24),
        cv2.FONT_HERSHEY_SIMPLEX, 0.6, (180,200,255), 1, cv2.LINE_AA)
    # Centre: timestamp
    ts = datetime.now().strftime("%Y-%m-%d  %H:%M:%S")
    (tw, _), _ = cv2.getTextSize(ts, cv2.FONT_HERSHEY_SIMPLEX, 0.5, 1)
    cv2.putText(frame, ts, (WIDTH//2 - tw//2, 24),
        cv2.FONT_HERSHEY_SIMPLEX, 0.5, (140,160,200), 1, cv2.LINE_AA)
    # Right: LIVE / ALERT
    if phase >= 2:
        blink = int(t * FPS) % 14 < 7
        if blink:
            cv2.rectangle(frame, (WIDTH-120, 6), (WIDTH-10, 30), RED, -1)
            cv2.putText(frame, "● ALERT", (WIDTH-112, 23),
                cv2.FONT_HERSHEY_SIMPLEX, 0.5, WHITE, 2, cv2.LINE_AA)
    else:
        cv2.circle(frame, (WIDTH-22, 18), 6, GREEN, -1)
        cv2.putText(frame, "LIVE", (WIDTH-80, 23),
            cv2.FONT_HERSHEY_SIMPLEX, 0.5, GREEN, 1, cv2.LINE_AA)

def draw_alert_banner(frame, t, frame_idx):
    """Full-width alert banner at bottom."""
    blink = frame_idx % 16 < 8
    bar_h = 58
    y0 = HEIGHT - bar_h
    cv2.rectangle(frame, (0, y0), (WIDTH, HEIGHT), (8, 10, 40), -1)
    cv2.rectangle(frame, (0, y0), (WIDTH, y0 + 3), RED, -1)
    if blink:
        cv2.putText(frame, "🚨  ALERT — Abnormal Behaviour Detected",
            (20, y0 + 26), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (80, 80, 255), 2, cv2.LINE_AA)
    cv2.putText(frame, "Cat fighting detected  |  Living Room  |  Severity: CRITICAL",
        (20, y0 + 48), cv2.FONT_HERSHEY_SIMPLEX, 0.48, (160, 160, 230), 1, cv2.LINE_AA)

def draw_confidence_bars(frame, activities, y_start=50):
    """Small activity confidence panel — top right."""
    labels = ["sleeping/sitting", "eating/drinking", "playing/fighting",
              "grooming", "walking", "idle"]
    x0 = WIDTH - 230
    cv2.rectangle(frame, (x0-6, y_start-4), (WIDTH-6, y_start + len(labels)*20 + 6),
                  (10,14,24), -1)
    for i, (lbl, conf) in enumerate(zip(labels, activities)):
        y = y_start + i * 20
        bar_w = int(conf * 180)
        colour = RED if lbl == "playing/fighting" else (60, 80, 120)
        cv2.rectangle(frame, (x0, y), (x0 + bar_w, y + 14), colour, -1)
        cv2.putText(frame, f"{lbl[:16]:<16} {conf:.0%}",
            (x0 + bar_w + 4, y + 11),
            cv2.FONT_HERSHEY_SIMPLEX, 0.32, (160,180,220), 1, cv2.LINE_AA)

# ── Cat position helpers ────────────────────────────────────────────────────

def lerp(a, b, t): return a + (b - a) * t
def ease(t):        return t * t * (3 - 2 * t)  # smoothstep

# Cat 1 (WruWru) — starts calm left, moves towards Cat 2
CAT1_IDLE   = (220, 320, 380, 480)   # x1,y1,x2,y2
CAT1_FIGHT  = (380, 320, 560, 490)

# Cat 2 (Char Kway Teow) — starts calm right, moves towards Cat 1
CAT2_IDLE   = (820, 310, 980, 460)
CAT2_FIGHT  = (600, 310, 780, 470)

# ── Render frames ───────────────────────────────────────────────────────────
print(f"Generating {TOTAL_FRAMES} frames ({DURATION_S}s @ {FPS}fps)…")

for fi in range(TOTAL_FRAMES):
    t = fi / FPS          # seconds
    progress = fi / TOTAL_FRAMES   # 0→1

    # Phase 0: calm (0–4s), Phase 1: approaching (4–7s), Phase 2: fighting (7–15s)
    if t < 4:
        phase = 0
        phase_t = t / 4
    elif t < 7:
        phase = 1
        phase_t = (t - 4) / 3
    else:
        phase = 2
        phase_t = (t - 7) / 8

    # Background — dark room gradient
    frame = np.zeros((HEIGHT, WIDTH, 3), dtype=np.uint8)
    frame[:] = DARK
    # Subtle vignette
    for vy in range(HEIGHT):
        vx_alpha = max(0, 1 - 2 * abs(vy / HEIGHT - 0.5))
        frame[vy] = (frame[vy] * (0.6 + 0.4 * vx_alpha)).astype(np.uint8)

    draw_grid(frame)

    # Simulate a room: floor line, wall texture
    cv2.line(frame, (0, 540), (WIDTH, 540), (35, 42, 58), 2)
    # Cat bed on floor
    cv2.ellipse(frame, (480, 560), (120, 30), 0, 0, 360, (45, 38, 30), -1)
    cv2.ellipse(frame, (480, 560), (120, 30), 0, 0, 360, (60, 50, 40),  2)

    # ── Cat shapes (simplified blobs as placeholders) ────────────────────
    # Cat 1 position
    ep = ease(min(1.0, phase_t))
    if phase == 0:
        c1 = CAT1_IDLE
        c2 = CAT2_IDLE
        shake = 0
    elif phase == 1:
        c1 = tuple(int(lerp(CAT1_IDLE[i], CAT1_FIGHT[i], ep)) for i in range(4))
        c2 = tuple(int(lerp(CAT2_IDLE[i], CAT2_FIGHT[i], ep)) for i in range(4))
        shake = 0
    else:
        c1 = CAT1_FIGHT
        c2 = CAT2_FIGHT
        shake = int(4 * math.sin(t * 18))   # rapid shaking = fighting

    # Draw cat blobs
    def draw_cat_blob(frame, box, shake, colour):
        x1, y1, x2, y2 = box
        cx, cy = (x1+x2)//2 + shake, (y1+y2)//2 + shake//2
        rx, ry = (x2-x1)//2, (y2-y1)//2
        cv2.ellipse(frame, (cx, cy), (rx, ry), 0, 0, 360, colour, -1)
        # Head
        cv2.circle(frame, (cx + rx//2, cy - ry//2), rx//3, colour, -1)
        # Ears
        ear_tip = (cx + rx//2 + rx//4, cy - ry//2 - rx//3 - 8)
        cv2.fillPoly(frame, [np.array([
            (cx + rx//2,       cy - ry//2 - rx//3),
            (cx + rx//2 + rx//3+2, cy - ry//2 - rx//3),
            ear_tip], dtype=np.int32)], colour)

    cat1_colour = (55, 65, 80)    # dark grey cat
    cat2_colour = (90, 60, 35)    # brown cat
    draw_cat_blob(frame, c1, shake, cat1_colour)
    draw_cat_blob(frame, c2, -shake, cat2_colour)

    # ── Bounding boxes ──────────────────────────────────────────────────
    if phase == 0:
        conf1 = 0.91; act1 = "sleeping/sitting"
        conf2 = 0.88; act2 = "sleeping/sitting"
        col1 = GREEN; col2 = GREEN
    elif phase == 1:
        r = ease(phase_t)
        conf1 = 0.91 - r * 0.20; act1 = "walking" if r > 0.5 else "sleeping/sitting"
        conf2 = 0.88 - r * 0.18; act2 = "walking" if r > 0.5 else "sleeping/sitting"
        col1 = GREEN; col2 = GREEN
    else:
        r = ease(min(1.0, phase_t * 2))
        conf1 = 0.74 + r * 0.20; act1 = "playing/fighting"
        conf2 = 0.71 + r * 0.22; act2 = "playing/fighting"
        col1 = RED; col2 = RED

    draw_bbox(frame, *c1, col1, "WruWru", conf1)
    draw_bbox(frame, *c2, col2, "Char Kway Teow", conf2)

    # ── Confidence bars ─────────────────────────────────────────────────
    if phase < 2:
        activities = [0.88, 0.04, 0.02, 0.03, 0.02, 0.01]
    else:
        fight_conf = min(0.95, 0.35 + ease(phase_t) * 0.60)
        activities = [0.02, 0.01, fight_conf, 0.01, 0.01, 0.00]
    draw_confidence_bars(frame, activities, y_start=50)

    # ── HUD ─────────────────────────────────────────────────────────────
    draw_hud_bar(frame, t, phase)

    # ── Alert banner (phase 2 only) ──────────────────────────────────────
    if phase == 2:
        draw_alert_banner(frame, t, fi)

    # ── Scanlines ───────────────────────────────────────────────────────
    draw_scanlines(frame)

    out.write(frame)

    if fi % FPS == 0:
        print(f"  {t:.0f}s / {DURATION_S}s …")

out.release()
print(f"\n✅ Demo clip saved → {OUTPUT_FILE}")
print("   Upload this file to the clips folder or play it directly in your browser.")
