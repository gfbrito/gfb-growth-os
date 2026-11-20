# ==============================================================================
# GFB Growth OS - Production Frontend Dockerfile (Multi-stage build)
# ==============================================================================

FROM node:22-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
# Abas do portal liberadas (default: dashboard,organic,traffic,tasks,reports,crm,whatsapp). Ver src/config/tabs.ts
ARG VITE_ENABLED_TABS
ENV VITE_ENABLED_TABS=$VITE_ENABLED_TABS
RUN npm run build

# ==============================================================================
# Production Nginx Web Server
# ==============================================================================
FROM nginx:1.27-alpine AS runner

COPY --from=builder /app/dist /usr/share/nginx/html
# O entrypoint do nginx gera default.conf a partir do template (envsubst)
COPY templates/default.conf.template /etc/nginx/templates/default.conf.template
ENV BACKEND_HOST=backend
# Só BACKEND_HOST é substituído; variáveis do nginx ($host, $uri...) ficam intactas
ENV NGINX_ENVSUBST_FILTER=BACKEND_HOST

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
