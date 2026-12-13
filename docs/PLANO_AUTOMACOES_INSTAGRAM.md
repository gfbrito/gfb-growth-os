# Especificação IG.0: automações do Instagram no motor único

Este documento diz como as automações de Direct no Instagram funcionam dentro do motor único do Growth OS: quais tabelas existem, quem decide o quê, o que acontece quando algo falha e quais textos você precisa aprovar. Ele também é a base da 4.0, que acrescenta o WhatsApp ao mesmo motor.

Exemplos do que o motor faz:

- a pessoa comenta "quero" num post e recebe o link no Direct;
- a pessoa manda uma palavra no Direct e entra num fluxo com botões;
- a pessoa deixa o telefone no Direct e vira lead no painel.

## Como ler

- Fonte: `/root/auditorias/growthos-plano-mestre-20261212.md`. `L<n>` é a linha dele. Vale a emenda mais nova: 3.04 sobre 3.03, 3.03 sobre 3.02, 3.02 sobre a linha da tabela.
- FATO quer dizer conferido no código do `main` (commit `19082e6`). INFERÊNCIA quer dizer dedução sem prova. Sem marca, o texto é decisão desta especificação ou proposta.
- Situação do documento: rascunho. Sem resposta à D88, à D89 e à D96, as escolhas valem como provisórias (IG.0 (o)). Migração e envio da IG esperam o ok da D88 (L1508).
- Estimativa é sempre marcada como estimativa. Nenhum número aqui foi medido, salvo quando diz FATO.
- O desenho de 13/11 (tabelas próprias do Instagram) foi substituído. O resumo dele está no fim, na seção "Histórico".

## 1. O motor em uma página

Uma entrada, um motor, uma fila por canal.

1. A Meta avisa o painel (webhook) ou a consulta do Orgânico acha um comentário. O aviso vira um `inbound_event` (o corpo recebido) e um ou mais `inbound_items` (um por mensagem, comentário ou clique), gravados antes da resposta 200.
2. O ciclo de entrada pega cada item, acha a conta (`channel_accounts`) e o contato (`channel_contacts`) e entrega ao handler registrado (`inboundHandlers`).
3. O motor procura um gatilho (`automation_triggers`) que case com o item. Se casar, abre uma execução (`automation_runs`) na versão publicada do fluxo (`automation_flows`).
4. A cada passo, a lógica pura `decideNext` diz o que fazer. O executor grava o passo em `automation_run_steps` e põe o envio na fila do canal (`instagram_outbox` ou `whatsapp_outbox`) pela porta `OutboundQueue`.
5. A fila do canal envia, grava o estado final e avisa o motor na mesma transação.

Nada sai sem passar pelo freio: `sends.all`, a chave do canal (`instagram.send`), a pausa do cliente e a pausa da conta, lidas por `sendAllowed` (L380).

## 2. Tabelas do motor

Os campos listados são os que esta especificação fixa; a migração da pista E pode acrescentar colunas técnicas (datas, índices) sem mudar o sentido. Nenhuma tabela nasce nesta tarefa: as migrações são da IG.2, da IG.3, da IG.4 e da IG.6, e esperam o ok da D88.

### 2.1 Núcleo de canal (`backend/src/modules/channels/`)

| Tabela ou peça | Para quê | Campos que importam |
|---|---|---|
| `channel_accounts` | cadastro único de conta de canal: conta do Instagram, número da API oficial, chip EvoGo ou Evolution | `id`, `channel`, `external_id` (no Instagram, o `entry.id` do webhook), `client_id`, `organization_id`, `scope` (CLIENT, AGENCY_SHARED, MASTER), `status` (`active`, `released`), `active_since`, `released_at`, `meta_app_key`, `login_type`, `page_id` |
| `channel_contacts` | a pessoa numa conta | `id`, `channel_account_id`, `client_id` (copiado da conta), `external_id` (IGSID no Instagram, `contactKey` da 1.7a no WhatsApp), `username`, `nome`, `last_inbound_at`, `human_takeover_until`, `lead_ref`, etiquetas, campos, `media_id` e `ref` de origem |
| `contact_suppressions` | quem pediu para sair, por cliente ou organização; guarda HMAC do contato e sobrevive à exclusão | `client_id` ou `organization_id`, `channel`, hash do contato, `origin` (`pending_review`, `confirmed`) |
| `inbound_events` | o corpo recebido, uma linha por POST | `channel`, `received_at`, `meta_app_key`, corpo (apagado conforme a D90) |
| `inbound_items` | um item por mensagem, comentário, clique ou status | `channel`, `channel_account_id` (anulável), `external_account_id`, remetente externo, `client_id`, `organization_id`, `scope` (CLIENT, MASTER, UNKNOWN), `dedupe_key`, `state`, `via` (`webhook`, `poll`), `optout_candidate`, hora do provedor |
| `dedupeKey.ts` | função única que monta a chave de deduplicação | ver IG.0 (g) |
| ciclo de entrada | pega itens e entrega ao `inboundHandlers` registrado | ver IG.0 (w) e IG.0 3.02 (d) |
| `OutboundQueue` | porta de fila de saída | `enqueue`, `cancelOpenFor(contactId, {motivo, alcance})`, `oldestOpenAge()` |
| `ChannelPolicy` | porta de regras do canal, em `modules/channels/policy.ts` | `validateFlow`, `windowFor(contato, conta, agora)`, `triggerTypes`, `variables` (L695) |

`governance_events` mora em `backend/src/modules/governance/`: trilha de quem mudou teto, chave, fluxo e aprovação. Sem FK para `clients` e sem dado do titular (L384).

### 2.2 Motor (`backend/src/modules/automations/`)

| Tabela | Para quê | Campos que importam |
|---|---|---|
| `automation_flows` | o fluxo, com rascunho e versão publicada | `id`, `client_id`, `channel_account_id` (o fluxo publicado declara a conta), nome, `draftVersionId`, `currentVersionId`, situação (`rascunho`, `em_teste`, `no_ar`, `pausada`, `pausado_por_sinal`) |
| versões do fluxo | o grafo congelado de cada publicação | `flow_id`, grafo (formato de `graph.ts`), hash aprovado |
| `automation_triggers` | o gatilho: quando a automação começa | `flow_id`, tipo (comentário, palavra no Direct, resposta a Story, menção, `ig.me` com `ref`, botão), posts escolhidos ou "todos os posts", palavras, `valid_for`, intervalo por contato |
| `automation_runs` | uma execução por pessoa e fluxo | `flow_id`, `flow_version_id`, `channel_account_id`, `channel_contact_id`, estado, nó atual, `next_run_at`, `handoff_at`, motivo; uma execução ativa por `(fluxo, channel_contact)` |
| `automation_run_steps` | cada passo executado | `run_id`, `node_id`, passagem, `idempotency_key` única (de `stepKey`), efeito pedido, resultado |

O formato do grafo não é descrito aqui de novo: a fonte única é `backend/src/modules/automations/graph.ts`. Ver IG.0 L661, na seção 5.

### 2.3 Filas de saída

| Fila | Canal | Situação |
|---|---|---|
| `instagram_outbox` | Instagram | nova (IG.6); é o `channel_outbox` da IG.0a renomeado |
| `whatsapp_outbox` | WhatsApp | FATO: já existe (`schema.prisma:671`), estados em `:688`; ganha `channel_contact_id` e `run_id` opcionais com índice (IG.0 (r)) |

As duas usam os mesmos estados: PENDING, SENDING, RETRY, SENT, FAILED, NOT_SENT, SKIPPED e CANCELED, com um tipo só em `modules/channels` (L576). "Descartado" é só o nome na tela para CANCELED com motivo.

### 2.4 O que já existe no código (IG.3a)

FATO, conferido em `backend/src/modules/automations/`:

| Arquivo | O que faz |
|---|---|
| `graph.ts` | formato do grafo, `schemaVersion: 1`, lista fechada de 10 tipos de nó, `sideEffect` obrigatório por tipo, `validarGrafo` |
| `engine.ts` | `decideNext({grafo, execucao, evento?, contato, politica, agora}) -> {efeitos, proximoEstado, passagem}`, lógica pura |
| `policy.ts` | porta de canal local com `windowFor(contato, conta, agora)` e a janela de 24 h simulada do Instagram |
| `stepKey.ts` | chave única do passo; ver IG.0 L463 |
| `match.ts` | casamento de palavra inteira, sem acento e sem caixa; pedido de saída; validação de dado |
| `simulador.ts` | roda um fluxo com cenários, sem banco e sem Meta |

Duas diferenças entre o plano e o código, registradas para a IG.3b decidir:

- o plano põe a comparação de palavra em `modules/instagram/match.ts` (L661); o código a deixou em `modules/automations/match.ts`, porque o motor não pode importar `modules/instagram` (comentário no topo do arquivo);
- o plano chama o último pedaço da chave de `ciclo` (L463); o código chama de `passagem`, de 1 a 3.

### 2.5 O que se mantém do desenho de 13/11

O evento, o gatilho e o contato continuam, com nome novo:

| Ideia | Onde mora agora |
|---|---|
| caixa de entrada bruta, com chave única | `inbound_events` e `inbound_items`, chave por `dedupeKey.ts` |
| regra que diz quando disparar (gatilho) | `automation_triggers`, ligado a um fluxo |
| fluxo de mensagens em passos | grafo da versão publicada de `automation_flows` |
| contato com janela de 24 h, etiquetas e campos | `channel_contacts` |
| histórico de cada execução | `automation_runs` e `automation_run_steps` |
| link rastreado `/r/:token` | IG.7, destino gravado no servidor |

## 3. Registros de decisão do IG.0a

Formato curto: contexto, opções, escolha, motivo, custo, testes e estado. "Estado: fechado" quer dizer que não depende de decisão sua. "Provisório (D88)" quer dizer que vale a recomendação até você responder a D88 (motor único para Instagram e WhatsApp). A migração da IG.2 só sai depois do ok da D88 (L1508), então os provisórios não travam o trabalho de hoje; o portão da L197 pede estes registros escritos antes da IG.2.

### IG.0 (a) Registros do IG.0a e lugar no menu (L896)

- Dono da conta: IG.0 (f). Caixa de eventos: IG.0 (g). A quem pertence a execução: IG.0 (h). Fila de saída: IG.0 (i).
- Menu: item "Automações" dentro do cliente, em `?aba=automacoes`. A subaba antiga do CRM vira "Regras antigas"; "Gatilhos de Conversão" não muda. A rota da aba é da 1.17/r (L393); a chave `automacoes` entra em `EnableableTab` (L697).

### IG.0 (f) Cadastro único de conta de canal (L896; emendas L463, L572)

- Contexto: hoje cada canal guarda a sua conta (`whatsapp_instances`, conta oficial da 1B.1, e nenhuma do Instagram). O motor precisa de uma chave de conta só para rotear evento, contato e envio.
- Opções: (1) uma tabela por canal, e o motor conhece todas; (2) `channel_accounts` como cadastro único, e cada tabela de provedor guarda só o que é do provedor.
- Escolha: (2). `channel_accounts` é o cadastro único de identidade de canal. `scope` em CLIENT, AGENCY_SHARED ou MASTER; `client_id` vazio só com `scope = MASTER`, num CHECK igual ao da 1B.2. `whatsapp_instances` e a tabela da conta oficial ganham `channel_account_id` único (1:1); a 1.1a e a 1B.1 criam a linha. O `numberId` da 1.7 e da 1.8 é `channel_accounts.id`. Colunas `meta_app_key` e `login_type` NOT NULL (L463). O `external_id` da conta do Instagram é sempre o `entry.id` do webhook (IG.0 (u)).
- Troca de dono (vale a 3.04, L572): `status` em `active` ou `released`; único parcial `(channel, external_id) WHERE status = 'active'`. Reatribuir nunca faz UPDATE de `client_id`: desconectar ou apagar o cliente marca `released`, apaga token e `page_id` e grava `released_at`; reconectar a outro cliente cria linha nova com `active_since`. Item recebido antes do `active_since` do novo dono fica `ignorado`. Contatos, conversas e eventos ficam presos ao id e ao cliente antigos. Gatilho no banco recusa UPDATE de `client_id` e `channel_account_id` em `channel_accounts`, `channel_contacts` e `inbound_items` (IG.0 (s)). Reatribuir exige MASTER_AGENCY, grava na trilha e cancela as execuções do dono antigo.
- Motivo: uma chave de conta só evita que o motor tenha um caminho por canal, e a linha nova a cada troca impede que o cliente B veja dado do cliente A.
- Custo: a 1.1a e a 1B.1 ganham uma escrita a mais; a IG.2 ganha o gatilho de UPDATE (já na estimativa da IG.2).
- Testes: item do número mestre é tratado pela regra da 1B.11, não como "sem dono"; conta liberada do A e ligada ao B, evento antigo não chega ao B; B não vê contato nem mensagem de A.
- Estado: provisório (D88)

### IG.0 (g) Chave de deduplicação (L896; emendas L571, L699)

- Contexto: a Meta reenvia o mesmo aviso, e a consulta do Orgânico pode achar o mesmo comentário que o webhook já trouxe.
- Opções: (1) hash do corpo inteiro; (2) id do provedor por tipo, com hash só quando não há id.
- Escolha: (2). `dedupe_key = <tipo>:<id do provedor>`, com o estado no fim para eventos de status (`status:<wamid>:delivered`). Único em `(channel, channel_account_id, dedupe_key)`. Montada só em `inbound/dedupeKey.ts`, com uma fixture por tipo. Hash só quando o provedor não dá id, e o hash inclui conta, tipo e hora do provedor. O webhook e a consulta (IG.2b) usam a mesma chave; quem chega depois não grava nada. Ordem e lock por contato usam `(channel, external_account_id, remetente_externo)`, nunca `channel_account_id`, que é anulável (L571). Dividir o corpo, calcular `dedupe_key` e `optout_candidate` e gravar a supressão `pending_review` acontecem antes do 200, sem rede (L699).
- Motivo: o hash do corpo inteiro muda quando a Meta reenvia com outra hora no envelope e deixaria passar duplicata.
- Custo: uma fixture por tipo de evento, capturada na IG.1 (4).
- Testes: o mesmo comentário pelo webhook e pela consulta gera 1 item; corpo com "SAIR" e 2 mensagens gera 3 itens e 1 supressão antes da resposta, com 0 chamadas de rede.
- Estado: provisório (D88)

### IG.0 (h) Contato e dono da execução (L896; emendas L461, IG.0 (t))

- Contexto: a mesma pessoa pode falar com duas contas do mesmo cliente, ou com o Instagram e o WhatsApp.
- Opções: (1) contato por cliente; (2) contato por conta, ligado ao lead.
- Escolha: (2). Contato único em `(channel_account_id, external_id)`, com `client_id` copiado da conta. A mesma pessoa em duas contas são dois contatos ligados pelo `lead_ref`. A janela de 24 h é por conta e pessoa. A execução carrega `channel_account_id` e envia sempre por ela. O descadastro continua por cliente ou organização. Uma execução ativa por `(fluxo, channel_contact)`.
- Alvo do lead (L461): até a `leadIntake` escolher a tabela, a coluna se chama `lead_ref`, sem FK. Etiquetas e campos do motor moram só no contato do canal; o motor não lê nem grava `Lead.tags` e `customFields`. Na Fase 4, "etapa" quer dizer `ads_leads.stage`.
- Motivo: a janela da Meta e o envio são por conta; um contato por cliente misturaria janelas de contas diferentes.
- Custo: nenhum além da IG.4.
- Testes: contato do Instagram só com telefone vira lead pela `leadIntake` sem e-mail inventado; contato da conta A não abre janela na conta B.
- Estado: provisório (D88)

### IG.0 (i) Duas filas de saída e a porta `OutboundQueue` (L896; emendas IG.0 (q), IG.0 (r), L576)

- Contexto: o WhatsApp já tem `whatsapp_outbox` com executor próprio; o Instagram precisa de uma fila.
- Opções: (1) uma fila genérica para todos os canais; (2) uma fila por canal atrás de uma porta comum.
- Escolha: (2). `instagram_outbox` e a `whatsapp_outbox` que já existe, com os mesmos estados. O motor só fala com `OutboundQueue { enqueue, cancelOpenFor(contactId, {motivo, alcance}), oldestOpenAge() }`. Cada canal registra a sua no registro de módulos da 0.36 (`modules/registry/`, L462). A 0.19a, a limpeza da 1B.7 e o cancelamento da IG.4 percorrem esse registro. Cada fila expõe `registerOutboxCompletion(sourceType, handler)`; o executor grava o estado final e chama o handler na mesma transação. `alcance` aceita `todos` (descadastro, LGPD), `automacao` (resposta humana, fim de fluxo), `fluxo` e `conta` (IG.8 (a), L387). O que o passo faz em cada estado final está no mapa de falhas (seção 7).
- Motivo: uma fila genérica mexeria em Lançamentos (L896). FATO: hoje `settle` grava com `updateMany` e chama `syncSource` fora de transação (`outbox.executor.ts:65-67`); por isso o handler vai na mesma transação.
- Custo: a `whatsapp_outbox` ganha `channel_contact_id` e `run_id` opcionais (migração da E).
- Testes: SAIR cancela linhas abertas nas duas filas; falha forçada no handler desfaz o estado final da linha; humano responde com um passo automático na fila, o passo é cancelado e a resposta humana sai.
- Estado: provisório (D88)

### IG.0 (j) Um segredo e uma rota por app da Meta (L896; emendas L465, L466)

- Contexto: a agência usa mais de um app da Meta (Instagram, anúncios, WhatsApp). Cada app assina o corpo com o próprio segredo.
- Opções: (1) um segredo para tudo; (2) um segredo por app, cada um na sua variável e na sua rota.
- Escolha: (2). Uma rota por app, sem id de organização no caminho: `/api/webhooks/meta/instagram`, `/api/webhooks/meta/leadgen` e `/api/webhooks/meta/whatsapp`. Cada mudança do WhatsApp é roteada só por `entry.id` (WABA) e `metadata.phone_number_id`, buscados em `channel_accounts`. O campo `object` do corpo precisa ser aceito naquela rota, senão 400. Troca do segredo (IG.2r): a rota aceita o atual e o anterior (`META_APP_SECRET_<APP>` e `_PREV`) por até 24 h.
- Motivo: um app = uma rota deixa claro qual segredo confere qual corpo, e um corpo do app A nunca é aceito na rota do app B.
- Custo: uma variável por app no Easypanel, posta por você (D92).
- FATO: `bodyPolicy.ts:27` ainda lista `/api/webhooks/whatsapp/meta/:orgId`. Pela L465 essa rota passa a responder 404; a mudança é da 0.3 e da 1.5, não desta tarefa.
- Testes: corpo assinado pelo app A na rota do app B dá 401; dois WABAs de clientes diferentes no mesmo POST geram itens com `client_id` diferentes; `/api/webhooks/whatsapp/meta/:orgId` responde 404.
- Estado: fechado (não depende da D88; os nomes das variáveis esperam a D92)

## 4. Itens do IG.0 na L896

### IG.0 (b) Tela por tela (L896; emendas L381, L479, L649)

Cada tela ganha um arquivo `docs/telas/<nome>.md` no molde da L649: rota; quem vê; endpoint; blocos de cima para baixo (esboço a 360 px); campos na ordem, com limite, dica e erro; ação principal embaixo e fixa; ação destrutiva separada; estados (vazio, carregando, erro, sem permissão); foco inicial; capturas a 360 px e 1280 px. Os arquivos são da IG.9 e da pista D; aqui fica só a lista. O editor em lista vertical, sem canvas, depende da D89.

| Tela | Rota | Fonte |
|---|---|---|
| Lista de automações | `?aba=automacoes` | L479 |
| Nova automação (formulário mínimo) | `?aba=automacoes&nova=1` (proposta) | L381 |
| Editor de passos, em lista | dentro da automação | L584; provisório (D89) |
| Testar sem enviar (simulador) | dentro da automação | IG.0 (m) |
| Revisar antes de ligar | dentro da automação | L479, L670 |
| Registrar aprovação do cliente (ADMIN) | dentro da automação | L479 |
| Histórico por pessoa | `?aba=automacoes&sub=pessoas` (proposta) | L479 |
| Controle de envios | `?aba=automacoes&sub=envios` | L583 |

Formulário mínimo (L381, proposta): 1 "Quando acontece"; 2 "Em quais posts" (grade de 2 colunas, alvo de 44 px, "Todos os posts"); 3 "Palavra" (contém a palavra inteira, contador); 4 "Resposta no comentário" (opcional); 5 "Direct enviado pelo comentário"; 5b "Link do Direct" (opcional, só https); 6 "Testar"; barra fixa com "Salvar rascunho" e "Ligar automação" (desligado até testar).

### IG.0 (c) Ciclos novos (L896; emenda L381)

Lista fechada. Intervalos e lotes marcados "proposta" são para medir no piloto.

| Ciclo | Intervalo | Lote | Chave na 0.36 | Sinal de vida na 0.6 |
|---|---|---|---|---|
| entrada (`inbound_items` para o motor) | `wake` mais varredura de 3 s (proposta) | N por `external_account_id`, SAIR primeiro (L383) | `instagram.ingest` | sim |
| executor do motor | um passo por execução por volta (L901) | 20 (proposta) | `automations.run` | sim |
| fila `instagram_outbox` | ritmo por conta, teto no banco | 1 por segundo por conta (proposta, L904) | `instagram.send` | sim |
| varredura de execuções presas | 5 min (IG.0 (q)) | execuções em "aguardando" com linha final há mais de 2 min | `automations.run` | sim |
| intenções depois do commit (push, webhook, CAPI) | 5 s (proposta) | 1 envio por chave (L662) | `automations.run` | sim |
| purga (IG.2p) | diária | lotes, itens com mais de 14 dias | sem chave própria | sim |
| verificação do token e de `subscribed_apps` (IG.6b) | diária; a cada 6 h se a Meta não avisar app removido | por conta com automação | sem chave própria | sim |

### IG.0 (d) Campos de webhook por tipo de login (L896)

A matriz é conferida na Meta pela IG.1. Esta é a lista pedida, para o login do Facebook (recomendação da N60):

| Objeto | Campo | Uso | Conferido na Meta |
|---|---|---|---|
| `instagram` | `comments` | gatilho de comentário | a conferir na IG.1 |
| `instagram` | `messages` | Direct, resposta a Story, eco | a conferir na IG.1 |
| `instagram` | `messaging_postbacks` | clique em botão | a conferir na IG.1 |
| `instagram` | `messaging_referral` | link `ig.me` com `ref` em conversa que já existe | a conferir na IG.1 |
| `instagram` | `mentions` | menção em Story (IG.5/b) | a conferir na IG.1 |

Login do Instagram (`graph.instagram.com`) só com decisão nova. FATO: `organic.graph.ts:19` fixa `graph.facebook.com`.

### IG.0 (e) Linha de base do piloto (L896)

Substituída pela (z) e pela IG.0m: 90 dias em vez de 30, só agregados. Ver IG.0 (z).

### IG.0 (k) Correções no documento de 13/11 (L896)

Ver a seção 9, "Correções factuais".

### IG.0 (l) Textos fixos do sistema (L896)

Os textos fixos (aviso de mensagem automática, confirmação de descadastro, pedir e-mail de novo, fim de conversa) estão na seção 8 como proposta. Depois de aprovados, vão para `docs/TEXTOS_IG.md`. Nenhuma automação liga com texto sem situação "aprovado". Modelos de exemplo sem emoji, sem travessão e sem `{{...}}` visível.

### IG.0 (m) Papéis por botão e telas extras (L896)

Cada botão diz o papel que o vê; botão que o papel não pode usar aparece desligado com o motivo escrito. Simulador, aviso de Teste sem enviar, Pausar e Retomar, tetos e aviso de token inválido entram como telas (ver IG.0 (b)). Os papéis são os do código (IG.0 (y)).

### IG.0 (n) Rotas em `/api/automacoes/` (L896)

Rotas novas do Instagram ficam em `/api/automacoes/...`, nunca em `/api/organic/`. FATO: a regra `^\/api\/organic\/([^/]+)` trata o segundo segmento como `clientId` (`clientResourceGuard.ts:90`; o plano citava `:84-87`). Rota nova entra em `MODULE_PATHS` no mesmo PR da chave em `MODULE_KEYS` (L586).

### IG.0 (o) Sem D88, D89 e D96, só rascunho (L896)

Este documento é rascunho até as três respostas. Escolhas que dependem delas estão marcadas "provisório (D88)" ou "provisório (D89)". A D96 (quem monta as automações) muda só quem vê cada botão; até a resposta, vale "a agência monta, o cliente aprova".

### IG.0 (p) Situação da automação em texto (L896; emendas L585, L669)

Vale a 3.04 (L669): situação em "Rascunho", "Em teste", "No ar" ou "Pausada". A lista da (p) vira a frase de baixo, que diz o próximo passo e quem pode agir. Os textos estão na seção 8. "No ar" só com envio de verdade.

### IG.0 (q) Fim de linha na mesma transação (L896)

Ver IG.0 (i). `CHAT` e `LAUNCH_INBOX` viram handlers; `LEAD_NOTIFY` (1B.4) e `AUTOMATION` (IG.3) registram os seus. Varredura a cada 5 min retoma execução em "aguardando" cuja linha está em estado final há mais de 2 min.

### IG.0 (r) Alcance do cancelamento (L896)

Ver IG.0 (i). Descadastro e LGPD: alcance `todos`. Resposta humana e fim de fluxo: alcance `automacao` (só `sourceType = AUTOMATION`).

### IG.0 (s) Troca de dono sem UPDATE (L896; emenda L572)

Ver IG.0 (f). A 3.04 (L572) deixou só `active` e `released`; o estado `CONFLICT` da (s) não entra. INFERÊNCIA: com o único parcial, a segunda tentativa de ligar a mesma conta a outro cliente falha no banco; a tela mostra o erro e pede ação do MASTER_AGENCY.

### IG.0 (t) Nome `channel_contacts` (L896)

Ver IG.0 (h).

### IG.0 (u) Colunas da conta e fixture da IG.1 (L896; emenda L463)

`app_id` e `login_kind` ficam como histórico; valem `meta_app_key` e `login_type` (L463). O `external_id` da conta é sempre o `entry.id` do webhook. A migração só sai depois da fixture da IG.1 (4) com comentário e Direct da mesma pessoa (N60).

### IG.0 (v) Preço do ManyChat e de alternativas (L896)

Leitura com data do preço público do ManyChat Pro e de 2 alternativas, só como informação. A preencher na IG.0m, junto da base.

### IG.0 (w) Núcleo de canal (L896)

- Onde: `backend/src/modules/channels/`, com `channel_accounts`, `channel_contacts`, `contact_suppressions`, `inbound_events`, `inbound_items`, `dedupeKey.ts`, o ciclo de entrada e os tipos de `OutboundQueue` e `ChannelPolicy`. `governance_events` em `backend/src/modules/governance/`.
- O ciclo de entrada entrega cada item ao handler registrado em `inboundHandlers`; o núcleo não sabe o que o Instagram faz com ele.
- Direção de import: `instagram`, `whatsapp` e `automations` importam `channels`; `channels` não importa nenhum dos três. Lista permitida (L384): `services/db`, `utils/`, `config/env`, `modules/ops/heartbeat`, `modules/governance/`, `modules/registry/` e os próprios arquivos.
- Teste: o teste de import da IG.3 (FATO: `automations/imports.test.ts` existe) ganha a regra de `channels`.
- Estado: provisório (D88), porque o núcleo comum só se paga com o WhatsApp no mesmo motor.

### IG.0 (x) Troca de canal (L896)

- Escolha: troca de canal (por exemplo, coletou telefone no Instagram e segue no WhatsApp) só pela ação "iniciar fluxo para o lead", que cria execução nova no outro canal. A execução nunca troca de conta.
- Quando: entra na v2. A decisão fica escrita agora para a IG.3 não fechar a porta.
- Teste (v2): a ação cria uma execução com `channel_account_id` do WhatsApp, e a execução do Instagram termina.

### IG.0 (y) "OWNER" sempre diz de quem (L896; emenda L478)

Vale a matriz da L478, com os nomes do código: SUPER_ADMIN e OWNER viram MASTER_AGENCY; ADMIN e GESTOR viram AGENCY_OPERATOR, separados pelo `UserRole`; COLLABORATOR vira CLIENT_ATTENDANT; CLIENT vira CLIENT_OWNER (L478, `middlewares/auth.ts`). Onde o plano diz "OWNER do cliente", leia CLIENT_OWNER; "OWNER" sozinho, leia MASTER_AGENCY. Célula sem fonte direta na L478 é proposta.

| Ação | MASTER_AGENCY | ADMIN | GESTOR | CLIENT_OWNER | CLIENT_ATTENDANT | Agente de IA |
|---|---|---|---|---|---|---|
| Pausar um cliente ou fluxo | sim | sim | sim (proposta) | os próprios fluxos | não, só lê | não |
| Pausar o canal inteiro (`instagram.send`) | sim | sim, com motivo | não | não | não | não |
| Retomar | sim, com motivo | sim, com motivo | não | os próprios fluxos, com motivo (proposta) | não | não |
| Subir teto | escreve o máximo | não | não | até o máximo | não | não |
| Publicar fluxo | sim | sim | só montar e simular | não | não | não |
| Ligar envio real pela primeira vez | não aprova o que montou | registra aprovação do cliente | não | aprova o texto e liga | não | não |
| Editar texto aprovado | pede aprovação de novo | pede aprovação de novo | pede aprovação de novo | aprova de novo | não | não |
| Trocar token | sim (proposta) | sim (proposta) | não | reconecta a própria conta (proposta) | não | não |

Regra: pausar é fácil; retomar e subir teto pedem motivo escrito; quem montou não aprova o que montou; o agente de IA nunca aprova. O segundo nome da D43 pausa por cliente, além do freio geral. A matriz completa vai para `docs/GOVERNANCA.md`, que é outra tarefa da pista H.

### IG.0 (z) Linha de base do ManyChat (L896; emendas L381, L588)

Precisa de acesso ao ManyChat. A preencher na IG.0m: `docs/baseline/AAAA-MM-DD-manychat-<conta>.md` com 90 dias, só agregados, sem dado pessoal; `docs/baseline/manychat-fluxos.md`; `docs/baseline/manychat-custos.md`. Se a exportação não trouxer horário de envio, a base da IG é "sem base" para o tempo até o Direct.

### IG.0 (z2) Reserva para Direct, Story e menção perdidos (L896)

A preencher na IG.0m, com leitura da documentação da Graph (N58 estendida). Até lá, a única reserva é a consulta de comentários (IG.2b); Direct, resposta a Story e menção perdidos não têm reserva, e o alarme de silêncio da IG.6b avisa.

### IG.0 (z3) Resposta pública repetida (L896)

Vale a recomendação da D106: a resposta pública no comentário não é repetida depois de erro ambíguo; o Direct segue a D22 (duplicar em vez de perder).

### IG.0 (b2) Glossário de rótulos (L896; emendas L479, L585, L669)

Proposta. A versão aprovada mora no `frontend/DESIGN.md` (1.20). Termo em inglês só no código.

| Termo interno | Rótulo na tela | Onde aparece |
|---|---|---|
| gatilho | "Quando acontece" | formulário, editor |
| ice breakers | "Perguntas no início da conversa" | formulário (IG.6/c) |
| ref | "Origem do link" | gatilho `ig.me`, histórico |
| execução, disparo | "envio" (L585) | lista, histórico |
| modo sem envio | "Teste sem enviar" | formulário, faixa |
| resposta pública | "Resposta no comentário" | formulário |
| resposta privada | "Direct enviado pelo comentário" | formulário |
| possível robô | motivo "Muitos comentários em 10 min" (a L896 dizia "disparos"; a L585 tira essa palavra da tela) | histórico |
| automação | "Automação" | menu, lista |
| contato | "Pessoa" | histórico |
| janela de 24 h | "Pode responder até HH:MM" | pessoa |
| descadastro | "Pediu para sair" | pessoa, histórico |
| chave de envio | "Ligado" e "Desligado desde HH:MM" | Controle de envios |

## 5. Emendas ao IG.0 (3.02 a 3.04)

### IG.0 3.02 (a) Porta `leadIntake` (L381; emenda L461)

- `leadIntake.register({clientId, origem, channelContactId, nome, telefone, email})`, dona da pista A. Decide a tabela e enfileira o aviso pelo mesmo despachante. Lead de origem não-Meta nunca entra no `startLeadsMetaSender`.
- FATO: o aviso de lead lê leads do Meta Lead Ads em `ads_leads` (`leadNotify.ts:2-4`); `ads_leads.form_id` é NOT NULL (`schema.prisma:1607`); as etapas vão para a CAPI (`traffic.leadsMeta.ts:1-12`).
- Escolha (proposta; a pista A decide antes da IG.7b): tabela própria lida pelo aviso, para não criar `form_id` sintético nem mandar o contato do Instagram para a CAPI. Se a pista A preferir `ads_leads` com `source`, os testes abaixo continuam valendo.
- Teste: lead do Instagram gera 1 aviso e 0 eventos CAPI; contato só com telefone vira lead sem e-mail inventado.

### IG.0 3.02 (d) Dois processos ao mesmo tempo (L381)

Todo ciclo novo (entrada, motor, filas) é correto com 2 processos juntos: `wake` só acelera; ritmo e teto ficam no banco; estado em memória não decide envio. A ordem de atualização do serviço no Easypanel (N61b) é conferida pelo coordenador.

### IG.0 L463 Nomes únicos e chave do passo

- Valem `meta_app_key` e `login_type`.
- A chave do passo sai só de `automations/stepKey(...)`, formato `<client_id>:<runId>:<nodeId>:<ciclo>`, usada nas duas filas e em `automation_run_steps.idempotency_key`. Na IG.6, na V3.2 e na 4.5, `sourceId` e a chave da fila são esse valor (L663).
- FATO: `stepKey.ts` já existe; escapa cada parte com `encodeURIComponent` e aceita passagem de 1 a 3.
- Teste: a mesma execução gera a mesma chave nas duas filas.

### IG.0 L465 Rota única por app

Ver IG.0 (j).

### IG.0 L468 IG.5, IG.6 e IG.8 divididas

A especificação confirma a divisão (L468 a L472):

| Subfase | Conteúdo | Marco |
|---|---|---|
| IG.5/a | gatilho de comentário; 7 dias; 1 envio por 24 h por pessoa e fluxo; possível robô | IG-A |
| IG.5/b | palavra no Direct, resposta a Story, menção, `ig.me` com `ref` | IG-B |
| IG.6/a | token da Página por `getPageToken`, `throttle` próprio, resposta privada por `comment_id`, um teste por erro do mapa | IG-A |
| IG.6/b | janela do Direct e política do canal | IG-A |
| IG.6/c | resposta pública e perguntas no início da conversa | v1 |
| IG.6/d | 300 comentários em 1 min saem no ritmo do teto | v1 |
| IG.8/a | simulador, hash da versão, ligar sem testar é recusado | IG-A |
| IG.8/b | `dryRun` único e Teste sem enviar por 1 dia | IG-A |
| IG.8/c | teto do app, parada por falha, `cancelOpenFor` por fluxo e conta | IG-A |

Ordem: IG.5/a e IG.6/a antes da IG.8/b; IG.8/c antes da IG.10a-1.

### IG.0 L479 Telas da IG.9

Ver IG.0 (b) e os textos da seção 8.

### IG.0 L585 Textos

Na IG.9 valem só os textos da 3.03 e da (p), com a troca da L669. "Ligado ou Desligado" e "Recebendo avisos" saem. Cartão da lista: "Directs enviados em 7 dias: N".

### IG.0 L601 Intervalo do Orgânico

Ver a seção 9.

### IG.0 L661 Formato do grafo

A fonte única é `backend/src/modules/automations/graph.ts` (FATO: existe, `schemaVersion: 1`). Esta especificação não descreve o formato de novo. Mudar `graph.ts` depois de publicado exige `schemaVersion` novo e conversor com teste. A lógica pura é `decideNext` em `engine.ts`; a IG.3b só carrega os dados, chama, grava e aplica os efeitos.

## 6. Subfases: tabelas, rotas, testes e pista

Cada subfase com o teste que prova o pronto. Esforço e detalhe ficam na linha do plano.

| Subfase | Tabelas | Rotas | Teste nomeado | Pista |
|---|---|---|---|---|
| IG.1 (L897) | nenhuma | nenhuma | fixture da IG.1 (4) com comentário e Direct da mesma pessoa | H |
| IG.2 (L898) | `channel_accounts`, `inbound_events`, `inbound_items`, `contact_suppressions` | `GET` e `POST /api/webhooks/meta/instagram` | corpo do app A na rota do app B dá 401; "SAIR" em comentário gera 0 supressões | I, migração na E |
| IG.2b (L899) | `inbound_items` com `via = poll` | nenhuma | gancho que lança na 1ª passada entra na 2ª sem duplicata | I |
| IG.2p (L900) | `inbound_items` | nenhuma | item com menos de 14 dias nunca sai | I |
| IG.3 (L901) | `automation_flows`, `automation_triggers`, `automation_runs`, `automation_run_steps` | nenhuma | a mesma execução gera a mesma chave nas duas filas | I, migração na E |
| IG.4 (L902) | `channel_contacts` | nenhuma | coluna `client_id` nova sem FK para `clients` reprova | I, migração na E |
| IG.5 (L903) | nenhuma nova | nenhuma | "quero" casa com "Quero!" e não com "queroquero" | I |
| IG.6 (L904) | `instagram_outbox` | nenhuma | timeout seguido de duplicata dá SENT `presumido` | I, migração na E |
| IG.6b (L905) | nenhuma nova | `POST /api/webhooks/meta/deauthorize` | conta desconectada cancela as linhas abertas | I |
| IG.7 (L906) | tabela do link `/r/:token` | `/r/:token` | destino nunca vem da URL | I |
| IG.8 (L907) | `governance_events` | `/api/automacoes/...` | fluxo desligado com 50 linhas abertas dá 0 envio | I |
| IG.9 (L908) | nenhuma | `?aba=automacoes` | 6 papéis x 8 ações, rotas e matriz iguais | I e D |
| IG.10a (L910) | nenhuma | nenhuma | casos 1, 2, 3, 8, 9 e 10 da tabela de ponta a ponta | H |

## 7. Mapa de falhas

A classificação de erro de envio é a função pura `classifyIgSendError(code, subcode, message, httpStatus)` (L577): o cliente de envio faz 1 tentativa por chamada; a fila é dona da nova tentativa; só TOKEN pausa o cliente. Os textos da coluna da direita são proposta (seção 8).

| Falha | O que o motor faz | O que a tela mostra |
|---|---|---|
| Assinatura do webhook inválida | 401, não grava nada, registra sem o corpo | nada para o cliente; alerta do vigia se repetir |
| Corpo com `object` de outro app | 400, não grava nada | nada para o cliente |
| Gravação do item falha | 5xx para a Meta reenviar; nenhum envio | nada; o vigia mostra o erro |
| Item de conta sem dono (`entry.id` desconhecido) | item `ignorado` | nada para o cliente; contador para a agência |
| Item anterior ao `active_since` do dono | item `ignorado` | nada |
| Evento repetido (mesma `dedupe_key`) | não grava de novo | nada |
| Comentário com mais de 7 dias, ou fora do `valid_for` | CANCELED, motivo `expirado` | histórico: "Fora da janela de 7 dias" |
| Palavra não encontrada | nenhuma execução | histórico: "Palavra não encontrada" |
| Mesma pessoa e fluxo há menos de 24 h | nenhuma execução | histórico: "Já recebeu nas últimas 24 h" |
| Três gatilhos da mesma pessoa em 10 min | ignora e marca | histórico: "Muitos comentários em 10 min" |
| Janela de 24 h fechada (`code 10`, subcode `2018278`) | SKIPPED "pulado, janela fechada", zero chamada à Meta; a execução para | histórico: "Passou o prazo de 24 h para responder" |
| Pessoa indisponível ou bloqueou (`code 551`) | FAILED, marca a pessoa, a execução para | histórico: "A pessoa não pode receber mensagens" |
| Limite de uso da Meta (`code 4`, `32`, `613`, `80002`) | RETRY com espera; não pausa o cliente | nada, salvo atraso; Controle de envios mostra a fila |
| Token inválido (`code 190`) | TOKEN: pausa o cliente e cancela as linhas abertas da conta | situação "Pausada": "Conexão com o Instagram com problema" |
| Falta permissão (`code 200`) | PERMISSAO: a execução para, a conta fica marcada | "Falta permissão no app da Meta. Fale com a agência." |
| Timeout de 30 s ou 5xx no envio | AMBIGUO: nova tentativa; se voltar "já respondido", SENT `presumido` e o fluxo segue | nada; contador de ambíguos para a agência |
| "Já respondido" sem tentativa nossa | SKIPPED, motivo "já respondido por outro app" | histórico: "Outro app já respondeu este comentário" |
| Comentário removido ou oculto pela Meta | conta como falha na IG.8 e no sinal de abuso | nada para o cliente |
| Mais de 20% de falha na última hora (D93) | pausa a conta, tarefa de sistema | "Pausada pelo sistema: muitas falhas na última hora" |
| Sinal de abuso por fluxo (L579) | fluxo `pausado_por_sinal`, fila do fluxo cancelada, push ao ADMIN | "Pausada pelo sistema: muitas pessoas pediram para sair" |
| Freio (`sends.all`, `instagram.send`, pausa do cliente ou da conta) | a linha fica na fila; ao soltar, sai só o que está no prazo | Controle de envios: "Desligado desde HH:MM por <nome>: <motivo>" |
| Pessoa pediu para sair | supressão na mesma transação do item; `cancelOpenFor` com alcance `todos` | pessoa: "Pediu para sair" |
| Equipe respondeu pelo app | `cancelOpenFor` com alcance `automacao`; pausa de 12 h (D93) | histórico: "A equipe respondeu" |
| Passar para humano sem resposta | 4 h: push de novo; 20 h: aviso crítico; janela fechada: execução `expirada` | tarefa: "Janela fecha em 4 h" |
| App removido pelo cliente | conta desconectada, linhas canceladas, fluxos voltam a rascunho | "Instagram sem conexão. Reconectar." |
| Silêncio: zero itens em 24 h com média maior que zero | alarme e tarefa de sistema | "O Instagram parou de avisar comentários. Avisamos a agência." |
| Handler de fim de linha falha | desfaz o estado final da linha; a varredura de 5 min retoma | nada |
| Laço no grafo | para na 3ª passagem pelo mesmo nó, motivo `limite de 3 passagens` | histórico: "Fluxo parou: passo repetido" |

## 8. Textos para aprovar

Todos são proposta. Português simples, sem emoji, sem travessão. Depois do seu ok vão para `docs/TEXTOS_IG.md` (mensagens) e `docs/telas/<nome>.md` (tela). O teste de texto da 0.43 reprova rótulo fora do glossário.

| Onde | Texto | Situação |
|---|---|---|
| Situação | "Rascunho". Abaixo: "Termine os passos e teste antes de ligar. Quem monta pode editar." | proposta |
| Situação | "Em teste". Abaixo: "Testando, sem enviar, até DD/MM HH:MM. Nada sai para as pessoas." | proposta |
| Situação | "No ar". Abaixo: "Enviando de verdade. O responsável do cliente pode pausar." | proposta |
| Situação | "Pausada". Abaixo: "Pausada por você. Para voltar, toque em Retomar e escreva o motivo." | proposta |
| Situação | "Pausada". Abaixo: "Pausada pelo sistema: <motivo>. Só a agência pode retomar." | proposta |
| Situação | "Pausada". Abaixo: "Conexão com o Instagram com problema. Reconecte a conta no cadastro do cliente." | proposta |
| Linha de conexão | "Instagram conectado. Último comentário recebido há N min." | proposta |
| Linha de conexão | "Instagram conectado. Ainda não recebemos comentários." | proposta |
| Linha de conexão | "Instagram sem conexão. Reconectar." | proposta |
| Lista vazia | "Nenhuma automação ainda. Crie a primeira: quando alguém comentar uma palavra, recebe um Direct." | proposta |
| Lista carregando | "Carregando automações." | proposta |
| Lista com erro | "Não foi possível carregar. Tentar de novo." | proposta |
| Sem permissão | "Seu usuário não tem acesso a Automações. Peça ao responsável do cliente." | proposta |
| Cartão da lista | "Directs enviados em 7 dias: N" | proposta |
| Revisar antes de ligar | "Li os textos acima e autorizo o envio." | proposta |
| Revisar antes de ligar | botão desligado: "Marque a caixa para ligar." | proposta |
| Revisar antes de ligar | "O texto mudou. Confirme de novo." | proposta |
| Revisar antes de ligar | "Só o responsável do cliente pode ligar pela primeira vez." | proposta |
| Desligar automação | "Cancelar as N mensagens que já estão na fila?" | proposta |
| Link do Direct | erro: "O endereço precisa começar com https://." | proposta |
| Faixa de anomalia | "Alguns comentários podem não ter recebido o Direct." | proposta |
| Mensagem: aviso de automação (D95) | "Esta é uma mensagem automática. Se quiser falar com alguém da equipe, responda aqui." | proposta |
| Mensagem: confirmação de descadastro (D94) | "Pronto, você não vai mais receber mensagens automáticas desta conta." | proposta |
| Mensagem: pedir e-mail de novo | "Não consegui ler esse e-mail. Pode mandar de novo, assim: nome@exemplo.com" | proposta |
| Mensagem: pedir telefone de novo | "Não consegui ler esse número. Pode mandar com DDD, só os números?" | proposta |
| Mensagem: fim de conversa | "Obrigado. Se precisar de algo, é só mandar mensagem aqui." | proposta |
| Mensagem: passar para humano | "Já avisei a equipe. Alguém responde por aqui em breve." | proposta |

## 9. Correções factuais

Conferidas no código do `main` (commit `19082e6`).

| Antes (13/11) | Agora | Prova |
|---|---|---|
| módulo novo `modules/igauto/` | `modules/automations/` (motor) e `modules/instagram/` (canal) | FATO: `modules/automations/` existe |
| `server.ts:112` com corpo cru só na rota | corpo cru em `req.rawBody` para `/api/webhooks/*` | FATO: `bodyPolicy.ts:54` e `:62` |
| endereço `/api/meta/webhook` | `/api/webhooks/meta/instagram` | FATO: `bodyPolicy.ts:27` |
| um `META_APP_SECRET` | um segredo por app, com `_PREV` | IG.0 (j) |
| Orgânico lê a contagem a cada 30 min | `refreshCounts` roda na tarefa de comentários, que vence a cada 29 min | FATO: `organic.sync.ts:1489` (`COMMENTS_EVERY_MS = 30 * 60_000 - 60_000`) e `:1522` |
| chave geral `IGAUTO_ENABLED` | chaves `instagram.send`, `instagram.ingest` e `automations.run` em `app_settings` com `organizationId = SYSTEM_ORG`, que nascem desligadas | L455, L580 |

Notas sobre o intervalo do Orgânico (L601):

- FATO: o agendador roda a cada 5 min (`organic.sync.ts:1484`), uma tarefa por conta por volta; a de comentários vence depois de 29 min. INFERÊNCIA: na prática a leitura acontece entre 29 e 34 min, mais a espera das outras contas.
- FATO: a tarefa lê até 60 posts e 200 comentários por post (`organic.sync.ts:58-59`), só posts de até 7 dias, e não roda com uso da API em 90% ou mais (`:1520`).
- Decisão: a consulta de comentários a cada 1 min fica registrada como reserva opcional e não entra na v1. A reserva da v1 é o gancho da IG.2b sobre a tarefa de 29 min. Os números de 13/11 (atraso de até 1 min e chamadas por dia) não foram reconferidos e saíram; se a reserva de 1 min voltar, a conta é refeita com medida.

## Histórico

Desenho de 13/11/2026, substituído por esta especificação. O texto completo está no git, neste mesmo caminho, antes do commit da IG.0 (`git show 19082e6:docs/PLANO_AUTOMACOES_INSTAGRAM.md`). Ele não vale mais como desenho; fica só para consulta.

| Peça antiga | Para onde foi |
|---|---|
| `IgAutoRule` (regra com gatilho, posts, palavras, prioridade) | `automation_triggers` ligado a `automation_flows` |
| `IgAutoFlow` e `IgAutoStep` | grafo da versão publicada, formato de `graph.ts` |
| `IgContact` | `channel_contacts` |
| `IgAutoRun` | `automation_runs` e `automation_run_steps` |
| `IgWebhookEvent` | `inbound_events` e `inbound_items` |
| `IgAutoLinkClick` | tabela do link `/r/:token` da IG.7 |
| fila própria em `setInterval` | ciclos da IG.0 (c), com sinal de vida na 0.6 |
| `Client.igAutoEnabled` | pausa do cliente única, lida por `sendAllowed` |
| tabela de erros 5.7 | mapa de falhas (seção 7) |
| tabela de ponta a ponta 8.3 | IG.10 e IG.10a |

Do texto de 13/11 continuam valendo, já incorporados acima: nunca responder à própria conta nem ao eco; casar a palavra inteira; 1 resposta privada por comentário até 7 dias; nunca deixar `{{...}}` aparecer para a pessoa; a preparação na Meta, que agora é a IG.1.
