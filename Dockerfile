# node:24.18.0-alpine3.24 == lts-alpine
FROM node:26.13.1-alpine3.24@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS builder

WORKDIR /app

RUN apk add --no-cache python3 make g++ gcompat

COPY package.json package-lock.json ./

RUN npm ci --omit=optional; \
    npm cache clean --force; \
    # Remove unused bs-platform binaries and artifacts
    rm -rf \
        node_modules/bs-platform/darwin \
        node_modules/bs-platform/win32 \
        node_modules/bs-platform/freebsd \
        node_modules/bs-platform/vendor \
        node_modules/bs-platform/lib/4.06.1 \
        node_modules/bs-platform/lib/es6 \
        .bs .bsb_md5 .bsdeps_js \
        src/.bs src/.bsb_md5 src/.bsdeps_js; \
    # Strip debug symbols
    strip --strip-all node_modules/bs-platform/linux/bsb.exe; \
    strip --strip-all node_modules/bs-platform/linux/bsc.exe; \
    strip --strip-all node_modules/bs-platform/linux/ninja.exe; \
    # Delete unused source files
    find node_modules/bs-platform/lib/ocaml -type f \( -name "*.cmt" -o -name "*.cmti" -o -name "*.ml" -o -name "*.mli" \) -delete; \
    find . -type f \( -name "*.cmi" -o -name "*.cmj" -o -name "*.cma" -o -name "*.mlast" -o -name "*.mliast" \) -delete; \
    true

# bin/trace-lines.js reads each variable's type from the compiler's .cmt file with
# rescript-vscode's analysis tool. Release 1.1.3 was built for bs-platform 8 and 9.
RUN wget -q -O /tmp/rescript-vscode.vsix https://github.com/rescript-lang/rescript-vscode/releases/download/1.1.3/rescript-vscode-1.1.3.vsix && \
    echo "b9703e89646530e3ddbbfdce1dee8c71ae2f53c17f0574cf34f868dcbbdf507d  /tmp/rescript-vscode.vsix" | sha256sum -c - && \
    unzip -q -j /tmp/rescript-vscode.vsix extension/server/analysis_binaries/linux/rescript-editor-analysis.exe -d /app/analysis && \
    strip --strip-all /app/analysis/rescript-editor-analysis.exe && \
    rm /tmp/rescript-vscode.vsix

FROM node:26.13.1-alpine3.24@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS runner

RUN apk add --no-cache bash gcompat jq

ENV NO_UPDATE_NOTIFIER=true
WORKDIR /opt/test-runner

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/analysis ./analysis
COPY bin ./bin

ENTRYPOINT ["/opt/test-runner/bin/run.sh"]
