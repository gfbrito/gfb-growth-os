# Plano: automações de Direct no Instagram (estilo ManyChat)

Este documento é o passo a passo para colocar no painel automações de Direct no Instagram, do mesmo tipo que o ManyChat faz. Exemplos:

- a pessoa comenta "QUERO" num post e recebe o link no Direct;
- a pessoa responde um Story e recebe uma mensagem automática;
- a pessoa manda uma palavra-chave no Direct e entra num fluxo com botões.

O plano está escrito para seguir em ordem. Cada etapa diz o que fazer, onde mexer no código e como saber se deu certo.

> **Estado em 13/11/2026:** o token salvo (usuário de sistema, não expira) já tem todas as permissões necessárias:
>
> - `instagram_manage_messages` e `instagram_manage_comments`;
> - `pages_messaging`, `pages_manage_metadata` e `pages_show_list`;
> - `instagram_basic` e `business_management`.
>
> Falta conferir o **Acesso avançado** no app da Meta (etapa 0.3) e configurar os **avisos que a Meta manda para o painel quando algo acontece** (webhooks).

---

## Sumário

0. Preparação na Meta (feita por você, fora do código)
1. Cliente de teste no painel
2. Banco de dados (Prisma)
3. Receber os avisos da Meta (endpoint de webhook)
4. Motor de regras (decidir o que responder)
5. Envio de mensagens (Graph API)
6. Fila, limites e segurança
7. Tela no painel (frontend)
8. Testes
9. Publicação em produção e acompanhamento
10. Regras da Meta que o sistema precisa respeitar
11. O que fica para uma segunda versão

---

## 0. Preparação na Meta (você faz, fora do código)

### 0.1 Descobrir qual app da Meta gerou o token

1. Acesse **business.facebook.com → Configurações do negócio → Usuários → Usuários do sistema**.
2. Abra o usuário de sistema usado no painel e veja em quais **apps** ele foi gerado.
3. Anote o **ID do app**.
4. Em **developers.facebook.com → Meus apps → (o app) → Configurações → Básico**, copie a **Chave secreta do app** (App Secret).
   - Ela vai para o servidor como `META_APP_SECRET`.
   - Nunca vai para o código nem para o chat.

### 0.2 App no modo "Ao vivo" (Live)

1. No topo do painel do app, o seletor precisa estar em **Ao vivo**, não em **Desenvolvimento**.
2. Em modo Desenvolvimento, a Meta só manda avisos e só deixa enviar mensagem para quem tem função no app (admin, desenvolvedor, testador). Para os testes iniciais isso basta, desde que você use a sua própria conta pessoal para comentar.
3. Para passar para Ao vivo, o app precisa ter:
   - URL da **Política de Privacidade**;
   - **categoria** preenchida;
   - **ícone**.

### 0.3 Conferir o Acesso avançado

1. Abra **App → Análise do app → Permissões e recursos**.
2. Confira se cada uma destas está como **Acesso avançado**:
   - `instagram_manage_messages`
   - `instagram_manage_comments`
   - `pages_messaging`
   - `pages_manage_metadata`
   - `instagram_basic`
   - `pages_show_list`
3. Se alguma estiver em **Acesso padrão**, é preciso enviar o app para análise da Meta. A Meta pede:
   - um **vídeo de tela** mostrando o painel recebendo um comentário e mandando o Direct;
   - um texto explicando o uso.
   - Por isso a análise acontece **depois** da etapa 7, quando já houver tela para gravar.
   - Até lá, os testes funcionam com contas que têm função no app.
4. O recurso **Human Agent** (marcação de atendimento humano, que permite responder até 7 dias depois da última mensagem da pessoa) também precisa de análise separada. Ele é opcional na primeira versão.

### 0.4 Ajustes na conta do Instagram do cliente

1. A conta precisa ser **Profissional** (Empresa ou Criador de conteúdo) e estar **ligada a uma Página do Facebook**.
2. No app do Instagram, abra **Configurações → Mensagens e respostas aos stories → Ferramentas de mensagens → Permitir acesso às mensagens**. A opção precisa estar **ligada**. Sem ela, a Meta não entrega nenhuma mensagem do Direct para apps.
3. Se a conta usa ManyChat, decida antes dos testes quem responde o quê, para a pessoa não receber duas respostas. O ideal é testar numa conta **sem** ManyChat.

### 0.5 Configurar os webhooks no app

Esta parte depende da etapa 3 estar no ar: a Meta testa o endereço na hora de salvar.

1. Abra **App → Webhooks**.
2. Escolha o objeto **Instagram**:
   - URL de retorno: `https://cliente.gfbdigital.com.br/api/meta/webhook`
   - Token de verificação: um texto aleatório longo. Ele vai para o servidor como `META_WEBHOOK_VERIFY_TOKEN`.
   - Assine os campos `comments`, `messages`, `messaging_postbacks`, `messaging_seen` (opcional) e `mentions`.
3. Escolha o objeto **Page** com a mesma URL e o mesmo token:
   - Assine `messages` e `messaging_postbacks`. Isso só é necessário se o Messenger do Facebook entrar depois.
4. A ligação da Página com o app (`subscribed_apps`) **o próprio painel faz** pela API, na etapa 5.4.

---

## 1. Cliente de teste no painel

1. Em **Clientes → Novo cliente**, crie o cliente de teste com um nome claro, como "Teste Automação".
2. No cadastro dele, em **Integrações Meta**:
   - cole o mesmo token de usuário de sistema, ou outro com as mesmas permissões;
   - marque **só** a conta do Instagram de teste.
3. Aguarde a primeira sincronização do Orgânico. Ela confirma que o token enxerga a conta (aparecem seguidores e publicações).
4. Crie no Instagram de teste um post simples só para os testes de comentário.
5. Do lado de quem comenta, use uma conta pessoal **que tenha função no app**: admin, desenvolvedor ou testador.
   - Para adicionar testadores: **App → Funções do app → Testadores**.
   - Enquanto o Acesso avançado (0.3) não sai, só essas contas recebem o Direct.

---

## 2. Banco de dados (Prisma)

Arquivo: `backend/prisma/schema.prisma`. Crie a migration com `npx prisma migrate dev --name ig_automations`.

> Já existe `AutomationRule` (`automation_rules`), mas ela é do CRM/WhatsApp e tem outro formato. **Não reaproveite.** Crie modelos novos com o prefixo `IgAuto` para não misturar.

### 2.1 `IgAutoRule`: a regra

| Campo | Tipo | Para quê |
|---|---|---|
| `id` | String @id cuid | |
| `clientId` | String | cliente dono |
| `igUserId` | String | conta do Instagram (igual a `OrganicStore.igUserId`) |
| `name` | String | nome que aparece na tela |
| `isActive` | Boolean, padrão false | nasce desligada |
| `trigger` | String | `COMMENT`, `DM_KEYWORD`, `STORY_REPLY`, `STORY_MENTION` ou `FIRST_MESSAGE` |
| `mediaIds` | String[] | só para `COMMENT`: posts escolhidos (vazio = todos) |
| `includeFutureMedia` | Boolean | `COMMENT` em "todos os posts" vale também para posts novos |
| `keywords` | String[] | palavras-chave já normalizadas (minúsculas, sem acento) |
| `matchMode` | String | `ANY` (qualquer palavra), `EXACT` (texto igual) ou `ALL` (qualquer texto dispara) |
| `publicReplies` | String[] | respostas públicas ao comentário (sorteia uma) |
| `flowId` | String? | fluxo de Direct que é disparado |
| `oncePerUser` | Boolean, padrão true | não dispara de novo para a mesma pessoa |
| `cooldownHours` | Int, padrão 24 | intervalo mínimo entre disparos para a mesma pessoa |
| `activeFrom` / `activeUntil` | DateTime? | período em que a regra vale |
| `priority` | Int, padrão 100 | menor número = avaliada primeiro |
| `stats` | Json | contadores (disparos, enviados, cliques) para a tela |
| `createdAt` / `updatedAt` | DateTime | |

Índices: `@@index([clientId, igUserId, trigger, isActive])`.

### 2.2 `IgAutoFlow` e `IgAutoStep`: o fluxo de mensagens

- `IgAutoFlow`: `id`, `clientId`, `igUserId`, `name`, `firstStepId`.
- `IgAutoStep`:
  - `id`, `flowId`, `order`, `kind` (`TEXT`, `BUTTONS`, `QUICK_REPLIES`, `IMAGE`, `DELAY`, `ASK_FOLLOW`, `COLLECT_EMAIL`, `COLLECT_PHONE` ou `TAG`) e `payload` (Json).
  - O `payload` guarda o texto, os botões e o próximo passo de cada botão.

Exemplo de `payload` de um passo `BUTTONS`:

```json
{
  "text": "Oi {{first_name}}! Aqui está o link do catálogo 👇",
  "buttons": [
    { "type": "web_url", "title": "Ver catálogo", "url": "https://...", "track": true },
    { "type": "postback", "title": "Falar com atendente", "next": "step_humano" }
  ]
}
```

### 2.3 `IgContact`: quem já falou com a conta

| Campo | Para quê |
|---|---|
| `clientId`, `igUserId`, `igsid` (id da pessoa nessa conta) | chave `@@id([clientId, igUserId, igsid])` |
| `username`, `name` | preenchidos pela API quando der |
| `lastInboundAt` | **abre a janela de 24 h**: só depois de uma mensagem da pessoa pode-se mandar mensagem livre |
| `lastOutboundAt` | |
| `tags` | String[] |
| `email`, `phone` | coletados no fluxo |
| `isFollower` | quando a API informar |
| `optedOut` | a pessoa pediu para parar ("sair", "parar") |
| `humanTakeoverUntil` | atendimento humano assumiu; a automação fica calada até essa data |
| `leadId` | String?, ligação com `Lead` do CRM (fase 2) |

### 2.4 `IgAutoRun`: cada disparo (histórico e controle de repetição)

- Campos:
  - `id`, `ruleId`, `clientId`, `igUserId`, `igsid`;
  - `sourceType` (`comment`, `message`, `story_reply` ou `mention`) e `sourceId` (id do comentário ou da mensagem);
  - `status`: `QUEUED`, `SENT`, `SKIPPED`, `FAILED` ou `WAITING_REPLY`;
  - `skipReason`, `currentStepId`, `error`, `createdAt`, `updatedAt`.
- **`@@unique([ruleId, sourceId])`**: garante que o mesmo comentário nunca dispara duas vezes, mesmo que a Meta reenvie o aviso.

### 2.5 `IgWebhookEvent`: a caixa de entrada bruta

- Campos: `id` (cuid), `receivedAt`, `object`, `field`, `igUserId`, `payload` (Json), `processedAt`, `error`, `dedupeKey` (unique).
- O `dedupeKey` é o `mid` da mensagem, o `id` do comentário ou o hash do payload.
- Serve para:
  - responder rápido à Meta: grava e responde 200 em menos de 1 s;
  - processar depois;
  - investigar problemas.
- Limpeza: apagar eventos com mais de 30 dias numa rotina diária.

### 2.6 `IgAutoLinkClick` (opcional na v1)

- Link curto próprio, `/r/:token`, que conta o clique e redireciona.
- Campos: `token`, `runId`, `url` e `clicks`.

Depois da migration, conferir no staging: `npx prisma migrate deploy` roda limpo numa cópia do banco de produção.

---

## 3. Receber os avisos da Meta (endpoint de webhook)

> **Alternativa sem webhook (só para comentários):** o Painel Meta de referência faz assim. A cada minuto:
>
> 1. uma chamada `GET /{ig}/media?fields=id,comments_count` mostra quais posts ganharam comentário;
> 2. o sistema lê só esses posts com `GET /{midia}/comments`;
> 3. responde com `POST /{comentário}/replies` (público) e `POST /{ig}/messages` com `recipient.comment_id` (Direct).
>
> Isso dispensa as etapas 0.5 e 3 para o gatilho de comentário, e o Orgânico já faz a leitura de contagem a cada 30 min (`refreshCounts` em `organic.sync.ts`).
>
> O custo é um atraso de até 1 min e cerca de 1.440 chamadas por dia por conta.
>
> Os gatilhos de Direct e de Story **exigem** webhook. Sugestão: começar a v1 por esse caminho e ligar o webhook depois.

Crie o módulo novo `backend/src/modules/igauto/` com:

```
igauto.webhook.ts   // GET (verificação) e POST (recebimento)
igauto.engine.ts    // decide qual regra dispara
igauto.sender.ts    // chama a Graph API para enviar
igauto.queue.ts     // fila com ritmo e novas tentativas
igauto.routes.ts    // CRUD de regras, fluxos, contatos e histórico (painel)
igauto.repo.ts
igauto.types.ts
igauto.test.ts
```

### 3.1 Variáveis de ambiente

Em `backend/src/config/env.ts`, com zod e todas opcionais, para não quebrar quem não usa:

```ts
META_APP_SECRET: z.string().optional(),
META_WEBHOOK_VERIFY_TOKEN: z.string().optional(),
IGAUTO_ENABLED: z.string().default("false"),   // chave geral de liga/desliga
```

No Easypanel (serviço `growthos-backend` → Environment), adicione as três. O segredo fica só ali.

### 3.2 Corpo cru para validar a assinatura

Hoje `server.ts:112` usa `express.json()` para todas as rotas. A Meta assina o corpo **exato** em `X-Hub-Signature-256` (HMAC-SHA256 com o App Secret), então a rota do webhook precisa do corpo cru:

```ts
// server.ts, ANTES de app.use(express.json(...))
app.use("/api/meta/webhook", express.raw({ type: "application/json", limit: "1mb" }), igautoWebhookRouter);
```

### 3.3 GET: verificação

```ts
// GET /api/meta/webhook?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
if (mode === "subscribe" && timingSafeEqual(token, env.META_WEBHOOK_VERIFY_TOKEN)) return res.status(200).send(challenge);
return res.sendStatus(403);
```

### 3.4 POST: recebimento

1. Calcular `sha256=` + HMAC(App Secret, corpo cru) e comparar com o cabeçalho usando `crypto.timingSafeEqual`. Se não bater, responder **401** e registrar o caso (sem o corpo).
2. `JSON.parse` do corpo.
3. Para cada `entry` e cada `change` ou `messaging`, gravar uma linha em `IgWebhookEvent` com `dedupeKey`. Se a chave repetir, ignorar (a Meta reenvia).
4. Responder **200 imediatamente**. A Meta desliga o webhook se demorar ou falhar muitas vezes.
5. O processamento acontece fora da requisição: a fila (etapa 6) pega os eventos com `processedAt = null`.

### 3.5 Formatos que chegam (Instagram)

**Comentário** (`object: "instagram"`, `changes[].field = "comments"`):

```json
{ "entry": [{ "id": "<ig_user_id>", "time": 0,
  "changes": [{ "field": "comments", "value": {
    "id": "<comment_id>", "text": "quero",
    "from": { "id": "<igsid>", "username": "fulano" },
    "media": { "id": "<media_id>", "media_product_type": "FEED" },
    "parent_id": "<se for resposta>" } }] }] }
```

**Mensagem no Direct** (`entry[].messaging[]`):

```json
{ "sender": { "id": "<igsid>" }, "recipient": { "id": "<ig_user_id>" }, "timestamp": 0,
  "message": { "mid": "...", "text": "catalogo",
    "quick_reply": { "payload": "..." },
    "reply_to": { "story": { "id": "...", "url": "..." } },
    "attachments": [{ "type": "story_mention", "payload": { "url": "..." } }],
    "is_echo": true } }
```

- `is_echo: true` é mensagem **enviada pela própria conta**, pelo painel, pelo app do Instagram ou pelo ManyChat. Nunca disparar regra com ela. Use-a para detectar que um humano respondeu e preencher `humanTakeoverUntil`, por exemplo, por 12 h.
- `postback` (clique em botão): `{ "postback": { "mid": "...", "title": "...", "payload": "..." } }`.

**Regra de ouro:** ignorar comentários e mensagens cujo `from.id` ou `sender.id` seja a própria conta. Sem isso a automação responde a si mesma em loop.

### 3.6 Como validar

1. `curl` com assinatura certa → 200 e linha no banco. Com assinatura errada → 401.
2. Em **App → Webhooks → Testar**, mandar um exemplo de `comments` e ver a linha chegar.
3. Comentar de verdade no post de teste e ver o evento chegar em segundos.

---

## 4. Motor de regras (`igauto.engine.ts`)

Recebe um evento normalizado (`{ clientId, igUserId, type, igsid, username, text, mediaId, sourceId, isEcho }`) e decide.

### 4.1 Descobrir o cliente

- Usar `igUserId` (o `entry.id`) para achar `OrganicStore` e, por ele, o `clientId`.
- Se a mesma conta estiver em dois clientes, usar o que tem regra ativa. Se houver regra ativa nos dois, registrar aviso e usar o mais recente.

### 4.2 Filtros antes de qualquer regra (nesta ordem)

1. `IGAUTO_ENABLED` desligado → `SKIPPED: desligado`.
2. Mensagem da própria conta, ou eco → ignorar.
3. Contato com `optedOut` → `SKIPPED: pediu para sair`. As palavras "parar", "sair" e "stop" ligam o `optedOut` e mandam uma confirmação curta uma única vez.
4. `humanTakeoverUntil` no futuro → `SKIPPED: atendimento humano`.
5. Comentário que é resposta a outro comentário (`parent_id`) → por padrão, não dispara.

### 4.3 Normalização do texto

- Converter para minúsculas, tirar acentos (`normalize("NFD").replace(/\p{M}/gu, "")`) e emojis, e juntar espaços.
- `ANY`: dispara se alguma palavra-chave aparecer **como palavra inteira**, para "quero" não casar com "queroquero".
- `EXACT`: o texto inteiro precisa ser igual a uma das palavras-chave.
- `ALL`: qualquer texto dispara.

### 4.4 Escolha da regra

- Filtrar por `trigger` compatível, `isActive`, período válido e `mediaIds` (quando houver).
- Ordenar por `priority` e pegar **a primeira** que casar. Só uma regra por evento.
- `oncePerUser`: se já existe `IgAutoRun` com `SENT` para o mesmo `ruleId` e `igsid`, `SKIPPED: já recebeu`.
- `cooldownHours`: se o último envio para a pessoa foi há menos tempo, `SKIPPED: intervalo`.
- Criar o `IgAutoRun` com `QUEUED`. O `@@unique([ruleId, sourceId])` barra duplicatas.

### 4.5 Sem regra

Marcar o evento como processado e não fazer nada. Opcionalmente, guardar o contato (`IgContact.lastInboundAt`) para a janela de 24 h.

### 4.6 Variáveis nos textos

`{{first_name}}`, `{{username}}` e `{{link:<id>}}`. Quando faltar o dado, trocar por texto vazio, nunca deixar `{{...}}` aparecer para a pessoa.

---

## 5. Envio de mensagens (`igauto.sender.ts`)

Reaproveite o padrão de `traffic.graph.ts` e `organic.graph.ts`:

- token lido do banco;
- nunca registrado em log;
- chamadas só para `graph.facebook.com`;
- leitura dos cabeçalhos de uso.

Versão: `env.META_GRAPH_API_VERSION`.

### 5.1 Token da Página

- O envio de Direct pelo caminho "Instagram com login do Facebook" usa o **token da Página** ligada ao Instagram, não o token do usuário de sistema.
- Obter com `GET /{page-id}?fields=access_token,instagram_business_account`, usando o token do cliente.
- Guardar só em memória, com cache de 1 h.
- O `page-id` sai de `GET /me/accounts?fields=id,name,instagram_business_account`.

### 5.2 Resposta privada a um comentário (o "comentou, recebeu no Direct")

```
POST /{page-id}/messages
{ "recipient": { "comment_id": "<comment_id>" },
  "message": { "text": "..." } }
```

- **Só 1 resposta privada por comentário**, e o comentário precisa ter **no máximo 7 dias**.
- Depois que a pessoa responder no Direct, a janela de 24 h abre e o resto do fluxo usa `recipient: { id: igsid }`.
- Na v1, a primeira mensagem do comentário é **só texto**, ou texto com botões quando a API aceitar. Se a Meta recusar o modelo de mensagem, o sistema reenvia como texto com o link.

### 5.3 Mensagem normal no Direct (dentro da janela de 24 h)

```
POST /{page-id}/messages
{ "recipient": { "id": "<igsid>" }, "messaging_type": "RESPONSE",
  "message": { "text": "...", "quick_replies": [ { "content_type": "text", "title": "Sim", "payload": "STEP:abc" } ] } }
```

- **Botões com link:** use `attachment.type = "template"` com `template_type: "generic"` (cartão com imagem, título e até 3 botões) ou `"button"`.
- **Respostas rápidas:** até 13, cada título com até 20 caracteres.
- **Imagem:** `attachment.type = "image"` com `payload.url` público.

### 5.4 Ligar a Página ao app (feito pelo painel, uma vez por cliente)

```
POST /{page-id}/subscribed_apps?subscribed_fields=messages,messaging_postbacks,feed
```

- Feito com o token da Página, quando a automação é ativada pela primeira vez.
- Conferir com `GET /{page-id}/subscribed_apps`.
- Mostrar o resultado na tela ("Conta conectada para receber mensagens: sim/não").

### 5.5 Resposta pública ao comentário (opcional por regra)

```
POST /{comment_id}/replies   { "message": "Te mandei no Direct! 📩" }
```

- Sortear entre os textos de `publicReplies`, para não parecer robô e a Meta não tratar como spam.
- **Atenção:** durante os testes, só no post de teste do cliente de teste. Nunca nas contas reais de clientes.

### 5.6 Nome da pessoa

`GET /{igsid}?fields=name,username,profile_pic,is_user_follow_business,follower_count`, com o token da Página.

- Só funciona depois que a pessoa mandou mensagem.
- Preenche `IgContact`.
- Também alimenta o passo `ASK_FOLLOW`, que pede para seguir antes de liberar o link.

### 5.7 Erros que precisam de tratamento

| Erro da Meta | O que fazer |
|---|---|
| `code 10` / `subcode 2018278` (fora da janela de 24 h) | `FAILED: janela fechada`, sem nova tentativa |
| `code 551` (pessoa indisponível ou bloqueou) | `FAILED`, marcar contato |
| `code 613` / `4` / `80002` / `32` (limite de uso) | voltar para a fila com espera crescente (1, 2, 5 e 10 min) |
| `code 190` (token inválido) | parar todas as regras do cliente, mostrar aviso no painel (`TokenBanner` já existe no Orgânico) |
| `code 200` (sem permissão) | mostrar "falta Acesso avançado ou a opção de acesso às mensagens está desligada" |
| comentário com mais de 7 dias ou já respondido em privado | `SKIPPED` |

---

## 6. Fila, limites e segurança

### 6.1 Fila

Use o mesmo padrão dos agendadores atuais (`traffic.scheduler.ts`, `organic.sync.ts`): um `setInterval` dentro do backend, sem Redis.

1. A cada **3 segundos**:
   - pegar até 20 `IgWebhookEvent` não processados;
   - passar pelo motor;
   - marcar como processados.
2. A cada **2 segundos**:
   - pegar `IgAutoRun` `QUEUED` com `runAt <= agora`;
   - enviar **no máximo 1 por segundo por conta**.
3. Para as mensagens não parecerem robô, colocar um **atraso aleatório de 3 a 15 s** antes da primeira resposta.
4. Passo `DELAY`: grava `runAt` no futuro e o envio sai quando chegar a hora.
5. Ao subir o backend, retomar o que ficou `QUEUED`.
6. Usar `SELECT ... FOR UPDATE SKIP LOCKED` (via `$queryRaw`) para nunca enviar duas vezes, mesmo se um dia houver duas réplicas.

### 6.2 Limites de proteção, além dos limites da Meta

- Máximo de **200 envios por hora por conta**, configurável. Acima disso, segurar na fila e mostrar aviso.
- Se mais de 20% dos envios da última hora falharem, **pausar as regras da conta** e avisar no painel.
- Chave geral `IGAUTO_ENABLED` e uma chave por cliente: `Client.igAutoEnabled`, campo novo e desligado por padrão.

### 6.3 Segurança e privacidade

- Webhook só aceita com assinatura válida.
- Token e App Secret nunca vão para log, resposta da API ou frontend.
- O texto das mensagens recebidas é dado pessoal:
  - guardar só o necessário;
  - apagar `IgWebhookEvent` com mais de 30 dias.
- As rotas do painel passam por `access.ts`:
  - nova área `automacoes` em `client_members.modules`;
  - OWNER e ADMIN irrestritos;
  - os outros perfis só com a área liberada.
- Validar URLs dos botões: só `https://`.

---

## 7. Tela no painel (frontend)

Nova aba **"Automações"** dentro do cliente, ao lado de Orgânico e Tráfego, em `frontend/src/components/igauto/`.

### 7.1 Lista de automações

- Um cartão por regra, com:
  - nome e gatilho ("Comentário em 2 posts", "Palavra no Direct: catálogo");
  - chave liga/desliga;
  - números dos últimos 7 dias: disparos, enviados, falhas e cliques.
- Botões **Nova automação**, **Duplicar** e **Excluir** (este pede confirmação).
- Faixa de estado da conta no topo:
  - "Recebendo avisos da Meta: ✅ último há 2 min";
  - "Conta ligada ao app: ✅";
  - "Acesso às mensagens: ✅".
  - Cada item tem um "i" explicando como resolver, como nas outras telas.

### 7.2 Assistente "Nova automação" (4 passos)

1. **Gatilho:**
   - Comentário em post/Reels;
   - Palavra no Direct;
   - Resposta ao Story;
   - Menção no Story;
   - Primeira mensagem.
2. **Onde e quando:**
   - escolher posts numa grade com miniaturas, usando as publicações que o Orgânico já tem;
   - ou "todos os posts, inclusive os novos";
   - palavras-chave em etiquetas, com o modo (qualquer palavra, texto exato ou qualquer comentário).
3. **O que responder:**
   - resposta pública (opcional, várias variações);
   - mensagem no Direct com editor de passos (texto, botões, respostas rápidas, imagem, espera, pedir e-mail/telefone, pedir para seguir).
   - Mostrar a **prévia** da mensagem como fica no celular.
4. **Revisar e ativar:**
   - resumo em frases ("Quando alguém comentar QUERO no post X, responder publicamente e mandar no Direct...");
   - botão **Testar com minha conta**, que mostra o passo a passo para comentar com uma conta testadora;
   - botão **Ativar**.

### 7.3 Histórico

- Tabela de `IgAutoRun` com data, pessoa (@usuário), regra, origem (comentário ou mensagem), status e motivo.
- Filtros por regra e status.
- Clique abre a conversa: o que entrou e o que saiu.

### 7.4 Contatos

- Lista de `IgContact` com etiquetas, e-mail e telefone coletados, última interação e se pediu para sair.
- Exportar CSV.
- Botão **Pausar automação para esta pessoa**, que preenche `humanTakeoverUntil`.

### 7.5 Celular

- Seguir o padrão já usado no Tráfego: tabelas com rolagem horizontal e dica de rolagem.
- O assistente vira uma página por passo.

---

## 8. Testes

### 8.1 Unitários (`igauto.test.ts`, mesmo padrão de `traffic.sync.test.ts`)

- Assinatura: válida passa, alterada falha, cabeçalho ausente falha.
- Normalização: "QUÉRO!!" casa com "quero"; "queroquero" não casa em `ANY`.
- Escolha de regra:
  - prioridade;
  - período;
  - post fora da lista;
  - `oncePerUser`;
  - `cooldownHours`.
- Eco e mensagem da própria conta nunca disparam.
- "parar" liga `optedOut` e não dispara mais nada.
- Evento repetido (mesmo `dedupeKey`) gera só 1 disparo.
- Tradução dos erros da Meta (tabela 5.7) para status e nova tentativa.

### 8.2 Integração em staging (banco cópia de produção, porta separada)

- Mandar, com `curl` assinado, os exemplos da etapa 3.5 e conferir `IgAutoRun` e as chamadas que **iriam** para a Meta.
- Nesse modo o sender roda com `IGAUTO_DRY_RUN=true`: registra a chamada sem enviar.

### 8.3 Ponta a ponta com a Meta (cliente de teste)

| # | Ação | Esperado |
|---|---|---|
| 1 | Comentar "quero" no post de teste com a conta testadora | Direct chega em até ~20 s; histórico mostra `SENT` |
| 2 | Comentar "quero" de novo | `SKIPPED: já recebeu` |
| 3 | Comentar "oi" | nada acontece |
| 4 | Responder o Direct clicando num botão | próximo passo do fluxo chega |
| 5 | Mandar "catalogo" no Direct | fluxo de palavra-chave dispara |
| 6 | Responder um Story | regra de Story dispara |
| 7 | Responder pelo app do Instagram (humano) | automação fica calada nas próximas 12 h para essa pessoa |
| 8 | Mandar "parar" | confirmação 1 vez, depois silêncio |
| 9 | Desligar a regra e comentar | nada acontece |
| 10 | Revogar o token do cliente de teste | aviso no painel, regras pausadas, sem loop de erros |

### 8.4 Carga leve

- Simular 300 comentários em 1 minuto via `curl` assinado.
- A fila precisa segurar o ritmo (1 por segundo) e não estourar CPU nem memória na VPS.
- Rodar com `nice` e pouca concorrência.

---

## 9. Publicação em produção e acompanhamento

1. Fazer commit e preparar o pacote como de costume (`git archive` do `backend` e do `frontend`).
2. No Easypanel, colocar `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, `IGAUTO_ENABLED=false` e `IGAUTO_DRY_RUN=true`.
3. Deploy do backend; a migration roda na subida. Depois, deploy do frontend.
4. Configurar o webhook no app da Meta (etapa 0.5). A verificação GET precisa passar.
5. Ligar `IGAUTO_ENABLED=true` com `IGAUTO_DRY_RUN=true` por **1 dia**: o sistema decide tudo, mas não envia nada. Conferir o histórico.
6. Desligar o `DRY_RUN` **só para o cliente de teste** (`Client.igAutoEnabled = true` apenas nele) e rodar a tabela 8.3.
7. Gravar o vídeo e enviar a análise da Meta (etapa 0.3), se faltar Acesso avançado.
8. Com a aprovação, liberar para clientes reais um por vez, começando por uma regra simples de comentário.
9. **Acompanhar na primeira semana:**
   - na tela Status, quantos avisos chegaram, quantos envios saíram e quantos falharam;
   - alerta (no padrão do "Atenção agora") quando:
     - o webhook ficar mais de 1 h sem receber nada numa conta com regra ativa;
     - a taxa de falha passar de 20%.

---

## 10. Regras da Meta que o sistema precisa respeitar

1. **Janela de 24 h:**
   - mensagem livre só até 24 h depois da última mensagem da pessoa;
   - depois disso, só com a marcação **Human Agent** (até 7 dias), que precisa de aprovação e de um humano de verdade respondendo.
   - Mensagem de propaganda fora da janela é proibida.
2. **Resposta privada a comentário:** 1 por comentário, até 7 dias depois do comentário.
3. **Não iniciar conversa** com quem nunca interagiu com a conta.
4. **Não exigir que a pessoa siga** para entregar algo prometido em anúncio, e não enganar sobre o que vai receber. O passo `ASK_FOLLOW` deve ser pedido, não bloqueio enganoso.
5. **Saída fácil:** respeitar "parar" ou "sair" sempre.
6. **Volume:** respostas públicas repetidas e idênticas em massa podem ser tratadas como spam. Por isso o sistema sorteia variações e mantém o ritmo da fila.
7. **Um responsável por conta:** com ManyChat e o painel ligados juntos, os dois recebem os mesmos avisos. Desligar um deles nessa conta.

---

## 11. Para uma segunda versão

- Ligar `IgContact` a `Lead` do CRM, criando um lead quando o fluxo coletar e-mail ou telefone, e disparar `capi` (conversão) quando fizer sentido.
- Messenger da Página do Facebook, com o mesmo motor e `platform` diferente.
- Respostas iniciais sugeridas (ice breakers) e menu fixo do Direct (`messenger_profile` com `platform=instagram`).
- Teste A/B de mensagens dentro da mesma regra.
- Automação a partir de anúncios de clique para o Direct (`ref` do anúncio no primeiro evento).
- Caixa de entrada para um humano responder pelo painel.
- WhatsApp oficial (API Cloud). O token já tem as permissões, mas o caminho é outro e tem modelos de mensagem aprovados.

---

## Ordem sugerida de trabalho e esforço aproximado

| Bloco | Conteúdo | Esforço |
|---|---|---|
| A | Etapas 0 e 1 (você, na Meta e no painel) | 1 h |
| B | Etapas 2 e 3 (banco e webhook) + testes de assinatura | 1 dia |
| C | Etapas 4, 5 e 6 (motor, envio e fila) + testes | 2 dias |
| D | Etapa 7 (telas) | 2 a 3 dias |
| E | Etapas 8 e 9 (testes reais, modo sem envio, liberação) | 1 a 2 dias, mais o prazo da análise da Meta |

O **marco mínimo útil** é o bloco B, mais a regra "comentou palavra → Direct com texto e link" do bloco C, mais uma tela simples de lista e liga/desliga. Com isso já dá para testar com o cliente de teste antes de construir o editor completo de fluxos.
