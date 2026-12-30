FROM node:20-alpine

WORKDIR /app

# Install dependencies first (cached layer)
COPY package*.json ./
RUN npm ci --omit=dev

# Copy source
COPY server-with-behavior.js vision-analyzer.js fcm.js ./
# Includes behavior_data.json when it exists
COPY *.json ./

EXPOSE 5000

CMD ["node", "server-with-behavior.js"]
