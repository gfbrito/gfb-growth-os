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
| `dashboard`, `crm`, `launches`, `whatsapp`, `capi`, `conversions`, `tracking`, `webhooks`, `media` | dormentes | Sem dados em produção; escondidos do cliente e com rotas públicas fechadas por flag |

Regra para código novo: fica em `modules/<domínio>/`, com função pura testável ao lado (`*.test.ts`).

## Fluxos principais

- **Sync Meta Ads** (`traffic.scheduler.ts`, tick de 5 min): 1ª carga de 90 dias; diário a partir de 01:30 BRT;
  leads a cada 5 min no horário comercial (15 min fora dele) num laço próprio. Token = `clients.meta_token`.
- **Sync Instagram** (`organic.sync.ts`, tick de 5 min): stories, comentários, mídias e a carga diária.
- **Aviso de lead** (`leadNotify.ts`, 1 min): lead novo em `ads_leads` → WhatsApp/e-mail/painel com estado
  (`notify_status`: PENDING → SENT/PARTIAL/RETRY/FAILED/SKIPPED) e reenvio manual na tela Leads.
- **Leads→Meta** (`traffic.leadsMeta.ts`, 1 min): etapas do funil viram eventos na Conversions API, com backoff.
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
| `VITE_ENABLED_TABS` | build do frontend | Abas do cliente (default `dashboard,organic,traffic,tasks,reports,crm,whatsapp`; `media` nunca) |
| `PUBLIC_INGEST_ENABLED` | backend | Grupos de rotas públicas abertos (`sales_webhooks`, `tracking`, `launch_webhooks`, `whatsapp_inbound`); vazio = tudo fechado |
| `META_GRAPH_API_VERSION` | backend | **Versão única da Graph API** (default `v22.0`), usada por tráfego e orgânico. Não fixe versão no código |
| `APP_ENCRYPTION_KEY` | backend | Cifra tokens e senhas no banco (AES-256-GCM, `enc:v1:`). Cópia guardada fora do VPS |
| `HEALTH_TOKEN` | backend | Libera `/health/ready` para o monitor externo |
| `OPS_ALERT_EMAIL`, `OPS_ALERT_WHATSAPP` | backend | Destino dos alertas ao operador e do resumo diário |
| `TRAFFIC_SYNC_DISABLED`, `LEAD_NOTIFY_DISABLED`, `LEADS_META_SENDER_DISABLED`, `OPS_MONITOR_DISABLED`, `TRAFFIC_DIGEST_DISABLED` | backend | `1` desliga o agendador correspondente |
| `TRUST_PROXY` | backend | Saltos de proxy (Traefik → nginx = 2) |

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

Volume persistente: `/app/data/uploads` (uid 1001). O `docker-compose.yml` da raiz é só para desenvolvimento local.

## Testes

`cd backend && npm test` (lista explícita dos testes puros, sem banco e sem rede; teste novo entra na lista
do `package.json`). `npm run test:db` roda os de integração com `ALLOW_DB_TESTS=1` contra um banco de teste.
