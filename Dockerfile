FROM node:22-alpine AS build

RUN apk add --no-cache python3 make g++ \
  && adduser -D -u 10001 -H -s /sbin/nologin app

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build \
  && npm prune --omit=dev

FROM node:22-alpine

RUN apk add --no-cache curl \
  && adduser -D -u 10001 -H -s /sbin/nologin app

WORKDIR /app

COPY --from=build --chown=app:app /app/package.json /app/package.json
COPY --from=build --chown=app:app /app/package-lock.json /app/package-lock.json
COPY --from=build --chown=app:app /app/node_modules /app/node_modules
COPY --from=build --chown=app:app /app/dist /app/dist

USER app

ENV PORT=8080
EXPOSE 8080

CMD ["node", "dist/server.js"]
