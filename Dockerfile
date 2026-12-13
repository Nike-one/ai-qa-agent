# Pinned base: Playwright 1.65.1 on Ubuntu 24.04 (noble), multi-arch index digest.
# Must match the @playwright/test version in package.json.
# Chromium only: Obscura is parked till Obscura 1.x (its prebuilt binary is aarch64-only). See README.
ARG PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579

FROM ${PLAYWRIGHT_IMAGE}
LABEL org.opencontainers.image.title="ai-qa-agent" \
      ai-qa-agent.playwright.version="1.65.1"

WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --no-audit --no-fund && npm cache clean --force
COPY tsconfig.json ./
COPY src ./src
COPY bench ./bench

# Non-root user that ships with the Playwright image.
USER pwuser
ENV HOME=/home/pwuser
CMD ["node", "src/snapshot.ts"]
