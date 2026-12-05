# syntax=docker/dockerfile:1

FROM oven/bun:1.3.14-alpine AS builder
WORKDIR /build

COPY package.json bun.lock ./
COPY apps/website/package.json ./apps/website/package.json
RUN bun install --frozen-lockfile

COPY tsconfig.json schema.json ./
COPY bin ./bin
COPY src ./src
RUN bun run build

# Production dependencies only for root CLI/MCP runtime (sqlite-vec native binary is --external)
FROM oven/bun:1.3.14-alpine AS prod-deps
WORKDIR /deps

COPY package.json ./
RUN bun -e 'const p=JSON.parse(require("fs").readFileSync("package.json","utf8")); delete p.workspaces; require("fs").writeFileSync("package.json", JSON.stringify(p, null, 2));' \
  && bun install --production

FROM oven/bun:1.3.14-alpine AS runtime
WORKDIR /app

RUN addgroup -g 10001 -S muse \
  && adduser -u 10001 -S -G muse muse \
  && mkdir -p /data/.memory \
  && chmod 0700 /data/.memory \
  && chown -R muse:muse /data /app

COPY --from=prod-deps /deps/node_modules ./node_modules
COPY --from=builder /build/dist ./dist
COPY skills ./skills
COPY docs/agent-reference.md ./docs/agent-reference.md
COPY docs/cli-reference.md ./docs/cli-reference.md
COPY schema.json claims.json README.md package.json ./

ENV MEMORY_DIR=/data/.memory \
    NODE_ENV=production

VOLUME ["/data/.memory"]
USER muse

ENTRYPOINT ["bun", "/app/dist/index.js"]
CMD ["mcp"]
