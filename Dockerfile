# syntax=docker/dockerfile:1

ARG NODE_IMAGE=docker.io/library/node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
ARG GO_IMAGE=docker.io/library/golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa
ARG RUNTIME_IMAGE=gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5

# ------------------------------------------------------------------------------
# Stage 1: Build frontend assets natively on the build host architecture
# ------------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS web-builder

WORKDIR /src/web
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    NPM_CONFIG_UPDATE_NOTIFIER=false

# Install dependencies first so source edits do not invalidate npm ci.
COPY web/package.json web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund --ignore-scripts

# Copy frontend sources and build static assets into /src/web/dist.
COPY web/index.html web/tsconfig.json web/vite.config.ts ./
COPY web/public ./public
COPY web/src ./src
ARG VERSION="dev"
RUN FSPLIT_APP_VERSION="${VERSION}" npm run build && rm -f dist/.gitkeep

# ------------------------------------------------------------------------------
# Stage 2: Cross-compile static Go binary (CGO-free) with embedded frontend
# ------------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS go-builder

ARG TARGETOS
ARG TARGETARCH
COPY scripts/collect-go-licenses.sh ./scripts/collect-go-licenses.sh
WORKDIR /src

# Download Go modules first for optimal layer caching.
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod \
    go mod download

# Copy backend sources and compiled frontend assets embedded via web/embed.go.
COPY cmd ./cmd
COPY internal ./internal
COPY web/embed.go ./web/embed.go
COPY --from=web-builder /src/web/dist ./web/dist

# Build a static, stripped, reproducible binary for the target architecture.
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS="${TARGETOS}" GOARCH="${TARGETARCH}" \
    go build \
      -trimpath \
      -buildvcs=false \
      -ldflags="-s -w" \
      -o /out/fsplit \
      ./cmd/fsplit

# Collect third-party licenses
COPY scripts/collect-go-licenses.sh ./scripts/collect-go-licenses.sh
RUN CGO_ENABLED=0 sh ./scripts/collect-go-licenses.sh /out/THIRD_PARTY_NOTICES_GO.txt

# Prepare least-privilege directory layout for the distroless runtime stage.
# /app is root-owned (0755); /app/data is writable only by nonroot (65532:65532, 0750).
RUN mkdir -p /out/app/data \
 && chmod 0755 /out/app \
 && chmod 0750 /out/app/data \
 && chown 65532:65532 /out/app/data

# ------------------------------------------------------------------------------
# Stage 3: Minimal, hardened distroless runtime image (non-root, no shell)
# ------------------------------------------------------------------------------
FROM ${RUNTIME_IMAGE} AS runtime

WORKDIR /app

COPY --from=go-builder --chmod=0555 /out/fsplit /usr/local/bin/fsplit
COPY --from=go-builder /out/app /app

COPY --chmod=0644 LICENSE /usr/share/licenses/fsplit/LICENSE
COPY --from=go-builder /out/THIRD_PARTY_NOTICES_GO.txt /usr/share/licenses/fsplit/THIRD_PARTY_NOTICES_GO.txt
COPY --from=web-builder /src/web/dist/THIRD_PARTY_NOTICES.txt /usr/share/licenses/fsplit/THIRD_PARTY_NOTICES_WEB.txt

USER 65532:65532

EXPOSE 8080/tcp
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/usr/local/bin/fsplit", "-healthcheck"]

ARG VERSION="dev"
ARG REVISION=""
ARG CREATED=""

LABEL org.opencontainers.image.title="fsplit" \
      org.opencontainers.image.description="Privacy-first, offline-capable, end-to-end encrypted bill splitting app" \
      org.opencontainers.image.url="https://github.com/thurse93/fsplit" \
      org.opencontainers.image.source="https://github.com/thurse93/fsplit" \
      org.opencontainers.image.documentation="https://github.com/thurse93/fsplit#readme" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.vendor="thurse93" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.created="${CREATED}"

ENTRYPOINT ["/usr/local/bin/fsplit"]