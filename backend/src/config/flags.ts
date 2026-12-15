/**
 * Lista fechada das flags de desligamento. Valor "1" desliga; qualquer outro valor deixa ligado.
 * O ensaio (P4) lê esta lista para desligar tudo. Flag nova entra aqui antes de ser lida.
 */
export const FLAGS = {
  CAPI_OUTBOX_DISABLED: "Para o envio de conversões à Meta (CAPI); os eventos ficam PENDING.",
  CHIP_STATUS_JOB_DISABLED: "Para a checagem periódica do status dos chips de WhatsApp.",
  DATA_RETENTION_DISABLED: "Para a limpeza diária de dados velhos (entregas de webhook e contagem da fila de WhatsApp).",
  LEADS_META_SENDER_DISABLED: "Para o envio dos leads de volta à Meta (Conversions API de leads).",
  LEAD_NOTIFY_DISABLED: "Para os avisos de lead novo no WhatsApp.",
  MEDIA_CLEANUP_DISABLED: "Para a limpeza diária dos arquivos de mídia.",
  OPS_MONITOR_DISABLED: "Para o monitor de operação e as tarefas penduradas nele (resumo, relatórios, push de métrica).",
  ORGANIC_SYNC_DISABLED: "Para a sincronização periódica do Instagram.",
  PUSH_CAMPAIGNS_DISABLED: "Para o disparo das mensagens de push agendadas.",
  PUSH_DISABLED: "Para todo envio de Web Push (freio geral).",
  PUSH_METRIC_DIGEST_DISABLED: "Para o push diário de métrica ruim (a tarefa sobe, mas sai sem enviar).",
  PUSH_RULES_DISABLED: "Para as regras automáticas de push.",
  REPORTS_SEND_DISABLED: "Para o envio automático mensal dos relatórios; o \"Enviar agora\" continua.",
  TRACKING_RETENTION_DISABLED: "Para a limpeza diária dos dados antigos de rastreamento.",
  TRAFFIC_DIGEST_DISABLED: "Para o resumo diário de tráfego enviado ao operador.",
  TRAFFIC_SYNC_DISABLED: "Para a sincronização periódica e ao vivo do Meta Ads.",
  WHATSAPP_CLOUD_WEBHOOK_DISABLED: "Desliga o processamento do webhook oficial do WhatsApp.",
  WHATSAPP_EXECUTOR_DISABLED: "Para o executor que tira mensagens da fila de WhatsApp.",
  WHATSAPP_SENDS_DISABLED: "Segura todo envio de WhatsApp no portão (freio geral); a fila espera.",
} as const;

export type FlagName = keyof typeof FLAGS;

/** Outras variáveis lidas direto de process.env (fora de config/env.ts), com o motivo. */
export const OTHER_ENV: Record<string, string> = {
  IG_CONNECTION_PAUSE_ENABLED: "\"1\" faz o token do Instagram inválido pausar as automações no_ar do cliente (com motivo em governance_events) e avisar os OWNER 1x a cada 24 h; lido em instagram/igConnection.ts.",
  WHATSAPP_OUTBOX_PRIORITY_ENABLED: "\"1\" grava a prioridade de cada linha nova da fila do WhatsApp (resposta, automação, envio em massa) e faz a fila sair pela prioridade; lido em whatsapp/outboxPriority.ts e whatsapp/outbox.executor.ts. Ligar só com a migração 20261216100000 aplicada.",
  ALERT_EMAIL_TO: "Nome alternativo de OPS_ALERT_EMAIL (o mesmo do vigia externo); lido em ops/alertOps.ts.",
  APP_ENCRYPTION_KEY: "Chave dos segredos do banco; lida direto em utils/crypto.ts e utils/ipHash.ts.",
  DATA_RETENTION_DELETE: "\"1\" deixa a limpeza diária apagar as entregas de webhook com mais de 30 dias; sem ele, só conta.",
  DIRECT_SEND_BRAKE_ENABLED: "\"1\" liga o freio nos envios diretos à EvoGo (aviso de lead, relatório, alerta e teste); lido em notifications/leadNotify.ts.",
  HEALTH_TOKEN: "Opcional; lido na hora em /health/ready.",
  LEAD_NOTIFY_KICK: "\"1\" manda o aviso de lead logo depois da busca de leads, sem esperar o ciclo de 1 min.",
  LEAD_NOTIFY_TEXT_SEM_EMOJI: "Formato do aviso de lead; \"0\" volta o texto com emoji.",
  LIVE_CACHE_MINUTES: "Ajuste fino do cache ao vivo do Meta Ads.",
  META_APP_SECRET_INSTAGRAM: "Segredo do app do Instagram da Meta para conferir o HMAC do webhook do Instagram; atual vazio recusa todo POST, com ou sem _PREV (401). Nome provisório (D92).",
  META_APP_SECRET_INSTAGRAM_PREV: "Segredo anterior do app do Instagram, aceito junto com o atual durante a troca; apagar até 24 h depois da troca. Nome provisório (D92).",
  META_APP_SECRET_WHATSAPP: "Segredo do app do WhatsApp da Meta para conferir o HMAC do webhook; atual vazio recusa todo POST, com ou sem _PREV (401).",
  META_APP_SECRET_WHATSAPP_PREV: "Segredo anterior do app do WhatsApp, aceito junto com o atual durante a troca; apagar até 24 h depois da troca.",
  META_WEBHOOK_VERIFY_TOKEN_WHATSAPP: "Token da verificação (hub.verify_token) do webhook do WhatsApp; vazio recusa a verificação (403).",
  WEBHOOK_PATH_KEY: "Chave HMAC do caminho EvoGo; mínimo 32 caracteres.",
  WEBHOOK_PATH_KEY_PREV: "Chave anterior do caminho EvoGo durante rotação.",
  WHATSAPP_EVOLUTION_WEBHOOK_ENABLED: "\"1\" habilita a porta Evolution; ausente mantém fechada (404).",
  WHATSAPP_EVOLUTION_WEBHOOK_SECRET: "Segredo dedicado do cabeçalho x-webhook-secret, mínimo 32 caracteres; vazio recusa pedidos.",
  WHATSAPP_EVOGO_WEBHOOK_ENABLED: "\"1\" habilita a porta EvoGo; ausente mantém fechada (404).",
  WHATSAPP_CLOUD_WEBHOOK_ENABLED: "\"1\" habilita a porta oficial do WhatsApp; ausente mantém a porta fechada (404).",
  META_APP_SECRET_LEADGEN: "Segredo do app de anúncios da Meta para conferir o HMAC do webhook leadgen; vazio recusa todo POST (401). Nome provisório (D92).",
  META_WEBHOOK_VERIFY_TOKEN_INSTAGRAM: "Token da verificação (hub.verify_token) do webhook do Instagram; vazio recusa a verificação (403). Nome provisório (D92).",
  META_WEBHOOK_VERIFY_TOKEN_LEADGEN: "Token da verificação (hub.verify_token) do webhook leadgen; vazio recusa a verificação (403). Nome provisório (D92).",
  LEAD_NOTIFY_EXPIRED_ALERT_ENABLED: "\"1\" manda alerta (aviso) à agência quando lead passa de 6 h na fila sem aviso ao cliente; lido em notifications/leadNotify.ts. D25 provisória.",
  PUSH_DEDUPE_RELEASE_ON_FAIL: "\"1\" devolve a janela de dedupe do push quando nada foi enviado, para o próximo evento tentar de novo; lido em push/push.service.ts. D25 provisória.",
  OPS_ALERT_ORG_ID: "Organização que recebe os alertas de operação.",
  OPS_ALERT_LEVELS_ENABLED: "\"1\" liga os níveis do alerta ao operador; lido em ops/alertOps.ts e ops/monitor.ts.",
  OUTBOX_RESERVE_AFTER_CLAIM: "\"1\" faz o outbox de WhatsApp reservar a vaga do chip só depois de pegar a linha; lido em whatsapp/outbox.executor.ts.",
  PUBLIC_BASE_URL: "Domínio público dos links e do snippet; vazio cai no API_BASE_URL.",
  PROVIDER_ERROR_CLASSES_ENABLED: "\"1\" faz o número recusado pelo WhatsApp (erro 400 ou 422) virar NOT_SENT sem contar falha no chip; lido em whatsapp/outbox.executor.ts. Ligar só depois da 0.15 capturar a resposta real de número inválido.",
  PUBLIC_INGEST_ENABLED: "Grupos de rotas públicas abertos; lido em middlewares/auth.ts.",
  SEND_SWITCHES_ENABLED: "\"1\" liga a leitura das chaves sem deploy (channels/sendAllowed.ts) no outbox e nos lançamentos.",
  TELEGRAM_BOT_TOKEN: "Token do bot do Telegram para o alerta ao operador (D43); vazio desliga o Telegram. Lido em ops/alertTelegram.ts.",
  TELEGRAM_CHAT_ID: "Conversa que recebe o alerta ao operador pelo Telegram; precisa junto com o token.",
  TRACKING_HASH_KEY: "Chave do HMAC do IP; vazio deriva de APP_ENCRYPTION_KEY.",
  TRACKING_RATE_IP_PER_MIN: "Limite de coleta do site por IP.",
  TRACKING_RATE_PIXEL_PER_MIN: "Limite de coleta do site por pixel.",
  TRAFFIC_LEADS_EVERY_MIN: "Minutos entre buscas de leads no horário comercial para os clientes de TRAFFIC_LEADS_FAST_CLIENTS (1 a 15, padrão 5); lido em traffic/traffic.scheduler.ts.",
  TRAFFIC_LEADS_FAST_CLIENTS: "Ids de cliente, separados por vírgula, que usam TRAFFIC_LEADS_EVERY_MIN; vazio = nenhum.",
  TRAFFIC_SOFT_TIMEOUT_MS: "Prazo curto das consultas de tráfego antes de cair no cache.",
  TRUST_PROXY: "Saltos de proxy; lido em server.ts antes das rotas.",
  WHATSAPP_CLIENT_DAILY_CAP: "Teto diário de envios por cliente (sendGate).",
  WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED: "\"1\" faz a EvoGo enviar com o token do chip da linha (cadastrado em /api/admin/whatsapp/gateway/chips) e segura a linha cujo chip não tem token; lido em whatsapp/gateway.ts. Ligar só depois de cadastrar o token de todo chip EvoGo em uso.",
  WHATSAPP_GATEWAY_BY_CHIP_ENABLED: "\"1\" faz o executor do WhatsApp achar a organização e o provedor pelo chip da linha (colunas da V3.2); lido em whatsapp/chipGateway.ts. Ligar só depois da migração V3.2 no ar e da V3.2-b rodada.",
  WHATSAPP_OUTBOX_PARALLEL_ENABLED: "\"1\" faz a fila do WhatsApp pegar até 40 linhas e rodar até 4 chips ao mesmo tempo, nunca dois envios do mesmo chip ou do mesmo cliente juntos, com prazo de 40 s por linha; lido em whatsapp/outbox.executor.ts.",
  WHATSAPP_MAX_HOLD_HOURS: "Quanto um envio pode ficar segurado (sendGate).",
  WHATSAPP_MAX_INTERVAL_SECONDS: "Teto do intervalo entre envios no mesmo chip (sendGate).",
  WHATSAPP_MAX_RECIPIENTS_PER_ACTION: "Teto de destinatários por ação (sendGate).",
  WHATSAPP_MIN_INTERVAL_SECONDS: "Intervalo mínimo entre envios no mesmo chip (sendGate).",
  WHATSAPP_SHARED_CHIP_CLIENTS: "Ids de cliente, separados por vírgula, que o chip da agência atende com WHATSAPP_SHARED_CHIP_ONLY_LISTED_ENABLED=1; vazio = nenhum. Lido em whatsapp/sharedChip.ts.",
  WHATSAPP_SHARED_CHIP_ONLY_LISTED_ENABLED: "\"1\" faz o chip da agência (sem cliente) mandar só para os clientes de WHATSAPP_SHARED_CHIP_CLIENTS; lido em whatsapp/sharedChip.ts. Montar a lista antes de ligar.",
  WHATSAPP_SUPPRESSIONS_ENABLED: "\"1\" faz o portão do WhatsApp ler contact_suppressions e grava o descadastro quando o contato manda só SAIR, PARAR ou CANCELAR; lido em whatsapp/optout.ts.",
};

/** Lê uma flag da lista. Nome fora de FLAGS não compila. */
export function flag(name: FlagName): boolean {
  return process.env[name] === "1";
}
