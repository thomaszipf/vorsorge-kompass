# Vorsorge-Kompass app image: backend + static frontend + catalog.
FROM docker.io/library/node@sha256:47725aca53d3295ec2d3be8f62726599b3033cc262edc2c7e429909b3ac599fc
ENV NODE_ENV=production TZ=Europe/Berlin PORT=8080
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY backend/ ./
COPY frontend/ /app/frontend/
COPY catalog/ /app/catalog/
RUN rm -rf /app/frontend/dev
USER node
EXPOSE 8080
HEALTHCHECK CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
