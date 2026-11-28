# SubconverterHub: one container, one data volume.
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY public ./public
COPY templates ./templates
COPY scripts/backup.js scripts/restore.js ./scripts/
COPY LICENSE THIRD_PARTY.md ./
RUN mkdir -p /data && chown node:node /data
ENV PORT=8080 DATA_DIR=/data TZ=UTC
VOLUME /data
EXPOSE 8080
USER node
HEALTHCHECK --interval=60s --timeout=5s --start-period=15s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "src/server.js"]
