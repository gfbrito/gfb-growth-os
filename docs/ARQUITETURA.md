# GFB Growth OS: arquitetura em uma página

Painel da agência GFB Digital: tráfego pago e orgânico dos clientes, tarefas, avisos de lead.
Monólito Node 22 + Express + Prisma (Postgres 16) no backend e React + Vite servido por nginx no frontend.
Instância única, sem fila externa, sem Redis, sem MinIO: os agendadores rodam dentro do processo do backend.

## Módulos (`backend/src/modules/`)

| Módulo | Estado | O que faz |
|---|---|---|
| `traffic` | em uso | Meta Ads: sync (estrutura, insights diários, criativos, leads), telas, alertas "Atenção agora", fila Leads→Meta (CAPI de leads) |
| `organic` | em uso | Instagram: sync de perfil, mídias, stories, comentários; boletim e diagnóstico |
| `notifications` | em uso | Aviso de novo lead do Meta Lead Ads por WhatsApp (EvoGo), e-mail (SMTP) e painel |
| `tasks` | em uso | Tarefas e rotinas da agência e dos clientes |
| `users`, `auth`, `clients` | em uso | Usuários, sessão (cookie httpOnly, `session_version`), cadastro de clientes |
| `ops` | em uso | Heartbeat dos agendadores, `/health/ready`, `alertOps`, resumo diário de tráfego, checagem de segredos no boot |
| `dashboard`, `crm`, `launches`, `whatsapp`, `capi`, `conversions`, `tracking`, `webhooks` | prontos, sem dados | Abas visíveis por padrão; rotas públicas fechadas até a flag do grupo ser aberta (ordem abaixo) |
| `reports` | novo | Relatório mensal v2: payload completo (builder + comentários por seção + configuração), construtor por layout e modelos, link público `/r/<token>`, envio mensal por WhatsApp/e-mail |
| `media` | em uso | Biblioteca de arquivos por cliente (imagem, vídeo, áudio, PDF): upload em partes no volume, download autenticado, limpeza diária de órfãos. Sem processamento de vídeo; transcrição só com provedor |

Regra para código novo: fica em `modules/<domínio>/`, com função pura testável ao lado (`*.test.ts`).

### Registro de módulos (`modules/registry/`)

Módulo novo com fila de saída, política de canal, fim de envio (por `sourceType`) ou tabela com dado de cliente
se registra em `backend/src/boot/modules.ts` (lista `MODULES`, com um `ModuleDescriptor` por módulo). O `server.ts`
chama `bootModules()` uma vez no boot, antes dos agendadores. Nome, canal e `sourceType` repetidos param o boot
com erro que diz qual. Quem usa lê só por `getOutboundQueue(channel)`, `getChannelPolicy(channel)`,
`getOutboxCompletion(sourceType)` e `getPrivacyHandlers()`; não se edita `privacy.service.ts` nem o executor.

Regra de import: `modules/registry` não importa nenhum outro arquivo do projeto (só `node:` e tipos do próprio
diretório; `registry.test.ts` confere). Ele entra na lista de imports permitidos de `automations`, `channels` e `crm`.

## Fluxos principais

- **Sync Meta Ads** (`traffic.scheduler.ts`, tick de 5 min): 1ª carga de 90 dias; diário a partir de 01:30 BRT;
  leads a cada 5 min no horário comercial (15 min fora dele) num laço próprio. Token = `clients.meta_token`.
- **Sync Instagram** (`organic.sync.ts`, tick de 5 min): stories, comentários, mídias e a carga diária.
- **Aviso de lead** (`leadNotify.ts`, 1 min): lead novo em `ads_leads` → WhatsApp/e-mail/painel com estado
  (`notify_status`: PENDING → SENT/PARTIAL/RETRY/FAILED/SKIPPED) e reenvio manual na tela Leads.
- **Leads→Meta** (`traffic.leadsMeta.ts`, 1 min): etapas do funil viram eventos na Conversions API, com backoff.
- **Fila única da Meta** (`capi/capi.outbox.ts`, 1 min): vendas, eventos do site e conversões do WhatsApp gravam
  em `capi_outbox` na mesma transação; o envio resolve dataset e token em `capi/metaTarget.ts`, com timeout,
  reenvio (1, 5, 15, 60 min) e disjuntor por dataset.
- **Rastreamento do site** (`tracking/`): `/s/<pixelKey>.js` (snippet), `POST /api/events` e
  `POST /api/checkout-intent`. CORS próprio (qualquer origem, sem credenciais), corpo JSON ou `text/plain`
  (beacon), allowlist de eventos do navegador (sem `Purchase`: a compra vem do webhook da plataforma), rate limit
  por IP e por pixel, só `ClientPixel` ativo, dedupe por (pixel, event_id, evento). Em `events_raw` o IP e o
  e-mail/telefone ficam só em hash (IP: HMAC-SHA256 com chave, `utils/ipHash.ts`; hashes SHA-256 antigos ficam
  como estão); o IP em claro vai só na fila da Meta e no `checkout_intents` até 7 dias. Pixel com
  `firePageView=false` (site que já tem o pixel base): o snippet não chama `fbq('init')` nem dispara PageView
  (o snippet fica 1 h em cache). Retenção diária (`tracking.retention.ts`): apaga `events_raw` e `checkout_intents` com mais de 90 dias e
  avisa (`alertOps`) pixel com código de teste ativo.
- **Biblioteca de mídia** (`media/`): `POST /api/media/uploads` abre a sessão (banco, presa ao usuário e ao
  cliente, 24 h), `PUT .../chunks/:n` grava pedaços de 8 MB em ordem em `media/.tmp/<id>.part`, `complete`
  confere o tipo pelo conteúdo (magic bytes), lê dimensões/duração quando dá (imagem, WAV, MP4/MOV) e move para
  `media/<cliente>/<id>.<ext>` (nome no disco nunca vem do usuário). Download só por `/api/media/files/:id/raw`.
  Limpeza diária (`media.cleanup.ts`, heartbeat `media-cleanup`): sessões vencidas, arquivo sem registro e
  registro sem arquivo (muitos de uma vez = volume ausente: segura e avisa por `alertOps`).
- **Disparo em massa do CRM** (`crm/crm.broadcasts.ts`, sub-aba Mensagens em Massa): `POST
  /api/crm/:clientId/broadcasts/preview` conta a audiência (filtros de temperatura, estágio, origem, tags; tira
  opt-out, telefone inválido e repetido) e mostra bloqueios, sem gravar. `POST /api/crm/:clientId/broadcasts`
  (só OWNER/ADMIN/GESTOR, com `expectedCount` da prévia: audiência mudou = 409; mesma campanha em 60 s = 409)
  grava `crm_broadcasts` e, na mesma transação, uma linha por destinatário em `whatsapp_outbox` com
  `source_type = 'CRM_BROADCAST'` e `source_id` = id da campanha. Quem envia é o executor do outbox
  (`whatsapp/outbox.executor.ts`) pelo SendGate: freio global e por cliente, opt-out conferido de novo na hora,
  janela 08h–21h BRT (como mensagem automática), intervalo por chip (15–45 s), teto por ação
  (`WHATSAPP_MAX_RECIPIENTS_PER_ACTION`, 200), teto diário por cliente e por chip e expiração. Sem gateway ou
  sem chip conectado a campanha é gravada com os itens `NOT_SENT` e o motivo (`not_sent_reason`). O histórico
  (`GET .../broadcasts`, `GET .../broadcasts/:id` para o polling) soma os status reais do outbox por campanha.
  A exclusão LGPD apaga as linhas `CRM_BROADCAST` do contato (ou do cliente inteiro).
- **Alertas ao operador** (`ops/`): agendador parado, token Meta inválido e aviso FAILED viram `alertOps`
  (1 por chave a cada 6 h); às 08:00 BRT sai o resumo dos alertas crítico/alto novos de tráfego.

## Acesso

`middlewares/auth.ts` exige login em toda rota `/api` (exceto login e as rotas públicas por flag);
`middlewares/access.ts` nega por padrão para os papéis restritos (GESTOR, CLIENT, COLLABORATOR) e recorta
por cliente e módulo (`client_members.modules`). OWNER e ADMIN são irrestritos. Usuário de cliente novo
nasce com `organic, traffic, tasks` (atendente: `organic, traffic`).

## Flags e variáveis (detalhes em `backend/.env.example`)

| Variável | Onde | Efeito |
|---|---|---|
| `VITE_ENABLED_TABS` | build do frontend | Abas do cliente (default `dashboard,organic,traffic,tasks,reports,crm,whatsapp,media`) |
| `VITE_LEADS_FUNIL_LISTA_CELULAR` | build do frontend | Funil de leads no celular como lista agrupada por etapa; só `1` liga (D83 provisória, desligada) |
| `PUBLIC_INGEST_ENABLED` | backend | Grupos de rotas públicas abertos (`sales_webhooks`, `tracking`, `launch_webhooks`, `whatsapp_inbound`); vazio = tudo fechado |
| `META_GRAPH_API_VERSION` | backend | **Versão única da Graph API** (default `v22.0`), usada por tráfego e orgânico. Não fixe versão no código |
| `APP_ENCRYPTION_KEY` | backend | Cifra tokens e senhas no banco (AES-256-GCM, `enc:v1:`). Cópia guardada fora do VPS |
| `HEALTH_TOKEN` | backend | Libera `/health/ready` para o monitor externo |
| `HEALTH_READY_METAS_503` | backend | `1` = meta estourada em `/health/ready` responde 503. Desligada por padrão |
| `OPS_ALERT_EMAIL` (ou `ALERT_EMAIL_TO`), `OPS_ALERT_WHATSAPP` | backend | Destino dos alertas ao operador e do resumo diário |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | backend | Telegram como destino do alerta ao operador (não do resumo); sem as duas, nada sai por ele |
| Flags `*_DISABLED` (17): `CAPI_OUTBOX_DISABLED`, `CHIP_STATUS_JOB_DISABLED`, `LEADS_META_SENDER_DISABLED`, `LEAD_NOTIFY_DISABLED`, `MEDIA_CLEANUP_DISABLED`, `OPS_MONITOR_DISABLED`, `ORGANIC_SYNC_DISABLED`, `PUSH_CAMPAIGNS_DISABLED`, `PUSH_DISABLED`, `PUSH_METRIC_DIGEST_DISABLED`, `PUSH_RULES_DISABLED`, `REPORTS_SEND_DISABLED`, `TRACKING_RETENTION_DISABLED`, `TRAFFIC_DIGEST_DISABLED`, `TRAFFIC_SYNC_DISABLED`, `WHATSAPP_EXECUTOR_DISABLED`, `WHATSAPP_SENDS_DISABLED` | backend | `1` desliga. A fonte é `backend/src/config/flags.ts` (lista fechada, uma frase por flag); os agendadores e a flag de cada um estão em `backend/src/boot/schedulers.ts` |
| `TRUST_PROXY` | backend | Saltos de proxy (Traefik → nginx = 2). O IP do visitante enviado à Meta é `req.ip` |
| `TRACKING_HASH_KEY` | backend | Chave do HMAC do IP do visitante; vazio = derivada de `APP_ENCRYPTION_KEY` (HKDF) |
| `PUBLIC_BASE_URL` | backend | Domínio público do `/l/<slug>` e do snippet do site (vazio = `API_BASE_URL`) |
| `TRACKING_RATE_IP_PER_MIN`, `TRACKING_RATE_PIXEL_PER_MIN` | backend | Rate limit da coleta do site (120 por IP, 3000 por pixel, por minuto) |
| `WHATSAPP_*` (sem `_DISABLED`) | backend | Tetos e intervalo dos envios de WhatsApp |
| `MEDIA_MAX_UPLOAD_MB`, `MEDIA_CLIENT_QUOTA_MB` | backend | Mídia: tamanho máximo por arquivo (500) e espaço por cliente (10240) |
| `MEDIA_TRANSCRIBE_PROVIDER` | backend | Provedor de transcrição; vazio = "não configurada" (nenhum implementado ainda) |

## Relatório mensal (`modules/reports`)

- **Payload** (`report.service.ts`): `buildReportData` + `client_report_notes` (uma por cliente/mês/seção, `geral` = topo)
  + `client_report_configs` (seções visíveis, `layout` do construtor, envio). Seção sem dado no mês some sozinha;
  quem não edita (CLIENT e link público) não recebe dado nem comentário de seção escondida (com layout: o que ele usa).
- **Link público** (`report.links.ts`, `report.public.ts`): token de 32 bytes base64url, no banco só o sha256; a URL
  aparece uma vez (resposta do POST ou na mensagem). `mes=null` = sempre o último mês fechado. Rotas
  `/api/public/reports/:token` (e `/thumb/:key`) montadas antes do `requireApiAuth` e depois do `authUserMiddleware`:
  a visita da equipe logada (papel ≠ CLIENT) não conta; o resto conta 1x por IP a cada 30 min. 404 genérico, `no-store`,
  `noindex`, 30 req/min por IP. O token sai dos logs da aplicação (`redactReportPath`).
- **Envio** (`report.send.ts`): mensagem curta (4-6 números do resumo com variação, 1-2 destaques, link) pela EvoGo/SMTP
  de Avisos de leads. Cada envio cria um link próprio (origem `envio`, mês fixo, 90 dias). Tarefa `monthly-reports`
  do monitor: no dia/hora BRT configurados (ou depois, no mesmo mês) envia o mês anterior uma vez, reservando
  `ultimo_envio_mes` com UPDATE condicional antes de enviar. Ligar o envio depois do dia do mês não dispara o mês
  anterior na hora (use "Enviar agora"). Falha total vira `alertOps`.

## Ordem de ativação por módulo

Cada passo só depois do anterior conferido. Todas as rotas públicas abrem pelo grupo em `PUBLIC_INGEST_ENABLED`.

1. **Gateway de WhatsApp** (lançamentos, chat, conversões): OWNER cadastra o gateway (EvoGo ou Evolution) em
   `/api/admin/whatsapp/gateway`; sem ele nada sai e a mensagem fica "não enviado". Teste com
   `WHATSAPP_SENDS_DISABLED=1` (segura tudo), depois `0`. Freio por cliente: `clients.whatsapp_sends_paused_at`.
   Cliques do site: grupo `whatsapp_click` (só `click-redirect`; `whatsapp_inbound` é apelido antigo). `inbound-webhook` fica fechada, sem grupo, até a Fase 1 trazer autenticação própria; webhook de participantes: `launch_webhooks`.
2. **`ClientPixel`** (site): no cadastro do cliente, aba Integrações, cadastrar o pixel (dataset + token CAPI;
   o token volta só mascarado), copiar o snippet para o `<head>` do site, testar com o código de teste e
   **apagar o código** (enquanto existir, os eventos entram como teste; o alerta diário lembra).
3. **`PUBLIC_INGEST_ENABLED=tracking`**: abre `/s/*.js`, `/api/events` e `/api/checkout-intent`. Conferir na
   tela do pixel "Último evento" e "Últimas 24 h".
4. **Tokens das plataformas de venda**: na tela do CRM (configuração de webhooks), gerar a URL com segredo e
   cadastrar o token da Kiwify (HMAC sobre o corpo cru), o hottok da Hotmart e a chave da Eduzz (todos cifrados
   em repouso); depois `PUBLIC_INGEST_ENABLED=tracking,sales_webhooks`. A venda vira `Order`, o Purchase sai
   pela fila da Meta com IP/UA/landing do `checkout_intent` e o ROAS do CRM aparece na Visão geral do tráfego.
5. **Conversões do WhatsApp em modo real**: `simulationMode=false` só por OWNER/ADMIN, só com alvo da Meta
   resolvido, e cada troca fica em `conversion_config_audits`.

## Decisões registradas

- **Aviso de lead e freio por cliente** (D21): com `DIRECT_SEND_BRAKE_ENABLED=1`, todo envio direto à EvoGo
  (`sendEvoGoText`: aviso de lead, relatório, alerta de operação e botão de teste) respeita o freio:
  `WHATSAPP_SENDS_DISABLED=1`, a chave `sends.all` e `clients.whatsapp_sends_paused_at`. No ciclo do aviso, o lead
  com freio ligado fica segurado inteiro (nem WhatsApp, nem e-mail, nem painel): volta a `RETRY` em 1 min com
  `notify_error` "segurado pelo freio", sem gastar tentativa, até sair ou passar das 6 h desde o sync. A fila
  pega primeiro o lead novo e o que venceu antes (`notify_next_at` crescente), para um cliente pausado com muitos
  leads não travar os outros; o freio é lido uma vez por cliente em cada ciclo. Push e
  aviso no painel saem uma vez por lead (controle em memória: um reinício pode repetir uma vez). No reenvio
  manual, o WhatsApp é segurado e o resto sai. Com a chave desligada (padrão), o aviso NÃO respeita o freio,
  como antes. `leadNotifyEnabled` do cliente e `LEAD_NOTIFY_DISABLED=1` continuam calando o aviso por conta própria.

- **Mídia em mensagem de lançamento**: imagem, vídeo, áudio e documento saem só pela Evolution API
  (`/message/sendMedia`, `/message/sendWhatsAppAudio`), com URL https pública. A EvoGo recusa no agendamento e no
  envio. Enquete (POLL) não é enviada. O formato do corpo segue a Evolution v2 e não foi testado contra uma
  instância real: conferir no primeiro uso.
- **ROAS do CRM e moeda**: só entram pedidos na moeda da conta de anúncios (não há tabela de câmbio);
  os outros viram o aviso `aviso_moeda_crm` ("N pedidos em outra moeda fora do cálculo").
- **Status do chip pelo gateway**: `whatsapp_instances.status` vem da EvoGo/Evolution, não mais do clique manual.
  Formato confirmado no ambiente (GET somente leitura): EvoGo `GET {url}/instance/status` devolve
  `{"data":{"Connected":true,"LoggedIn":true,"Name":"..."},"message":"success"}` (Connected+LoggedIn = CONNECTED;
  Connected sem LoggedIn = QR_READY; senão DISCONNECTED). Evolution: `GET /instance/connectionState/<instância>`
  (`instance.state`: open/connecting/close). `getStatus()` está na interface do gateway (`gateway.ts`).
  O token da EvoGo define UM chip, então a configuração `whatsapp.gateway` ganhou `instanceKey` (o chip que o
  token representa; PUT `/api/admin/whatsapp/gateway`). Sem ele, os chips da EvoGo ficam com status manual;
  com a Evolution todos os chips são consultados.
  Job `whatsapp-chip-status` (`modules/whatsapp/chipStatus.job.ts`, a cada 5 min, trackTimer + heartbeat do ops;
  `CHIP_STATUS_JOB_DISABLED=1` desliga) e `POST /api/whatsapp/instances/refresh-status` (botão "Atualizar status")
  rodam a mesma função. QUARANTINED não é sobrescrito; resposta incompreensível ou gateway fora do ar não muda o
  status (se toda consulta falha, o heartbeat falha e o monitor alerta). Chip que cai gera `alertOps`
  (`chip-down:<chave>`) e a tarefa "Reconectar chip"; ao voltar a tarefa fecha. O SendGate só envia por chip
  CONNECTED, então passa a confiar nesse status. `PATCH /instances/:chave` (manual) responde 409 para chip
  que o gateway informa; o botão manual só aparece para chip sem status do gateway (`statusSource: "manual"`).

- **Datas e horas no banco (DB-10, nov/2026)**: instante é `DateTime @db.Timestamptz(3)` (UTC no banco). Os 45
  campos que eram texto ISO (`created_at`/`updated_at` de clientes, tarefas, leads, pedidos, lançamentos etc.,
  `leads.last_seen`, `launch_messages.scheduled_at`, `conversion_audit_logs.timestamp`...) foram convertidos
  pelas migrations `20261120200000_tstz_platform` a `20261120200400_tstz_launches` (valor que não parseia:
  NULL, ou o `created_at` da linha/`now()` em coluna NOT NULL, com WARNING e contagem no log do migrate).
  Regras para código novo: grave e filtre com `Date` (nunca compare instante como texto); a API continua
  devolvendo string ISO (`toISOString()`/`isoOrNull` em `services/db.ts`; `res.json` de uma linha do Prisma
  também sai ISO); agregação por dia ou hora de Brasília no SQL com `col AT TIME ZONE 'America/Sao_Paulo'`;
  em `$queryRaw` passe `Date` como parâmetro (texto contra `timestamptz` dá erro de operador). Ficam texto de
  propósito: datas de calendário `AAAA-MM-DD` (`tasks.due_date`, `leads.birth_date`, datas de contrato do
  cliente, `subscriptions.current_period_end`, que não tem gravador e é exibida crua), a chave de dia
  `whatsapp_instances.sent_count_day` e a hora `chat_conversations.last_message_time` (`HH:MM`).

## Scripts de manutenção (`backend/scripts/`)

Todos idempotentes, com `--dry-run`, rodados dentro do container (`node scripts/<nome>.mjs`) depois do `pg_dump`:
- `backfill-ads-crm-lead.mjs [--client <id>]`: liga `ads_leads.crm_lead_id` vazio ao contato existente do CRM
  por telefone normalizado e e-mail; só grava quando o casamento é único, lista os ambíguos e não cria contato.
- `report-duplicate-leads.mjs [--client <id>] [--json]`: só lista leads do mesmo cliente com o mesmo telefone
  normalizado, para a fusão manual. A saída tem dados pessoais.

## Segredos em repouso

`Client.metaToken`, os segredos de venda do cliente (`sales_webhook_secret`, `kiwify_webhook_token`,
`hotmart_hottok`, `eduzz_webhook_key`), `ClientPixel.capiToken`, `LaunchWebhook.secret` e, em `app_settings`, o
token da EvoGo e a senha do SMTP são cifrados por uma extensão do Prisma Client (`services/prisma.secrets.ts`): o código lê e grava
texto puro. Para migrar os existentes: definir a chave, deploy, `node scripts/encrypt-secrets.mjs`
(depois `--verify`). Sem a chave, com valor cifrado no banco, o backend não sobe. Os segredos de webhook são
comparados só depois de decifrados, em tempo constante (`webhookAuth.safeEqual` com `timingSafeEqual`).

## Saúde e monitoramento

- `GET /health`: público, só `{ok:true}` (liveness; é o HEALTHCHECK do Docker).
- `GET /health/ready?key=<HEALTH_TOKEN>`: banco, heartbeat de cada agendador, última sync e contadores;
  503 se algo está errado. Aponte o monitor externo (UptimeRobot ou similar) para ele.
  Também traz `recursos` (`memoria`: rss, heap usado, teto e `heapPct`; `loop`: `p99Ms` e `maxMs` desde a leitura anterior;
  `pool`: conexões abertas no banco pelo usuário atual, que é um teto porque conta outras conexões do mesmo usuário, e `limite`;
  `disco`: `usadoPct` e `livreMb` da pasta de mídia), `metas` e `metasDerrubam`. Leitura que falha vira `null` e não muda o status.

  | Meta | Estoura quando | Origem |
  |---|---|---|
  | `fila` | linha mais velha da fila do WhatsApp espera 1800 s ou mais | plano, seção 3.0 |
  | `heap` | `heapPct` 80 ou mais | plano, seção 3.0 |
  | `loop` | `p99Ms` 200 ou mais | plano, seção 3.0 |
  | `disco` | `usadoPct` 80 ou mais | plano, seção 3.0 |
  | `pool` | 25 conexões ou mais | plano, seção 3.0 |

  As metas só informam. Com `HEALTH_READY_METAS_503=1`, meta estourada também dá 503 (o `buildSha` segue no corpo).

## Deploy (produção)

Easypanel, projeto `grupos`, serviços `growthos-db` (Postgres 16), `growthos-backend` e `growthos-frontend`
(nginx que repassa `/api`, `/l`, `/s`, `/health` e `/health/ready` ao backend). Sem registry: o código sobe como tarball.

```
scripts/deploy.sh backend|frontend|all
```

O script exige árvore git limpa, faz `pg_dump -Fc` do `growthos-db` em `/root/backups/` antes do backend,
envia `git archive HEAD:<pasta>` pela API do Easypanel (`uploadCodeArchive` + `deployService`) e espera um
container novo com `/health` 200. O build da imagem do backend roda `npm test` (teste quebrado = deploy não sai).
No start, o container aplica `prisma migrate deploy` e cria o admin inicial (`scripts/bootstrap.mjs`).
Migration que falhou: restaurar o dump ou `npx prisma migrate resolve --rolled-back <nome>`.
Como escrever migração: `docs/MIGRACOES.md`. Objetos que só existem em SQL e a versão do Postgres de produção: `docs/SQL_MANUAL.md`.

Volume persistente: `/app/data/uploads` (uid 1001). O `docker-compose.yml` da raiz é só para desenvolvimento local.

## Testes

`cd backend && npm test` roda os `src/**/*.test.ts` puros, sem banco e sem rede (fora ficam `*.db.test.ts` e `conversion.test.ts`; é o que o `Dockerfile` roda). `npm run test:db` roda esses dois grupos com `ALLOW_DB_TESTS=1`, em série, só no CI. A guarda `src/test/dbGuard.ts` recusa banco que não termine em `_test` ou host que não seja `localhost`, `127.0.0.1` ou `postgres`; com `ALLOW_DB_TESTS=1` e a guarda falhando, o teste fica vermelho, não pulado.
Dados de teste com banco: `backend/src/test/factory.ts`. `const f = novaFabrica();` cria um prefixo único; `f.organizacao()`, `f.cliente()`, `f.usuario({ role, clientIds })`, `f.chip()`, `f.conversa()`, `f.mensagemChat()`, `f.linhaFila()` e `f.lead()` gravam só com esse prefixo (ids, e-mails, `instanceKey`), sem usuário ou cliente semente. No fim, `after(() => f.limpar())` apaga o que tem o prefixo e devolve a contagem por tabela. Teste de fila usa só a linha que criou.
Frontend: `cd frontend && npm test` (`src/**/*.test.ts`, remoção de tipos nativa do Node). Scripts: `node --test $(find scripts -name '*.test.mjs' | sort)` na raiz.
CI (`.github/workflows/ci.yml`, Node 22, em push de qualquer branch e em todo PR): backend `npm ci`, `tsc` e `npm test` com `NODE_ENV=test`;
backend-db: Postgres 16 do runner (mesma versão principal de produção), banco `growthos_test`, `prisma migrate deploy`, `SHOW server_version`, `prisma migrate diff` das migrações contra o `schema.prisma` num banco de sombra, descontado o `docs/SQL_MANUAL.md` (só aviso por enquanto), e `npm run test:db`;
migracoes (`scripts/ci/migracoes.mjs`): pasta de migração com data repetida ou nome fora de `<AAAAMMDDHHMMSS>_<minúsculas>` reprova; em PR, pasta nova com data menor ou igual à última da base ou sem o id do título reprova. Regras de migração em `docs/MIGRACOES.md`;
frontend `npm ci`, `npm run build`, `npm test` e `npm run lint` (os dois últimos sem travar, por enquanto);
scripts: testes `scripts/**/*.test.mjs` e `shellcheck scripts/*.sh` (sem travar); gitleaks no histórico inteiro com `.gitleaks.toml`; audit: `npm audit --omit=dev --audit-level=high` no backend e no frontend, só como aviso (`continue-on-error`). `.github/dependabot.yml` abre PRs mensais e agrupados (limite 2) só de npm. Pre-commit opcional: `.pre-commit-config.yaml`.
Só em PR (scripts em `scripts/ci/`, leem o evento do PR, sem token; rodam a versão do commit-base quando ela existe):
- `rastreio`: título `[<id>] ...`, branch `<tipo>/<id>--<descrição>` com o mesmo id e corpo com `Tarefa: <id>`; id reservado (HF, S, DEP, REV, DOC) pede `Origem:`. Regex em `scripts/rastreio.regex`.
- `check-lane`: todo arquivo do diff casa com uma linha do bloco `escopo` do corpo; `.claude/` reprova; protegido (`.github/`, `scripts/deploy.sh`, `CLAUDE.md`, `schema.prisma`, migrações) pede `APROVADO <id> <patch-id>`.
- `falha-antes`: volta o produto para a base e exige que um teste novo ou alterado falhe por asserção; o coordenador dispensa com `Falha-antes: isento <motivo>`.
O modelo `.github/pull_request_template.md` já traz esses campos. Dependabot em `dependabot/**` só mexe em `package.json` e `package-lock.json`.

<!-- [DOC.0] prova do caminho dos agentes: worktree, check-lane, teste como gfbagent, revisão, squash. -->
