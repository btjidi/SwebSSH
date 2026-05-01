# syntax=docker/dockerfile:1.7

FROM node:20 AS builder

WORKDIR /app

ENV npm_config_proxy= \
    npm_config_https_proxy= \
    npm_config_noproxy= \
    HTTP_PROXY= \
    HTTPS_PROXY= \
    ALL_PROXY= \
    NO_PROXY= \
    http_proxy= \
    https_proxy= \
    all_proxy= \
    no_proxy=

# Copy root package files including the lock file
COPY package.json package-lock.json ./

# Copy workspace package.json files to ensure npm ci works correctly in monorepo
COPY packages/backend/package.json ./packages/backend/
COPY packages/frontend/package.json ./packages/frontend/

# Install monorepo dependencies for build
RUN --mount=type=cache,id=swebssh-npm-cache,target=/root/.npm \
    unset http_proxy https_proxy all_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY npm_config_proxy npm_config_https_proxy npm_config_noproxy \
    && npm config delete proxy || true \
    && npm config delete https-proxy || true \
    && npm ci --prefer-offline

COPY packages/backend/src ./packages/backend/src
COPY packages/backend/tsconfig.json ./packages/backend/

RUN npm run build --workspace=@nexus-terminal/backend

FROM node:20-alpine

ENV NODE_ENV=production \
    npm_config_proxy= \
    npm_config_https_proxy= \
    npm_config_noproxy= \
    HTTP_PROXY= \
    HTTPS_PROXY= \
    ALL_PROXY= \
    NO_PROXY= \
    http_proxy= \
    https_proxy= \
    all_proxy= \
    no_proxy=

WORKDIR /app

RUN apk add --no-cache libstdc++

COPY --from=builder /app/packages/backend/dist ./dist
COPY --from=builder /app/packages/backend/src/locales ./dist/locales
COPY packages/backend/package.json ./package.json
COPY packages/backend/package-lock.json ./package-lock.json
RUN --mount=type=cache,id=swebssh-npm-cache,target=/root/.npm \
    unset http_proxy https_proxy all_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY npm_config_proxy npm_config_https_proxy npm_config_noproxy \
    && npm config delete proxy || true \
    && npm config delete https-proxy || true \
    && apk add --no-cache --virtual .build-deps python3 py3-setuptools make g++ \
    && npm ci --omit=dev --no-audit --no-fund --prefer-offline \
    && apk del .build-deps \
    && npm cache clean --force \
    && rm -rf /tmp/* /root/.cache

EXPOSE 3001

CMD ["node", "dist/index.js"]
