# syntax=docker/dockerfile:1
FROM node:20-bookworm AS dependencies

WORKDIR /usr/src/app/new-bot

COPY new-bot/package.json new-bot/package-lock.json ./
RUN npm pkg delete scripts.prepare && npm ci --no-audit --no-fund

FROM dependencies AS runtime-dependencies
# Drop coverage data, GIF test fixtures, a browser bundle, and Canvas debug symbols.
RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund && \
    rm -rf node_modules/fluent-ffmpeg/coverage \
           node_modules/gifwrap/test \
           node_modules/jimp/browser && \
    find node_modules/canvas/build/Release -maxdepth 1 -type f -name '*.so.*' \
      -exec strip --strip-debug {} +

FROM dependencies AS build
COPY new-bot/tsconfig.json ./
COPY new-bot/src ./src
COPY new-bot/dashboard ./dashboard
RUN npm run build && npm test

FROM node:20-bookworm AS yt-dlp
RUN curl -fL --retry 5 --retry-all-errors \
      https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux \
      -o /usr/local/bin/yt-dlp && \
    chmod a+rx /usr/local/bin/yt-dlp && \
    touch -d @0 /usr/local/bin/yt-dlp

FROM node:20-bookworm-slim

# Refresh Debian packages on the first CI build of each UTC month.
ARG APT_REFRESH_MONTH
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
      ca-certificates ffmpeg \
      libcairo2 libpango-1.0-0 libpangocairo-1.0-0 \
      libjpeg62-turbo libgif7 librsvg2-2 && \
    rm -rf /var/lib/apt/lists/*

ENV YTDLP_PATH=/usr/local/bin/yt-dlp

WORKDIR /usr/src/app/new-bot

COPY --link --from=runtime-dependencies /usr/src/app/new-bot/node_modules ./node_modules
COPY --link --from=yt-dlp /usr/local/bin/yt-dlp /usr/local/bin/yt-dlp
COPY --link new-bot/package.json ./
COPY --link new-bot/locales ./locales
COPY --link new-bot/dashboard ./dashboard
COPY --link haarcascade_frontalcatface_extended.xml ../haarcascade_frontalcatface_extended.xml
COPY --link --from=build /usr/src/app/new-bot/build ./build

# Catch missing native libraries and runtime tools during the image build.
RUN node -e "const { createCanvas, loadImage } = require('canvas'); loadImage(createCanvas(2, 2).toBuffer('image/jpeg')).then((image) => process.exit(image.width === 2 ? 0 : 1), () => process.exit(1))" && \
    node --input-type=module -e "const { i18n } = await import('#root/bot/i18n.js'); if (!i18n.locales.includes('ru')) process.exit(1)" && \
    ffmpeg -hide_banner -version >/dev/null && \
    ffprobe -hide_banner -version >/dev/null && \
    timeout 120 node --test build/src/bot/helpers/video-upload-options.test.js && \
    yt-dlp --version >/dev/null && \
    test -s locales/ru.ftl && \
    test -s ../haarcascade_frontalcatface_extended.xml

EXPOSE 3000

# Commit shown on the dashboard. Last, so that it does not spoil the cache.
ARG APP_VERSION=local
ENV APP_VERSION=$APP_VERSION

CMD ["node", "-r", "dotenv/config", "-r", "newrelic", "build/src/main.js"]
