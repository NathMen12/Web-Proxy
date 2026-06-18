FROM node:20-bookworm-slim AS deps
WORKDIR /app
COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi

FROM node:20-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=7860
ENV PROXY_ROOT=/
COPY --from=deps /app/node_modules ./node_modules
COPY package*.json ./
COPY src ./src
COPY README.md ./README.md
EXPOSE 7860
CMD ["node", "src/index.js"]