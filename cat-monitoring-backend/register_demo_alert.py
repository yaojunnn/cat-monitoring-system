"""
register_demo_alert.py
Creates a demo alert record in MongoDB pointing to the generated demo clip.
Run ONCE after generate_demo_clip.py.

Usage:
    python register_demo_alert.py
"""

import os, sys, requests
from dotenv import load_dotenv

load_dotenv()

BACKEND = os.getenv("BACKEND_URL", "http://localhost:5000")
CLIP    = "alert_demo_fighting.mp4"

# ── Fetch auth token ──────────────────────────────────────────────────────────
username = input("Enter your CatMon username: ").strip()
password = input("Enter your CatMon password: ").strip()

r = requests.post(f"{BACKEND}/api/auth/login",
                  json={"identifier": username, "password": password})
if r.status_code != 200:
    print(f"Login failed: {r.text}")
    sys.exit(1)

token  = r.json()["token"]
headers = {"Authorization": f"Bearer {token}"}
print("✅ Logged in")

# ── Pick a cat ───────────────────────────────────────────────────────────────
cats_r = requests.get(f"{BACKEND}/api/cats", headers=headers)
cats   = cats_r.json()
if not cats:
    print("No cats found. Add a cat first.")
    sys.exit(1)

print("\nYour cats:")
for i, c in enumerate(cats):
    print(f"  [{i}] {c['name']}")

idx    = int(input("Select cat number: ").strip())
cat    = cats[idx]
cat_id = cat["_id"]
print(f"Using cat: {cat['name']}")

# ── Create the alert with clip reference ─────────────────────────────────────
payload = {
    "catId":    cat_id,
    "type":     "abnormal_behavior",
    "severity": "critical",
    "message":  f"{cat['name']} — Cat fighting detected in Living Room",
    "clipFile": CLIP,
}

ar = requests.post(f"{BACKEND}/api/alerts/demo", headers=headers, json=payload)
if ar.status_code in (200, 201):
    print(f"\n✅ Demo alert created! Open the Alerts tab in CatMon to see it.")
    print(f"   Tap 'View Clip' to play the demo video.")
else:
    # Fallback: use internal monitoring endpoint
    print(f"Demo endpoint not available ({ar.status_code}), trying direct insert…")
    # POST a monitoring event that will trigger alert creation
    cam_r  = requests.get(f"{BACKEND}/api/cameras", headers=headers)
    cameras = cam_r.json() if cam_r.status_code == 200 else []
    cam_id  = cameras[0]["_id"] if cameras else None

    mon_r = requests.post(f"{BACKEND}/api/monitoring", headers=headers, json={
        "catId":      cat_id,
        "cameraId":   cam_id,
        "activity":   "playing/fighting",
        "confidence": 0.94,
        "zone":       "Living Room",
        "posture":    "tense",
        "alertLevel": "critical",
    })
    print(f"Monitoring response: {mon_r.status_code} — {mon_r.text[:200]}")
    print("\nAlert should appear in the app within a few seconds.")
    print(f"The demo clip is at: clips/{CLIP}")
    print("You can open it directly in your browser or VLC for the presentation.")
