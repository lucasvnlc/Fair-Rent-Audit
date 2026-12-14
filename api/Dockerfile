# API Node/Express + frontend compilado.
# Contexto de build: a RAIZ do repositório (o frontend e o seed ficam fora de api/):
#   docker build -f api/Dockerfile .
# Layout final da imagem (o config.js resolve web/dist e db/seed a partir da raiz): /app/{api,web/dist,db/seed}

# ---- 1) compila o frontend (Tailwind + esbuild) --------------------------------------------------
FROM node:22-bookworm-slim AS web
WORKDIR /build/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# ---- 2) runtime ------------------------------------------------------------------------------------
FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app/api
COPY api/package.json api/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY api/src ./src
COPY api/scripts ./scripts
COPY --from=web /build/web/dist /app/web/dist
COPY db/seed /app/db/seed

USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=4s --start-period=40s --retries=6 \
    CMD node -e "fetch('http://127.0.0.1:3000/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
