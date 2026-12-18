# Update this digest deliberately, together with a complete image rebuild/rehearsal.
FROM node:24-slim@sha256:2fe369e969550cde8e867afc3fe370b260140cab4a23d467074295b42163d553 AS release-toolchain
WORKDIR /app

# Install the one added runtime package from one reviewed, signed Debian snapshot: a digest-pinned
# base followed by `apt-get update` against the moving mirror is not a reproducible image input.
# `util-linux` (and therefore flock) is already part of this exact base image.
RUN sed -i \
      -e 's|http://deb.debian.org/debian-security|http://snapshot.debian.org/archive/debian-security/20260421T000000Z|' \
      -e 's|http://deb.debian.org/debian|http://snapshot.debian.org/archive/debian/20260421T000000Z|' \
      /etc/apt/sources.list.d/debian.sources && \
    printf 'Acquire::Check-Valid-Until "false";\n' >/etc/apt/apt.conf.d/99systema-snapshot && \
    apt-get update && \
    apt-get install -y --no-install-recommends \
      openssl=3.0.19-1~deb12u2 \
      libssl3=3.0.19-1~deb12u2 && \
    rm -rf /var/lib/apt/lists/*

# The named first stage is also the only supported environment for preparing the host-side sealed
# release. `tools/ops/prepare-release.sh` builds it from an exact archive and runs it by image id.
FROM release-toolchain AS application-build

# The Dockerfile can prove the closed source roster below. Full release exhaustiveness includes
# deliberately omitted host build output and is therefore checked by build-release-image.sh before
# Docker is invoked; do not treat caller-supplied labels as that proof.
ARG SYSTEMA_RELEASE_ID
ARG SYSTEMA_IMAGE_SOURCE_ID
ARG SYSTEMA_VCS_REF
ARG SYSTEMA_SOURCE_DATE_EPOCH
ENV SYSTEMA_RELEASE_ID=$SYSTEMA_RELEASE_ID \
    SYSTEMA_BUILD_ID=$SYSTEMA_VCS_REF \
    SOURCE_DATE_EPOCH=$SYSTEMA_SOURCE_DATE_EPOCH \
    NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json .npmrc ./
RUN npm ci

# Closed image input roster. Do not return to `COPY . .`: the release seal generates an exhaustive
# manifest for precisely these paths, excluding prepared build output and host dependencies.
COPY next-env.d.ts next.config.ts postcss.config.mjs tsconfig.json ./
COPY LICENSE ./LICENSE
COPY third_party/application-image ./third_party/application-image
COPY src ./src
COPY prisma ./prisma
COPY rulesets ./rulesets
COPY records ./records
COPY tools/ops/verify-prisma-engine.sh tools/ops/release-build.sh tools/ops/build-runtime-compliance.mjs ./tools/ops/
COPY tools/catch-up-restored-projection.ts ./tools/catch-up-restored-projection.ts
COPY contracts/tools/forge-v3-proof.mjs ./contracts/tools/forge-v3-proof.mjs
COPY .dockerignore Dockerfile ./
COPY RELEASE.json RELEASE.runtime.sha256 RELEASE.image-source.sha256 RELEASE.sha256 .release-id ./
# Bind every build/runtime source input to the selected sealed release. The full manifest hash
# binds the dedicated image manifest; the latter is then checked against all copied source bytes.
RUN printf '%s' "$SYSTEMA_RELEASE_ID" | grep -Eq '^[0-9a-f]{64}$' && \
    printf '%s' "$SYSTEMA_IMAGE_SOURCE_ID" | grep -Eq '^[0-9a-f]{64}$' && \
    printf '%s' "$SYSTEMA_VCS_REF" | grep -Eq '^[0-9a-f]{40}$' && \
    printf '%s' "$SYSTEMA_SOURCE_DATE_EPOCH" | grep -Eq '^(0|[1-9][0-9]*)$' && \
    test -f RELEASE.sha256 && test -f RELEASE.runtime.sha256 && \
    test -f RELEASE.image-source.sha256 && test -f .release-id && \
    test "$(wc -l < .release-id)" -eq 1 && \
    test "$(cat .release-id)" = "$SYSTEMA_RELEASE_ID" && \
    test "$(sha256sum RELEASE.sha256 | awk '{print $1}')" = "$SYSTEMA_RELEASE_ID" && \
    test "$(node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync("RELEASE.json", "utf8")).gitCommit)')" = "$SYSTEMA_VCS_REF" && \
    test "$(node -e 'process.stdout.write(String(JSON.parse(require("node:fs").readFileSync("RELEASE.json", "utf8")).sourceDateEpoch))')" = "$SYSTEMA_SOURCE_DATE_EPOCH" && \
    test "$(sha256sum RELEASE.image-source.sha256 | awk '{print $1}')" = "$SYSTEMA_IMAGE_SOURCE_ID" && \
    test "$(grep -Ec '^[0-9a-f]{64}  RELEASE\.image-source\.sha256$' RELEASE.sha256)" -eq 1 && \
    expected_image_manifest=$(awk 'substr($0,67) == "RELEASE.image-source.sha256" { print substr($0,1,64) }' RELEASE.sha256) && \
    test "$(sha256sum RELEASE.image-source.sha256 | awk '{print $1}')" = "$expected_image_manifest" && \
    sha256sum --quiet --strict -c RELEASE.image-source.sha256
RUN node ./tools/ops/build-runtime-compliance.mjs --root /app --verify-pruned-features
RUN npx prisma generate
RUN ./tools/ops/verify-prisma-engine.sh
RUN ./tools/ops/release-build.sh

# Preparation normalizes committed source modes, while npm and Next create conventional
# world-readable output inside the image. Audit that effective runtime boundary instead of
# recursively chmod-ing node_modules: changing metadata on tens of thousands of overlay files
# creates a large copy-up layer and makes an otherwise reproducible image needlessly expensive.
# Assignment status preserves a find failure, and the node-user probe below proves the exact
# entrypoint artifacts are usable by the final identity.
RUN bad_dir="$(find -P /app -xdev -type d ! -perm -0005 -print -quit)" && \
    test -z "$bad_dir" && \
    bad_file="$(find -P /app -xdev -type f ! -perm -0004 -print -quit)" && \
    test -z "$bad_file"

# Install only the production dependency closure in an isolated stage. Sharp's optional payload is
# created and removed inside this one RUN, so it is absent from the committed /app tree copied below.
# The final image copies only this cleaned node_modules tree and its closed compliance evidence.
FROM release-toolchain AS runtime-dependencies
COPY package.json package-lock.json .npmrc ./
COPY prisma ./prisma
COPY third_party/application-image ./third_party/application-image
COPY tools/ops/verify-prisma-engine.sh tools/ops/build-runtime-compliance.mjs ./tools/ops/
RUN npm ci --omit=dev && \
    npx prisma generate && \
    ./tools/ops/verify-prisma-engine.sh && \
    node ./tools/ops/build-runtime-compliance.mjs \
      --root /app \
      --output /app/THIRD_PARTY_COMPLIANCE \
      --include-base-notices && \
    test -s THIRD_PARTY_COMPLIANCE/npm-packages.json && \
    test -s THIRD_PARTY_COMPLIANCE/FILES.sha256 && \
    test ! -e node_modules/next/dist/compiled/@vercel/og && \
    test -z "$(find -P node_modules -type f \( -name 'sharp.node' -o -name 'libvips*' \) -print -quit)" && \
    (cd THIRD_PARTY_COMPLIANCE && sha256sum --quiet --strict -c FILES.sha256)
RUN bad_dir="$(find -P /app -xdev -type d ! -perm -0005 -print -quit)" && \
    test -z "$bad_dir" && \
    bad_file="$(find -P /app -xdev -type f ! -perm -0004 -print -quit)" && \
    test -z "$bad_file"

# A later whiteout does not retract bytes from an OCI image's earlier layers. Start the published
# image from the clean toolchain and copy an explicit application roster plus the isolated, already
# cleaned runtime dependencies. Build-only layers are never ancestors of the release image.
FROM release-toolchain AS application
ARG SYSTEMA_RELEASE_ID
ARG SYSTEMA_IMAGE_SOURCE_ID
ARG SYSTEMA_VCS_REF
ARG SYSTEMA_SOURCE_DATE_EPOCH
LABEL org.opencontainers.image.revision=$SYSTEMA_VCS_REF \
      org.systema.release.id=$SYSTEMA_RELEASE_ID \
      org.systema.image-source-manifest=$SYSTEMA_IMAGE_SOURCE_ID \
      org.systema.first-party-license.expression=MIT \
      org.systema.first-party-license.scope=/app/LICENSE \
      org.systema.third-party-compliance.path=/app/THIRD_PARTY_COMPLIANCE
ENV SYSTEMA_RELEASE_ID=$SYSTEMA_RELEASE_ID \
    SYSTEMA_BUILD_ID=$SYSTEMA_VCS_REF \
    SOURCE_DATE_EPOCH=$SYSTEMA_SOURCE_DATE_EPOCH \
    NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0
COPY --from=application-build /app/package.json /app/package-lock.json /app/.npmrc ./
COPY --from=application-build /app/next-env.d.ts /app/next.config.ts /app/postcss.config.mjs /app/tsconfig.json ./
COPY --from=application-build /app/LICENSE ./LICENSE
COPY --from=application-build /app/src ./src
COPY --from=application-build /app/prisma ./prisma
COPY --from=application-build /app/rulesets ./rulesets
COPY --from=application-build /app/records ./records
COPY --from=application-build /app/tools ./tools
COPY --from=application-build /app/contracts ./contracts
COPY --from=application-build /app/.dockerignore /app/Dockerfile ./
COPY --from=application-build /app/RELEASE.json /app/RELEASE.runtime.sha256 /app/RELEASE.image-source.sha256 /app/RELEASE.sha256 /app/.release-id ./
COPY --from=application-build /app/.next ./.next
COPY --from=runtime-dependencies /app/node_modules ./node_modules
COPY --from=runtime-dependencies /app/third_party ./third_party
COPY --from=runtime-dependencies /app/THIRD_PARTY_COMPLIANCE ./THIRD_PARTY_COMPLIANCE

EXPOSE 3000

USER node

RUN test -r package.json && \
    test -r .next/BUILD_ID && \
    test -x node_modules/.bin/next && \
    test -s THIRD_PARTY_COMPLIANCE/npm-packages.json && \
    test ! -e node_modules/next/dist/compiled/@vercel/og && \
    test -z "$(find -P .next -type f -name '*.nft.json' -exec grep -lF '@vercel/og' {} +)" && \
    test -z "$(find -P .next node_modules -type f \( -name 'sharp.node' -o -name 'libvips*' \) -print -quit)" && \
    (cd THIRD_PARTY_COMPLIANCE && sha256sum --quiet --strict -c FILES.sha256) && \
    node -e 'JSON.parse(require("node:fs").readFileSync("package.json", "utf8"))'

# Schema migration is an explicit, separately reviewed release step. Starting or restarting the
# application must not acquire DDL authority or make a deployment's success depend on an implicit
# mutation of its database.
CMD ["npm", "start"]
