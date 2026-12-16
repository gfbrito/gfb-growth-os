# Decisão sobre LaunchInboxMessage (Tarefa 2.2 e D24)

PROVISÓRIO: documento de análise e recomendação conservadora para o dono revisar. A decisão final sobre a D24 é do dono. Esta tarefa não altera código, não altera o banco de dados e não fecha a D24 em `docs/DECISOES.md`.

O que está marcado como FATO foi conferido lendo o código deste repositório. O que está marcado como PROPOSTA depende da aprovação do dono.

## 1. O que é hoje

FATO: `LaunchInboxMessage` (tabela `launch_inbox_messages`, em `backend/prisma/schema.prisma:938-958`) foi desenhada como uma caixa de entrada separada para o módulo de Lançamentos, ligada à aba "Atendimento IA" na tela do lançamento (`frontend/src/components/launches/LaunchDetail.tsx:125` e `:273-275`).

A ideia original do modelo era guardar mensagens enviadas por participantes em grupos ou no privado de um lançamento (`origin`: `GROUP` ou `PRIVATE`), acompanhadas de uma sugestão de resposta gerada por IA (`suggestedReply`, `confidencePercent`, `isAutoReplied`), para a equipe aprovar e enviar, rejeitar ou ignorar.

O estado real no código hoje é este (FATO):

- **Ninguém cria linhas em produção:** uma busca em todo `backend/src` (fora de arquivos de teste) por `launchInboxMessage.create`, `createMany`, `upsert` ou `INSERT INTO launch_inbox_messages` volta vazia.
- **Não existe entrada de mensagens de grupo para lançamentos:** o único webhook de entrada de lançamentos é `POST /api/launches/participant-webhook` (`backend/src/routes/api.routes.ts:235`, handler `handleGroupParticipantWebhook` em `backend/src/modules/launches/launch.controller.ts:1483`), que registra apenas entrada e saída de participantes (`join` e `leave`).
- **Não existe geração de resposta por IA:** o modelo `Launch` guarda `aiEnabled`, `aiSystemPrompt` e `aiAutoReply` (`backend/prisma/schema.prisma:807-809`), salvos pelo painel (`frontend/src/components/launches/tabs/ConfigTab.tsx:42-43, 73-74, 269-282` e `InboxIaTab.tsx:60-68`) e pelo backend (`backend/src/modules/launches/launch.controller.ts:290-292, 439-441`), mas nenhum serviço ou job lê esses campos para sugerir ou disparar respostas.
- **A estrutura do modelo é antiga e sem vínculos formais:** a tabela `launch_inbox_messages` (`backend/prisma/schema.prisma:938-958`) tem apenas chave primária `id` e índice em `launch_id` (`:956`). Não tem chave estrangeira para `launches`, não tem `client_id`, não tem `outbox_id`, não tem `provider_message_id` nem colunas de entrega (`deliveryStatus`, `deliveredAt`, `readAt`).
- **Mesmo quando a origem fosse `GROUP`, a resposta iria no privado:** em `sendInboxReply` (`backend/src/modules/launches/launch.controller.ts:1272, 1283-1299`), o envio cria uma linha na fila `whatsapp_outbox` sempre com `recipientKind: "CONTACT"` e `recipient: phone` (telefone do participante), nunca usando `item.groupId`.
- **A aba do painel fica sempre vazia em uso normal:** `InboxIaTab.tsx` consulta `GET /api/launches/:id/inbox` e só mostra itens se houver linhas antigas ou inseridas manualmente no banco.

### Contexto das tarefas 1.8, 1.8a, 1.9 e 1.9a

FATO: o modelo principal de conversas e mensagens do WhatsApp já evoluiu no código:

- `ChatMessage` (`backend/prisma/schema.prisma:712-739`) já tem as colunas da 1.8 (`clientId`, `numberId`, `direction`, `kind`, `origin`, `messageAt`, `providerMessageId`, `deliveryStatus`, `deliveredAt`, `readAt`, `deliveryError`) e índice paginado (`conversation_id`, `created_at DESC`, `id`, em `:737`).
- `backend/src/modules/whatsapp/chatIdentity.ts:25-28` define as origens `HISTORY`, `PANEL` e `INBOUND` e as direções `IN` e `OUT` (atrás da chave `WHATSAPP_CHAT_IDENTITY_ENABLED=1`, linha `:20`). Ainda não existe origem `GROUP`.
- `ChatConversation` (`backend/prisma/schema.prisma:684-709`), `acharOuCriarConversa` (`backend/src/modules/whatsapp/chatIdentity.ts:63-97`) e `sendChatMessage` (`backend/src/modules/whatsapp/whatsapp.controller.ts:490-596`) foram desenhados para conversa individual 1 para 1, identificada por `(client_id, number_id, contact_key)` e telefone com 10 dígitos ou mais (`whatsapp.controller.ts:519-523`), não para JID de grupo (`@g.us`).
- Na porta da EvoGo (`backend/src/modules/channels/evogoInbound.ts:52, 105-112, 130, 183`), mensagens de grupo (`g.us`, `broadcast`, `newsletter`) já são marcadas com `grupo: true`, `senderExternalId: null` e `optoutCandidate: false`, com comentário explícito de que o filtro de grupo fica na 1.9a (`:183`).
- No plano mestre (`1.9a`, L1019), a regra é que mensagem de grupo não entra em `chat_messages` (gera no máximo um contador) até a D24 ser decidida.

## 2. Quem lê e quem grava (arquivo:linha)

Tudo abaixo é FATO, conferido no código atual.

### Definição de banco e migrações

- `backend/prisma/schema.prisma:938-958`: modelo `LaunchInboxMessage` mapeado para `launch_inbox_messages` (`:957`), índice `@@index([launchId])` (`:956`).
- `backend/prisma/schema.prisma:747`: comentário em `WhatsAppOutbox.sourceType` listando `LAUNCH_MESSAGE | LAUNCH_INBOX | CHAT`.
- `backend/prisma/schema.prisma:807-809`: campos `aiEnabled`, `aiSystemPrompt` e `aiAutoReply` no modelo `Launch`.
- `backend/prisma/migrations/20261111175626_init/migration.sql:605-622` e `:952`: criação inicial da tabela `launch_inbox_messages` e do índice em `launch_id`.
- `backend/prisma/migrations/20261120163700_launches_whatsapp_outbox/migration.sql:22-23` e `:95-98`: adição das colunas `status_reason` e `replied_by_user_id`, e atualização de linhas legadas `SENT` para `NOT_SENT`.
- `backend/prisma/migrations/20261120200400_tstz_launches/migration.sql:28-29, 74-76`: conversão de `received_at` e `replied_at` para `TIMESTAMPTZ(3)`.

### Leituras em produção

| Onde (arquivo:linha) | Operação | O que faz |
|---|---|---|
| `backend/src/modules/launches/launch.controller.ts:1237-1245` | `prisma.launchInboxMessage.findMany` | Lista itens de um lançamento filtrados por `status`, ordenados por `receivedAt` crescente (`GET /api/launches/:id/inbox` em `backend/src/routes/api.routes.ts:272`). |
| `backend/src/modules/launches/launch.controller.ts:1253` | `prisma.launchInboxMessage.findFirst` | Busca um item por `launchId` e `id` dentro do helper `updateInboxItem`, usado ao rejeitar ou ignorar. |
| `backend/src/modules/launches/launch.controller.ts:1261` | `prisma.launchInboxMessage.findFirst` | Busca o item por `launchId` e `inboxId` antes de validar e enfileirar a resposta em `sendInboxReply`. |
| `frontend/src/components/launches/launchApi.ts:268-274` | `fetchLaunchInbox` | Chama `GET /api/launches/:id/inbox` com filtro de status opcional. |
| `frontend/src/components/launches/tabs/InboxIaTab.tsx:31-58` | `loadInbox` | Carrega a lista e preenche os rascunhos de resposta na aba "Atendimento IA". |
| `frontend/src/components/launches/LaunchDetail.tsx:125, 273-275` | Renderização da aba | Exibe a aba `Atendimento IA` (`id: 'inbox'`) e monta `<InboxIaTab />`. |
| `frontend/src/components/launches/launchTypes.ts:137-153` | Interface `LaunchInboxMessage` | Define o contrato de tipos consumido pelo frontend. |
| `backend/src/services/domainTypes.ts:475-490` | Interface `MockLaunchInboxMessage` | Tipo legado antigo (mantido no arquivo de tipos de domínio). |

Lacuna de leitura LGPD (FATO): `exportSubject` em `backend/src/modules/crm/privacy.service.ts:286-319` **não lê nem exporta** `launch_inbox_messages`.

### Gravações (criação, atualização e exclusão) em produção

| Onde (arquivo:linha) | Operação | O que faz |
|---|---|---|
| Produção (`backend/src`, fora de testes) | `create` / `createMany` / `upsert` | **Nenhum.** Nada em produção cria linhas em `launch_inbox_messages`. |
| `backend/src/modules/launches/launch.controller.ts:1280-1310` | `tx.whatsAppOutbox.deleteMany`, `tx.whatsAppOutbox.create`, `tx.launchInboxMessage.update` | Em `sendInboxReply` (`POST /api/launches/:id/inbox/:inboxId/send`, `backend/src/routes/api.routes.ts:273`): apaga falhas anteriores na fila (`:1282`), enfileira novo envio com `sourceType: "LAUNCH_INBOX"` e `recipientKind: "CONTACT"` (`:1283-1299`) e atualiza o item para `QUEUED` (ou `NOT_SENT` sem gateway), salvando `replyText` e `repliedByUserId` (`:1301-1309`). |
| `backend/src/modules/launches/launch.controller.ts:1255, 1315-1325` | `prisma.launchInboxMessage.update` | Em `rejectInboxReply` (`POST /api/launches/:id/inbox/:inboxId/reject`, `backend/src/routes/api.routes.ts:274`): muda `status` para `REJECTED`. |
| `backend/src/modules/launches/launch.controller.ts:1255, 1327-1337` | `prisma.launchInboxMessage.update` | Em `ignoreInboxReply` (`POST /api/launches/:id/inbox/:inboxId/ignore`, `backend/src/routes/api.routes.ts:275`): muda `status` para `IGNORED`. |
| `backend/src/modules/launches/launch.controller.ts:486` | `prisma.launchInboxMessage.deleteMany` | Em `deleteLaunch`: apaga todos os itens de inbox vinculados ao lançamento excluído, na mesma transação (`:479-490`). |
| `backend/src/modules/whatsapp/outbox.executor.ts:107, 125, 137-143` | `db.launchInboxMessage.updateMany` | Em `syncSource` (chamado por `settle` em `:125` quando a linha do outbox chega a estado terminal): no ramo `row.sourceType === "LAUNCH_INBOX"` (`:137-143`), grava `status` (`SENT`, `FAILED` ou `NOT_SENT`), limpa ou registra `statusReason`, e grava `repliedAt: new Date()` quando `SENT`. Diferente de `CHAT` (`:134-136`), não grava `providerMessageId`. |
| `backend/src/modules/crm/privacy.service.ts:145` | `tx.launchInboxMessage.deleteMany` | Em `eraseLeadTx` (`eraseSubject`): apaga itens do titular pelos telefones nos lançamentos do cliente. |
| `backend/src/modules/crm/privacy.service.ts:233` | `tx.launchInboxMessage.deleteMany` | Em `erasePhoneTx` (`eraseSubjectByKey`): apaga itens pelo telefone quando o titular não tem `Lead`. |
| `backend/src/modules/crm/privacy.service.ts:341` | `tx.launchInboxMessage.deleteMany` | Em `eraseClientData` (offboarding): apaga todos os itens de inbox dos lançamentos do cliente. |
| `frontend/src/components/launches/launchApi.ts:276-293` | `sendInboxReply`, `rejectInboxReply`, `ignoreInboxReply` | Chamadas POST acionadas por `InboxIaTab.tsx:70-105`. |

### Regras da fila que conhecem `LAUNCH_INBOX`

- `backend/src/modules/whatsapp/sendGate.ts:136-141` (`:138`): `LAUNCH_INBOX: "sem_janela"` (não espera a janela de 08h às 21h, igual a `CHAT`).
- `backend/src/modules/whatsapp/outboxPriority.ts:13-20` (`:15`): `LAUNCH_INBOX: OUTBOX_PRIORITY.RESPOSTA` (prioridade `0`, igual a `CHAT`).
- `backend/src/modules/whatsapp/sharedChip.ts:8`: comentário cita `LAUNCH_INBOX` entre os tipos de fila de cliente.

### Testes que criam ou simulam `LaunchInboxMessage`

- Criação real em banco de teste: `backend/src/modules/whatsapp/outbox.executor.db.test.ts:25, 100-108, 218, 242, 263-280, 335` e `backend/src/modules/crm/privacy.cobertura.db.test.ts:154, 231, 242, 303, 339, 409`.
- Simulação em memória ou tabela de regras: `backend/src/modules/whatsapp/outbox.executor.test.ts:72, 617`, `backend/src/modules/whatsapp/chipGateway.test.ts:125, 272`, `backend/src/modules/whatsapp/sendGate.test.ts:218-220`, `backend/src/modules/whatsapp/outboxPriority.test.ts:23`, `backend/src/modules/whatsapp/sharedChip.test.ts:75, 83, 113`, `backend/src/modules/crm/privacy.erase.test.ts:92, 127, 133-134, 168, 248, 256, 340, 346, 446, 453, 460`.

## 3. Opções do plano e comparação

O plano mestre coloca a pergunta na **D24** (L1542): "A caixa de entrada dos grupos de lançamento entra na caixa única ou fica fora?", e na **2.2** (L1123) resume os destinos possíveis: virar filtro da conversa com origem `GROUP` ou sair do escopo. Abaixo estão as três opções concretas, com prós e contras.

### Opção 1: Manter separado (`launch_inbox_messages` fora da caixa única)

A caixa de entrada de grupos de lançamento não entra em `chat_messages`. O modelo `LaunchInboxMessage` continua separado no módulo de Lançamentos.

Esta opção tem dois níveis:

- **1A (congelada como está hoje):** a 1.9a filtra mensagens de grupo (`@g.us`) e só mantém contador; nenhum produtor grava em `launch_inbox_messages` por enquanto; a tabela e as rotas ficam paradas até existir necessidade real.
- **1B (ligada no futuro como produto próprio):** construir um receptor de mensagens de grupo para lançamentos, uma fila de sugestão de IA (lendo `aiEnabled`, `aiSystemPrompt`, `aiAutoReply`) e completar a tabela (`clientId`, `providerMessageId`, exportação LGPD).

**Prós:**
- Protege `chat_messages` e a caixa única de atendimento 1 para 1 contra o volume alto de mensagens de grupos de lançamento (500 a 1.000 pessoas por grupo).
- Preserva os campos específicos de aprovação de IA (`suggestedReply`, `confidencePercent`, `isAutoReplied`, `launchId`, `groupId`) sem sujar o esquema de `chat_messages`.
- Na forma 1A (congelada), tem custo imediato zero, não mexe em produção e é totalmente reversível.

**Contras:**
- Mantém dois modelos de mensagem no código (`ChatMessage` e `LaunchInboxMessage`), com manutenção duplicada em `outbox.executor.ts` (`syncSource`), `sendGate.ts`, `outboxPriority.ts` e `privacy.service.ts`.
- Na forma 1A, a aba "Atendimento IA" continua aparecendo vazia no painel (o que pode confundir quem usa lançamentos).
- Na forma 1B, exige construir do zero ingestão de grupo, moderação de volume, motor de IA, `providerMessageId`, status de entrega e exportação LGPD, sem demanda comprovada ainda.

### Opção 2: Migrar e unificar em `chat_messages` (1.8 / 1.9) com origem `GROUP`

Aposentar `LaunchInboxMessage`, usar um único modelo de mensagem (`ChatMessage`) e adicionar suporte para mensagens de grupo na caixa única, separadas por filtro de origem `GROUP` (conforme mencionado na 2.2 do plano, L1123).

**Prós:**
- Cumpre o objetivo de ter um único modelo de mensagem no código e um único caminho em `outbox.executor.ts`, `privacy.service.ts` (incluindo `exportSubject`) e status de entrega (`1.8a`).
- O atendente vê tudo em uma só caixa de entrada, sem precisar alternar entre telas de Lançamentos e Conversas.

**Contras:**
- **Choque direto com a 1.9a e risco de volume:** a própria 1.9a (L1019) existe para impedir que um grupo de 500 pessoas gere milhares de linhas em `chat_messages`. Unificar agora sem regras rígidas de filtro, retenção curta e limite por grupo pode inflar o banco e o disco do VPS.
- **Incompatibilidade de modelagem atual:** `ChatConversation` (`schema.prisma:684-709`) e `chatIdentity.ts:63-97` usam `(client_id, number_id, contact_key)` para contato individual, e `sendChatMessage` (`whatsapp.controller.ts:519-523`) exige telefone com 10 dígitos ou mais. Grupo (`@g.us`) tem vários remetentes dentro da mesma conversa, não tem um único `leadId`, e responder no privado vs responder no grupo são ações diferentes.
- **Perda de semântica de IA e aprovação:** `ChatMessage` não tem `launchId`, `groupId`, `suggestedReply`, `confidencePercent`, `isAutoReplied`, nem estados `REJECTED` e `IGNORED`. Ou esses campos viram colunas extras em `chat_messages` (complexidade alta para algo sem uso), ou esse fluxo deixa de existir.
- **Distorção de métricas e atendimento (Fase 2):** conversas de grupo misturadas em `chat_conversations` podem contaminar filas de atendente (`2.1a`, `2.1b`) e tempo de primeira resposta (`2.1c`), exigindo filtros em todas as consultas.

### Opção 3: Tirar do escopo e aposentar `LaunchInboxMessage` (manter grupos fora da caixa única)

Responder à D24 com "fica fora" e remover `LaunchInboxMessage` do código ativo em uma tarefa futura de código: a 1.9a continua filtrando mensagens de grupo (`@g.us`) só como contador; conversas privadas de participantes de lançamento que chamam o chip no 1 para 1 já entram normalmente em `chat_messages` pela 1.9; e a aba vazia "Atendimento IA", as 4 rotas `/api/launches/:id/inbox*` e o ramo `LAUNCH_INBOX` em `outbox.executor.ts`, `sendGate.ts` e `outboxPriority.ts` saem do código. A tabela no banco só seria removida muito depois, na fase de limpeza (`3L`), após conferir contagem em produção.

**Prós:**
- Elimina código morto que nunca recebe linhas em produção e remove uma aba enganosa ("Atendimento IA" sempre vazia).
- Chega a um único modelo de mensagem no código (`ChatMessage`) sem correr o risco de inundar `chat_messages` com tráfego de grupos.
- Atende diretamente ao critério de pronto da 2.2 no plano (L597: "busca por `launchInboxMessage` em `src` volta 0") e mantém a 1.9a simples e segura.
- Quem participa de um lançamento e manda mensagem no privado já é atendido na caixa única (`chat_messages`), com entrega, status, histórico e LGPD completos.

**Contras:**
- Se no futuro o dono quiser monitorar dúvidas escritas dentro de grupos abertos de lançamento ou usar sugestões de IA por lançamento, será preciso desenhar o recurso de novo (o que, na prática, já seria necessário hoje porque o produtor e a IA não existem).
- Exige conferir antes se existe alguma linha antiga em produção na tabela `launch_inbox_messages` e manter o cuidado de não rodar `DROP TABLE` sem checagem e backup.

## 4. Riscos de dados

Independentemente da opção escolhida, há riscos concretos que precisam ficar visíveis antes de qualquer mudança em código ou banco:

1. **Inundação de `chat_messages` e pressão no disco (risco alto na Opção 2):** o plano mestre registra o disco do VPS em 69% dividido com outros serviços (L1535) e alerta na 1.9a (L1019) que um único grupo de 500 pessoas pode despejar grande volume de mensagens em `chat_messages`. Liberar entrada de `@g.us` na caixa única sem política de descarte, cota e retenção própria coloca em risco espaço em disco, backups e desempenho de listagem.
2. **Contaminação de métricas e distribuição de atendimento (risco alto na Opção 2):** misturar mensagens de grupo em `chat_conversations` e `chat_messages` pode quebrar contagem de não lidas, distribuição entre atendentes (`2.1a`, `2.1b`) e tempo de primeira resposta (`2.1c`), já que em grupo a maioria das mensagens não exige resposta individual.
3. **Integridade fraca em `launch_inbox_messages` (risco médio na Opção 1B):** a tabela não tem `client_id` nem chave estrangeira para `launches` (`schema.prisma:938-958`). Toda consulta de isolamento ou exclusão LGPD depende de buscar primeiro os `launchIds` do cliente (`privacy.service.ts:116, 225, 339`). Um lançamento removido fora de `deleteLaunch` deixaria linhas órfãs.
4. **Lacuna na exportação LGPD (risco médio se a tabela voltar a ter linhas):** `eraseSubject`, `eraseSubjectByKey` e `eraseClientData` apagam `launch_inbox_messages` (`privacy.service.ts:145, 233, 341`), mas `exportSubject` (`privacy.service.ts:286-319`) não inclui essa tabela no JSON entregue ao titular. Se algum dia a tabela receber dados reais, será obrigatório incluí-la na exportação.
5. **Envio sempre no privado mesmo para origem `GROUP` (risco funcional na Opção 1B):** `sendInboxReply` (`launch.controller.ts:1292-1293`) envia sempre para `participantPhone` com `recipientKind: "CONTACT"`, ignorando `groupId`. Isso significa que hoje o código não suporta responder dentro do grupo.
6. **Possíveis registros legados em produção antes de remover (risco baixo, mas obrigatório checar na Opção 3):** embora o código atual nunca crie linhas em `launch_inbox_messages`, a migração `20261120163700_launches_whatsapp_outbox/migration.sql:95-98` atualizou eventuais linhas antigas `SENT` para `NOT_SENT`. Antes de qualquer remoção de rotas ou limpeza futura de tabela (`3L`), é obrigatório checar a contagem real em produção (`SELECT count(*) FROM launch_inbox_messages`) e preservar backup caso não seja zero.
7. **Perda de rastreio de entrega (risco médio na Opção 1B):** diferente de `ChatMessage`, `LaunchInboxMessage` não grava `providerMessageId` em `outbox.executor.ts:137-143` nem tem `deliveryStatus`, `deliveredAt` ou `readAt`. Recibos de entregue e lida da 1.8a/1.9 não conseguem atualizar itens dessa tabela.

## 5. Recomendação conservadora (DECISAO PROVISÓRIA D24)

DECISAO PROVISÓRIA D24: a caixa de entrada dos grupos de lançamento **fica fora da caixa única (`chat_messages`)**. Por enquanto, a tabela `launch_inbox_messages` permanece congelada como está (sem criar produtor de grupo, sem migrar para `chat_messages` e sem apagar código ou tabela no banco), e a `1.9a` continua filtrando mensagens de grupo (`@g.us`) sem gravá-las em `chat_messages` (apenas contador).

Por que esta é a recomendação mais conservadora:

- **Zero risco para os dados e para o disco:** não abre entrada de tráfego de grupos em `chat_messages`, protegendo a caixa única, o disco do VPS e as métricas da Fase 2.
- **Zero ação destrutiva sem aval do dono:** não apaga dados, não remove a tabela e não remove telas ou rotas antes da confirmação do dono.
- **Totalmente reversível:**
  - Quando o dono confirmar a direção recomendada de médio prazo (**Opção 3: fica fora e sai do escopo**), uma tarefa de código controlada confere a contagem em produção, remove `launchInboxMessage` de `backend/src` e oculta/remove a aba vazia "Atendimento IA" (cumprindo L597 do plano), deixando qualquer `DROP TABLE` apenas para a etapa final de limpeza (`3L`). O atendimento privado de participantes de lançamento segue coberto pela caixa única (`chat_messages`).
  - Se o dono decidir que **quer grupos dentro da caixa única (Opção 2)**, nada foi perdido: o trabalho só começa depois de definir regras de filtro, limite de volume, separação de métricas e ajuste de `ChatConversation` para grupos.
  - Se o dono decidir **manter separado e ligar a IA em grupos (Opção 1B)**, a estrutura atual continua intacta para ser redesenhada com `clientId`, `providerMessageId` e exportação LGPD.

### A decisão final é do dono

Este documento registra apenas uma **DECISAO PROVISÓRIA D24** para não travar a análise da Fase 2 nem a proteção de grupos da `1.9a`.

- **A decisão final é exclusivamente do dono.**
- **Nenhuma linha de `docs/DECISOES.md` foi alterada** por esta tarefa (lá a D24 continua `aberta`).
- **Nenhum código ou tabela de banco foi alterado** por esta tarefa.

Pergunta objetiva para o dono fechar a D24:

> D24: A caixa de entrada de grupos de lançamento fica fora da caixa única?
> - **A (recomendada):** fica fora e tiramos a aba vazia "Atendimento IA" e o código morto `LaunchInboxMessage` do sistema (mensagens privadas de participantes continuam na caixa única).
> - **B:** fica fora, mas mantemos o código e a tabela parados para ligar como ferramenta separada no futuro.
> - **C:** entra na caixa única (`chat_messages`) com filtro `GROUP`, aceitando desenhar proteção contra volume de grupos e separação de métricas antes de ligar.
