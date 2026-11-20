# ==============================================================================
# GFB Growth OS - Production Backend Dockerfile
# Multi-stage build for minimal image size and maximum security
# ==============================================================================

FROM node:22-alpine AS builder

WORKDIR /app

# Instala dependências de compilação necessárias
RUN apk add --no-cache python3 make g++

# Copia manifestos de dependências
COPY package*.json ./
COPY prisma ./prisma/

# Instala todas as dependências (incluindo dev para compilar TypeScript)
RUN npm ci

# Copia código-fonte
COPY . .

# Gera Prisma Client, roda os testes puros (sem banco, sem rede) e compila TypeScript.
# Teste quebrado = build quebrado = nada vai para produção. O build exclui *.test.ts (tsconfig.build.json).
RUN npx prisma generate
RUN npm test
RUN npm run build

# ==============================================================================
# Runner Stage
# ==============================================================================
FROM node:22-alpine AS runner

WORKDIR /app

# OpenSSL é necessário para o engine do Prisma no Alpine
RUN apk add --no-cache openssl

ENV NODE_ENV=production
ENV PORT=3001

# Cria usuário não-root para segurança
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 appuser

COPY package*.json ./
COPY prisma ./prisma/

# Instala apenas dependências de produção
RUN npm ci --omit=dev && \
    npx prisma generate && \
    npm cache clean --force

# Copia arquivos compilados do estágio builder
COPY --from=builder /app/dist ./dist
COPY scripts ./scripts

# Garante permissões corretas
RUN mkdir -p /app/data/uploads && \
    chown -R appuser:nodejs /app

USER appuser

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3001/health || exit 1

# Aplica migrations pendentes, garante o usuário admin inicial e sobe a API.
# `exec` troca o sh pelo node (PID 1): o SIGTERM do deploy chega ao node e o
# desligamento gracioso roda (server.ts). Prazo recomendado no Easypanel: 15 s ou mais.
CMD ["sh", "-c", "npx prisma migrate deploy && node scripts/bootstrap.mjs && exec node dist/server.js"]
