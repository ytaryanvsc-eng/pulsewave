# Pulsewave – one container with Node, ffmpeg and yt-dlp.
FROM node:20-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg python3 ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

# yt-dlp changes often to keep up with YouTube – rebuild the image (or run
# `yt-dlp -U` in the container) whenever downloads stop working.
RUN curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
 && chmod a+rx /usr/local/bin/yt-dlp

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY . .

ENV PORT=3000 DOWNLOAD_DIR=/data/downloads DATA_DIR=/data/pulsewave
VOLUME /data
EXPOSE 3000
USER node
RUN mkdir -p /data/downloads /data/pulsewave
CMD ["node", "server.js"]
