# Both stages use Debian slim — single base image, no Alpine/apk DNS issues
#
# `deps` holds the dependency layers, shared by the stages below. The fastembed
# weights no longer hang off it: they come from their own image (see the
# fastembed stage), so no change here can trigger a ~2.7GB re-download.

# Where the baked fastembed weights come from — see the fastembed stage.
ARG FASTEMBED_MODELS_IMAGE=ghcr.io/brx-hashcode/rabotka-fastembed-models:v1

FROM node:22-slim AS deps

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 make g++ && \
    rm -rf /var/lib/apt/lists/* && \
    npm install -g pnpm

# `pnpm-workspace.yaml` is NOT optional here, however little it looks like a
# dependency file. pnpm 11 reads `overrides` and `allowBuilds` from it — a
# `pnpm.overrides` block in package.json is silently ignored — and the lockfile
# records the overrides it was resolved with. Without the file in the build
# context pnpm sees no overrides, the lockfile declares eight, and
# `--frozen-lockfile` refuses:
#
#   ERR_PNPM_LOCKFILE_CONFIG_MISMATCH — the current "overrides" configuration
#   doesn't match the value found in the lockfile
#
# Which is exactly what happened: the overrides moved out of package.json and
# into this file, and this COPY was not updated. Every develop image build
# failed from that commit on, while `pnpm install` kept working locally — the
# file is there.
#
# Same for patches/: pnpm-workspace.yaml's patchedDependencies points into it,
# and --frozen-lockfile fails when a listed patch file is missing.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches ./patches/

# --ignore-scripts skips postinstall (prisma generate) which crashes due to
# a transitive ESM/CJS conflict in @prisma/dev bundled with prisma@7.x.
# Note it also skips puppeteer's own postinstall, so no Chromium is downloaded
# here — the final stage installs Debian's chromium instead (see below).
# PUPPETEER_SKIP_DOWNLOAD makes that explicit, so dropping --ignore-scripts
# later can't silently start bundling a second ~400MB browser.
ENV PUPPETEER_SKIP_DOWNLOAD=true
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts

# Rebuild native addons skipped by --ignore-scripts
RUN pnpm rebuild sharp better-sqlite3

FROM deps AS builder

# Copy prisma schema before generating client
COPY prisma ./prisma/

# Generate Prisma client explicitly
RUN pnpm exec prisma generate

COPY . .

# `nest build` type-checks the whole app; it outgrew Node's default ~2 GB heap
# (develop deploy of 2026-12-08 died "JavaScript heap out of memory"). The CI
# runner has room; the API's own runtime limit is set further down.
RUN NODE_OPTIONS="--max-old-space-size=4096" pnpm run build

# ─── fastembed target — the ONNX weights, baked ───────────────────────────────
#
# These used to be downloaded at container start into a named volume. That cost
# a production incident: the volume outlived the image, `useradd -r` handed the
# runtime user a different uid on a later build, and the first WhatsApp message
# to need the model hit EACCES mid-download — inside the reply budget, in the
# process serving HTTP.
#
# Baking them removes the volume, the uid coupling, the start-up race between
# api and queue-worker, and the lazy download itself. A layer is content-
# addressed, so the registry verifies it: the truncated-tarball failure mode
# cannot survive a pull.
#
# The weights come from a dedicated image, not from the network. fastembed's
# download source (storage.googleapis.com/qdrant-fastembed) started answering
# 403, and since this stage used to be rooted at `deps`, any change to
# package.json — even the version number — re-ran the download and failed the
# build. `rabotka-fastembed-models` holds the exact /opt/fastembed of the last
# good image, so embeddings stay byte-identical to what is already indexed.
# Bump FASTEMBED_MODELS_IMAGE only together with a re-index.
FROM ${FASTEMBED_MODELS_IMAGE} AS fastembed-models

FROM node:22-slim AS fastembed

COPY --from=fastembed-models /opt/fastembed /opt/fastembed

# Fail the BUILD if the models image is incomplete rather than shipping it —
# the same checks that used to guard the download.
RUN set -eu; \
    for model in fast-bge-small-en-v1.5 prithivida_Splade_PP_en_v1 fast-multilingual-e5-large; do \
      test -f "/opt/fastembed/$model/tokenizer.json" || { echo "FATAL: $model has no tokenizer.json"; exit 1; }; \
      test -f "/opt/fastembed/$model/config.json"    || { echo "FATAL: $model has no config.json"; exit 1; }; \
    done; \
    test -f /opt/fastembed/fast-multilingual-e5-large/model.onnx_data \
      || { echo "FATAL: e5-large weights missing"; exit 1; }; \
    test -z "$(find /opt/fastembed -name '*.tar.gz' -print -quit)" \
      || { echo "FATAL: an undeleted archive means extraction did not finish"; exit 1; }; \
    du -sh /opt/fastembed

# ─── api target — slim, no LibreOffice ────────────────────────────────────────
FROM node:22-slim AS api

WORKDIR /app

# chromium is what puppeteer drives to render the CV PDF (resume.service) and
# as the docx->pdf fallback (document.service). Installing Debian's package
# pulls in every shared library Chromium needs, which is why it is preferred
# over downloading a browser and hand-listing libnss3/libgbm1/etc.
RUN apt-get update && apt-get install -y --no-install-recommends \
        curl \
        tini \
        postgresql-client \
        chromium \
        libreoffice-writer \
        qpdf \
        fonts-liberation \
        fonts-dejavu-core \
        fonts-noto-core \
        fontconfig && \
    fc-cache -f && \
    rm -rf /var/lib/apt/lists/* && \
    npm install -g pnpm && \
    groupadd -r -g 10001 nestjs && \
    useradd -r -u 10001 -g nestjs nestjs && \
    mkdir -p /home/nestjs/.local/share/pnpm

# ─── ORDER MATTERS HERE, AND IT IS NOT COSMETIC ──────────────────────────────
#
# Layers are ordered from NEVER-CHANGES to CHANGES-EVERY-COMMIT, because a layer
# inherits the invalidation of everything above it.
#
# The embedders (2.4 GB) used to sit BELOW `dist`. Every commit changed `dist`,
# which re-materialised the 2.4 GB layer with a fresh digest, and the VPS
# re-pulled all of it on every deploy — for files that had not changed since the
# model was pinned. A measured deploy showed 2 layers reused against 12 pulled,
# and the pull needed three attempts because a single layer outlived the 300s
# window twice. Moving this COPY up is the whole fix.
#
# Chowned on copy, never with a later `chown -R`: changing a file's owner
# rewrites it into a new layer, so `chown -R` on a directory duplicates it at
# full size.

# 2.4 GB, and stable until the pinned model versions change.
COPY --from=fastembed --chown=nestjs:nestjs /opt/fastembed /opt/fastembed

# Tiny and near-static, but above `dist` for the same reason.
COPY scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh && \
    chmod +x /usr/local/bin/docker-entrypoint.sh

COPY --chown=nestjs:nestjs package.json pnpm-lock.yaml tsconfig.json nest-cli.json prisma.config.ts ./

# Moves only when the lockfile does.
COPY --from=builder --chown=nestjs:nestjs /app/node_modules ./node_modules

COPY --from=builder --chown=nestjs:nestjs /app/public ./public
COPY --from=builder --chown=nestjs:nestjs /app/prisma ./prisma
COPY --from=builder --chown=nestjs:nestjs /app/assets ./assets
# Maintenance scripts (pnpm portfolio:backfill-slugs, …).
#
# NOTE: 16 of these import from `../src/...`, which is NOT copied into this
# image, so those aliases fail here with MODULE_NOT_FOUND however they are
# invoked — `wa:test-reminders` and the vova CLIs among them. Anything that has
# to run in production belongs in `dist` as its own entry point; see
# `dist/src/modules/rag/retrieval/ingest.cli.js`.
COPY --from=builder --chown=nestjs:nestjs /app/scripts ./scripts

# LAST: the only thing that changes on an ordinary commit.
COPY --from=builder --chown=nestjs:nestjs /app/dist ./dist

# The corpus reaches `dist` through a nest-cli asset rule, not through tsc, so
# nothing in the build fails if that rule is dropped or if .dockerignore starts
# matching `**/*.md` — the assistant would simply answer from nothing. Assert it.
RUN test "$(find dist/src/modules/rag/retrieval/corpus -name '*.md' | wc -l)" -gt 15 \
    || { echo "FATAL: help corpus missing from dist"; exit 1; }

ENV NODE_ENV=production \
    CI=true \
    PORT=3000 \
    NODE_OPTIONS="--max-old-space-size=2048" \
    PNPM_HOME="/home/nestjs/.local/share/pnpm" \
    HOME=/tmp \
    SAL_USE_VCLPLUGIN=svp \
    DISPLAY="" \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    PUPPETEER_SKIP_DOWNLOAD=true \
    FASTEMBED_CACHE_DIR=/opt/fastembed

# `/app` is chowned by each COPY above. A `chown -R /app` here rewrote every
# file's metadata, and a metadata change copies the file into the new layer —
# so this line used to add a second full-size copy of node_modules and dist to
# the image. `/home/nestjs` is created empty by the base stage and is cheap.
RUN chown -R nestjs:nestjs /home/nestjs

USER nestjs

EXPOSE 3000

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]

CMD ["node", "dist/src/main"]

# ─── worker target — includes LibreOffice for PDF generation ──────────────────
FROM node:22-bookworm-slim AS worker

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
        tini \
        postgresql-client \
        libreoffice-writer \
        qpdf \
        fonts-liberation \
        fonts-dejavu-core \
        fonts-noto-core \
        fontconfig && \
    fc-cache -f && \
    rm -rf /var/lib/apt/lists/* && \
    npm install -g pnpm

# LibreOffice needs a writable home when running as non-root
ENV HOME=/tmp \
    SAL_USE_VCLPLUGIN=svp \
    DISPLAY=""

RUN groupadd -r nestjs && \
    useradd -r -g nestjs nestjs && \
    mkdir -p /home/nestjs/.local/share/pnpm

# Même ordonnancement que l'étage `api` : du plus stable au plus volatil, et
# l'appartenance posée par chaque COPY plutôt que par un `chown -R` final.
# Cet étage ne contient aucun modèle, donc l'enjeu est `node_modules` et non
# 2,4 Go — mais un `chown -R /app` en dupliquait quand même la totalité.

# Quasi jamais.
COPY scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh && \
    chmod +x /usr/local/bin/docker-entrypoint.sh

COPY --chown=nestjs:nestjs package.json pnpm-lock.yaml tsconfig.json nest-cli.json prisma.config.ts ./

# Bouge avec le lockfile.
COPY --from=builder --chown=nestjs:nestjs /app/node_modules ./node_modules

COPY --from=builder --chown=nestjs:nestjs /app/public ./public
COPY --from=builder --chown=nestjs:nestjs /app/prisma ./prisma
COPY --from=builder --chown=nestjs:nestjs /app/assets ./assets
# Maintenance scripts (pnpm portfolio:backfill-slugs, wa:test-reminders, …).
# Without this the package.json aliases resolve and then fail on a missing file,
# because only scripts/docker-entrypoint.sh reached the image — and it lands in
# /usr/local/bin, not /app/scripts. tsx and the Prisma client are already here,
# so the .ts sources run as-is.
COPY --from=builder --chown=nestjs:nestjs /app/scripts ./scripts

# EN DERNIER : la seule chose qui change à chaque commit.
COPY --from=builder --chown=nestjs:nestjs /app/dist ./dist

# 512 MB heap — leaves headroom for LibreOffice within the 700 MB compose cap
ENV NODE_ENV=production \
    CI=true \
    PORT=3000 \
    NODE_OPTIONS="--max-old-space-size=512" \
    PNPM_HOME="/home/nestjs/.local/share/pnpm" \
    FASTEMBED_CACHE_DIR=/var/cache/fastembed \
    FASTEMBED_MODEL_VERSION=v1

# `/app` est chowné par chaque COPY ci-dessus. Le `chown -R /app` qui était ici
# réécrivait les métadonnées de chaque fichier, et une métadonnée modifiée
# recopie le fichier dans la nouvelle couche — soit un second exemplaire complet
# de node_modules. Restent le home et le cache, tous deux créés vides.
RUN mkdir -p /var/cache/fastembed && \
    chown -R nestjs:nestjs /home/nestjs /var/cache/fastembed

USER nestjs

EXPOSE 3000

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]

CMD ["node", "dist/src/worker"]

# ─── production — kept as default target for backwards compatibility ───────────
FROM api AS production
