# One Railway service: the API + the Connect page (/connect) + the jobs.
# Railway builds with this file automatically when it's at the repo root.
#
# Railway dashboard settings this file can't hold (Service -> Settings -> Deploy):
#   Pre-deploy command:  pnpm migrate      (runs migrations once per deploy, not on every boot)
#   Healthcheck path:    /health
FROM node:24-slim

WORKDIR /app
# Same pnpm as the root package.json's "packageManager" field.
RUN npm install -g pnpm@12.28.0

# .dockerignore keeps .env, node_modules and local builds out of the image.
COPY . .

# Installs from the lockfile, builds apps/web into apps/web/dist, typechecks the server.
RUN pnpm run build

# After the build: NODE_ENV=production makes the server refuse to start without the Connect build.
ENV NODE_ENV=production
# The server runs TypeScript through tsx, so packages/core (TS source) resolves with no extra build step.
CMD ["pnpm", "start"]
