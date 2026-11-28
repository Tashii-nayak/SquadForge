FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
ENV NODE_ENV=production
EXPOSE 4100
USER node
# Migrations run on boot (server.js), so a fresh database is ready after the first start.
CMD ["node", "src/server.js"]
