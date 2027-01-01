# Debian rather than Alpine: the AI libraries have no Alpine builds
FROM node:20-bookworm-slim

# python3: camera_manager.py | ffmpeg: alert clips | libgl1, libglib2.0-0: OpenCV
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-venv ffmpeg libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install dependencies first (cached layers)
COPY requirements-docker.txt ./
RUN python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir -r requirements-docker.txt
ENV PATH="/opt/venv/bin:$PATH" PYTHONUNBUFFERED=1 YOLO_CONFIG_DIR=/tmp

COPY package*.json ./
RUN npm ci --omit=dev

# AI detection, started by the server
COPY camera_manager.py motion_detector.py cat_activity_model_best.tflite yolov8n.pt ./

# Copy source
COPY server-with-behavior.js vision-analyzer.js fcm.js ./
# Includes behavior_data.json when it exists
COPY *.json ./

EXPOSE 5000

CMD ["node", "server-with-behavior.js"]
