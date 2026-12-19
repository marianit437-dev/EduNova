FROM node:22-alpine
WORKDIR /app
COPY server.js ./
COPY public ./public
RUN mkdir -p /data && chown node:node /data
ENV NODE_ENV=production PORT=3000 DB_FILE=/data/edunova.db BACKUP_DIR=/data/backups UPLOAD_DIR=/data/uploads TRUST_PROXY=1
USER node
VOLUME /data
EXPOSE 3000
CMD ["node","server.js"]
