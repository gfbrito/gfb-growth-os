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
# Chaves de tela (17/12, dono: ligar o que está ok). Padrão 1; para desligar, build arg =0.
ARG VITE_INBOX_31A_ENABLED=1
ARG VITE_INBOX_31B_ENABLED=1
ARG VITE_INBOX_32E_ENABLED=1
ARG VITE_IG_CONNECTION_DIAGNOSTIC_ENABLED=1
ARG VITE_TERMS_ACCEPT_MODAL=1
ARG VITE_LEADS_FUNIL_LISTA_CELULAR=1
ARG VITE_IG_AUTOMATIONS_UI_ENABLED=1
ARG VITE_IG_FLOW_EDITOR_ENABLED=1
ARG VITE_AI_SUGGESTIONS_REVIEW_ENABLED=1
ENV VITE_INBOX_31A_ENABLED=$VITE_INBOX_31A_ENABLED VITE_INBOX_31B_ENABLED=$VITE_INBOX_31B_ENABLED VITE_INBOX_32E_ENABLED=$VITE_INBOX_32E_ENABLED VITE_IG_CONNECTION_DIAGNOSTIC_ENABLED=$VITE_IG_CONNECTION_DIAGNOSTIC_ENABLED VITE_TERMS_ACCEPT_MODAL=$VITE_TERMS_ACCEPT_MODAL VITE_LEADS_FUNIL_LISTA_CELULAR=$VITE_LEADS_FUNIL_LISTA_CELULAR VITE_IG_AUTOMATIONS_UI_ENABLED=$VITE_IG_AUTOMATIONS_UI_ENABLED VITE_IG_FLOW_EDITOR_ENABLED=$VITE_IG_FLOW_EDITOR_ENABLED
ARG VITE_IG_SENDS_CONTROL_UI_ENABLED=1
ENV VITE_IG_SENDS_CONTROL_UI_ENABLED=$VITE_IG_SENDS_CONTROL_UI_ENABLED
ENV VITE_AI_SUGGESTIONS_REVIEW_ENABLED=$VITE_AI_SUGGESTIONS_REVIEW_ENABLED
# IG.dm-ui: caixa de Direct do Instagram (desligada por padrão; o coordenador liga).
ARG VITE_IG_DM_INBOX_UI_ENABLED=0
ENV VITE_IG_DM_INBOX_UI_ENABLED=$VITE_IG_DM_INBOX_UI_ENABLED
# 6.5/2: nota de qualificação por IA no CRM e na tela de aprovação. Padrão 1; precisa de AI_LEAD_QUALIFY_UI_ENABLED no backend.
ARG VITE_AI_QUALIFY_UI_ENABLED=1
ENV VITE_AI_QUALIFY_UI_ENABLED=$VITE_AI_QUALIFY_UI_ENABLED
# 6.7: resposta a comentário do Instagram por IA (botão no Orgânico e o tipo na tela de aprovação). Padrão 0, desligada;
# ligar com build arg =1 junto com AI_COMMENT_REPLY_ENABLED no backend.
ARG VITE_AI_COMMENT_REPLY_ENABLED=0
ENV VITE_AI_COMMENT_REPLY_ENABLED=$VITE_AI_COMMENT_REPLY_ENABLED
# FIX-sending-incerto: seção "Envios sem confirmação" na tela de aprovação. Padrão 0; ligar com =1 junto com AI_SEND_RESOLVE_ENABLED no backend.
ARG VITE_AI_SEND_RESOLVE_ENABLED=0
ENV VITE_AI_SEND_RESOLVE_ENABLED=$VITE_AI_SEND_RESOLVE_ENABLED
# 6.8/2: sugestão de resposta da IA no WhatsApp (botão na conversa da caixa e aprovação que envia pela fila). Padrão 0;
# ligar com build arg =1 junto com AI_WHATSAPP_SUGGEST_ENABLED no backend.
ARG VITE_AI_WHATSAPP_SUGGEST_ENABLED=0
ENV VITE_AI_WHATSAPP_SUGGEST_ENABLED=$VITE_AI_WHATSAPP_SUGGEST_ENABLED
# IG.9c: contatos e contadores da aba Automações. Padrão 1; para desligar, build arg =0.
ARG VITE_IG_CONTACTS_ENABLED=1
ENV VITE_IG_CONTACTS_ENABLED=$VITE_IG_CONTACTS_ENABLED
ARG VITE_HELP_BY_ROLE_ENABLED=1
ENV VITE_HELP_BY_ROLE_ENABLED=$VITE_HELP_BY_ROLE_ENABLED
ARG VITE_WA_FLOW_EDITOR_ENABLED=1
ENV VITE_WA_FLOW_EDITOR_ENABLED=$VITE_WA_FLOW_EDITOR_ENABLED
# 6.6/2: tela Base da IA (base de conhecimento do cliente, só agência). Padrão 1 como as outras; precisa de AI_KNOWLEDGE_ENABLED no backend, que por padrão está desligada (a tela avisa e não grava nada).
ARG VITE_AI_KNOWLEDGE_UI_ENABLED=1
ENV VITE_AI_KNOWLEDGE_UI_ENABLED=$VITE_AI_KNOWLEDGE_UI_ENABLED
# 1C.2: página /conectar (Cadastro Incorporado da Meta). Padrão 0, desligada; ligar com =1 junto com WHATSAPP_CONNECTION_START_ENABLED no backend.
ARG VITE_WHATSAPP_CONNECT_UI_ENABLED=0
ARG VITE_WHATSAPP_META_APP_ID=
ARG VITE_WHATSAPP_META_CONFIG_ID=
ARG VITE_WHATSAPP_META_GRAPH_VERSION=
ARG VITE_WHATSAPP_POSSE_ENABLED=0
ARG VITE_WHATSAPP_LIMPEZA_AVISO_ENABLED=0
ENV VITE_WHATSAPP_CONNECT_UI_ENABLED=$VITE_WHATSAPP_CONNECT_UI_ENABLED VITE_WHATSAPP_META_APP_ID=$VITE_WHATSAPP_META_APP_ID VITE_WHATSAPP_META_CONFIG_ID=$VITE_WHATSAPP_META_CONFIG_ID VITE_WHATSAPP_META_GRAPH_VERSION=$VITE_WHATSAPP_META_GRAPH_VERSION VITE_WHATSAPP_POSSE_ENABLED=$VITE_WHATSAPP_POSSE_ENABLED VITE_WHATSAPP_LIMPEZA_AVISO_ENABLED=$VITE_WHATSAPP_LIMPEZA_AVISO_ENABLED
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
