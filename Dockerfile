# Pinned base: Playwright 1.65.1 on Ubuntu 24.04 (noble), multi-arch index digest.
# Must match the @playwright/test version in package.json.
ARG PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579

# ---- Stage 1: fetch the prebuilt Obscura release and verify its checksum ----
FROM ${PLAYWRIGHT_IMAGE} AS obscura
# v0.2.7 = commit 0ecc41770da5c5300227dd83a15bfa1e5100d5d4
ARG OBSCURA_VERSION=v0.2.7
ARG OBSCURA_ASSET=obscura-aarch64-linux.tar.gz
ARG OBSCURA_SHA256=4ee0aeeb38fa8bb2cb004ba104abe1c79f1bdfd02f51672c694e8234a5ae0e5c
RUN set -eux; \
    curl -fsSL -o /tmp/obscura.tar.gz \
      "https://github.com/h4ckf0r0day/obscura/releases/download/${OBSCURA_VERSION}/${OBSCURA_ASSET}"; \
    echo "${OBSCURA_SHA256}  /tmp/obscura.tar.gz" | sha256sum -c -; \
    mkdir /out; \
    tar -xzf /tmp/obscura.tar.gz -C /out obscura; \
    /out/obscura --version

# ---- Stage 2: Playwright runtime (Chromium kept as fallback) + Obscura binary ----
FROM ${PLAYWRIGHT_IMAGE}
ARG OBSCURA_VERSION=v0.2.7
LABEL org.opencontainers.image.title="ai-qa-agent" \
      ai-qa-agent.obscura.version="${OBSCURA_VERSION}" \
      ai-qa-agent.playwright.version="1.65.1"
COPY --from=obscura /out/obscura /usr/local/bin/obscura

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
