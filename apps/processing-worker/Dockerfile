# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

ARG RUST_IMAGE=rust:1.98.1-trixie@sha256:a8a5f0a1e5fe7dfe1d352591e4a1c7dd2c08fd70475cae872cf3458ba0df0546
ARG RUNTIME_IMAGE=gcr.io/distroless/cc-debian13:latest@sha256:d3060f1f46d2e4b2e11b5dfc1244df4402ec9f3e3cc2ecca5eae6bd1ee76890a
ARG DIAGNOSTICS_IMAGE=gcr.io/distroless/cc-debian13:debug-nonroot@sha256:c366020d90478ea2a9deee4bc99aac7517a43728d717cf3b5e1c9b61a996b68f

FROM ${DIAGNOSTICS_IMAGE} AS diagnostics
USER 0:0
SHELL ["/busybox/sh", "-c"]
# Expose only the read-only incident-response applet names the runtime contract permits.
# This narrows the supported command inventory; it is not an authorization boundary.
RUN mkdir -p /momo-toolbox \
  && cp /busybox/busybox /momo-toolbox/.momo-tool \
  && for tool in \
    ps free pgrep top pmap ip netstat nc \
    df du find stat ls cat grep sed awk sort cut tr wc xargs \
    tail head date sha256sum id hostname uname env printenv \
    readlink realpath timeout uptime sleep \
  ; do ln /momo-toolbox/.momo-tool "/momo-toolbox/${tool}"; done \
  && ! /busybox/grep -Eq '(^momo:|^[^:]*:[^:]*:10001:)' /etc/passwd \
  && ! /busybox/grep -Eq '(^momo:|^[^:]*:[^:]*:10001:)' /etc/group \
  && printf '%s\n' 'momo:x:10001:10001::/nonexistent:/sbin/nologin' >> /etc/passwd \
  && printf '%s\n' 'momo:x:10001:' >> /etc/group

FROM ${RUST_IMAGE} AS native-builder
ARG TESSERACT_VERSION=5.5.5
ARG TESSERACT_SHA256=b02cf6f37cfc95be5bf7e4b2d39e51997b1ac41f7beb4e2bd16777bb67561c79
ENV LD_LIBRARY_PATH="/opt/tesseract/lib"
ENV PATH="/opt/tesseract/bin:${PATH}"
ENV PKG_CONFIG_PATH="/opt/tesseract/lib/pkgconfig"
WORKDIR /tmp/runtime-debs
RUN set -eu; \
  apt-get update; \
  apt-get install -y --no-install-recommends ca-certificates libc6; \
  apt-get install -y --no-install-recommends \
    clang \
    cmake \
    curl \
    libarchive-dev \
    libcairo2-dev \
    libclang-dev \
    libcurl4-openssl-dev \
    libicu-dev \
    libleptonica-dev \
    libpango1.0-dev \
    libssl-dev \
    ninja-build \
    openssl \
    pax-utils \
    pkg-config; \
  inventory=/opt/runtime-debs/var/lib/dpkg/status.d; \
  mkdir -p "$inventory"; \
  for package in libc6 libssl3t64; do \
    version="$(dpkg-query --show --showformat='${Version}' "$package")"; \
    apt-get download "$package=$version"; \
    set -- "$package"_*.deb; \
    dpkg-deb --extract "$1" /opt/runtime-debs; \
    dpkg-deb --field "$1" > "$inventory/$package"; \
    dpkg-deb --control "$1" "$package-control"; \
    cp "$package-control/md5sums" "$inventory/$package.md5sums"; \
  done; \
  rm -rf /tmp/runtime-debs /var/lib/apt/lists/*
WORKDIR /tmp/tesseract-build
RUN curl -fsSL -o /tmp/tesseract.tar.gz \
    "https://github.com/tesseract-ocr/tesseract/archive/refs/tags/${TESSERACT_VERSION}.tar.gz" \
  && echo "${TESSERACT_SHA256}  /tmp/tesseract.tar.gz" | sha256sum -c - \
  && tar -xzf /tmp/tesseract.tar.gz --strip-components=1 -C /tmp/tesseract-build \
  && rm -f /tmp/tesseract.tar.gz \
  && cmake -S /tmp/tesseract-build -B /tmp/tesseract-cmake \
    -G Ninja \
    -DBUILD_SHARED_LIBS=ON \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
    -DCMAKE_INSTALL_PREFIX=/opt/tesseract \
    -DBUILD_TRAINING_TOOLS=OFF \
    -DBUILD_TESTS=OFF \
  && cmake --build /tmp/tesseract-cmake --parallel \
  && cmake --install /tmp/tesseract-cmake \
  && tesseract --version | grep "tesseract ${TESSERACT_VERSION}"

FROM native-builder AS tessdata
ARG TESSDATA_REF=87416418657359cb625c412a48b6e1d6d41c29bd
ARG TESSDATA_ENG_SHA256=7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2
ARG TESSDATA_JPN_SHA256=1f5de9236d2e85f5fdf4b3c500f2d4926f8d9449f28f5394472d9e8d83b91b4d
WORKDIR /tessdata
RUN set -eu; \
  for lang in eng jpn; do \
    curl -fsSL --retry 3 --connect-timeout 10 --max-time 60 --retry-max-time 120 \
      "https://github.com/tesseract-ocr/tessdata_fast/raw/${TESSDATA_REF}/${lang}.traineddata" \
      -o "${lang}.traineddata"; \
    case "${lang}" in \
      eng) expected="${TESSDATA_ENG_SHA256}" ;; \
      jpn) expected="${TESSDATA_JPN_SHA256}" ;; \
      *) exit 1 ;; \
    esac; \
    echo "${expected}  ${lang}.traineddata" | sha256sum -c -; \
  done

FROM native-builder AS source
WORKDIR /workspace/apps/processing-worker
COPY apps/processing-worker/Cargo.toml apps/processing-worker/Cargo.lock ./
COPY apps/processing-worker/crates/analysis-core/Cargo.toml crates/analysis-core/Cargo.toml
COPY apps/processing-worker/crates/analysis-core/src crates/analysis-core/src
COPY apps/processing-worker/crates/notifications/Cargo.toml crates/notifications/Cargo.toml
COPY apps/processing-worker/crates/notifications/src crates/notifications/src
COPY apps/processing-worker/crates/ocr/Cargo.toml crates/ocr/Cargo.toml
COPY apps/processing-worker/crates/ocr/src crates/ocr/src
COPY apps/processing-worker/src src

FROM source AS builder
# Distroless Debian 13 links /lib to /usr/lib. Stage both images under /usr/lib
# so COPY preserves that link and the library names reported by lddtree.
RUN --mount=type=cache,id=analysis-cargo-registry,target=/usr/local/cargo/registry,sharing=locked \
  --mount=type=cache,id=analysis-cargo-git,target=/usr/local/cargo/git,sharing=locked \
  --mount=type=cache,id=analysis-target-trixie,target=/workspace/apps/processing-worker/target,sharing=locked \
  cargo build --locked --release \
  && install -d -m 0755 /tmp/runtime-root/usr/local/bin \
  && install -m 0755 \
    target/release/momo-processing-worker \
    /tmp/runtime-root/usr/local/bin/momo-processing-worker \
  && ln -s momo-processing-worker /tmp/runtime-root/usr/local/bin/momo-analysis \
  && install -d -m 0700 /tmp/runtime-root/var/lib/momo-analysis \
  && for executable in \
    /tmp/runtime-root/usr/local/bin/momo-processing-worker \
    /bin/dash \
    /usr/bin/getent \
    /usr/bin/openssl \
  ; do \
    lddtree -l "${executable}"; \
  done \
    | sed 's|^/lib/|/usr/lib/|' \
    | grep -E '^/(usr/lib|opt/tesseract/lib)/' \
    | sort -u \
    > /tmp/runtime-libraries \
  && while IFS= read -r library; do \
    cp -L --parents "${library}" /tmp/runtime-root; \
  done < /tmp/runtime-libraries

# Compile E2E tests directly from the shared source and native dependencies, without building
# production release binaries or collecting their runtime libraries. The default target below
# remains the production runtime and never contains fixture controls or a test executable.
FROM source AS e2e-test-builder
COPY docs/schemas /workspace/docs/schemas
COPY apps/processing-worker/testdata /workspace/apps/processing-worker/testdata
RUN --mount=type=cache,id=analysis-cargo-registry,target=/usr/local/cargo/registry,sharing=locked \
  --mount=type=cache,id=analysis-cargo-git,target=/usr/local/cargo/git,sharing=locked \
  --mount=type=cache,id=analysis-target-trixie,target=/workspace/apps/processing-worker/target,sharing=locked \
  cargo test --locked --lib --no-run --message-format=json > /tmp/momo-test-build.json \
  && install -d -m 0755 /tmp/e2e-root/usr/local/bin \
  && python3 -c "import json,pathlib,shutil; rows=[json.loads(line) for line in pathlib.Path('/tmp/momo-test-build.json').read_text().splitlines()]; executable=next(row['executable'] for row in rows if row.get('reason')=='compiler-artifact' and row.get('executable') and row['target']['name']=='momo_processing_worker'); shutil.copy2(executable,'/tmp/e2e-root/usr/local/bin/mom24-worker-test')" \
  && strip --strip-debug /tmp/e2e-root/usr/local/bin/mom24-worker-test \
  && lddtree -l /tmp/e2e-root/usr/local/bin/mom24-worker-test > /tmp/e2e-libraries \
  && sed -i 's|^/lib/|/usr/lib/|' /tmp/e2e-libraries \
  && while IFS= read -r library; do \
    case "${library}" in \
      /usr/lib/*|/opt/tesseract/lib/*) cp -L --parents "${library}" /tmp/e2e-root || exit 1 ;; \
    esac; \
  done < /tmp/e2e-libraries \
  && cp -R --parents /workspace/docs/schemas /workspace/apps/processing-worker/testdata /tmp/e2e-root

# System E2E transfers this image between jobs. Keep only the test executable, its dynamic
# libraries, and the checked-in inputs the tests resolve from the source tree; the Rust
# toolchain and native build tree are not needed to run it.
FROM ${RUNTIME_IMAGE} AS e2e-test
ENV LD_LIBRARY_PATH="/opt/tesseract/lib"
COPY --from=e2e-test-builder /tmp/e2e-root/ /
COPY --from=native-builder /opt/runtime-debs/ /
ENTRYPOINT ["/usr/local/bin/mom24-worker-test"]

FROM ${RUNTIME_IMAGE} AS runtime
# Distroless's bundled roots can lag the Debian security update used by the builder.
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
ENV PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/momo-toolbox"
ENV LD_LIBRARY_PATH="/opt/tesseract/lib"
ENV TESSDATA_PREFIX="/usr/share/tesseract-ocr/5/tessdata"
COPY --from=diagnostics /momo-toolbox /momo-toolbox
# Keep the service identity resolvable by runtimes that launch the OCI user by name.
COPY --from=diagnostics /etc/passwd /etc/passwd
COPY --from=diagnostics /etc/group /etc/group
# BusyBox `sh` can rewrite argv[0] and dispatch hidden applets. A separate POSIX shell keeps the
# supported toolbox surface enforceable while still allowing `fly ssh console` access.
COPY --from=builder --chmod=0755 /bin/dash /momo-toolbox/sh
COPY --from=builder /tmp/runtime-root/ /
# Keep the glibc and OpenSSL files together with their Distroless package metadata.
COPY --from=native-builder /opt/runtime-debs/ /
# Copy the parent last so the prepared child directory remains an archive entry whose 0700 mode and
# service ownership cannot be replaced by the root-owned dynamic-library closure above. Copying the
# empty directory's contents directly produced builder-dependent destination permissions because the
# destination directory itself had to be created during the copy.
COPY --from=builder --chown=momo:momo /tmp/runtime-root/var/lib /var/lib
COPY --from=tessdata /tessdata/ /usr/share/tesseract-ocr/5/tessdata/
COPY --from=builder --chmod=0755 /usr/bin/getent /usr/bin/openssl /usr/bin/
WORKDIR /var/lib/momo-analysis
# Root exists only to prepare the fixed cgroup and delegate cgroup.procs. The bootstrap permanently
# drops supplementary groups and all real/effective/saved IDs before re-execing the worker.
# This exception follows the bootstrap contract, not a calendar deadline. Remove it when startup
# no longer needs root; processing-worker-image-smoke.sh checks the bootstrap entrypoint.
# trivy:ignore:AVD-DS-0002
USER 0:0
CMD ["/usr/local/bin/momo-processing-worker", "bootstrap", "--", "worker"]
