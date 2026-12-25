# The addon, one file on Bun. No packages at run time.
FROM oven/bun:1.4.4-slim AS build
WORKDIR /app
COPY package.json tsconfig.json ./
COPY src ./src
RUN bun build --target=bun --outfile dist/server.js src/server.ts

FROM oven/bun:1.4.4-slim
WORKDIR /app
COPY public ./public
COPY --from=build /app/dist ./dist
ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA NODE_ENV=production BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 PORT=8080
# server/stremio-pull@.service removes superseded images by the title.
LABEL org.opencontainers.image.title=subtitledb-stremio \
      org.opencontainers.image.source=https://github.com/thesubtitledb/subtitledb-stremio
USER bun
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:8080'+new URL(process.env.ADDON_BASE??'https://api.thesubtitledb.org/integrations/stremio').pathname+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT []
CMD ["bun", "--no-addons", "--smol", "dist/server.js"]
