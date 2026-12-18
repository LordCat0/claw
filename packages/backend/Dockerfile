FROM oven/bun:1.5.0 AS bun

FROM node:24-bookworm-slim AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/backend/package.json ./packages/backend/package.json
RUN npm ci --workspace backend --include-workspace-root=false
COPY packages/backend ./packages/backend
RUN npm run build --workspace backend

FROM gcr.io/distroless/cc-debian12:nonroot
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/packages/backend/dist/backend ./backend
CMD ["./backend"]
