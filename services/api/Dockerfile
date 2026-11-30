FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
# git is needed to clone user repositories. Builds run as the unprivileged "node" user.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data/outputs /data/repos \
 && chown -R node:node /data
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
ENV OUTPUTS_DIR=/data/outputs REPOS_DIR=/data/repos
USER node
EXPOSE 3000
CMD ["node", "dist/index.js"]
