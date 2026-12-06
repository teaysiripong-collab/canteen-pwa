# syntax=docker/dockerfile:1
# Canteen ERP — production image (Next.js standalone server) and a one-shot migration image.
#   docker compose build && docker compose up -d      (see docs/deploy-docker.md)

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# Behind a TLS-inspecting company proxy, pass its CA certificate (never stored in the image):
#   docker build --secret id=npm_ca,src=company-ca.crt --build-arg HTTPS_PROXY=http://proxy:8080 .
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -s /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm ci --no-audit --no-fund

FROM node:22-alpine AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 NODE_ENV=production
# NEXT_PUBLIC_* values are written into the bundle at build time, so they are build arguments.
# Both are public by design (the anon key is meant for browsers); no secret is baked in.
ARG NEXT_PUBLIC_SUPABASE_URL=""
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY=""
ENV NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_ANON_KEY=$NEXT_PUBLIC_SUPABASE_ANON_KEY
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# The database client refuses to load without a URL; the build never connects, so a placeholder
# is enough. Real credentials are only ever passed at run time.
RUN DATABASE_URL=postgres://build:build@127.0.0.1:5432/build npm run build

# Runs migrations, then seeds reference data and the first admin (src/database/bootstrap.ts).
FROM builder AS migrator
ENV NODE_ENV=production
CMD ["sh", "-c", "npx tsx src/database/migrate.ts && npx tsx src/database/bootstrap.ts"]

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN addgroup -S app -g 1001 && adduser -S app -u 1001 -G app
COPY --from=builder --chown=app:app /app/.next/standalone ./
COPY --from=builder --chown=app:app /app/.next/static ./.next/static
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1
CMD ["node", "server.js"]
