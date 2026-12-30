#!/bin/bash
# =============================================================
# Cat Monitoring System – Backend Setup Script
# =============================================================

set -e

echo "============================================"
echo " Cat Monitoring System – Backend Setup"
echo "============================================"

# 1. Copy .env if missing
if [ ! -f ".env" ]; then
  cp .env.example .env
  echo "[OK] Created .env from .env.example"
  echo "     Edit .env to set your MONGODB_URI and other settings."
else
  echo "[SKIP] .env already exists"
fi

# 2. Node.js dependencies
echo ""
echo "[1/3] Installing Node.js dependencies..."
npm install
echo "[OK] Node dependencies installed"

# 3. Python virtual environment
echo ""
echo "[2/3] Setting up Python environment..."

if command -v python3 &>/dev/null; then
  PYTHON=python3
elif command -v python &>/dev/null; then
  PYTHON=python
else
  echo "[WARN] Python not found – skipping behavior dataset processing"
  PYTHON=""
fi

if [ -n "$PYTHON" ]; then
  if [ ! -d "venv" ]; then
    $PYTHON -m venv venv
    echo "[OK] Created Python virtual environment at ./venv"
  else
    echo "[SKIP] venv already exists"
  fi

  if [ -f "venv/bin/activate" ]; then
    source venv/bin/activate
  elif [ -f "venv/Scripts/activate" ]; then
    source venv/Scripts/activate
  fi

  pip install --quiet --upgrade pip
  pip install --quiet -r requirements.txt
  echo "[OK] Python dependencies installed"
fi

# 4. Process behavior dataset
echo ""
echo "[3/3] Processing cat behavior dataset..."

if [ -n "$PYTHON" ]; then
  if [ ! -f "behavior_data.json" ]; then
    echo "  Attempting to load from HuggingFace..."
    echo "  (Run 'huggingface-cli login' first if dataset is gated)"
    $PYTHON dataset_processor.py || echo "  [WARN] Dataset processing failed – backend will use defaults"
  else
    echo "[SKIP] behavior_data.json already exists"
  fi
else
  echo "[SKIP] Python unavailable – backend will use built-in behavior defaults"
fi

echo ""
echo "============================================"
echo " Setup complete!"
echo ""
echo " Start the Node.js server:"
echo "   npm run dev          (development with nodemon)"
echo "   npm start            (production)"
echo ""
echo " Server:    http://localhost:5000"
echo " WebSocket: ws://localhost:5000"
echo " Health:    http://localhost:5000/health"
echo ""
echo " Start the Python AI motion detector:"
echo "   source venv/bin/activate   (Linux/macOS)"
echo "   venv\\Scripts\\activate      (Windows)"
echo "   python motion_detector.py \\"
echo "     --backend http://localhost:5000 \\"
echo "     --token   <JWT from login> \\"
echo "     --source  0              # webcam index or RTSP URL"
echo ""
echo " MJPEG live stream (while detector runs):"
echo "   http://localhost:5001/stream"
echo ""
echo " Retrain the AI model (optional):"
echo "   python prepare_dataset.py  # download Roboflow datasets"
echo "   python train_model.py      # train EfficientNetB0"
echo "   python evaluate.py         # check per-class accuracy"
echo ""
echo " Alert thresholds (override via env vars):"
echo "   ALERT_LAYING_MINUTES=120   ALERT_NO_EAT_HOURS=12"
echo "   ALERT_SCRATCHING_MINUTES=5 ALERT_DISAPPEARED_MINUTES=30"
echo "   ALERT_COOLDOWN_MINUTES=60"
echo "============================================"
