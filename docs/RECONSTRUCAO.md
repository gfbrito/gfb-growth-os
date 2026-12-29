# Reconstrução do Growth OS em servidor novo

PROVISÓRIO: roteiro sem ensaio; o tempo de 2 h não foi medido (D86 aberta).

Roteiro para quem não tem contexto subir o Growth OS do zero. Só texto: ninguém rodou este caminho num servidor novo. O ensaio cronometrado é a tarefa 0.39-b e espera a D86 (`docs/DECISOES.md`) e o P1 completo (D42). Este documento traz só os nomes das variáveis, nunca os valores.

## O que precisa existir antes

- Servidor com Docker e Easypanel, com o projeto `grupos`.
- Domínio `cliente.gfbdigital.com.br`. O DNS é um registro A para o IP do servidor novo. Baixe o TTL para 300 segundos antes da troca; depois da troca pode voltar ao normal.
- O dump mais novo do banco (`pg_dump -Fc`, o mesmo do `scripts/deploy.sh dump`).
- A `APP_ENCRYPTION_KEY`. Sem ela, os segredos cifrados no banco não abrem e o backend não sobe.
- O `HEALTH_TOKEN`, para a conferência do `/health/ready`.
- Onde fica a cópia externa do backup: pendente (P1 completo, D42).
- Onde fica a cópia da `APP_ENCRYPTION_KEY`: pendente (P1 completo, D42).
- O código do `main` em tarball, como o `scripts/deploy.sh` envia (sem registry).

## Serviços

FATO (`docs/ARQUITETURA.md:209-212` e `scripts/deploy.sh`): três serviços no projeto `grupos` do Easypanel.

| Serviço | O que é |
|---|---|
| `growthos-db` | Postgres 16 |
| `growthos-backend` | API Node (Express e Prisma); porta 3001 |
| `growthos-frontend` | nginx com o painel; repassa `/api`, `/l`, `/s`, `/health` e `/health/ready` ao backend |

Ordem de subida:

1. Banco: criar `growthos-db`, com volume, e esperar aceitar conexão.
2. Restaurar o dump no banco novo (seção abaixo).
3. Backend: criar `growthos-backend` com as variáveis da tabela, subir o código e esperar o `/health`.
4. Frontend: criar `growthos-frontend` com `BACKEND_HOST` apontando para o backend e subir o código.
5. DNS: apontar `cliente.gfbdigital.com.br` para o servidor novo e esperar o certificado.
6. Vigia: instalar `scripts/vigia.sh`, `scripts/vigia-backup.sh` e `scripts/alerta.sh` no cron (`docs/VIGIA.md`).

Deixe todas as chaves de envio do WhatsApp desligadas até o dono liberar (veja a Conferência).

## Base de conhecimento por cliente (6.6-e)

Aplicar `20261221161200_6_6_e_knowledge_items` pelo `npx prisma migrate deploy` junto das demais migrações e gerar o cliente com `npx prisma generate`, a partir de `backend/`. A migração cria `knowledge_items` vazia; não há importação, backfill, variável nova, rota ou tela nesta pista. O dump deve incluir essa tabela e o índice único `clients_id_organization_id_key`.

6.6/1: aplicar também `20261222100000_6_6_1_knowledge_kind` (coluna `kind` com default `OUTROS` e o CHECK `knowledge_items_kind_chk`). Rotas, montador e chaves na seção "6.6/1 Base de conhecimento: rotas e montador".

Conferir os CHECKs de título (1 a 200 caracteres), conteúdo (1 a 50.000 caracteres) e versão (>= 1), o índice `(organization_id, client_id)` e a FK composta para o cliente da mesma organização. Os campos de autoria são IDs internos anuláveis; excluir um usuário os torna nulos. A FK do cliente usa ON DELETE RESTRICT: o DELETE físico do cliente é barrado enquanto houver itens. Cancelamento ou anonimização do cadastro não é afetado. Não incluir dados pessoais de leads ou contatos no título ou conteúdo. O down manual está em `docs/SQL_MANUAL.md`; a retenção está em `docs/POLITICA_GUARDA.md`. O teste `backend/src/test/knowledgeItems.db.test.ts` confere criação, limites, isolamento e o bloqueio do DELETE do cliente.

## Variáveis por serviço

Só nomes. O valor de cada uma fica com o dono, fora deste repositório. O teste `backend/src/docs/reconstrucao.test.ts` reprova se o código passar a ler uma variável que não está aqui.

### growthos-backend

Esquema de `backend/src/config/env.ts`:

| Nome | Obrigatória | Para que serve |
|---|---|---|
| `PORT` | não | porta do backend (padrão 3001) |
| `NODE_ENV` | sim | use production no servidor |
| `API_BASE_URL` | sim | endereço público do backend |
| `FRONTEND_URL` | sim | endereço público do frontend (CORS e links) |
| `DATABASE_URL` | sim | conexão com o `growthos-db` |
| `JWT_ACCESS_SECRET` | sim | assina o token de acesso (mínimo 32 caracteres) |
| `JWT_REFRESH_SECRET` | sim | assina o token de renovação (mínimo 32 caracteres) |
| `COOKIE_SECRET` | sim | assina os cookies (mínimo 16 caracteres) |
| `EVOLUTION_API_URL` | não | endereço do gateway de WhatsApp |
| `EVOLUTION_API_KEY` | não | chave do gateway de WhatsApp |
| `META_GRAPH_API_VERSION` | não | versão da API da Meta (padrão v22.0) |
| `ORGANIC_SPLIT_PAID` | não | separa alcance pago do orgânico (padrão desligado) |
| `ORGANIC_MAX_WINDOW_DAYS` | não | maior janela do alcance orgânico, em dias |
| `STORAGE_LOCAL_PATH` | não | pasta dos uploads (precisa de volume) |
| `LEAD_NOTIFY_HOURS_ENABLED` | não | aviso de lead só das 08h às 21h |
| `SHUTDOWN_DRAIN_MS` | não | prazo para requisições em voo no desligamento |
| `SHUTDOWN_TIMEOUT_MS` | não | prazo total do desligamento |
| `SHUTDOWN_WAIT_TICKS` | não | espera os ciclos em andamento ao desligar |
| `DB_CONNECTION_LIMIT` | não | teto de conexões do pool do Prisma |
| `DB_POOL_TIMEOUT` | não | espera por conexão livre, em segundos |
| `AI_CLIENT_ENABLED` | não | "1" libera o cliente único da 6.2; padrão desligado. Não ligar antes das decisões da 6.0 (D34 incluída) e cobertura LGPD |
| `ANTHROPIC_API_KEY` | sim, com cliente de IA ligado | credencial Anthropic; nunca registrar em logs |
| `AI_MODEL` | sim, com cliente de IA ligado | modelo com tarifa cadastrada; sem padrão |
| `AI_MODEL_PRICES_JSON` | sim, com cliente de IA ligado | objeto por modelo com input, output, cacheRead e cacheWrite, todos números não negativos em USD por milhão de tokens; sem valores padrão |
| `AI_TIMEOUT_MS` | não | limite por tentativa, inclusive leitura do corpo; padrão 30000 ms, entre 1 e 120000 |
| `AI_MAX_RETRIES` | não | padrão 2 novas tentativas, entre 0 e 5; só rede, tempo limite, 429 e 5xx |
| `AI_RETRY_BASE_MS` | não | padrão 500 ms; espera dobra por tentativa, limitada a 60000 ms |
| `AI_BUDGET_ENABLED` | não | "1" liga o teto mensal de IA (6.3) por cliente e global; padrão desligado. Ligar junto com AI_CLIENT_ENABLED e só depois de gravar os tetos |
| `AI_MAX_TOKENS_CAP` | não | teto de maxTokens por chamada com AI_BUDGET_ENABLED=1; padrão 4096, entre 1 e 64000 |
| `AI_SUGGESTIONS_REVIEW_ENABLED` | não | "1" (6.11) liga as rotas da tela de aprovação das sugestões de IA (listar pendentes, editar texto, aprovar, rejeitar); padrão desligado, tudo responde 404; só OWNER, ADMIN e GESTOR; aprovar não envia nada, só grava quem decidiu e quando |
| `AI_CONTEXT_ENABLED` | não | "1" libera o montador de contexto da IA (6.4, D34: sem telefone); padrão desligado. Ligar só depois de a política de privacidade e o contrato dizerem que vão à IA só o texto e o primeiro nome, com o telefone trocado por um código |
| `AI_LEAD_QUALIFY_ENABLED` | não | "1" (6.5/1) liga a qualificação de lead de anúncio em lote (fila, tetos por lead e por lote, sugestão PENDING em ai_suggestions); padrão desligado. Só roda com `AI_CLIENT_ENABLED`, `AI_CONTEXT_ENABLED` e `AI_BUDGET_ENABLED` ligadas. Não ligar antes da 6.10 no ar nem antes da D34 na política |
| `AI_LEAD_QUALIFY_UI_ENABLED` | não | "1" (6.5/2) liga o disparo da qualificação por IA pela agência (POST /api/ai/qualification/batches com leadIds ou filtro, só lead de anúncio; GET .../batches/:loteId com a contagem) e a nota aprovada nas respostas do CRM (qualificacao e qualificacaoPendente em GET /api/crm/leads e /api/crm/leads/:id/timeline); padrão desligado, rotas respondem 404 e o CRM não muda; só OWNER, ADMIN, GESTOR e SUPER_ADMIN; o disparo ainda exige AI_LEAD_QUALIFY_ENABLED e as chaves da 6.2 a 6.4; só a sugestão aprovada vira dado do lead (lida de ai_suggestions, sem migração) |
| `AI_QUALIFY_MODEL` | não | modelo da qualificação (o barato), com tarifa em `AI_MODEL_PRICES_JSON`; ausente usa `AI_MODEL` |
| `AI_QUALIFY_MAX_PER_LEAD_DAY` | não | teto de chamadas por lead em 24 h; padrão 2, entre 1 e 20 |
| `AI_QUALIFY_BATCH_MAX_LEADS` | não | teto de leads por lote; padrão 50, entre 1 e 500 |
| `AI_QUALIFY_BATCH_MAX_CALLS` | não | teto de chamadas somadas num lote (laço); padrão 60, entre 1 e 1000 |
| `AI_QUALIFY_WINDOW_HOURS` | não | janela de idempotência em horas; padrão 24, entre 1 e 720 |
| `AI_KNOWLEDGE_ENABLED` | não | "1" (6.6/1) liga as rotas da base de conhecimento por cliente (GET/POST `/api/ai/knowledge`, PATCH/DELETE `/api/ai/knowledge/:id`); padrão desligado, tudo responde 404; só OWNER, ADMIN, GESTOR (com o cliente e o módulo automacoes ou crm liberados) e SUPER_ADMIN; edição e exclusão com a versão vista (409 se mudou) |
| `AI_KNOWLEDGE_CONTEXT_ENABLED` | não | "1" (6.6/1) faz o montador da 6.4 receber a base do cliente (só itens ativos) e a qualificação (6.5) enviá-la; o `input_summary` guarda ids e versões dos itens usados; padrão desligado, nada da base vai à IA. Ligar só com `AI_CONTEXT_ENABLED` e a base revisada pela agência |
| `AI_KNOWLEDGE_MAX_CHARS` | não | teto da seção da base no contexto da IA, em caracteres por chamada; padrão 4000, entre 500 e 20000 |
| `AI_COMMENT_REPLY_ENABLED` | não | "1" (6.7) liga a sugestão de resposta a comentário do Instagram: POST/GET `/api/ai/comment-replies` (OWNER, ADMIN, GESTOR com o cliente e o módulo organic, SUPER_ADMIN), o tipo na tela de aprovação (6.11) e a publicação ao aprovar (uma vez só; `sent` só com a confirmação da Graph; erro vira `FAILED`, sem reenvio). Gerar exige também `AI_CLIENT_ENABLED`, `AI_CONTEXT_ENABLED`, `AI_BUDGET_ENABLED`, `AI_KNOWLEDGE_CONTEXT_ENABLED`, `AI_SUGGESTIONS_REVIEW_ENABLED` e base ativa do cliente; padrão desligado, rotas 404 e o tipo some da lista |
| `AI_SEND_RESOLVE_ENABLED` | não | "1" (FIX-sending-incerto) liga a lista de envios sem confirmação na tela de aprovação (`/api/ai/suggestions/unconfirmed`, `/:id/retry-send`, `/:id/checked`): consulta a Graph antes, publica no máximo uma vez e, no WhatsApp, só deixa marcar o que a pessoa conferiu. Exige `AI_SUGGESTIONS_REVIEW_ENABLED`; o reenvio exige `AI_COMMENT_REPLY_ENABLED`. Ligada, o envio aprovado confere a posse colado no POST (não publica se o resolvedor já assumiu); ligar em todas as réplicas de uma vez. Padrão desligado (404 e envio como antes). Sem migração |
| `AI_COMMENT_REPLY_MODEL` | não | modelo da sugestão de resposta a comentário (6.7); ausente vale `AI_MODEL`; precisa de tarifa em `AI_MODEL_PRICES_JSON` |
| `AI_COMMENT_REPLY_MAX_PER_COMMENT_DAY` | não | teto de sugestões geradas por comentário em 24 h (6.7); padrão 3, entre 1 e 10 |
| `AI_WHATSAPP_SUGGEST_ENABLED` | não | "1" (6.8) liga a sugestão de resposta da IA no WhatsApp; padrão desligado. 6.8/1: o portão (`ai/whatsappPortao.ts`) recusa com motivo para chave desligada ou chaves da IA faltando, cliente cancelado ou sem base, número protegido, contato descadastrado ou com SAIR pendente, freio (geral, `sends.all`, `ai.run`, cliente, número) e janela de 24 h fechada (só modelo aprovado). 6.8/2: rotas `/api/ai/whatsapp-replies` (desligada: 404 antes do login), o tipo `WHATSAPP_REPLY` na tela de aprovação e no painel da conversa e o envio ao aprovar, pela fila (`AI_REPLY`). Conversa de número oficial passa pelo mesmo portão (FIX-cloud-sair já no ar). Exige as migrações `20261222120000_6_8_1_mensagem_ia_aprovada`, `20261223110000_6_8_2_resposta_whatsapp`, `20261223110100_6_8_2_conversa_idx` e `20261223110200_6_8_2_conversa_pendente_uq` |
| `AI_WHATSAPP_SUGGEST_MODEL` | não | modelo da sugestão de resposta no WhatsApp (6.8/2); ausente vale `AI_MODEL`; precisa de tarifa em `AI_MODEL_PRICES_JSON` |
| `AI_WHATSAPP_SUGGEST_MAX_PER_CONVERSATION_DAY` | não | teto de sugestões por conversa nas últimas 24 h (6.8/2); padrão 5, entre 1 e 20 |
| `WHATSAPP_NUMEROS_PROTEGIDOS` | não | números inteiros, separados por vírgula, que nunca recebem mensagem pela sugestão da IA (6.8/1); somam-se aos finais fixos 3763 e 8640 |
| `AI_WHATSAPP_OUTSIDE_WINDOW_ENABLED` | não | "1" (6.8/3) deixa a resposta da IA aprovada sair fora da janela de 24 h só dentro de um modelo aprovado (Cloud API); sem modelo adequado, fica "fora da janela: precisa de modelo" e não é despachada; padrão desligado (igual à 6.8/2). Precisa de `AI_WHATSAPP_SUGGEST_ENABLED`, `WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED` e `AI_WHATSAPP_OUTSIDE_WINDOW_TEMPLATE`; o telefone do número oficial é verificado na Meta. Sem migração |
| `AI_WHATSAPP_OUTSIDE_WINDOW_TEMPLATE` | não | modelo da resposta da IA fora da janela (6.8/3): "nome" ou "nome:idioma" (padrão pt_BR); só serve se APPROVED, presente, UTILITY e com uma variável de texto no corpo, na conta oficial da conversa |
| `AI_SUGGESTIONS_ENABLED` | não | reservada para sugestões de IA; desligada por padrão. A cobertura LGPD da 6.10 já existe e não depende desta chave (ver 6.10 abaixo); a D34 foi respondida em 16/12 (cláusula do contrato da 6.0 pendente); falta o envio da 6.4 |
| `INBOX_SSE_ENABLED` | não | "1" liga o canal de eventos da caixa de entrada (`GET /api/inbox/events`) |
| `USAGE_COUNT_ENABLED` | não | "1" grava o último login e conta aberturas de aba por dia, sem id de usuário. Ligar só depois da linha no aviso de privacidade (1.22) |

Chaves de desligamento (valor 1 desliga; todas opcionais, ficam ligadas se faltarem):

| Nome | Obrigatória | Para que serve |
|---|---|---|
| `AI_LEAD_QUALIFY_DISABLED` | não | para o agendador da fila de qualificação de lead por IA (6.5/1); os jobs ficam na fila; sem `AI_LEAD_QUALIFY_ENABLED=1` ele já não faz nada |
| `AUTOMATIONS_ENGINE_DISABLED` | não | para o agendador do motor de automações (IG.poll); sem `AUTOMATIONS_ENGINE_ENABLED=1` ele já não faz nada |
| `CAPI_OUTBOX_DISABLED` | não | para o envio de conversões à Meta (CAPI) |
| `CHIP_STATUS_JOB_DISABLED` | não | para a checagem periódica do status dos chips de WhatsApp |
| `DATA_RETENTION_DISABLED` | não | para a limpeza diária de dados velhos (entregas de webhook e contagem da fila de WhatsApp) |
| `HUB_DISABLED` | não | "1" é o freio geral do Hub de Saúde das Contas: as rotas do hub respondem 404 mesmo com a chave de cada uma ligada |
| `HUB_DISABLED` | não | freio geral do hub: hoje faz as rotas `/api/hub/episodes` (HUB.20) responderem 404. Sem `HUB_BASELINE_ENABLED=1` elas já respondem 404 |
| `IG_COMMENTS_POLL_DISABLED` | não | para o agendador da consulta de comentários do Instagram pela API (IG.poll); sem `IG_COMMENTS_POLL_ENABLED=1` ele já não faz nada |
| `IG_INBOUND_PROCESS_DISABLED` | não | para o agendador do ciclo de entrada do Instagram (IG.poll); sem `IG_INBOUND_PROCESS_ENABLED=1` ele já não faz nada |
| `IG_OUTBOX_DISABLED` | não | para o agendador da fila de envio do Instagram (IG.poll); sem `IG_OUTBOX_ENABLED=1` ele já não faz nada |
| `IG_DM_POLL_DISABLED` | não | para a busca periódica do Direct do Instagram (IG.dm); sem `IG_DM_INBOX_ENABLED=1` e `IG_DM_POLL_ENABLED=1` ela já não faz nada |
| `INBOUND_MEDIA_QUEUE_DISABLED` | não | para o agendador da fila de mídia recebida (1.12); sem `INBOUND_MEDIA_QUEUE_ENABLED=1` ele já não faz nada |
| `LEADS_META_SENDER_DISABLED` | não | para o envio dos leads de volta à Meta (Conversions API de leads) |
| `LEAD_NOTIFY_DISABLED` | não | para os avisos de lead novo no WhatsApp |
| `LEAD_OWNER_GUARD_DISABLED` | não | desliga o roteamento do lead de formulário pelo dono do anúncio (FIX-lead-cliente): leituras, aviso, Meta, CRM e automação deixam de exigir `routing_state` OWNED; ligado por padrão, só desligar em incidente do próprio roteamento |
| `LEAD_ROUTING_JOB_DISABLED` | não | para a reavaliação do roteamento do lead (FIX-lead-cliente): foto do vínculo, linhas retidas e replay da quarentena; desligada, linha com vínculo mudado fica retida |
| `LEAD_ROUTING_TX_CEILING_MS` | não | teto em ms (padrão 20000) de cada comando e da espera ociosa numa transação com a trava do roteamento do lead (FIX-lead-cliente); passou, a transação aborta e a trava sai |
| `MEDIA_CLEANUP_DISABLED` | não | para a limpeza diária dos arquivos de mídia |
| `OPS_MONITOR_DISABLED` | não | para o monitor de operação e as tarefas penduradas nele (resumo, relatórios, push de métrica) |
| `ORGANIC_SYNC_DISABLED` | não | para a sincronização periódica do Instagram |
| `PUSH_CAMPAIGNS_DISABLED` | não | para o disparo das mensagens de push agendadas |
| `PUSH_DISABLED` | não | para todo envio de Web Push (freio geral) |
| `PUSH_METRIC_DIGEST_DISABLED` | não | para o push diário de métrica ruim (a tarefa sobe, mas sai sem enviar) |
| `PUSH_RULES_DISABLED` | não | para as regras automáticas de push |
| `REPORTS_SEND_DISABLED` | não | para o envio automático mensal dos relatórios |
| `REPORT_IG_BLOCK_ENABLED` | não | inclui no envio mensal os números de automação do Instagram do cliente e mês |
| `TRACKING_RETENTION_DISABLED` | não | para a limpeza diária dos dados antigos de rastreamento |
| `TRAFFIC_DIGEST_DISABLED` | não | para o resumo diário de tráfego enviado ao operador |
| `TRAFFIC_SYNC_DISABLED` | não | para a sincronização periódica e ao vivo do Meta Ads |
| `WHATSAPP_EXECUTOR_DISABLED` | não | para o executor que tira mensagens da fila de WhatsApp |
| `WHATSAPP_INBOUND_CYCLE_DISABLED` | não | para o agendador do ciclo de entrada do WhatsApp (1.9-boot); os itens ficam em `inbound_items`. Sem `WHATSAPP_INBOUND_CYCLE_ENABLED=1` ele já não faz nada |
| `WHATSAPP_CLOUD_WEBHOOK_DISABLED` | não | interrompe o processamento do webhook oficial, mantendo a entrada |
| `WHATSAPP_SENDS_DISABLED` | não | segura todo envio de WhatsApp no portão (freio geral) |

Outras variáveis lidas direto do ambiente:

| Nome | Obrigatória | Para que serve |
|---|---|---|
| `ALERT_EMAIL_TO` | não | nome alternativo de OPS_ALERT_EMAIL (o mesmo do vigia externo) |
| `APP_ENCRYPTION_KEY` | sim | chave dos segredos do banco |
| `COST_RATES_CHECK_ENABLED` | não | "1" habilita a rotina sob demanda de conferência de tarifas da Meta em cost_rates (C8), marcando vencidos e ausentes em tarefa de sistema |
| `DATA_RETENTION_DELETE` | não | "1" deixa a limpeza diária apagar as entregas de webhook com mais de 30 dias |
| `DIRECT_SEND_BRAKE_ENABLED` | não | "1" liga o freio nos envios diretos à EvoGo (aviso de lead, relatório, alerta e teste) |
| `HUB_BACKFILL_ENABLED` | não | "1" (HUB.6) libera a gravação do `backend/scripts/hub-backfill.mjs` (Insights por hora da Meta, só GET, para a 50% de uso); ausente, o script só aceita `--dry-run`. Rodar só com o ok do dono |
| `HUB_REGISTRY_ENABLED` | não | "1" (HUB.14) liga as rotas do cadastro do hub: `POST /api/hub/registry/numero` (de quem é este número) e `GET /api/hub/registry/conflitos`; só OWNER, ADMIN, GESTOR e SUPER_ADMIN, na própria organização (GESTOR só vê o nome dos clientes dele); ausente, 404 |
| `HUB_BASELINE_ENABLED` | não | "1" (HUB.20) liga o registro de episódio e a confirmação semanal do hub (`/api/hub/episodes`); ausente, as rotas respondem 404. Ligar só com a migração `20261229120000_hub_20_episodios` aplicada. Freio: `HUB_DISABLED=1` |
| `META_CALL_STAT_ENABLED` | não | "1" (HUB.7) conta por minuto as chamadas à Graph API do tráfego e a duração do sync em `meta_call_stat` (14 dias por minuto, depois por hora); ausente, nada é contado nem gravado |
| `HEALTH_TOKEN` | sim | token do `/health/ready` (a conferência e o deploy usam) |
| `INBOUND_MEDIA_QUEUE_ENABLED` | não | "1" liga a fila de mídia recebida (1.12), uma por vez por cliente; só com a migração 1.12-e aplicada |
| `INBOUND_MEDIA_HOSTS` | não | Hosts de onde a EvoGo e a Evolution servem mídia (vírgula, `*.dominio` aceito); vazio = nenhum |
| `INBOUND_MEDIA_MAX_MB` | não | Teto da mídia recebida em MB (padrão 16, máximo 100) |
| `IG_DEAUTHORIZE_ENABLED` | não | "1" habilita a rota de deauthorize do Instagram (`POST /api/webhooks/meta/deauthorize`); ausente mantém fechada (404) |
| `LEAD_NOTIFY_KICK` | não | "1" manda o aviso de lead logo depois da busca de leads, sem esperar o ciclo de 1 min |
| `LEAD_NOTIFY_TEXT_SEM_EMOJI` | não | formato do aviso de lead |
| `LIVE_CACHE_MINUTES` | não | ajuste fino do cache ao vivo do Meta Ads |
| `MEDIA_CLIENT_QUOTA_MB` | não | cota de mídia por cliente, em MB (padrão 10240) |
| `MEDIA_MAX_UPLOAD_MB` | não | tamanho máximo de um arquivo de mídia, em MB (padrão 500, teto 4096) |
| `MEDIA_TRANSCRIBE_PROVIDER` | não | provedor da transcrição de áudio e vídeo; sem ele não há transcrição |
| `META_APP_SECRET_WHATSAPP` | não | segredo de assinatura do webhook oficial do WhatsApp |
| `META_APP_SECRET_WHATSAPP_PREV` | não | segredo anterior durante a troca |
| `META_WEBHOOK_VERIFY_TOKEN_WHATSAPP` | não | token de verificação do webhook oficial |
| `WHATSAPP_CLOUD_WEBHOOK_ENABLED` | não | habilita a porta oficial do WhatsApp |
| `META_APP_SECRET_INSTAGRAM` | não | segredo do app do Instagram da Meta para conferir o HMAC do webhook do Instagram |
| `META_APP_SECRET_INSTAGRAM_PREV` | não | segredo anterior do app do Instagram, aceito junto com o atual durante a troca |
| `META_APP_SECRET_LEADGEN` | não | segredo do app de anúncios da Meta para conferir o HMAC do webhook leadgen |
| `META_WEBHOOK_VERIFY_TOKEN_INSTAGRAM` | não | token da verificação (hub.verify_token) do webhook do Instagram |
| `META_WEBHOOK_VERIFY_TOKEN_LEADGEN` | não | token da verificação (hub.verify_token) do webhook leadgen |
| `OPS_ALERT_EMAIL` | não | e-mails que recebem o alerta de operação (separados por vírgula); sem este nem `OPS_ALERT_WHATSAPP` o alerta cai em "sem destino", então defina ao menos um |
| `OPS_ALERT_ORG_ID` | não | organização que recebe os alertas de operação |
| `OPS_ALERT_WHATSAPP` | não | números que recebem o alerta de operação no WhatsApp (pela EvoGo da organização); veja `OPS_ALERT_EMAIL` |
| `OUTBOX_RESERVE_AFTER_CLAIM` | não | "1" faz o outbox de WhatsApp reservar a vaga do chip só depois de pegar a linha |
| `PROVIDER_ERROR_CLASSES_ENABLED` | não | "1" faz o número recusado pelo WhatsApp (erro 400 ou 422) virar NOT_SENT sem contar falha no chip |
| `PUBLIC_BASE_URL` | não | domínio público dos links e do snippet |
| `PUBLIC_INGEST_ENABLED` | não | grupos de rotas públicas abertos |
| `PUSH_VAPID_SUBJECT` | não | contato do Web Push (`mailto:` ou `https://`) |
| `SEND_SWITCHES_ENABLED` | não | "1" liga a leitura das chaves sem deploy (channels/sendAllowed.ts) no outbox e nos lançamentos |
| `TELEGRAM_BOT_TOKEN` | não | token do bot do Telegram para o alerta ao operador (D43) |
| `TELEGRAM_CHAT_ID` | não | conversa que recebe o alerta ao operador pelo Telegram |
| `TRACKING_HASH_KEY` | não | chave do HMAC do IP |
| `TRACKING_RATE_IP_PER_MIN` | não | limite de coleta do site por IP |
| `TRACKING_RATE_PIXEL_PER_MIN` | não | limite de coleta do site por pixel |
| `TRAFFIC_LEADS_BUSINESS_DAYS` | não | dias do horário comercial da busca de leads, de 0 (domingo) a 6 (padrão 1-6) |
| `TRAFFIC_LEADS_BUSINESS_HOURS` | não | horas do horário comercial da busca de leads, o fim não entra (padrão 7-20) |
| `TRAFFIC_LEADS_EVERY_MIN` | não | minutos entre buscas de leads no horário comercial, para os clientes de `TRAFFIC_LEADS_FAST_CLIENTS` (1 a 15, padrão 5) |
| `TRAFFIC_LEADS_FAST_CLIENTS` | não | ids de cliente, separados por vírgula, que usam TRAFFIC_LEADS_EVERY_MIN |
| `TRAFFIC_SOFT_TIMEOUT_MS` | não | prazo curto das consultas de tráfego antes de cair no cache |
| `TRUST_PROXY` | não | saltos de proxy |
| `WEBHOOK_PATH_KEY` | não | chave que assina o caminho dos webhooks de chip |
| `WEBHOOK_PATH_KEY_PREV` | não | chave anterior do caminho do webhook, aceita durante a troca |
| `WHATSAPP_CLIENT_DAILY_CAP` | não | teto diário de envios por cliente (sendGate) |
| `WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED` | não | "1" faz a EvoGo enviar com o token do chip da linha e segura a linha cujo chip não tem token |
| `WHATSAPP_MAX_HOLD_HOURS` | não | quanto um envio pode ficar segurado (sendGate) |
| `WHATSAPP_MAX_INTERVAL_SECONDS` | não | teto do intervalo entre envios no mesmo chip (sendGate) |
| `WHATSAPP_MAX_RECIPIENTS_PER_ACTION` | não | teto de destinatários por ação (sendGate) |
| `WHATSAPP_MIN_INTERVAL_SECONDS` | não | intervalo mínimo entre envios no mesmo chip (sendGate) |
| `WHATSAPP_SUPPRESSIONS_ENABLED` | não | "1" faz o portão do WhatsApp respeitar o descadastro (contato que manda só SAIR, PARAR ou CANCELAR) |
| `WHATSAPP_MASTER_REPLIES_ENABLED` | não | "1" habilita o tratamento de respostas ao número mestre (1B.11): grava descadastro organizacional (D28 provisória) e abre tarefa interna à agência sem criar conversa |
| `AUTOMATIONS_SIMULATOR_ENABLED` | não | "1" (IG.8/a) liga o simulador de fluxos, a publicação com hash normalizado e a ativação exigindo simulação bem-sucedida da versão (409 se não simulada); desligada, as três rotas respondem 404 |
| `AUTOMATIONS_UI_ENABLED` | não | IG.9a | "1" (exige AUTOMATIONS_SIMULATOR_ENABLED=1) liga as rotas da tela de automações do Instagram (lista, criar, editar, desligar); ao ativar, as palavras da versão ativada vão para o gatilho; desligada, respondem 404 |
| `AUTOMATIONS_SENDS_UI_ENABLED` | não | IG.9d | "1" (exige AUTOMATIONS_UI_ENABLED=1) liga as rotas da tela Controle de envios das automações (estado por cliente: ligado, pausado ou segurado pelo teto, com o motivo; pausar com motivo e retomar, só OWNER e ADMIN); desligada, respondem 404 |
| `AUTOMATIONS_UI_ENABLED` | não | IG.9a | "1" (exige AUTOMATIONS_SIMULATOR_ENABLED=1) liga as rotas da tela de automações do Instagram (lista, criar, editar, desligar); ao ativar, as palavras da versão ativada vão para o gatilho; desligada, respondem 404; IG.9c, mesma chave, só leitura: GET /api/automations/summary (contadores de 7 dias, qualquer usuário do cliente), GET /api/automations/contacts e GET /api/automations/contact-runs (OWNER, ADMIN e GESTOR; sempre com cliente e organização na consulta) |
| `AUTOMATIONS_UI_ENABLED` | não | IG.9a | "1" (exige AUTOMATIONS_SIMULATOR_ENABLED=1) liga as rotas da tela de automações do Instagram (lista, criar, editar, desligar); ao ativar, as palavras da versão ativada vão para o gatilho; desligada, respondem 404; IG.9c, mesma chave, só leitura, sempre com cliente e organização em cada consulta: GET /api/automations/summary (só números e datas, nenhum dado de pessoa, por isso aberto a qualquer usuário do cliente; conta os 7 dias de calendário de Brasília, hoje incluído, só envio real do Instagram), GET /api/automations/contacts (busca e página de 50 no banco), GET /api/automations/contacts/export (CSV de todos os contatos da busca, até 5000, com aviso de truncado) e GET /api/automations/contact-runs (histórico paginado de 50), as três últimas só OWNER, ADMIN e GESTOR |
| `AUTOMATION_WHATSAPP_HISTORY_ENABLED` | não | 4.11 | "1" acrescenta no histórico por contato a informação já gravada do envio WhatsApp: dentro da janela de 24 h, por modelo (nome e idioma) ou motivo de passo pulado; sem migração. Desligada, não acrescenta os detalhes. Lido em automations/leituraUi.ts |
| `AUTOMATIONS_UI_ENABLED` | não | IG.9a | "1" (exige AUTOMATIONS_SIMULATOR_ENABLED=1) liga as rotas da tela de automações do Instagram (lista, criar, editar, desligar); ao ativar, as palavras da versão ativada vão para o gatilho; desligada, respondem 404; IG.9c, mesma chave, só leitura, sempre com cliente e organização em cada consulta: GET /api/automations/summary (só números e datas, nenhum dado de pessoa, por isso aberto a qualquer usuário do cliente, decisão do coordenador; conta os disparos reais do Instagram que começaram nos 7 dias de calendário de Brasília, hoje incluído, e os contatos criados nesse período; fuso fixo UTC-3, sem horário de verão desde 2019); com a chave desligada as quatro leituras respondem 404 com code AUTOMATIONS_UI_OFF, e só esse código esconde a seção na tela, GET /api/automations/contacts (busca e página de 50 no banco), GET /api/automations/contacts/export (CSV em partes de até 5000 contatos, ?busca=&parte=N; a resposta traz parte, partes, de, ate e a tela mostra o botão da próxima parte) e GET /api/automations/contact-runs (histórico paginado de 50), as três últimas só OWNER, ADMIN e GESTOR; IG.poll-ui: GET /api/automations/instagram/midias?clientId= (posts recentes do Instagram para o seletor do gatilho, só leitura, sem token; OWNER, ADMIN e GESTOR) |
| `WHATSAPP_SUPPRESSION_REVOKE_ENABLED` | não | "1" (só com `WHATSAPP_SUPPRESSIONS_ENABLED=1`) liga o descadastro com confirmação na entrada do WhatsApp (SAIR pergunta, SIM em 24 h descadastra, ENTRAR reativa só destinatário de aviso) e a rota de revogação `POST /api/whatsapp/suppressions/revoke` (1.10b-1, D27/D70) |
| `WHATSAPP_OPTOUT_DIRECT_ENABLED` | não | "1" (1.10b-2, só com `WHATSAPP_SUPPRESSIONS_ENABLED=1`) liga o descadastro direto: botão "Parar promoções" da Meta e erro 131050 gravam sem perguntar, o descadastro cancela envio em massa e automação na fila, SAIR velho (6 h) e SAIR sem SIM em 24 h descadastram direto |
| `IG_DM_INBOX_ENABLED` | não | IG.dm | "1" liga a caixa de Direct do Instagram (projeção das mensagens e rotas /api/automations/direct/*), só para as contas de IG_DM_ACCOUNTS; desligada, as rotas respondem 404 IG_DM_OFF e nada grava |
| `IG_DM_ACCOUNTS` | não | IG.dm | lista de ids de channel_accounts (vírgula) liberados na caixa de Direct; vazia = nenhuma conta |
| `IG_DM_SEND_ENABLED` | não | IG.dm | "1" (com IG_DM_INBOX_ENABLED) libera o envio da equipe pela caixa de Direct, só dentro da janela de 24 h |
| `IG_DM_POLL_ENABLED` | não | IG.dm | "1" (com IG_DM_INBOX_ENABLED) sobe a busca periódica do Direct pela Graph (60 s) |
| `IG_DM_RETENTION_DAYS` | não | IG.dm | dias de guarda do texto das mensagens da caixa de Direct; padrão 90 |
| `WHATSAPP_MARKETING_PROOF_ENABLED` | não | "1" (1.21) segura de vez (SKIPPED) o envio de marketing (envio em massa do CRM e mensagem de lançamento para contato) sem prova de permissão de marketing no lead ou no contato do WhatsApp; desligada por padrão, nada muda no envio |

Também lida no start (`backend/scripts/start.sh`), não pelo código TypeScript:

| Nome | Obrigatória | Para que serve |
|---|---|---|
| `MIGRATE_ON_START` | não | sem valor ou 1 migra no start; 0 exige migrar antes por `scripts/migrate.sh` |
| `ADMIN_EMAIL` | não | e-mail do primeiro usuário; só para banco sem usuários (com o dump restaurado não é usada) |
| `ADMIN_PASSWORD` | não | senha do primeiro usuário (mínimo 10 caracteres); só para banco sem usuários |
| `ADMIN_NAME` | não | nome do primeiro usuário; só para banco sem usuários |
| `ORG_NAME` | não | nome da organização criada junto; só para banco sem usuários |
| `ORG_SLUG` | não | apelido (slug) da organização criada junto; só para banco sem usuários |

Nomes que as tarefas em andamento criam (ainda podem não existir no código; entram aqui para não faltar):

| Nome | Obrigatória | Tarefa | Para que serve |
|---|---|---|---|
| `OPS_ALERT_LEVELS_ENABLED` | não | 0.20a | níveis do alerta de operação |
| `IG_PUBLIC_REPLY_ENABLED` | não | IG.6/c | "1" aceita o nó `resposta_publica` e envia a resposta pública ao comentário pela fila do Instagram (uma por comentário, teto próprio de 30/h por conta, ambíguo = falha sem reenvio, D106 provisória); desligada, o nó é tipo desconhecido e a linha pública que estiver na fila fica segurada |
| `IG_MESSAGING_TRIGGERS_ENABLED` | não | IG.5/b | "1" liga os gatilhos do Direct no processador do Instagram: palavra no Direct, resposta a Story, menção em Story e ig.me com ref; a execução nasce com o gatilho já casado; precisa também de `automations.run`; desligada, o processador ignora e a webhook grava como hoje |
| `IG_FLOW_STEPS_V1B_ENABLED` | não | IG.7b/2 | "1" liga os passos v1, parte 2 (só Instagram), e só vale com `IG_FLOW_STEPS_V1_ENABLED` também em "1" (sem a /1, fica desligada): condição pela origem `ref` do contato; pedir e-mail ou telefone com 2 tentativas (saída, ajuda que passa para humano, validação; a 2ª errada segue por "invalido" = "não informou"); resposta no Direct retoma execução parada em botões ou pedir dado (entrega em `automation_run_replies`, uma por evento da conta; texto apagado ao consumir); link rastreado `/r/:token/:ref` com destino em `automation_links`, domínio na lista do ADMIN (`/api/automations/link-domains`) e clique em `automation_link_clicks` (o nginx manda esse caminho de 2 segmentos ao backend; `/r/:token` segue sendo o relatório público; o caminho sai mascarado dos logs); exige `PUBLIC_BASE_URL` (ou `FRONTEND_URL`) https para publicar link; desligada, nada muda |
| `IG_FLOW_STEPS_V1_ENABLED` | não | IG.7b/1 | "1" liga os passos v1, parte 1: mensagem com imagem, botões ou respostas rápidas com a alternativa "Responda com o número da opção" e o número escolhendo a opção, espera recusada na publicação quando passa da janela (soma até um envio acima de 23 h), chave solta e texto longo recusados; desligada, nada muda |
| `IG_ICE_BREAKERS_ENABLED` | não | IG.6/c | "1" liga `PUT /api/instagram/clients/:clientId/accounts/:accountId/ice-breakers` (perguntas iniciais do Direct, só OWNER/ADMIN); desligada, 404 |
| `IG_COMMENTS_POLL_ENABLED` | não | IG.poll | "1" liga a consulta periódica dos comentários do Instagram pela API (reserva do webhook com o app em acesso padrão), só dos posts marcados em automação (`gatilho.midias` do fluxo de comentário no ar; `automation_triggers.media_ids` com `all_posts` falso): grava cada comentário novo em `inbound_items` com `via = 'poll'` e a mesma `dedupe_key` do webhook; cursor por conta em `ig_comment_poll_cursors`, iniciado em agora (não pega comentário velho); lê o post só quando nunca lido, com `comments_count` mudado ou com continuação aberta, até o fim, com teto de 2.000 comentários, 60 chamadas e 2 min por conta e rodada; fluxo de qualquer post não ativa a consulta e a troca de comentário com contagem igual não é lida (limitações aceitas); posts não marcados e os de mais de 7 dias continuam pela ponte do Orgânico; precisa de `automations.run`; desligada, nada é lido nem gravado |
| `IG_INBOUND_PROCESS_ENABLED` | não | IG.poll | "1" registra o processador do Instagram (comentário e Direct) no ciclo de entrada e roda o ciclo do Instagram a cada 10 s; comentário de mais de 2 h fecha `ignorado` (`comentario:antigo`); sem `automations.run` não aluga nada; desligada, os itens do Instagram ficam em `recebido` |
| `AUTOMATIONS_ACCOUNTS` | não | IG.poll | ids de `channel_accounts` separados por vírgula: com a lista preenchida, o motor, a consulta de comentários, o processador de entrada do Instagram e a fila de envio do Instagram só agem nas contas listadas; as outras ficam como se `automations.run` estivesse desligada (nada é consultado, alugado, expirado nem enviado) e a tela de Automações mostra o motor desligado para o cliente sem conta listada. Não liga nada: a conta listada continua obedecendo `automations.run` e as outras chaves. Vazia ou ausente: comportamento de sempre. Lida na hora em `channels/sendAllowed.ts` (`contasAutomacao`) |
| `AUTOMATIONS_ENGINE_ENABLED` | não | IG.poll | "1" agenda o motor de automações (`runAutomationsOnce`) a cada 10 s, só com o Instagram (não aluga execução do WhatsApp nem varre a fila e as paradas dele); obedece `automations.run` |
| `AUTOMATIONS_ENGINE_WHATSAPP_ENABLED` | não | IG.poll | "1" põe o WhatsApp no motor agendado; não ligar antes de resolver as pendências IG.poll-rev1 P1-01 (o despacho da `whatsapp_outbox` não confere `automations.run`) e P1-02 (a linha de automação reenvia depois de envio incerto); ausente, o motor agendado é só do Instagram |
| `IG_OUTBOX_ENABLED` | não | IG.poll | "1" agenda a fila de envio do Instagram (`runInstagramOutboxOnce`) a cada 10 s; obedece `automations.run`, `sends.all`, `instagram.send` e os tetos |
| `IG_COMMENTS_POLL_INTERVAL_MIN` | não | IG.poll | intervalo da consulta de comentários em minutos, padrão 3 (1 a 60); lido no boot |
| `IG_OUTBOX_MAX_AGE_MIN` | não | IG.poll | prazo de frescor (min) da resposta ao comentário, padrão 60, limitado a 7 dias: o processador não abre execução de comentário mais velho (menor entre 2 h e isto); o motor agendado para como `expirado` o passo que roda mais que isto depois do comentário, da última resposta ou do fim da última espera do fluxo, e a linha sai com validade até esse prazo; a fila agendada cancela como "expirada: linha antiga na fila" a linha mais velha que isto, sem chamar a Meta |
| `IG_CONNECTION_PAUSE_ENABLED` | não | IG.6b-a | token do Instagram inválido pausa as automações no ar do cliente e avisa os OWNER 1x a cada 24 h |
| `IG_SEND_LIMITS_ENABLED` | não | IG.8/c | teto do app do Instagram (600/h, 4.800/dia, D93 provisória; `instagram.appCap` em app_settings só baixa), parada do fluxo com mais de 20% de falha na última hora (mínimo 20 envios, vira `pausado_por_sinal`, sem volta automática) e `cancelOpenFor` por fluxo e conta |
| `IG_CONNECTION_DIAGNOSTIC_ENABLED` | não | IG.1b | "1" habilita GET /api/clients/:id/instagram-diagnostic (só agência) com pré-requisitos, etapa em que parou, erro traduzido, último evento e dias até a primeira automação; desligada, responde 404 |
| `SUPPORT_EMAIL` | não | IG.1b | e-mail do suporte da agência exibido no diagnóstico da conexão Instagram (D74) |
| `SUPPORT_SLA` | não | IG.1b | prazo de resposta do suporte da agência exibido no diagnóstico da conexão Instagram (D74) |
| `LEAD_NOTIFY_EXPIRED_ALERT_ENABLED` | não | 0.11 | alerta (aviso) à agência do lead descartado depois de 6 h na fila; D25 provisória |
| `WHATSAPP_CONNECTION_START_ENABLED` | não | 1C.3 | "1" liga `POST /api/whatsapp/connection/start` e `POST /api/whatsapp/connection/complete` (código de uso único da conexão do WhatsApp oficial, seção "1C.3 Código de uso único da conexão"); desligada, as duas respondem 404 antes do login e nada lê nem grava em `whatsapp_connection_codes`; ligar só com as migrações `20261223100000`, `20261223100100` e `20261223100200` aplicadas e os dois índices com `indisvalid = true`. Até a 1C.1 trocar o adaptador da Meta, o complete responde 503 `META_NAO_CONFIGURADA` |
| `WHATSAPP_QR_RISK_GATE_ENABLED` | não | 1.24 | QR só depois do aceite de risco do OWNER |
| `PUSH_DEDUPE_RELEASE_ON_FAIL` | não | 0.11 | push devolve a janela de dedupe na falha total; D25 provisória |
| `HEALTH_READY_METAS_503` | não | 0.19b | `/health/ready` responde 503 quando as metas falham |
| `WHATSAPP_SHARED_CHIP_CLIENTS` | não | 1.3-x | clientes que dividem um chip |
| `WHATSAPP_SHARED_CHIP_ONLY_LISTED_ENABLED` | não | 1.3-x | chip dividido só para os clientes listados |
| `WHATSAPP_GATEWAY_BY_CHIP_ENABLED` | não | V3.3-b | gateway de WhatsApp escolhido por chip |
| `WHATSAPP_OUTBOX_PRIORITY_ENABLED` | não | V3.7-a | grava e ordena a fila por prioridade; ligar somente após conferir a migração `20261216100000_v3_7_outbox_prioridade` em `_prisma_migrations` |
| `WHATSAPP_OFFICIAL_WINDOW_ENABLED` | não | 1B.10 | bloqueia envio pela conta Cloud após 23h50 da última entrada do provedor |
| `WHATSAPP_CHAT_IDENTITY_ENABLED` | não | 1.7-c, 1.8-c | "1" liga a conversa pela chave (cliente, número, contato) sem duplicar em corrida, as datas reais da conversa, a lista por `lastMessageAt` com cursor e as colunas novas da mensagem (`direction`, `numberId`, `kind`, `origin`, `clientId`); desligada, nada muda no que é gravado; ligar só com o índice `chat_conversations_client_number_contact_key` válido (`indisvalid = true`) |
| `CHAT_CURSOR_ENABLED` | não | 3.2 | "1" marca `updated_at` (hora do banco, sob trava consultiva compartilhada do cliente) em toda gravação de conversa e mensagem de chat e liga `GET /api/whatsapp/changes?clientId=&cursor=&limit=` (cursor opaco, keyset até o ponto estável, até 200 linhas por tabela, 503 se a trava não vier em 2 s); desligada, nada muda e a rota responde 404; ligar só com as migrações `20261221150000`, `20261221150100` e `20261221150200` aplicadas e os índices com `indisvalid = true` |
| `GOV_TASKS_CURSOR_ENABLED` | não | GT.3 | "1" liga o cursor opcional de `GET /api/tasks`: só com a chave e o parâmetro `cursor` (vazio = primeira página; `limit` 1 a 200, padrão 50) a lista vem em páginas por `createdAt desc, id desc` com `nextCursor`; cursor inválido = 400. Desligada, ou sem `cursor`, a resposta é igual à de antes, byte a byte. Sem migração |
| `GOV_PORTFOLIO_STATES_ENABLED` | não | GT.16 | "1" liga os estados do dado na carteira (`GET /api/agency/portfolio`): `estadoDado` por classe, `leads24hValor`, alerta `SYNC_NEVER` e `SYNC_STALE` pelo limiar de `app_settings` `frescor.limiares` no lugar das 48 h; cadastrar o limiar antes de ligar; desligada, a resposta é a de antes |
| `GOV_AUDIT_PERSIST_ENABLED` | não | GT.6a | "1" liga a trilha persistente em `governance_events` (`governance/eventos.ts`, `registrarEvento()` com redaction por allowlist, `request_id`, `result`, `actor_role`): meta do Tráfego (`PUT /api/traffic/:clientId/config`, kind `meta`, mesma transação) e ligar/desligar campanha, conjunto ou anúncio (kind `campanha_status`: `solicitado` antes da Meta, `ok`/`falhou` depois). Fail-closed: trilha fora = meta não muda e a Meta não é chamada (503 `TRILHA_INDISPONIVEL`). Conflito com o "pausa nunca barrada" do hub: D-08 c. Desligada, nada muda. |
| `GOV_ASSIGNMENT_WRITE_ENABLED` | não | GT.8 | "1" liga a escrita da atribuição de gestor (`governance/atribuicao.ts`: atribuir, transferir, substituto com fim, encerrar; CAS na linha TITULAR aberta, escrita dupla em `clients.manager_id`/`assigned_gestor_id`, evento `atribuicao` na trilha; exige também `GOV_AUDIT_PERSIST_ENABLED=1`) e faz o `PUT /api/clients/:id` recusar mudar `managerId`/`assignedGestorId` e o `POST /api/clients` recusar esses campos não vazios (422 `USE_ATRIBUICAO`). Nenhuma rota chama o serviço nesta tarefa (GT.27a). Nunca escreve em `client_members`. Desligada, nada muda. Sem migração |
| `GOV_ASSIGNMENT_READ_ENABLED` | não | GT.11 | "1" faz o handoff do Instagram (responsável da tarefa e destinatário do push) e `GET /api/dashboard/agency` (nome do gestor) lerem o titular vigente em `gov_assignments` (`governance/titular.ts`) no lugar de `clients.manager_id`/`assigned_gestor_id`. Sem titular: tarefa sem responsável, push à equipe interna e "Não atribuído". Ligar só depois do backfill do titular (GT.10b) e de `GOV_ACCESS_VIGENCIA_ENABLED` (GT.9). Desligada, lê os campos legados como antes; desligar é a volta. |
| `WHATSAPP_FILTER_GROUPS_ENABLED` | não | 1.9a | "1" descarta mensagens e recibos de grupos `@g.us` na EvoGo e Evolution antes da gravação; lotes Evolution preservam os demais itens. Status `@broadcast` continua sendo gravado e depois ignorado por falta de contato; WhatsApp Cloud não muda. Desligada, nada muda |
| `WHATSAPP_INBOUND_RETENTION_ENABLED` | não | 1.9/3 | "1" faz a limpeza diária (precisa de `DATA_RETENTION_DISABLED` diferente de 1) apagar, em lotes de 1.000 e até 50 lotes por dia, os itens de entrada do WhatsApp (`inbound_items`) feitos ou ignorados, inclusive os sem dono, com mais de 14 dias, e limpar o corpo dos eventos de todos os canais, inclusive do Instagram (regra D90, a mesma do ciclo de entrada); recebido, processando, falhou e pedido de descadastro ainda não tratado nunca saem. Liga também `GET /api/admin/whatsapp/entrada?horas=24` (OWNER: só a própria organização; SUPER_ADMIN: tudo e os itens sem organização): entrou, por estado, ignorado por motivo, adiado (eco, status, descadastro), sem dono, falhou. Desligada, nada é apagado e a rota responde 404 |
| `INBOX_PRESENCE_ENABLED` | não | 3.2d | "1" liga `POST /api/whatsapp/presence` (`{ clientId, conversationId, tipo: "vendo" }`, 204; até 20 batidas por minuto por usuário, 429 depois) e o evento `presence` no canal SSE (`GET /api/inbox/events`), só com ids e o tipo, sem `id:`, para quem tem o módulo whatsapp no cliente da conversa; some em 30 s sem batida; só em memória do processo, nada no banco (com mais de uma réplica, cada uma vê só as próprias batidas); D39 provisória: só "vendo"; só vale com `INBOX_SSE_ENABLED=1` (sem ela, ou desligada, a rota responde 404 e nenhum evento sai); não ligar junto com a 3.2e (`useInboxEvents`) enquanto `usePresenca` abrir um `EventSource` próprio, porque cada aba passa a usar 2 das 5 conexões SSE por usuário e o canal principal pode tomar 429 |
| `INBOX_WINDOW_TEMPLATE_ENABLED` | não | 3.1c | "1" liga `GET /api/whatsapp/chats/:id/janela` (conversa de número oficial: última mensagem recebida e modelos UTILITY aprovados que a tela preenche) e `POST /api/whatsapp/chats/:id/modelo` (envia o modelo escolhido pela fila existente de modelo e grava a mensagem do atendente); o envio também exige `WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED=1`; chip EvoGo/Evolution responde `official: false`; desligada, as duas rotas respondem 404 e nada grava; o front só mostra a janela com `VITE_INBOX_31C_ENABLED=1` |
| `PUSH_MENSAGEM_RECEBIDA_ENABLED` | não | 3.5 | "1" manda push "Nova mensagem no WhatsApp" ao responsável da conversa quando a entrada 1.9/1 grava mensagem nova do contato, depois do commit e sem esperar (falha no push não afeta a gravação). Só o responsável, se ainda tiver o módulo whatsapp no cliente e o evento ligado nas preferências; sem responsável, ninguém (D38 provisória). Sem texto, telefone nem nome do contato; no máximo 1 por conversa a cada 10 min (tag por conversa, validade 1 h). Ligar só com `CONVERSATION_ASSIGN_ENABLED` e a entrada 1.9/1 no ar |
| `CONVERSATION_ASSIGN_ENABLED` | não | 2.1a | "1" liga assumir e soltar a conversa (`POST /api/whatsapp/chats/:id/assign` e `/release`): assumir grava o usuário com UPDATE condicional só se a conversa estiver livre (já é seu: 200 sem regravar; de outro: 409 com o nome só se ele for da mesma organização); soltar só pelo responsável ou OWNER/ADMIN (403 para os outros); usuário apagado solta pela FK. Desligada, as duas rotas respondem 404. Ligar só com a migração `20261221160300_2_1a_e_responsavel_conversa` aplicada. 2.1b: liga também `POST /api/whatsapp/chats/:id/transfer` `{ toUserId, expectedAssignedUserId }` (responsável ou OWNER/ADMIN; destino ativo da mesma organização com whatsapp no cliente, senão 404; UPDATE condicional pelo responsável visto, 409 `CONVERSA_MUDOU` se mudou) |
| `CONVERSATION_SEND_LOCK_ENABLED` | não | 2.1b | "1", junto com `CONVERSATION_ASSIGN_ENABLED`, recusa com 403 `ENVIO_BLOQUEADO_RESPONSAVEL` o envio pela tela (`POST /api/whatsapp/chats/send`) de quem não é o responsável numa conversa assumida, OWNER/ADMIN inclusive (D37 provisória: transfere para si ou solta antes); conversa livre envia como hoje; a conferência trava a linha da conversa na transação do envio. Desligada, o envio fica igual a hoje |
| `CONVERSATION_SITUATION_ENABLED` | não | 2.1c | "1" liga a situação da conversa (`POST /api/whatsapp/chats/:id/situation` `{ situation: OPEN \| PENDING \| RESOLVED }`; com `CONVERSATION_ASSIGN_ENABLED`, conversa com outra pessoa só o responsável ou OWNER/ADMIN muda, senão 403 `SITUACAO_PROIBIDA`), as notas internas (`GET` e `POST /api/whatsapp/chats/:id/notes`; sem editar nem apagar; nunca vão ao contato nem ao log; saem no apagamento LGPD do titular e do cliente) e o tempo da primeira resposta: `first_inbound_at` na mensagem recebida pelo ciclo de entrada (origem `INBOUND`, hora do provedor), `first_response_at` na primeira resposta humana depois dela (painel com a fila ou celular), reabertura da conversa sem situação ou resolvida quando entra mensagem, e `GET /api/whatsapp/tempo-resposta?clientId=&dias=` (padrão 30, até 90; mediana e p90 em segundos). D18 provisória: histórico (`HISTORY`) e origem desconhecida não marcam nada; nada do histórico é reescrito. Desligada, as rotas respondem 404 e nada grava. Ligar só com a migração `20261221160700_2_1c_e_situacao_notas` aplicada |
| `GUARDA_AUTOMATICA_ENABLED` | não | 2.5 | guarda automática no fim da limpeza diária (mesmo ciclo de `backend/src/modules/ops/dataRetention.ts`): "simular" só conta e registra ids e contagens no log; "1" apaga em lotes as conversas de cliente que não existe mais e sem mensagem há 30 dias ou mais, com notas e mensagens; aborta com `clients` vazia ou com mais de 5 clientes sumidos. DECISAO PROVISÓRIA D17 (conservadora) |
| `WHATSAPP_OUTBOX_PARALLEL_ENABLED` | não | 1.11 | executor paralelo da fila de WhatsApp por chip e cliente |
| `WHATSAPP_WEBHOOK_LIMITS_ENABLED` | não | 1.5c | "1" liga o limite de recusas por numberId e o semáforo de POSTs simultâneos (por conta e global, 503 com Retry-After curto) nos webhooks de entrada do WhatsApp; D55 provisória, desligada por padrão |
| `LEAD_NOTIFY_OUTBOX_ENABLED` | não | V3.16a | "1" faz o WhatsApp do aviso de lead e do reenvio virar linhas `LEAD_NOTIFY` na fila (`whatsapp_outbox`), com prioridade de resposta e teto do executor, sem janela 08h-21h na fila (o horário, se ligado, fica no despachante com `LEAD_NOTIFY_HOURS_ENABLED`); só para a organização com chip do aviso apontado em `app_settings` `leadNotify.outboxChip` `{ "instanceKey": "..." }` (chip EvoGo/Evolution, nunca o da conta mestre); sem chip, o aviso segue direto como hoje. Desligada, nada muda |
| `WHATSAPP_TEMPLATES_ENABLED` | não | V3.14a | "1" liga a sincronização dos modelos da conta oficial (chamada manual, sem agendador) e a conferência de modelo aprovado e parâmetros no `sendTemplate`; desligada, nada é lido nem gravado em `whatsapp_templates`; ligar só com a migração `20261221160400_v3_14a_whatsapp_templates` aplicada e os modelos sincronizados |
| `AUTOMATIONS_WHATSAPP_ENABLED` | não | 4.4 | "1" deixa o motor de automações rodar execução de conta do WhatsApp: enviar texto pela fila (`source_type` AUTOMATION, com opt-out, teto, horário e chaves da fila), mover etapa do lead pelo funil e criar tarefa; ausente, a execução do WhatsApp para com "canal sem motor" e os nós `mover_etapa` e `criar_tarefa` são recusados em qualquer canal; D31 provisória (só para quem escreveu nas últimas 24 h); desligada por padrão |
| `WHATSAPP_CHIP_CAP_RULES_ENABLED` | não | 0.35-a | teto diário do chip só sobe pela agência, com motivo; chip novo nasce no menor teto do cliente; ligar só depois da tela de teto (0.35-d e a tela de edição) |
| `WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED` | não | V3.15b | "1" liga o enfileiramento e o envio por modelo de utilidade pela fila (`whatsapp_outbox`, `mediaType = TEMPLATE`, `channelAccountId`) via `sendTemplate`, exigindo modelo sincronizado, `APPROVED`, categoria `UTILITY`, parâmetros conferidos e isolamento de conta, modelo e contato por cliente/organização; desligada, não enfileira e segura linhas de modelo sem chamar a Meta |
| `LEAD_NOTIFY_MASTER_ENABLED` | não | V3.16b | "1" faz o aviso automático de lead para a equipe do cliente sair pelo número mestre (conta oficial `MASTER` ativa da organização) com o modelo `aviso_lead_novo`, pela fila (`whatsapp_outbox`, `LEAD_NOTIFY`, `mediaType = TEMPLATE`). Só vale com as dependentes ligadas: `LEAD_NOTIFY_OUTBOX_ENABLED` (V3.16a), `WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED` (V3.15b) e `WHATSAPP_TEMPLATES_ENABLED` (V3.14a, modelos sincronizados). Recusa do mestre (sem mestre, conta não conectada, modelo não aprovado ou não sincronizado, erro no envio) cai uma vez por destino para o caminho de hoje (fila V3.16a ou EvoGo direta), sem refazer e-mail. O reenvio manual segue pelo caminho de hoje. Desligada por padrão; ligar é ok do dono. |
| `WHATSAPP_MASTER_CAP_ENABLED` | não | V3.14b | "1" liga o teto diário do número mestre oficial (padrão conservador 250 envios/dia, configurável só para baixo pelo ADMIN com registro em `governance_events`, alerta ao operador em 80%, devolução de vaga em recusa definitiva 4xx sem limite e limpeza diária dos contadores com mais de 7 dias em `ops/dataRetention.ts`) e a recusa de modelos da categoria MARKETING no número mestre (inclusive reclassificados pelo webhook da Meta); depende de `WHATSAPP_TEMPLATES_ENABLED=1` (sem ela, fica inativa com um aviso único no log para não derrubar o mestre); desligada, nada muda e as rotas de teto respondem 404 |
| `WHATSAPP_PRICING_METER_ENABLED` | não | V3.13b | "1" liga o medidor de custo das mensagens da Meta: o status da conta oficial do cliente grava categoria e "cobrável" em `chat_messages` (só onde ainda desconhecidos, ligados ao status certo do lote; `whatsapp/entradaMensagem.ts`, `whatsapp/statusMensagem.ts`, `channels/messagePricing.ts`) e liga `GET /api/admin/whatsapp/message-costs?month=AAAA-MM` (soma por cliente, mês e categoria, custo estimado pelas tarifas de `cost_rates` em BRL/BR); número mestre fora até a migração de pricing na fila; desligada, nada muda e a rota responde 404 |
| `WHATSAPP_MASTER_QUALITY_ENABLED` | não | 1B.14 | "1" liga o tratamento do webhook `phone_number_quality_update` da Meta para a conta oficial mestre (`channels/masterQuality.ts`, `masterQuality.controller.ts` e `whatsappCloud.webhook.ts`): processa só itens recém-inseridos em `inbound_items` com ordem por `entry.time`, grava qualidade e nível em `app_settings` por organização+conta (sem migração), `YELLOW`/`MEDIUM` explícito corta o teto pela metade 1x por degradação e avisa, `RED`, `FLAGGED` (decisão provisória) ou `DOWNGRADE` desligam `master.send` em `_system` com trilha em `governance_events`, alerta crítico e push aos OWNER; 2+ contas `MASTER` no mesmo WABA (ativas ou inativas) pausam `master.send` em `RED`/`FLAGGED`/`DOWNGRADE` com alerta crítico, WABA só com `MASTER` inativa dispara alerta crítico sem pausa e WABA sem nenhuma conta `MASTER` gera só log e aviso; pela rota, só `SUPER_ADMIN` altera/religa `master.send`; desligada, nada muda e as rotas de qualidade respondem 404 |
| `AUTOMATION_DAILY_CAPS_ENABLED` | não | 4.8 | "1" liga o teto por dia do fluxo e do chip no motor do WhatsApp: vaga do dia do fluxo reservada num contador atômico (app_settings `automations.flow.count:<fluxo>`, dia de Brasília) antes de gravar o envio; teto do fluxo em `automations.flow.cap:<fluxo>` (publicação, campo `tetoDiario`, só OWNER/ADMIN), nunca acima do teto do chip; teto atingido segura a execução até 08:05 do dia seguinte, sem passo e sem linha; cancelamento ou falha devolve a vaga; a 4.6 mostra o teto, o usado hoje e se a próxima seria segurada na resposta do simulador (`tetoEstimado`, só leitura); desligada por padrão, nada muda |
| `AUTOMATION_CONDITIONS_V2_ENABLED` | não | 4.9 | "1" liga as condições novas do nó condição: etapa do lead, origem do lead, horário (horas e dias, Brasília), janela de 24 h aberta (mesma fonte do envio, `lastInboundAt`) e contato descadastrado; etiqueta e campo (IG.4b) iguais; validação na publicação, avaliação no executor com o lead lido só do cliente da execução, linha no simulador; dado ausente ou tipo desconhecido = "não" (falha fechada); com a condição descadastrado no grafo o primeiro nó de envio ainda para a execução; troca o texto do teto diário para "volta amanhã às 08:05"; desligada por padrão, nada muda; as chaves novas no grafo são recusadas na publicação com a chave desligada |
| `AUTOMATION_WHATSAPP_TEMPLATES_ENABLED` | não | 4.10 | "1" liga o passo "enviar modelo" e a regra da janela de 24 h no motor do WhatsApp. Número oficial: janela aberta, texto livre; fechada (10 min antes das 24 h, mesmo ponto do portão e da 3.1c), o nó mensagem manda o `modelo` dele; sem modelo, o passo fica "pulado, sem modelo" e a execução segue ou para conforme `semModelo` (padrão parar); botões e pedido de dado fora da janela param com motivo legível. Nó `modelo`: modelo aprovado (UTILITY ou MARKETING) e variáveis com `{{first_name}}`/`{{username}}`, conferido na publicação no número oficial do fluxo, enviado pela fila de modelo da 3.1c (`whatsapp_outbox`, `TEMPLATE`, `source_type` AUTOMATION, `source_id` = stepKey; exige também `WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED=1`); marketing só com prova de permissão quando `WHATSAPP_MARKETING_PROOF_ENABLED=1`. Chip não oficial segue a D31, sem modelo. Linha no simulador; lead da execução prevalece na condição de etapa/origem; etapa/origem do contato fictício conferidas. Desligada por padrão, nada muda; modelo no grafo é recusado na publicação |
| `AUTOMATION_STOPS_ENABLED` | não | 4.7 | "1" liga as paradas do motor no WhatsApp: comprou (etapa VENDA do lead, em todas as contas do cliente, salvo o fluxo de pós-venda aberto pela própria mudança para VENDA), mudou de etapa (por pessoa, depois do início; a mudança feita pelo motor não conta) e a pessoa respondeu (D29: para de vez; em nó de botões ou pedir dado, a mensagem é a resposta do passo); para com motivo, cancela os passos abertos e as linhas da fila que ainda não saíram; desligada por padrão, nada muda |
| `APP_ENCRYPTION_KEY_ID` | não | V3.8-a | identificador da chave de cifra atual |
| `APP_ENCRYPTION_KEY_PREVIOUS` | não | V3.8-a | chave anterior, aceita durante a troca |
| `APP_ENCRYPTION_KEY_PREVIOUS_ID` | não | V3.8-a | identificador da chave anterior |

### growthos-frontend

FATO (`frontend/Dockerfile:14-28`):

| Nome | Obrigatória | Para que serve |
|---|---|---|
| `VITE_ENABLED_TABS` | não | abas do painel; argumento de build, vale só na hora do build |
| `VITE_TERMS_ACCEPT_MODAL` | não | "1" mostra a janela de aceite dos termos ao usuário do cliente; argumento de build |
| `VITE_IG_CONNECTION_DIAGNOSTIC_ENABLED` | não | "1" libera a tela de diagnóstico e pré-requisitos da conexão Instagram (IG.1b, só agência); argumento de build |
| `VITE_IG_AUTOMATIONS_UI_ENABLED` | não | "1" (IG.9a) mostra a aba Automações com a lista, o formulário e a ativação só depois de simular; argumento de build; precisa de AUTOMATIONS_UI_ENABLED e AUTOMATIONS_SIMULATOR_ENABLED no backend |
| `VITE_AI_SUGGESTIONS_REVIEW_ENABLED` | não | "1" (6.11) mostra na aba Automações a seção "Sugestões da IA" (lista, editar, aprovar e rejeitar com confirmação); argumento de build (padrão 1 no Dockerfile); precisa de AI_SUGGESTIONS_REVIEW_ENABLED no backend, que por padrão está desligada |
| `VITE_AI_COMMENT_REPLY_ENABLED` | não | "1" (6.7) mostra no Orgânico o botão "Sugerir resposta com IA" em comentário pendente (só agência) e a resposta a comentário na tela de aprovação, com a situação do comentário e o aviso de já respondido; argumento de build, padrão 0 (desligada) no Dockerfile; precisa de AI_COMMENT_REPLY_ENABLED no backend |
| `VITE_AI_SEND_RESOLVE_ENABLED` | não | "1" (FIX-sending-incerto) mostra na tela de aprovação a seção "Envios sem confirmação". Argumento de build em linha própria, padrão 0 (desligada) no Dockerfile; precisa de `AI_SEND_RESOLVE_ENABLED` no backend |
| `VITE_AI_WHATSAPP_SUGGEST_ENABLED` | não | "1" (6.8/2) mostra no painel da conversa da caixa, só para a agência, o botão "Sugerir resposta com IA", o motivo quando não pode sugerir, a sugestão pendente com Editar, Aprovar e enviar e Rejeitar, e o estado do envio (pendente, enviando, enviada, falhou, envio incerto); também a resposta no WhatsApp na tela de aprovação. Argumento de build em linha própria, padrão 0 (desligada) no Dockerfile; precisa de `AI_WHATSAPP_SUGGEST_ENABLED` no backend |
| `VITE_AI_QUALIFY_UI_ENABLED` | não | "1" (6.5/2) mostra a nota de qualificação aprovada na lista e na ficha do lead (CRM), o botão "Qualificar com IA" e a sugestão de qualificação formatada (nota, motivo, próxima ação) na tela de aprovação; argumento de build (padrão 1 no Dockerfile); precisa de AI_LEAD_QUALIFY_UI_ENABLED no backend, que por padrão está desligada |
| `VITE_AI_KNOWLEDGE_UI_ENABLED` | não | "1" (6.6/2) mostra a entrada "Base da IA" no menu do cliente: a agência lista, cria, edita, desativa, reativa e apaga os itens da base de conhecimento, vê o aviso de que a base é só informação do negócio, a contagem de itens (até 100) e de caracteres, quem editou e quando, o que a máscara esconde em cada item e como o teto corta. Só OWNER, ADMIN e GESTOR (GESTOR com o módulo Automações ou CRM liberado); os outros papéis não veem a entrada. Argumento de build (padrão 1 no Dockerfile); precisa de AI_KNOWLEDGE_ENABLED no backend, que por padrão está desligada (a tela avisa e não grava nada) |
| `VITE_IG_FLOW_EDITOR_ENABLED` | não | "1" (IG.9b) mostra na aba Automações o editor em lista (botão "Editar passos"): passos numerados com adicionar, editar, remover e reordenar, desvio por botão e por condição num seletor ("Se clicar em X, ir para: Passo 3"), "Termina aqui", confirmação ao excluir passo que é destino, erro do servidor junto ao passo; salvar publica versão nova (POST /flows/:id/publish) e ligar continua só depois de simular, agora caminho a caminho (um cenário por botão, condição e dado) para cobrir todos os passos; argumento de build (padrão 1 no Dockerfile); precisa de VITE_IG_AUTOMATIONS_UI_ENABLED e das chaves AUTOMATIONS_UI_ENABLED e AUTOMATIONS_SIMULATOR_ENABLED no backend; sem rota nova nem chave de backend (a lista passou a devolver o campo `grafo`). Tipos de passo: os de TIPOS_NO do motor (graph.ts); `mover_etapa` e `criar_tarefa` exigem AUTOMATIONS_WHATSAPP_ENABLED e `resposta_publica` exige IG_PUBLIC_REPLY_ENABLED, e sem elas o servidor recusa e o editor mostra a frase junto ao passo. Os passos da IG.7b/1 (IG_FLOW_STEPS_V1_ENABLED) entram com uma linha em CATALOGO e um ramo em montarNo, lerNo e errosDoPasso de passos.ts; grafo com tipo fora do catálogo não abre no editor |
| `VITE_WA_FLOW_EDITOR_ENABLED` | não | "1" (4.12) deixa o editor em lista abrir os fluxos de conta do WhatsApp (botão "Editar passos" no cartão do fluxo): enviar texto, enviar modelo aprovado (escolha do modelo e das variáveis, lido de GET /api/automations/flows/:id/whatsapp-templates), esperar (até 7 dias), condições (etiqueta, campo e as da 4.9: etapa, origem, horário, janela de 24 h, descadastrado), etiqueta, campo, etapa, tarefa, lead e passar para a equipe; sem botões, pedido de dado nem resposta no comentário. Valida na tela as regras da publicação (modelo aprovado do número oficial, variáveis, 500 caracteres) e avisa que no número oficial, fora da janela de 24 h, só sai modelo; simulação por caminho com a janela aberta ou fechada, etapa, origem e hora. Argumento de build (padrão 1 no Dockerfile); precisa de VITE_IG_AUTOMATIONS_UI_ENABLED. No backend usa AUTOMATIONS_UI_ENABLED (a lista passou a devolver `canal` e `oficial`) e AUTOMATION_WHATSAPP_TEMPLATES_ENABLED para a lista de modelos (GET /api/automations/flows/:id/whatsapp-templates, OWNER, ADMIN e GESTOR, com organização e cliente do fluxo na consulta; chave desligada responde 404 e o passo de modelo some da tela). Criar fluxo de WhatsApp continua fora da tela (a conta é escolhida pela agência) |
| `VITE_IG_SENDS_CONTROL_UI_ENABLED` | não | "1" (IG.9d) mostra o bloco Controle de envios no alto da aba Automações; argumento de build; precisa de AUTOMATIONS_SENDS_UI_ENABLED e das chaves da IG.9a no backend |
| `VITE_IG_CONTACTS_ENABLED` | não | "1" (IG.9c) mostra na aba Automações a seção Contatos (busca, etiquetas, campos, origem, histórico por contato "por que recebeu isso", botão Baixar CSV com ponto e vírgula, BOM e proteção contra fórmula) e a faixa "Últimos 7 dias"; Contatos só para OWNER, ADMIN e GESTOR; argumento de build (padrão 1 no Dockerfile); precisa de VITE_IG_AUTOMATIONS_UI_ENABLED e das chaves AUTOMATIONS_UI_ENABLED e AUTOMATIONS_SIMULATOR_ENABLED no backend; sem chave nova de backend |
| `VITE_IG_CONTACTS_ENABLED` | não | "1" (IG.9c) mostra na aba Automações a seção Contatos (busca, etiquetas, campos, origem, histórico por contato "por que recebeu isso", botão Baixar CSV feito no servidor, com ponto e vírgula, BOM e proteção contra fórmula; origem do histórico só quando a execução prova (comentário), senão "Origem não registrada") e a faixa "Últimos 7 dias"; Contatos só para OWNER, ADMIN e GESTOR; se o backend responde 404 (chave desligada) a seção e a faixa somem e a tela fica como era; argumento de build (padrão 1 no Dockerfile); precisa de VITE_IG_AUTOMATIONS_UI_ENABLED e das chaves AUTOMATIONS_UI_ENABLED e AUTOMATIONS_SIMULATOR_ENABLED no backend; sem chave nova de backend |
| `BACKEND_HOST` | não | nome do serviço do backend para o nginx (padrão `backend`; no Easypanel, o nome do serviço) |
| `NGINX_ENVSUBST_FILTER` | não | já vem `BACKEND_HOST` no Dockerfile; não mexer |

### Vigia e backup (no servidor, não em serviço do Easypanel)

Arquivo `/etc/growthos-vigia.env`, como em `docs/VIGIA.md`:

| Nome | Obrigatória | Para que serve |
|---|---|---|
| `TELEGRAM_BOT_TOKEN_FILE` | não | arquivo com o token do bot (ou `TELEGRAM_BOT_TOKEN` direto) |
| `ALERT_EMAIL_FROM` | não | remetente do e-mail de alerta |
| `ALERT_SMTP_URL` | não | servidor SMTP com TLS |
| `ALERT_SMTP_USER` | não | usuário do SMTP |
| `ALERT_SMTP_PASS_FILE` | não | arquivo com a senha do SMTP (ou `ALERT_SMTP_PASS` direto) |
| `VIGIA_URL` | não | endereço checado (padrão o `/health` público) |
| `VIGIA_FALHAS` | não | falhas seguidas antes do alerta |
| `VIGIA_REPETIR_MIN` | não | minutos entre avisos |
| `VIGIA_TIMEOUT_S` | não | espera pela resposta, em segundos |
| `VIGIA_ESTADO_DIR` | não | pasta do estado e do lock |
| `BACKUP_LOG` | não | log do backup diário |
| `BACKUP_LATEST_JSON` | não | resumo do último backup |
| `BACKUP_MAX_H` | não | idade máxima do último backup, em horas |
| `NODE_BIN` | não | caminho do node para o cron |

`TELEGRAM_CHAT_ID` e `ALERT_EMAIL_TO` são as mesmas do backend (tabela acima).

## Restaurar o banco

Siga `docs/RESTAURACAO.md` e confira o dump antes com `scripts/restore-test.sh`. Depois de restaurar no `growthos-db`, o `prisma migrate deploy` roda no start do backend (`backend/scripts/start.sh`): FATO do deploy de 14/12 em `ESTADO.md`, as migrações foram aplicadas no start. Se o dump for mais velho que o código, as migrações novas entram sozinhas nesse start.

## Conferência

Só depois de tudo no ar:

1. `/health` responde 200.
2. `/health/ready` responde 200 com o `buildSha` esperado. O token vai por arquivo, como o `scripts/deploy.sh` faz (`HEALTH_TOKEN_FILE`), nunca na linha de comando.
3. `BUILD_SHA.txt` do frontend mostra o mesmo sha.
4. As páginas públicas `/privacidade`, `/termos` e `/exclusao-de-dados` respondem 200.
5. Um usuário consegue entrar.
6. A fila do WhatsApp existe e as chaves de envio seguem desligadas (`WHATSAPP_SENDS_DISABLED` ligada e `WHATSAPP_EXECUTOR_DISABLED` ligada) até o dono liberar.

## Cronômetro

Para o ensaio da 0.39-b. Preencher na hora; hoje está vazio.

| Passo | Início | Fim | Minutos |
|---|---|---|---|
| Servidor, Docker e Easypanel | | | |
| Banco no ar | | | |
| Dump restaurado | | | |
| Backend no ar | | | |
| Frontend no ar | | | |
| DNS e certificado | | | |
| Vigia instalado | | | |
| Conferência | | | |
| Total | | | |

## O que este roteiro não cobre

- Grupos, Mautic e os outros sistemas da mesma VPS.
- Os chips do WhatsApp: reconectar é ação do dono.

A porta EvoGo começa fechada: `WHATSAPP_EVOGO_WEBHOOK_ENABLED=1` a habilita, junto ao grupo `meta_webhooks` de `PUBLIC_INGEST_ENABLED`. Configure `WEBHOOK_PATH_KEY` com pelo menos 32 caracteres; `WEBHOOK_PATH_KEY_PREV` aceita a chave anterior durante a rotação. A URL usa o id da conta e HMAC-SHA256 em base64url. O token próprio do chip precisa estar cadastrado. Não altere webhooks dos provedores antes das decisões D26 e D58.

| Variável | Obrigatória | Uso |
|---|---|---|
| `WEBHOOK_PATH_KEY` | não | Chave HMAC do caminho EvoGo. |
| `WEBHOOK_PATH_KEY_PREV` | não | Chave anterior durante a rotação. |
| `WHATSAPP_INBOUND_CYCLE_ENABLED` | não | "1" liga no boot o ciclo de entrada do WhatsApp (1.9-boot): mensagens recebidas pela EvoGo, Evolution e Cloud viram conversa e mensagem na caixa de entrada. Só roda junto com `WHATSAPP_SUPPRESSIONS_ENABLED=1`. |
| `WHATSAPP_EVOLUTION_WEBHOOK_ENABLED` | não | Habilita a porta Evolution com valor 1. |
| `WHATSAPP_EVOLUTION_WEBHOOK_SECRET` | não | Segredo dedicado do cabeçalho, com pelo menos 32 caracteres. |
| `WHATSAPP_EVOGO_WEBHOOK_ENABLED` | não | Liga a porta EvoGo quando vale 1. |
| `WHATSAPP_EVOGO_QUARANTINE_ENABLED` | não | Com valor 1, eventos de banimento temporário ou logout da EvoGo põem o chip em quarentena e abrem tarefa urgente. |

A porta provisória Evolution fica desligada até `WHATSAPP_EVOLUTION_WEBHOOK_ENABLED=1` e depende também de `PUBLIC_INGEST_ENABLED` com `meta_webhooks`. Configure `WHATSAPP_EVOLUTION_WEBHOOK_SECRET` com pelo menos 32 caracteres e envie-o em `x-webhook-secret`; o caminho `/api/webhooks/whatsapp/evolution/:numberId/:sig` usa HMAC de `evolution:<numberId>` com `WEBHOOK_PATH_KEY`. N12 e a compatibilidade do cabeçalho com o gateway ainda precisam de decisão e verificação antes da ativação.

`WHATSAPP_INBOUND_CYCLE_ENABLED=1` liga no boot (1.9-boot, `channels/whatsappInbound.agenda.ts`) o processador da 1.9/1 e o agendador `whatsapp-inbound`: primeira rodada 20 s depois de subir, depois a cada 5 s; rodada que alugou item chama a seguinte na hora. Cada rodada aluga itens de `inbound_items` do WhatsApp e grava conversa e `chat_messages` (texto vazio, D17), eco, status de entrega e descadastro. Ausente ou diferente de `1`: nada é registrado e nenhum timer sobe. Freio: `WHATSAPP_INBOUND_CYCLE_DISABLED=1`.

Trava do SAIR: o ciclo só liga com `WHATSAPP_SUPPRESSIONS_ENABLED=1` (sem ela, avisa no log e fica parado; os itens esperam em `recebido`, nada é fechado como ignorado). Com `WHATSAPP_SUPPRESSION_REVOKE_ENABLED=1` o SAIR pergunta e o SIM descadastra (1.10b-1); sem ela, o SAIR descadastra direto, sem perguntar, como a entrada antiga (`registrarSaidaDiretaWhatsapp`): o item fecha `feito` com a marca `optout:direto` (conta em `descadastros` do contador da entrada) e, com `WHATSAPP_OPTOUT_DIRECT_ENABLED=1` (1.10b-2), a mesma transação cancela a fila de massa e automação e as execuções abertas do contato (`cancelarFilaDoContato`). SAIR no número mestre sem `WHATSAPP_MASTER_REPLIES_ENABLED=1`: com `WHATSAPP_OPTOUT_DIRECT_ENABLED=1` grava direto a supressão da organização (D28) e cancela a fila do contato, sem tarefa nem resposta, e o item fecha `feito` com a marca `optout:mestre_direto` (FIX-cloud-sair); sem ela fica `ignorado` com `adiado:optout_mestre` e é guardado pela retenção, e com a chave do mestre ligada `backend/scripts/devolver-adiados.mjs` o devolve (até 14 dias). O botão "Parar promoções" no mestre também descadastra a organização sem a chave do mestre. O webhook do número oficial (Cloud) marca o SAIR/PARAR/CANCELAR digitado (`pediuSaidaWhatsapp`, como o chip) e grava SIM/ENTRAR com tipo próprio nas contas do cliente; antes da FIX-cloud-sair o SAIR digitado no número oficial não era visto. A gravação do SAIR no mestre e o descadastro direto do chip usam a trava consultiva do contato (`travar()`, `org:<id>` no mestre). No descadastro direto o SAIR nunca vira `falhou` por ter passado de 24 h (o teto de 24 h do ciclo não vale para ele, nem para o SAIR do mestre com `WHATSAPP_MASTER_REPLIES_ENABLED=1`), e `adiado:optout` volta pelo script sem o corte de 23 h. A limpeza dos corpos de `inbound_events` (D90) roda no máximo uma vez por minuto no agendador. O Instagram só é registrado no ciclo com `IG_INBOUND_PROCESS_ENABLED=1` (IG.poll, `instagram/igInbound.agenda.ts`, processador único de comentário e Direct); sem ela, os itens dele ficam em `recebido`. A fila de mídia recebida já sobe no boot desde a 1.12-3 (`INBOUND_MEDIA_QUEUE_ENABLED`).

### Versão da Graph API (0.46)

O padrão é `v22.0`, definido em `backend/src/config/metaGraph.ts`; `META_GRAPH_API_VERSION` pode sobrescrevê-lo. O plano não informa a data de fim de suporte: **conferir no changelog da Meta antes do deploy**. Na IG.1, conferir também a versão de cada app no painel e registrar as datas em `ESPERAS.md`. A atualização da 0.46 só se aplica se a versão vencer antes de IG.10a-1 mais 60 dias.

Para atualizar quando essa condição estiver comprovada:

1. Conferir o changelog e as versões dos apps, registrar as datas e comparar com IG.10a-1 mais 60 dias.
2. Atualizar o padrão central e a configuração `META_GRAPH_API_VERSION` dos ambientes que a sobrescrevem; revisar o mapa de erros e sua fonte para a nova versão.
3. Recapturar e identificar as fixtures da Meta com data, origem e versão; revisar os mapeamentos afetados.
4. Executar os testes e o typecheck do backend e rodar as jornadas de Tráfego e Orgânico em ensaio antes do deploy.

Cliente de IA (6.2): todas as funcionalidades futuras de IA usam `backend/src/modules/ai/client.ts` (`runAi`).
Configuração lida a cada operação; mudar modelo ou tarifa no ambiente exige reiniciar o processo, sem build nem deploy de código.
A pausa `ai.run` em app_settings de `_system` é consultada sem cache antes de cada tentativa; erro de leitura bloqueia a chamada.
A ausência da chave permite a operação somente quando AI_CLIENT_ENABLED estiver ligada, seguindo a semântica de pausa de sendAllowed.
O acumulado mensal usa mês UTC e incremento atômico por organização e cliente. O custo USD vem dos tokens informados pelo provedor:
entrada comum, saída, leitura e escrita de cache têm tarifas próprias. Como o schema da 6.1 não tem colunas de cache,
inputTokens acumula entrada comum mais leitura e escrita de cache; o resultado do cliente também devolve os quatro contadores separados.
Erros sem usage válido não inventam tokens nem custo. Se a persistência falhar após resposta válida, o erro sobe sem repetir a chamada paga.
Contexto da 6.4 e qualificação da 6.5/1: ver abaixo.

Contexto da IA (6.4), atrás de `AI_CONTEXT_ENABLED=1` (ausente, `buildAiContext` recusa): `backend/src/modules/ai/context.ts`, função pura.
- D34 (dono, 16/12): sim à IA, SEM telefone. Vão só o texto e o primeiro nome; o telefone vira um código. Precisa constar na
  política de privacidade e no contrato antes de ligar a chave (hoje as páginas dizem que nada vai para IA, e isso segue verdade com a chave desligada).
- Lista FECHADA (`AI_CONTEXT_FIELDS`): primeiro_nome (primeira palavra de `name`), temperatura, etapa, origem, tipo_origem,
  titulo_anuncio, texto_anuncio e UTMs. Só esses campos são lidos do lead; campo novo no lead não sai até entrar na lista.
  Telefone, e-mail, e-mails secundários, CPF, endereço, data de nascimento, sobrenome, campos personalizados, fbp/fbc e ids nunca saem.
- Máscara em todo texto (campos, mensagens e o `system`), depois de normalizar NFKC (dígitos de largura total viram ASCII):
  e-mail, inclusive com espaço em volta de @ e do ponto e escrito ("arroba", "(arroba)", "[at]", "at ... dot ...", "ponto") → `[email]`;
  CPF com pontuação → `[cpf]`; qualquer sequência de 8+ dígitos com até 3 separadores entre eles (+, espaço, ponto, vírgula, barra,
  parênteses, sublinhado, hífen, meia-risca, travessão: "+55", com e sem DDD, "11 98765 - 4321") → `[telefone]` (CEP e números
  longos somem junto, de propósito); sobrenomes do próprio lead → `[sobrenome]`. Nome que é só número é descartado.
  Datas comuns (dd/mm, dd/mm/aa, dd/mm/aaaa, aaaa-mm-dd) ficam, porque servem para qualificar.
  Limites declarados: telefone por extenso, com letra no meio ou partido em duas mensagens não é pego; a máscara do texto livre é
  um esforço razoável. O telefone do cadastro nunca sai.
- Só pelo montador (R4): pedido ao cliente com `leadId` ou `contextAudit` tem de ser o objeto congelado devolvido por `toAiRequest`;
  cópia, pedido montado à mão ou auditoria reaproveitada é recusado com `CLIENT` antes de qualquer chamada. Chamada sem dado de lead segue igual.
- Código do lead: `lead_` + 20 hex de HMAC-SHA256(`ai-lead:<clientId>:<leadId>`) com chave HKDF de APP_ENCRYPTION_KEY
  (info `growthos:ai-lead-ref`). Estável por lead, irreversível sem a chave; sem a chave, recusa. Trocar APP_ENCRYPTION_KEY muda os códigos.
- Tamanho: `maxChars` (padrão 6000, entre 500 e 50000). Campos sempre entram (até 300 caracteres cada); da conversa entram as mensagens
  mais recentes que couberem inteiras, a mais recente pode sair cortada com `…`, e as antigas saem com a linha `[N mensagens anteriores omitidas]`.
- Auditoria: `toAiRequest` leva `contextAudit` ao cliente da 6.2, que registra o log `ai=context` com leadRef, nomes dos campos, corte e
  contagem de máscaras, nunca valores. Primeiro chamador: a qualificação da 6.5/1 (`ai/qualify.fila.ts`).

Teto de IA (6.3), atrás de `AI_BUDGET_ENABLED=1` (ausente, o cliente da 6.2 segue igual): `backend/src/modules/ai/budget.ts` e `budget.store.ts`.
- Teto em US$ (a Anthropic cobra em dólar, D81). Configuração em app_settings de `_system`, sem migração:
  `ai.budget` = { globalUsd, fxBrlPerUsd, marginPct } e `ai.budget.client:<clientId>` = { capUsd }. Teto ausente = 0 = recusa.
  Câmbio e margem só geram a estimativa em reais nos textos e alertas.
- Reserva: antes de cada tentativa, numa transação com `pg_advisory_xact_lock(hashtext('ai.budget'))`, grava a reserva aberta
  em app_settings (`ai.reserva:<id>` = { clientId, month, usd, expiraEm }) com o custo máximo da tentativa (bytes do pedido + 256
  na tarifa de entrada mais cara, mais maxTokens na de saída). `ai_usage.cost_usd` guarda só o custo real lido do `usage`,
  gravado na mesma transação que fecha a reserva; serve para relatório e repasse.
- O teto soma: custo real (ai_usage) + possível cobrança (`ai.possivel:<clientId>:<AAAA-MM>`) + reservas abertas do mês.
- Recusa HTTP do provedor fecha a reserva sem custo. Tempo limite, rede ou resposta ilegível passam a reserva para a possível
  cobrança, inclusive em dobro com a nova tentativa. Reserva órfã (processo caiu ou acerto não gravou) vence em 10 min, fica
  marcada `vencida` e vai para a possível cobrança; se o acerto chegar depois, sai de lá e entra como custo real.
  Acerto que falha 3 vezes gera o log `ai=settle_pending` com o custo real para lançar à mão.
- Pausa só com o uso REGISTRADO (real + possível cobrança) em 100%: global grava `ai.run` desligada; cliente grava
  `ai.paused.client:<clientId>` = { desligado: true }; ambos avisam pelo alerta ao operador. Antes disso, a chamada que não cabe no
  saldo (com reservas e estimativa) é recusada sozinha (motivo NAO_CABE), sem pausar nada. 80%: alerta ao operador.
  Toda recusa sai no log `ai=budget_denied`; a linha GOV da pausa sai depois do commit.
- As pausas não se desfazem na virada do mês (UTC).
- A chave da reserva leva o mês (`ai.reserva:<AAAA-MM>:<uuid>`); sob a trava só as do mês são lidas. O acerto é idempotente:
  reserva já fechada não grava ai_usage de novo (log `ai=settle_repetido`).
- Primeira recusa NAO_CABE do mês, por cliente e no global, avisa o operador; a marca `ai.alerta.naocabe:<global|clientId>:<AAAA-MM>`
  fica em app_settings e vale depois de reinício. A pausa continua só em 100% do registrado.
- Limpeza: cada reserva apaga até 50 linhas `ai.reserva`, `ai.possivel` e `ai.alerta.naocabe` de meses anteriores ao mês passado
  (o mês passado fica para acerto atrasado na virada); log `ai=limpeza`.
- Runbook, atenção (R4 da revisão): a possível cobrança conta como uso REGISTRADO. Vários tempos esgotados ou quedas de rede
  seguidos somam a estimativa máxima de cada tentativa e podem pausar a IA (cliente ou global) sem gasto real equivalente.
  Antes de retomar, conferir no painel da Anthropic o gasto real do mês e, se for o caso, zerar ou baixar
  `ai.possivel:<clientId>:<AAAA-MM>` (campo usd) com motivo, além de subir o teto ou liberar.
- Retomar é ação humana, pelo runbook: subir o teto (`setAiBudget` ou `setAiClientCap`) e então religar `ai.run` (`setSwitch`) ou
  liberar o cliente (`resumeAiClient`). Sem subir o teto, a próxima chamada suspende de novo.
- Também com a chave: Retry-After (segundos ou data) com espera exponencial variável e teto de 60 s (acima disso não repete) e teto de maxTokens (`AI_MAX_TOKENS_CAP`).
- Teto por lead por dia e por laço (plano 6.3): na qualificação da 6.5/1, ver a seção 6.5/1.

## 6.10 IA na exclusão, na exportação e na política

- Decisão: sem chave nova. O plano pede só que apagar o contato apague as sugestões (L1238), e uma cobertura maior de exclusão e exportação não expõe nada. Ela vale sempre, mesmo com `AI_SUGGESTIONS_ENABLED` desligada: linha gravada antes de desligar continua sendo dado do titular. O texto da política descreve o recurso como opcional e desligado até o cliente ligar.
- Exclusão do titular (`eraseSubject`, `eraseSubjectByKey`): apaga a linha inteira de `ai_suggestions` (`inputSummary`, `output` e `editedOutput` guardam texto dele) por `leadId` e por contato de canal (ligado por `lead_ref` ou pela chave do canal), antes do lead e do contato (as duas FKs são RESTRICT). Só no `clientId` do pedido. Contagem `aiSuggestions`.
- Offboarding (`eraseClientData`): apaga todas as `ai_suggestions` do cliente.
- `ai_usage` fica: custo e tokens por cliente e mês, sem lead, contato nem texto (isenta, com o motivo na lista de cobertura). Por isso a exportação do titular não traz uso de IA: não há ligação com o lead.
- Exportação (`exportSubject`): seção `sugestoesDeIa` com tipo, estado, datas, modelo, entrada, texto sugerido e texto editado. Sem id de quem revisou e sem custo.
- Política: `privacidade`, `termos` e `exclusao-de-dados` ganham o texto da D34 (provedor, finalidade, só texto e primeiro nome, pessoa identificada por código interno sem o telefone). D34 respondida pelo dono em 16/12/2026 ("sim, sem telefone; texto + primeiro nome; telefone vira código; constar na política e no contrato"). A cláusula do contrato com os clientes (6.0) continua pendente. A 6.4 implementa o mascaramento de telefone, e-mail e CPF escritos na mensagem. Versão dos textos: provisória 3, 17/12/2026.
- Código: `backend/src/modules/crm/privacyAi.ts`. Teste de banco: `privacy.ia.db.test.ts`.

## 6.5/1 Qualificação de lead em lote

Qualificação de lead em lote (6.5/1), atrás de `AI_LEAD_QUALIFY_ENABLED=1` (desligada: enfileirar recusa e o agendador não sobe):
`backend/src/modules/ai/qualify.ts` (puro), `qualify.fila.ts` (banco) e `qualify.agenda.ts` (agendador `ai-qualify`, 60 s, freio
`AI_LEAD_QUALIFY_DISABLED`). Só sugere: grava nota (1 a 5), motivo e próxima ação como sugestão `LEAD_QUALIFICATION` PENDING; nunca muda o lead.
- Pré-requisitos: com a chave ligada e faltando `AI_CLIENT_ENABLED`, `AI_CONTEXT_ENABLED` ou `AI_BUDGET_ENABLED`, o agendador não sobe (log
  `ai=qualify_nao_subiu`). Antes de ligar: 6.10 em produção (sem ela, a FK RESTRICT de ai_suggestions trava a exclusão do lead), D34 na política e no
  contrato, tetos da 6.3 gravados e o modelo barato com tarifa (`AI_QUALIFY_MODEL`).
- Entrada: só pelo montador da 6.4, sem o nome (viés): temperatura, etapa, origem, tipo de origem, título e texto do anúncio e UTMs; sem conversa.
  `input_summary` guarda só os nomes dos campos enviados, o código do lead, corte, contagem de máscaras, lote e job (R6 da 6.4).
- Fila `ai_qualification_jobs` (só ids, estado e contadores; sai com o lead por FK CASCADE). Enfileirar (`enfileirarQualificacao`): um lote
  por chamada, até `AI_QUALIFY_BATCH_MAX_LEADS`; só lead com `origin = 'ADS'`: sem lista, pega os mais recentes do cliente; com
  lista, lead do cliente fora de ADS recusa o lote inteiro (`NAO_ANUNCIO`). Um job por lead, versão do prompt e janela (`AI_QUALIFY_WINDOW_HOURS`), garantido pelo índice único parcial;
  lead com sugestão de qualificação PENDING não entra; só `pulado` (nada chamado) libera a janela.
- Aluguel com `FOR UPDATE SKIP LOCKED` e `UPDATE ... RETURNING`; o SELECT final reimpõe `ORDER BY next_at, id` (o RETURNING não garante ordem).
  Até 10 jobs por ciclo em 2 vagas; cada vaga aluga um job só quando fica livre (nenhum aluguel corre esperando vaga). Prazo do aluguel:
  tempo limite de uma chamada + 3 min (mínimo 10 min). O ciclo não aluga com `ai.run` desligada.
- Tetos antes de cada chamada, numa transação com trava consultiva por lead e por lote: chamadas do lead nas últimas 24 h
  (`AI_QUALIFY_MAX_PER_LEAD_DAY`, soma de todos os jobs do lead) e chamadas somadas do lote (`AI_QUALIFY_BATCH_MAX_CALLS`). Passou:
  `pulado` com `teto_lead_dia` ou `teto_lote`, sem chamar. O teto mensal da 6.3 vale dentro do cliente (recusa: `pulado`/`teto_mes`).
  Recusa antes de qualquer HTTP (pausa, chave, teto mensal, pedido inválido) devolve a chamada reservada no teto (calls - 1).
- Não cobra duas vezes: o pedido vai com `maxRetries: 0` (sem nova tentativa interna da 6.2; uma reserva no teto = no máximo um HTTP).
  Só chama de novo quando nada foi chamado (pausa, chave) ou o provedor recusou (HTTP 429/5xx, até 2 tentativas, passando pelo teto).
  Tempo limite, rede, resposta ilegível ou saída fora do formato: `falhou`, sem nova chamada. Lock vencido no meio da chamada:
  `falhou`/`resultado_incerto`; se a resposta chegar depois, ainda grava. Sugestão e fim do job na mesma transação: uma sugestão por job.
- Reprocessar: novo lote numa janela nova ou com nova versão do prompt (`PROMPT_VERSION` em qualify.ts).
- Log só com ids, códigos e contagens (`ai=qualify_*`); nunca dado do lead, contexto ou saída.

## 6.6/1 Base de conhecimento: rotas e montador

Base de conhecimento por cliente (`knowledge_items`), escrita pela agência (D36). Código: `backend/src/modules/ai/knowledge.ts` (puro),
`backend/src/modules/ai/knowledge.store.ts` (banco), `backend/src/routes/aiKnowledge.routes.ts` (rotas) e a seção da base em `montarBase`
(`backend/src/modules/ai/context.ts`). Duas chaves, desligadas por padrão: `AI_KNOWLEDGE_ENABLED` (rotas) e `AI_KNOWLEDGE_CONTEXT_ENABLED`
(a base vai à IA). A agência pode escrever e revisar a base antes de ligar a segunda.
- Rotas: GET `/api/ai/knowledge?clientId=` (itens ativos e inativos na ordem do montador, com a contagem do que a máscara vai esconder, e
  resumo com `semBase` para a tela avisar e a prévia do corte), POST `/api/ai/knowledge`, PATCH e DELETE `/api/ai/knowledge/:id`. Papéis
  OWNER, ADMIN e GESTOR (cliente e módulo automacoes ou crm liberados) e SUPER_ADMIN; CLIENT e COLLABORATOR não. Organização e cliente em
  toda consulta; item fora do escopo responde 404. Exceção: o `clientResourceGuard` acha o dono do item só pelo id (lê apenas o `clientId`, sem
  conteúdo), como faz com os outros recursos; a rota filtra organização e cliente em seguida. Edição e exclusão levam a versão vista (409 `VERSION_CONFLICT` se mudou). Cada edição soma 1
  à versão e grava `updated_by`. Até 100 itens por cliente (trava consultiva por cliente na criação). Cliente CANCELADO não ganha item nem
  edição; apagar continua. Travas: cliente FOR KEY SHARE primeiro (espera o offboarding), depois a trava da base, depois o item.
- Tipo (`kind`): NUNCA_PROMETER, TOM, SERVICOS, PRECOS, HORARIOS ou OUTROS (padrão). O montador usa o tipo para ordenar e rotular.
- Montador: lê só itens ativos da organização e do cliente (até 100, conteúdo inteiro: a máscara vê o texto todo antes de qualquer corte, e o
  corte registrado é o real). A máscara de e-mail roda em tempo linear (casamento ancorado no começo da sequência, mesmo resultado da 6.4; o
  benchmark com relógio fica fora do `npm test`: `cd backend && npm run test:perf`, arquivo `backend/src/modules/ai/context.bench.ts`). Ordem fixa: tipo na ordem
  acima, `created_at`, `id` em ordem de bytes. A seção `base_do_cliente` fica entre os campos do lead e a conversa, com teto próprio
  `AI_KNOWLEDGE_MAX_CHARS` (não tira espaço da conversa). Itens entram inteiros, em ordem; o primeiro que não cabe entra cortado com "…"
  se sobrarem 200 caracteres, senão sai; dali em diante nenhum entra (um item de prioridade menor nunca passa na frente). Os de fora viram
  a linha "[N itens da base omitidos pelo teto]". Título e conteúdo passam pela máscara da 6.4 (telefone, e-mail, CPF e sobrenome do lead)
  antes do corte. Chamada que exige base (`required`) e não tem item ativo recusa com `NO_KNOWLEDGE`: sem base, a IA não sugere (6.7, 6.8, IG.13).
- Auditoria: a qualificação grava em `ai_suggestions.input_summary` a chave `base` com ids e versões dos itens enviados (na ordem B1, B2...),
  o item cortado, quantos ficaram fora e a contagem da máscara; nunca título nem conteúdo. Sem histórico de versões: o texto de uma versão
  antiga não fica guardado (id e versão dizem se o item mudou depois). O log `ai=context` leva `baseItens` (só a contagem).
- Qualificação: com a base, usa a instrução `SYSTEM_QUALIFICACAO_COM_BASE`; não exige base (nota interna, não texto ao lead).
- Exclusão: a base é dado do cliente, não de titular (ERASE_EXEMPT). O offboarding (`eraseClientData`) não a apaga; o DELETE físico do
  cliente segue barrado pela FK RESTRICT. Testes: `backend/src/modules/ai/knowledge.test.ts`, `backend/src/modules/ai/knowledge.db.test.ts`,
  `backend/src/routes/aiKnowledge.routes.db.test.ts` e `backend/src/routes/aiKnowledge.gate.test.ts`.
- Exclusão LGPD vence. Ordem canônica das travas (rev3): cliente, lead, demais linhas.
  - O titular (`eraseSubject`, `eraseSubjectByKey`) trava o cliente `FOR KEY SHARE` e o(s) lead(s) `FOR UPDATE` antes de
    qualquer outra linha. Vários leads do mesmo telefone são travados juntos, em ordem de id.
  - O offboarding (`eraseClientData`) trava o cliente `FOR UPDATE` no começo. Assim espera quem está em curso, e nenhum
    INSERT com FK para o cliente (lead, sugestão, job, pedido) nasce até o fim.
  - Escritores alinhados: `identityService.resolveOrCreateLeadTx` toma a barreira do cliente antes de travar ou criar o
    lead (vale para webhook de venda, ajuste de venda do funil, carrinho, CSV, CRM e conversões). O webhook de venda
    (`salesIngest`) só lê a intenção de checkout antes do lead e a marca depois (`marcarIntentConvertidaTx`). O estorno e
    a correção de venda do funil (`adsLeadLink`) travam cliente e lead (`travarClienteELeadTx`) antes do pedido.
  - Retentativa da transação inteira (até 3 tentativas, espera curta) só em conflito de lista fechada, por código
    estruturado: P2034; SQLSTATE 40P01/40001 no `code` do driver ou no `meta.code` do P2010; FK 23503 só das restrições
    RESTRICT de ai_suggestions, pelo nome exato; e lead apagado no meio por outra exclusão. A cadeia `cause` é percorrida
    (o erro do módulo vem embrulhado). Código fora da lista não refaz, nem com texto de conflito na mensagem. Sem código,
    só o diagnóstico `PostgresError { code: ... }` do PrismaClientUnknownRequestError conta. Log `lgpd=exclusao_retentativa`
    só com operação, código, tentativa e cliente.
  - Inversões que ficam, cobertas pela retentativa (teste de deadlock real com escritor pedido -> lead em
    `crm/privacy.concorrencia.db.test.ts`, em que a exclusão é a vítima e é refeita). Quando a vítima é o escritor, ele
    falha como antes (webhook devolve erro e a plataforma reenvia):
    - `salesIngest` com pedido antigo ligado a OUTRO lead (diferente do contato resolvido): lead do contato, pedido, lead
      antigo (`applyLeadSaleDelta(order.leadId)`);
    - escritores que mudam o lead direto, sem `resolveOrCreateLeadTx` nem `travarClienteELeadTx` (edição no CRM, etapa,
      entrada do WhatsApp) e depois inserem linha com FK para o cliente: ciclo cliente/lead com o offboarding;
    - qualquer escritor que toque outra tabela do titular antes do lead. Não foram mapeados um a um.
  - Qualificação: enfileirar, reservar e gravar leem o cliente `FOR KEY SHARE` e recusam CANCELADO (`CANCELADO` ou
    `cliente_cancelado`). Reservar e gravar leem também o lead `FOR KEY SHARE` e, com ele apagado, não gravam (`lead_sumiu`).
  - Não cancela um HTTP já autorizado: a exclusão no meio da chamada só impede a gravação.
- R5 da 6.10: CHECK `ai_suggestions_alvo_chk` (lead_id ou channel_contact_id) entrou `NOT VALID`; validar depois de 7 dias com
  `scripts/precheck/6_5_1_validar.sql` sem linha (roteiro no arquivo).

## 6.7 Resposta a comentário do Instagram

Sugestão de resposta a comentário do Orgânico, com aprovação e envio pela rota que já existe (`replyToComment`, `organic.graph.ts`).
Código: `backend/src/modules/ai/commentReply.ts` (puro: chaves, prompt, validação, resumo), `backend/src/modules/ai/commentReply.store.ts`
(geração, conferência na aprovação, envio), `buildCommentAiContext` em `backend/src/modules/ai/context.ts`, a aprovação em
`backend/src/modules/ai/review.ts` e as rotas em `backend/src/routes/aiCommentReply.routes.ts`. Chave `AI_COMMENT_REPLY_ENABLED`, desligada.
- Gerar: `POST /api/ai/comment-replies` `{ clientId, ig, commentId }`, só pela agência (sem geração automática nesta tarefa). Recusa: conta não
  vinculada (404), comentário apagado ou oculto (`COMMENT_GONE`), resposta, comentário do próprio perfil (`NAO_ELEGIVEL`), sugestão pendente
  (`PENDING_EXISTS`) ou envio sem desfecho (`SENDING`) do mesmo comentário, teto por comentário em 24 h (`LIMITE`, 429), cliente sem base ativa
  (`NO_KNOWLEDGE`), chaves faltando (`NOT_READY` com a lista). `GET` com `clientId`, `ig` e `commentId` devolve `semBase`, as chaves que faltam e
  as sugestões do comentário com o estado do envio.
- Contexto: código do comentário (`com_<hex>`), legenda e comentário mascarados (6.4), `@perfil` vira `@[perfil]`, o nome do autor vira
  `[autor]` e nunca sai; os dois blocos são escapados e vão entre `<legenda>` e `<comentario>`; o prompt manda ignorar ordens dentro deles. A
  base vai com `required` (sem item ativo, `NO_KNOWLEDGE` antes de qualquer chamada). Uma tentativa HTTP; custo e teto pela 6.3.
- Saída: só texto. Recusada (nada gravado, o custo fica em `ai_usage`) se vazia, `SEM_SUGESTAO` (a base não responde), acima de 2.200
  caracteres, com marca da máscara (`[telefone]`...), com @ de perfil que não está no comentário ou com link que não está na base. Travessão
  da IA vira vírgula; na edição de uma pessoa, recusa.
- `input_summary`: tarefa, versão do prompt, ids do comentário, da conta e da publicação, código do comentário, campos, contagens da máscara e
  ids e versões da base. Nunca o texto do comentário. A tela da 6.11 lê o comentário de `organic_comments` só para exibir.
- Aprovar (`POST /api/ai/suggestions/:id/approve` com `versao` e, se preciso, `confirmarJaRespondido: true`): transação com as travas na ordem
  cliente (FOR KEY SHARE), sugestão (FOR UPDATE), comentário (FOR SHARE); confere comentário (apagado ou oculto recusa; já respondido pela
  página recusa com `ALREADY_ANSWERED` até a confirmação; outra resposta em `SENDING` recusa), valida o texto de novo e grava a decisão com
  `send_status = SENDING`. Depois do COMMIT publica uma vez (`singleAttempt`). Graph confirmou: `SENT`, `sent_at`, `sent_reply_id` e o
  comentário vira respondido pelo painel. Graph recusou: `FAILED` com `send_error` e o erro na resposta (502 `META_ERRO`, 409 `TOKEN_INVALIDO`,
  `SEM_PERMISSAO_RESPOSTA` ou `COMMENT_GONE`). Tempo esgotado, rede ou 5xx: fica `SENDING` (504 `ENVIO_INCERTO`, conferir no Instagram). Nunca
  há reenvio automático. Clique duplo ou dois aprovadores: o segundo encontra `NOT_PENDING` e não envia.
- Banco (migrações `20261222110000_6_7_resposta_comentario`, `20261222110100_6_7_comentario_idx`, `20261222110200_6_7_comentario_pendente_uq`):
  colunas `ig_user_id`, `comment_id`, `send_status`, `sent_at`, `sent_reply_id`, `send_error`; CHECKs e FK `NOT VALID`; índice único parcial de uma
  pendente por comentário. Down em `docs/SQL_MANUAL.md`.
- Exclusão: o offboarding apaga todas as sugestões do cliente (6.10); a FK para `organic_comments` é CASCADE (o comentário saindo leva a
  sugestão). A sugestão não guarda texto do comentário.
- Testes: `backend/src/modules/ai/commentReply.test.ts`, `backend/src/modules/ai/commentReply.db.test.ts`,
  `backend/src/routes/aiCommentReply.routes.db.test.ts` e `backend/src/routes/aiCommentReply.gate.test.ts`.

## 6.8/1 Portão da sugestão da IA no WhatsApp

Só o portão; a geração, a aprovação na caixa (6.8/2) e o modelo fora da janela (6.8/3) vêm depois. Chave `AI_WHATSAPP_SUGGEST_ENABLED`, desligada.
Código: `backend/src/modules/ai/whatsappPortao.ts` (puro: `podeSugerirWhatsapp`, `podeEnviarSugestaoWhatsapp`, número protegido, janela) e
`backend/src/modules/ai/whatsappPortao.store.ts` (leitura dos fatos, conferência sob trava, gravação da mensagem da IA).
- Recusas, todas com motivo em texto e a lista completa em `recusas`: `DISABLED` (chave), `NOT_READY` (chaves da IA faltando), `NOT_FOUND`,
  `CANCELADO`, `SEM_CONTATO`, `NUMERO_PROTEGIDO` (`phone`, `contact_phone` ou chip terminando em 3763 ou 8640, ou em `WHATSAPP_NUMEROS_PROTEGIDOS`),
  `DESCADASTRADO` (supressão ativa do cliente ou da organização, ou opt-out antigo do lead), `SAIR_PENDENTE` (SAIR ou botão da Meta sem
  desfecho, no chip do cliente ou no número mestre da organização; só item `feito` sem marca de pendência expira por idade), `FREIO` (`WHATSAPP_SENDS_DISABLED`, `sends.all`, `ai.run`, pausa do cliente, chip em quarentena, conta liberada), `NO_KNOWLEDGE` e
  `FORA_DA_JANELA` (24 h desde `last_inbound_at`, fechando 10 min antes; `soModelo` quando é a única recusa). No envio, também `NAO_APROVADA`.
- Não há freio por conversa no código; valem os do geral, da IA, do cliente e do número.
- Envio: `conferirEnvioSobTrava` na transação de quem envia, travas na ordem cliente, lead, sugestão, conversa e a trava consultiva do
  descadastro do contato (a mesma do SAIR, SIM, ENTRAR, botão da Meta e varredor), e tudo é lido de novo.
- Toda rota que grava ou muda o descadastro do WhatsApp usa essa mesma trava (`travar()`, `whatsapp/travaContato.ts`, chave do cliente
  ou `org:<id>` e hash do contato), antes da supressão e da fila (FIX-travas-descadastro): SAIR, SIM, ENTRAR, botão da Meta, varredor,
  número mestre, descadastro direto da 1.9-boot, a entrada antiga (`registrarSaidaWhatsapp`, agora numa transação), o opt-out manual do
  CRM (`crm/optoutLead.ts`, usado pelo `updateLead`, só quando o corpo traz opt-out ou telefone: cliente `FOR KEY SHARE`, lead
  `FOR NO KEY UPDATE`, trava de cada contato que o portão enxerga para o lead, ou seja, o telefone das conversas com aquele `lead_id` ou
  que o portão liga ao lead pelo telefone (o mesmo predicado, `phoneVariants` dos dígitos da conversa), mais o atual e o novo; depois o
  UPDATE; quem cria ou troca `chat_conversations.lead_id` (`linkChatLead` e a abertura de conversa, `whatsapp/vinculoLead.ts`) pega o
  cliente `FOR KEY SHARE` e os leads novo e antigo `FOR SHARE`, em ordem de id, antes da conversa, e assim espera o CRM; sem `APP_ENCRYPTION_KEY` recusa com 503
  `ENCRYPTION_KEY_MISSING`) e a revogação (`revokeSuppression`: por contato, antes da trava `supp_rev`; por
  id, lê canal, escopo e hash sem trava e trava o contato antes da linha `FOR UPDATE`). No escopo do cliente, quem grava supressão
  ou fila (entrada antiga, SAIR direto, SAIR/SIM/ENTRAR, botão da Meta e varredor) pega antes a barreira do cliente `FOR KEY SHARE`
  (`travarClienteEContato`): ordem cliente, contato, supressão, fila, sem segurar o contato esperando o offboarding. Teste:
  `backend/src/modules/whatsapp/travasDescadastro.db.test.ts`.
- `sender = 'AI'` só por `gravarMensagemIa`, que exige sugestão do tipo `WHATSAPP_REPLY` aprovada por quem grava; no banco, o CHECK
  `chat_messages_ia_aprovada_chk` (`NOT VALID`) exige `ai_suggestion_id` e `approved_by_user_id`. Migração `20261222120000_6_8_1_mensagem_ia_aprovada`;
  down em `docs/SQL_MANUAL.md`.
- Testes: `backend/src/modules/ai/whatsappPortao.test.ts` e `backend/src/modules/ai/whatsappPortao.db.test.ts`.

## 1C.3 Código de uso único da conexão

Chave `WHATSAPP_CONNECTION_START_ENABLED`, desligada. Sem tela (a tela é da 1C.9) e sem a troca real do código da Meta (1C.1).
Código: `backend/src/modules/whatsapp/connectionStart.ts` (código, hash, consumo atômico, conferência da autorização, auditoria),
`backend/src/modules/whatsapp/conexaoMeta.porta.ts` (porta da Meta: adaptador padrão que recusa e adaptador falso dos testes) e
`backend/src/routes/whatsappConnection.routes.ts` (rotas e limites).
- `POST /api/whatsapp/connection/start` `{ clientId }`: OWNER, ADMIN ou SUPER_ADMIN (D13 provisória; GESTOR, CLIENT e COLLABORATOR 403),
  cliente da organização (senão 404), cliente cancelado 409. Devolve `201 { codigo, expiraEm, validadeMin: 10 }` com `Cache-Control: no-store`.
  O código são 32 bytes aleatórios em base64url; o banco guarda só o SHA-256 em `whatsapp_connection_codes.code_hash`.
- `POST /api/whatsapp/connection/complete` `{ codigo, codigoMeta, wabaId, phoneNumberId, clientId? }`: consome o código num
  `UPDATE ... WHERE used_at IS NULL AND expires_at > now() AND created_by_user_id = <quem pede> ... RETURNING`; o cliente vem da linha.
  `clientId` no corpo só recusa código de outro cliente (409 `CODIGO_OUTRO_CLIENTE`, sem gastar o código). Código desconhecido, de outra
  organização ou de outro usuário: 404 `CODIGO_INVALIDO`; usado: 409 `CODIGO_USADO`; vencido: 410 `CODIGO_VENCIDO`. Depois do consumo:
  troca pela porta (503 `META_NAO_CONFIGURADA` até a 1C.1; 502 `META_RECUSOU`), `debug_token` válido e do app da porta, `granular_scopes`
  com a WABA em `whatsapp_business_management` e `whatsapp_business_messaging` (403 `AUTORIZACAO_SEM_WABA`; token inválido 403 `TOKEN_INVALIDO`, de outro app 403 `APP_DIFERENTE`), número da WABA
  (403 `NUMERO_FORA_DA_WABA`) e de nenhum outro cliente em `channel_accounts` ativa (409 `NUMERO_DE_OUTRO_CLIENTE`). Qualquer recusa
  depois do consumo pede começar de novo. Sucesso: `200 { ok, clientId, wabaId, phoneNumberId }`; a conta ainda não é gravada (1C.1).
- Limites em memória do processo, por janela de 10 min, contados na ordem usuário, organização, IP (o pedido recusado pelo balde do usuário não gasta a cota da organização): start 10 por usuário, 30 por organização, 60 por IP; complete 20, 40 e 60. Com mais
  de uma réplica, cada uma conta só os próprios pedidos.
- Auditoria em `governance_events` (`kind` aprovacao, `target` `whatsapp_conexao:<clientId>`): código gerado, conexão conferida e conexão
  recusada com o motivo, inclusive tentativa com código que existe mas é de outro usuário, organização ou cliente. Código desconhecido só vai
  ao log (sem o texto). O código e o token nunca vão para resposta de erro, log ou banco.
- Migrações `20261223100000_1c_3_codigo_conexao` (tabela, FKs e CHECKs `NOT VALID`), `20261223100100_1c_3_codigo_hash_uq` e
  `20261223100200_1c_3_codigo_cliente_idx` (índices `CONCURRENTLY`). Down em `docs/SQL_MANUAL.md`.
- Testes: `backend/src/modules/whatsapp/connectionStart.test.ts`, `backend/src/routes/whatsappConnection.gate.test.ts` e
  `backend/src/routes/whatsappConnection.routes.db.test.ts`.
## 6.8/2 Sugestão de resposta da IA no WhatsApp: gerar e aprovar

Chaves: `AI_WHATSAPP_SUGGEST_ENABLED` (backend) e `VITE_AI_WHATSAPP_SUGGEST_ENABLED` (frontend, build arg em linha própria, padrão 0). Código:
`backend/src/modules/ai/whatsappReply.ts` (puro), `backend/src/modules/ai/whatsappReply.store.ts` (gerar, enviar sob trava, reconferir no
despacho, estado), `backend/src/routes/aiWhatsappReply.routes.ts`, a parte WhatsApp de `backend/src/modules/ai/review.ts` e, no front,
`frontend/src/components/inbox/SugestaoIa.tsx` e `frontend/src/components/inbox/sugestaoIa.ts`.
- Gerar (`POST /api/ai/whatsapp-replies` `{ clientId, conversationId }`, OWNER, ADMIN, GESTOR com o módulo whatsapp, SUPER_ADMIN): o portão da
  6.8/1 decide antes de chamar a IA (recusa 409 com `code`, `error` e `recusas`); uma pendente por conversa (`PENDING_EXISTS`, índice único);
  nada da IA em curso na fila da conversa (`SENDING`); teto por conversa por dia (`LIMITE`). As últimas 20 mensagens vão como dado entre
  `<conversa>` e `<mensagem de="contato|empresa">`, mascaradas pela 6.4, escapadas, com a base obrigatória (`buildWhatsappAiContext`). Custo e
  teto pela 6.3 (`runAi`, uma tentativa). Saída pelo validador da 6.7 (`validarResposta`, canal whatsapp): uma linha só, até 1.000
  caracteres, link só da base, sem @.
- Conversa de número oficial (conta em `whatsapp_cloud_accounts`) passa pelo mesmo portão, sem recusa própria: com a FIX-cloud-sair, o
  SAIR digitado no número oficial vira descadastro como no chip.
- Estado (`GET /api/ai/whatsapp-replies?clientId=&conversationId=`): `podeSugerir`, o motivo e as recusas, as chaves que faltam e as 5 últimas
  sugestões com o estado do envio (enviando, enviada, falhou, incerto), lido da linha da fila.
- Aprovar (`POST /api/ai/suggestions/:id/approve` com `versao`, no painel da conversa ou na tela da 6.11): uma transação com a trava do
  cursor da caixa (se ligada), cliente, lead, sugestão (FOR UPDATE), validação do texto, a decisão, `conferirEnvioSobTrava`, a regra do
  responsável (2.1b), `gravarMensagemIa` (texto lido da sugestão travada) e a linha da fila (`AI_REPLY`, `CONTACT`, `source_id = ia:<id>`,
  validade 15 min). Portão recusou: 409 com o motivo, nada gravado, a sugestão segue pendente. Clique duplo ou dois aprovadores: o segundo
  recebe `NOT_PENDING`.
- Despacho (`outbox.executor.ts`): a linha `AI_REPLY` passa pelo portão da fila (opt-out, pausa, chip) e por `reconferirRespostaIa`
  (supressão direta sem depender de `WHATSAPP_SUPPRESSIONS_ENABLED`, SAIR pendente, número protegido, janela, freio, chave, sugestão
  aprovada e telefone da conversa); recusada vira `SKIPPED` com o motivo. Sai sem `renderText`. Uma vez só: erro sem recusa clara do provedor
  e aluguel vencido em `SENDING` viram `FAILED` com "envio incerto:", sem reenvio.
- Descadastro: `AI_REPLY` está em `FONTES_CANCELADAS` (1.10b-2); a linha aberta vira `SKIPPED` e a mensagem da IA mostra o mesmo motivo.
- Descadastro pelo número mestre (`channels/masterReplies.ts`) grava a supressão da organização sem a trava `org:` do contato: a aprovação
  pode não ver esse descadastro, e quem cobre é a reconferência no despacho (lê a supressão direto). Números protegidos (decisão do dono):
  sem bloqueio geral de 3763 e 8640 no envio; os finais 3763 e 8640 e `WHATSAPP_NUMEROS_PROTEGIDOS` valem só no portão da IA.
- Runbook antes de ligar: `SELECT count(*) FROM chat_messages WHERE sender = 'AI'` deve dar 0; com `WHATSAPP_CHAT_IDENTITY_ENABLED`
  desligada, `last_inbound_at` não é gravado e a janela fica sempre fechada (falha fechada: nada é sugerido).
- Banco: coluna `ai_suggestions.conversation_id`, CHECKs e FK `NOT VALID`, `ai_suggestions_alvo_chk` aceitando a conversa, índice e índice
  único parcial. Down em `docs/SQL_MANUAL.md`, seção 6.8/2.
- Testes: `backend/src/modules/ai/whatsappReply.test.ts`, `backend/src/modules/whatsapp/outbox.executor.test.ts` (linhas `AI_REPLY`),
  `backend/src/routes/aiWhatsappReply.routes.db.test.ts`, `backend/src/routes/aiWhatsappReply.gate.test.ts` e
  `frontend/src/components/inbox/sugestaoIa.test.ts`.

## 6.8/3 Resposta da IA fora da janela: só modelo aprovado

Chave `AI_WHATSAPP_OUTSIDE_WINDOW_ENABLED`, desligada (desligada, tudo como na 6.8/2). Modelo em `AI_WHATSAPP_OUTSIDE_WINDOW_TEMPLATE`
("nome" ou "nome:idioma", padrão pt_BR). Sem migração. Parte pura em `backend/src/modules/ai/whatsappModelo.ts`.
- Regra: fora da janela de 24 h, a resposta aprovada nunca sai como texto livre (a Meta bloqueia). Só sai dentro do modelo configurado, na
  conta oficial (Cloud API) da própria conversa (ativa, do cliente, conectada), APPROVED, presente na Meta, UTILITY e com uma variável só,
  de texto, no corpo. O texto aprovado vai nessa variável, limpo (sem quebra de linha, tabulação nem espaços repetidos) e conferido pelo
  `validateTemplateParams`; corpo preenchido até 1024 caracteres. Também exige `WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED=1`.
- Só quando a janela é o único motivo do portão (`soModelo` da 6.8/1). Descadastro, SAIR pendente, freio, número protegido etc. recusam
  como antes (`decidirSaida`).
- Gerar: fora da janela, só com modelo adequado; sem modelo, 409 `FORA_DA_JANELA` com o texto "precisa de modelo aprovado". O estado
  (`GET /api/ai/whatsapp-replies`) devolve `viaModelo` (nome e idioma) quando a resposta vai sair dentro do modelo.
- Aprovar (`enviarAprovadaSobTrava`, mesmas travas da 6.8/2): com modelo, a linha `AI_REPLY` entra como modelo (`media_type` TEMPLATE,
  sem chip, `channel_account_id` da conversa, payload versionado da 1B.5) e a mensagem da IA mostra o corpo preenchido, montado do texto
  da sugestão travada. Sem modelo adequado (pausado, fora de sincronia, texto que não cabe no corpo...), 409 `FORA_DA_JANELA` com "fora
  da janela: precisa de modelo" e o detalhe: a aprovação é desfeita, nada vai para a fila e a sugestão continua pendente, para ser aprovada
  depois (modelo de volta, texto encurtado) sem gerar outra. A resposta da aprovação traz `fila.estado` "enviando" (com `modelo` quando
  vai dentro do modelo).
- Despacho: a regra "uma vez só" da 6.8/2 vale antes do desvio para a fila de modelo. Na fila de modelo (`utilityTemplateOutbox.ts`),
  a linha `AI_REPLY` passa pelas conferências de sempre (freio, pausa, conta, opt-out, modelo aprovado e parâmetros, teto), pelo
  `reconferirRespostaIa` antes do claim e pela fronteira `marcarDespachoIa` depois do claim, sob `travarClienteEContato` e `org:`.
  Na linha de modelo, a janela fechada não recusa; a conta da linha tem de ser a da conversa e o modelo da linha tem de seguir aprovado e
  adequado (reprovado, pausado ou sumido: não sai). Linha de texto com a janela fechada não sai; com a chave ligada o motivo é a marca.
  Resposta da Meta que pediria nova tentativa vira falha; erro sem resposta clara vira "envio incerto", sem reenvio.
- Descadastro: a linha de modelo é `AI_REPLY`, então `cancelarFilaDoContato` a cancela como a de texto (até a marca de despacho).
- Fronteira com a hora atual (B1 da revisão): `marcarDespachoIa` confere a janela com o relógio do banco lido depois das travas
  (`clock_timestamp()`), nunca com a hora do começo da linha, e só marca com o aluguel ainda valendo. Aluguel vencido cancela a linha
  ("o despacho demorou além do aluguel da fila"), sem envio. Vale para texto e modelo, com a chave ligada ou desligada.
- Número emissor (B2 das revisões): a conta oficial sai pela Cloud API sem chip, e o banco não guarda o telefone dela. O telefone de
  verdade vem da Meta (`ai/whatsappEmissor.ts`): `GET /{phone-number-id}?fields=display_phone_number` com o token da conta, o `id` da
  resposta tem de ser o pedido e o telefone tem de estar no formato da Meta (10 a 15 dígitos, sem texto). Cache só em memória: 6 h
  quando verificado, 5 min quando falha. A rede só é chamada fora das travas (geração, estado, antes da aprovação e antes do claim);
  sob as travas (aprovação e fronteira) só o cache é lido. Não verificado (Graph fora do ar, erro, outro id, formato inválido): o modelo
  não sai ("precisa de modelo / número não verificado"). O portão também confere, para qualquer resposta, o telefone verificado da conta
  e o do chip ligado a ela (`whatsapp_instances.channel_account_id`): protegido (3763, 8640, `WHATSAPP_NUMEROS_PROTEGIDOS`),
  `NUMERO_PROTEGIDO` na geração, na aprovação e no despacho. Não há declaração manual de telefone.
- Aluguel: vencido antes ou durante a reconferência da fronteira, a linha é cancelada na hora com "o despacho demorou além do aluguel da
  fila" (nada saiu: a marca não foi gravada).
- Testes: `backend/src/modules/ai/whatsappModelo.test.ts`, `backend/src/modules/ai/whatsappEmissor.test.ts`, `backend/src/modules/whatsapp/utilityTemplateOutbox.test.ts` (linhas `AI_REPLY` de
  modelo), `backend/src/routes/aiWhatsappModelo.db.test.ts` (ponta a ponta) e `frontend/src/components/inbox/sugestaoIa.test.ts`.

## IG.poll Automação de comentário do Instagram: ordem de ligar e freio

Ligar nesta ordem, uma de cada vez, conferindo o log entre uma e outra:

1. `IG_COMMENTS_POLL_ENABLED=1`: a cada 3 min, a consulta confere os posts marcados nas automações e grava em `inbound_items` (via `poll`) os comentários novos deles. Com `automations.run` ausente, ainda não lê nada. Sem fluxo com post marcado, não faz nenhuma chamada.
2. `IG_INBOUND_PROCESS_ENABLED=1`: o processador do Instagram entra no ciclo de entrada e transforma comentário com palavra-chave em execução (`automation_runs`).
3. `AUTOMATIONS_ENGINE_ENABLED=1`: o motor anda as execuções do Instagram e põe as respostas em `instagram_outbox`. O WhatsApp não entra (`AUTOMATIONS_ENGINE_WHATSAPP_ENABLED`, desligada; ver as pendências abaixo).
4. `IG_OUTBOX_ENABLED=1`: a fila envia as respostas pela Graph (token da Página; a conta precisa de `page_id`).
5. `IG_PUBLIC_REPLY_ENABLED=1`: só se o fluxo tiver o nó `resposta_publica`.
6. Por último, a chave `automations.run` em `app_settings` da organização `_system` (`{"desligado": false, "motivo": ..., "por": ..., "em": ...}`, gravada por `setSwitch` em `channels/sendAllowed.ts`). Sem ela, nada dos passos 1 a 4 anda.

Para ligar só numa conta de teste, antes do passo 6: `AUTOMATIONS_ACCOUNTS=<id da channel_account de teste>` (com reinício). Com a lista preenchida, ligar `automations.run` só faz andar essa conta; os outros clientes continuam como com a chave desligada. Para voltar a valer para todos, esvaziar a lista (com reinício), sempre com o ok do dono.

As variáveis de ambiente são lidas no boot: mudar pede reinício do backend.

Freio de emergência, do mais rápido ao mais amplo:

- `automations.run` com `desligado: true` (sem reinício): para a consulta, o processador, o motor e a fila; a fila reconfere a chave antes de cada envio.
- `instagram.send` ou `sends.all` com `desligado: true` (sem reinício): segura só o envio; o resto continua e as linhas esperam na fila.
- `IG_OUTBOX_DISABLED=1`, `AUTOMATIONS_ENGINE_DISABLED=1`, `IG_INBOUND_PROCESS_DISABLED=1` e `IG_COMMENTS_POLL_DISABLED=1` (com reinício): tiram o agendador do boot.

Fica para depois, sem agendador: o handoff do Instagram (`runHandoffOnce`) e os gatilhos do CRM (`varrerGatilhosCrm`).

Cobertura e limites:

- Só posts marcados (decisão do dono, enquanto o webhook não funciona): o post é marcado no gatilho do fluxo de comentário (`gatilho.midias` no grafo, id numérico da mídia; pela API da tela, campo `midias` do formulário), e a publicação/ativação grava em `automation_triggers` (`media_ids`, `all_posts = false`). Monitorado = post citado por gatilho de comentário ligado de fluxo `no_ar` e publicado, do mesmo cliente e organização, sem conta escolhida ou com a conta. Fluxo desligado tira o post da consulta; fluxo novo entra na rodada seguinte.
- Limitações aceitas: fluxo de comentário para qualquer post (sem post marcado) não ativa a consulta (o comentário chega pelo webhook, quando houver, ou pela ponte do Orgânico, no ritmo dela); e não há releitura: se um comentário for apagado e outro entrar entre duas rodadas, a contagem fica igual e o novo não é lido pela consulta.
- Com a consulta ligada, a ponte do Orgânico deixa para ela só os posts marcados dos últimos 7 dias (com 1 h de sobreposição) e continua avisando o motor dos demais (não marcados e mais velhos; o mesmo comentário pelas duas fontes não duplica). Com todas as chaves do IG.poll desligadas, a ponte grava exatamente como antes (sem o corte de 2 h nem o do cadastro da conta).
- Rodada em duas fases (justiça entre contas): 1) pega as contas com post marcado, a atendida há mais tempo primeiro (`ig_comment_poll_cursors.atendida_em`, nunca atendida antes; empate por id), e faz 1 GET por post (`timestamp`, `comments_count`), sem listagem de `/media`, até 4 min de rodada; conta que ficou de fora abre a rodada seguinte; 2) uma fila de leitura única entre as contas: post nunca lido ou com contagem diferente da última confirmada, depois continuações abertas; dentro de cada classe as contas se alternam (o 1º post de cada conta, depois o 2º de cada, ...), pelo `lido` mais antigo; até 8 min de rodada. Conta que estoura o orçamento (60 chamadas ou 2 min de chamadas) sai da fila e as outras seguem. Post apagado ou inacessível fica de fora da rodada sem derrubar a conta; post de mais de 7 dias não é lido.
- Custo: 1 chamada por post marcado em toda rodada (cerca de 20 por hora com rodada de 3 min) e, quando a contagem muda, 1 por página de 50 comentários do post.
- Piso de "antigo" por mídia: a última leitura confirmada da mídia menos 15 min; mídia nunca lida usa o cadastro da conta / início da coleta (e o teto de 2 h). O cursor da conta anda em rodadas que deixaram a mídia para depois e nunca é piso de mídia (rev5 R5-P1-01). O corte de frescor do motor e da fila continua valendo.
- Pausa do motor: a execução aberta por comentário tem prazo de frescor (`IG_OUTBOX_MAX_AGE_MIN`) contado do comentário, da última resposta da pessoa ou do fim da última espera do fluxo (também deduzido do nó espera atual e do início dela, para execução gravada antes do campo `esperaAte`); passou, o passo para como `expirado` antes de qualquer envio, e a linha da fila leva esse prazo como validade.
- Gravação suspensa no meio da rodada (motor desligado, conta fora) não confirma a leitura: o cursor e a contagem só andam depois da gravação confirmada.
- Depois de uma pausa, a fila agendada cancela como `expirada` a linha com mais de `IG_OUTBOX_MAX_AGE_MIN` (padrão 60 min), pública ou privada, sem chamar a Meta.
- A resposta privada (Direct a partir do comentário) só vale até 7 dias depois do comentário, regra da Meta. O corte de 2 h fica bem dentro disso; comentário mais velho não abre execução.
- Com `automations.run` ausente ou desligada, nenhum ciclo de entrada (nem o do WhatsApp com o registro global) aluga ou expira item do Instagram: eles esperam em `recebido`.

Pendências do WhatsApp (IG.poll-rev1), motivo de o motor agendado não rodar o WhatsApp:

- P1-01: o despacho da `whatsapp_outbox` não lê `automations.run`; desligar a chave não segura o que o motor já pôs na fila.
- P1-02: a linha de automação (AUTOMATION) com envio incerto (SENDING vencido) é reenviada, sem o tratamento de ambíguo que a fila do Instagram tem.
