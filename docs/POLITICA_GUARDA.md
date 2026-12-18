# Política de guarda de mensagens

PROVISÓRIO: rascunho para o dono revisar; vale a D17 provisória até a resposta dele.

Este documento diz quanto tempo cada dado fica guardado, o que acontece no fim do prazo e como atender um pedido da LGPD. Nenhum prazo novo é aplicado por ele. O que é FATO foi conferido lendo o código do `main`; o que é PROPOSTA ainda precisa do ok do dono.

## Prazos

| Dado | Prazo | O que acontece no fim | Tarefa que faz |
|---|---|---|---|
| Base de conhecimento por cliente (`knowledge_items`) | Enquanto o cliente existir | FATO (6.6-e): FK do cliente com ON DELETE RESTRICT; o DELETE físico do cliente é barrado enquanto houver itens, como em `ai_suggestions` e `ai_usage`. Conteúdo institucional, sem dados pessoais de leads ou contatos; IDs de autores internos ficam nulos na exclusão do usuário | 6.6-e: migração e `backend/prisma/schema.prisma`; sem rotas de escrita nesta pista |
| Texto das conversas (`chat_messages`) | PROPOSTA: enquanto o cliente existir | PROPOSTA: nada some por prazo. Sai só no pedido LGPD ou quando o cliente é desligado. FATO: hoje nenhum job apaga mensagem por idade (`backend/src/modules/crm/privacy.service.ts:133-139` só apaga por titular) | A exclusão por pedido já existe. 2.5: `backend/src/modules/ops/guardaAutomatica.ts` apaga, em lotes, as conversas de cliente que não existe mais e sem mensagem há 30 dias ou mais (notas e mensagens antes da conversa; aborta com a tabela de clientes vazia ou com mais de 5 clientes sumidos), só com `GUARDA_AUTOMATICA_ENABLED=1`; com `simular`, só conta. Nasce desligada |
| Texto das conversas (`chat_messages`) | PROPOSTA: enquanto o cliente existir | PROPOSTA: nada some por prazo. Sai só no pedido LGPD ou quando o cliente é desligado. FATO: hoje nenhum job apaga mensagem por idade (`backend/src/modules/crm/privacy.service.ts:133-139` só apaga por titular) | A exclusão por pedido já existe. 2.5: `backend/src/modules/ops/guardaAutomatica.ts` apaga, em lotes, as conversas de cliente que não existe mais e sem mensagem há 30 dias ou mais (notas e mensagens antes da conversa; aborta com a tabela de clientes vazia ou com mais de 5 clientes sumidos), só com `GUARDA_AUTOMATICA_ENABLED=1`; com `simular`, só conta. Nasce desligada |
| Notas internas (`chat_conversation_notes`) | PROPOSTA: enquanto o cliente existir | Podem conter dados do titular. Saem no pedido LGPD do titular (junto da conversa dele) e quando o cliente é desligado, antes da conversa (a FK restringe a exclusão da conversa com notas). FATO: `backend/src/modules/crm/privacy.service.ts` (`deleteChatNotes`). Sem editar nem apagar pela tela | 2.1c (feito) |
| Sugestões e consumo de IA (`ai_suggestions`, `ai_usage`) | Prazo ainda não definido (D17) | Exclusão e exportação por titular e cliente feitas na 6.10 (`ai_suggestions` apagada; `ai_usage` só custo, fica). Falta o prazo de guarda | 6.10 |
| Fila da qualificação de IA (`ai_qualification_jobs`) | Prazo ainda não definido (D17) | Só ids, estado e contadores, sem dado do lead. Sai junto com o lead (FK ON DELETE CASCADE) na exclusão do titular e do cliente. Nenhuma rotina apaga job por idade ainda | 6.5/1 |
| Notas internas (`chat_conversation_notes`) | PROPOSTA: enquanto o cliente existir | Podem conter dados do titular; exclusão por titular e cliente ainda pendente, antes de permitir gravação. A FK da conversa restringe sua exclusão enquanto houver notas | 2.1c: implementar exclusão LGPD antes de gravar notas |
| Mídia das conversas | PROPOSTA: 90 dias (D17 provisória) | PROPOSTA: o arquivo é apagado e o texto da mensagem fica. FATO: hoje o modelo `ChatMessage` em `backend/prisma/schema.prisma` não tem coluna de mídia (os campos são `text`, `status`, `outboxId` e outros) e nenhum job apaga mídia por idade | 2.5 (apagador em lotes, ainda não existe e nasce desligado) |
| Mídia das conversas | PROPOSTA: 90 dias (D17 provisória) | PROPOSTA: o arquivo é apagado e o texto da mensagem fica. FATO: hoje o modelo `ChatMessage` em `backend/prisma/schema.prisma` não tem coluna de mídia (os campos são `text`, `status`, `outboxId` e outros) e nenhum job apaga mídia por idade | 2.5: nada a apagar por enquanto. FATO: a entrada grava a mensagem do contato com texto vazio e sem mídia (D17 provisória); quando a mídia passar a ser gravada, a guarda ganha o prazo de 90 dias |
| Fila de mídia recebida (`inbound_media_jobs`) e mídia recebida (`media_assets`) | PROPOSTA: 90 dias (D17 provisória) | A regra é uma só, em `backend/src/modules/media/inboundMedia.expira.ts` (FONTE DA VERDADE, com o contador): mídia recebida (`source = 'INBOUND'`) com `expires_at` vencido ou criada há mais de 90 dias, nunca a de job em andamento, nunca UPLOAD. Quem executa, uma passada por dia: com `GUARDA_AUTOMATICA_ENABLED=1`, a guarda (2.5-m, `backend/src/modules/ops/guardaAutomatica.ts`); sem ela, a limpeza diária (`backend/src/modules/media/media.cleanup.ts`) com `INBOUND_MEDIA_QUEUE_ENABLED=1`. Com `simular`, a guarda só conta (`midiaLinhas`). Apaga em lotes a linha e depois o arquivo; arquivo parcial em `media/.tmp` não é tocado. A mídia recebida não conta na cota da biblioteca e as rotas da biblioteca por id não a alcançam. A exclusão LGPD do contato (`eraseSubject`, `eraseSubjectByKey`) e do cliente (`eraseClientData`) apaga `inbound_media_jobs` e a mídia INBOUND; o arquivo sem linha cai na limpeza diária (folga de 1 h) | 1.12-3 |
| Lead sem movimento | PROPOSTA: sem prazo; não apagar nada até o dono responder | PROPOSTA: nada acontece. É a opção mais conservadora e dá para mudar depois | Nenhuma até a resposta da D17 ampliada |
| Entregas de webhook | FATO: 30 dias (`backend/src/modules/ops/dataRetention.ts:18`) | FATO: são apagadas em lotes, só com `DATA_RETENTION_DELETE=1`; sem a chave, só são contadas | `backend/src/modules/ops/dataRetention.ts` |
| Fila de WhatsApp finalizada | FATO: 90 dias (`backend/src/modules/ops/dataRetention.ts:19`) | FATO: só é contada, nunca apagada. A chave única da fila evita envio repetido e a campanha conta pelas linhas | `backend/src/modules/ops/dataRetention.ts` conta; apagar é PROPOSTA e fica para outra tarefa |
| Itens de entrada do WhatsApp (`inbound_items`), inclusive os sem dono | PROPOSTA ligada por chave: 14 dias (plano 1.9, rodada redonda 1; mesma janela da IG.2p) | Com `WHATSAPP_INBOUND_RETENTION_ENABLED=1`: feitos e ignorados saem em lotes na limpeza diária; recebido, processando, falhou e pedido de descadastro ainda não tratado ficam. O corpo do evento sai antes, pela D90 (no máximo 7 dias); com a chave, a limpeza diária limpa o corpo dos eventos de todos os canais, inclusive do Instagram. Nenhuma rotina apaga o que fica: item que falhou fica para reprocessar ou para decisão de uma pessoa, e pedido de descadastro não tratado fica para a 1.10b tratar. Sem a chave, nada sai | `backend/src/modules/whatsapp/entradaRetencao.ts`, chamado por `backend/src/modules/ops/dataRetention.ts` |
| Dados de rastreamento (`events_raw`, `checkout_intents`) | FATO: 90 dias (`backend/src/modules/tracking/tracking.retention.ts:18`) | FATO: são apagados em lotes. Antes disso, aos 7 dias (`backend/src/modules/tracking/tracking.retention.ts:19`), os checkouts (`checkout_intents`) perdem o dado em claro: o IP vira HMAC e o e-mail e o telefone viram SHA-256 (`backend/src/modules/tracking/tracking.retention.ts:3-5`). Em `events_raw` só o IP antigo é trocado por hash | `backend/src/modules/tracking/tracking.retention.ts` |
| Uploads da biblioteca de mídia | FATO: sessão de upload encerrada some do banco com 30 dias (`backend/src/modules/media/media.cleanup.ts:30`) | FATO: arquivo sem registro e registro sem arquivo são limpos. Upload com registro não expira por idade; só a mídia recebida (INBOUND) vence aos 90 dias (linha acima) | `backend/src/modules/media/media.cleanup.ts` |
| Contadores diários do número mestre (`app_settings`, prefixo `whatsapp.master.count:`) | FATO: 7 dias (`backend/src/modules/ops/dataRetention.ts`) | FATO: são apagados em lotes (sem dado pessoal), só com `WHATSAPP_MASTER_CAP_ENABLED=1` e `WHATSAPP_TEMPLATES_ENABLED=1`; a linha de teto (`whatsapp.master.cap:`) não é apagada | `backend/src/modules/ops/dataRetention.ts` |

## O que já existe no código

Tudo abaixo é FATO, conferido lendo o `main`.

- 6.6-e: `knowledge_items` tem cliente obrigatório e FK composta que garante a mesma organização. Título e conteúdo são destinados a conhecimento institucional, sem vínculo com lead ou contato. Não entra na exclusão/exportação do titular nesta pista: não há dados pessoais de titulares previstos nem gravação pela aplicação. Está classificada em ERASE_EXEMPT no inventário de `backend/src/modules/crm/privacy.cobertura.db.test.ts`. Texto livre não impede inclusão indevida de dados pessoais; antes de habilitar a escrita, manter essa restrição no produto ou revisar a cobertura LGPD se o escopo mudar. 6.6/1: a escrita existe (rotas da agência, atrás de `AI_KNOWLEDGE_ENABLED`), sem vínculo com lead ou contato; o escopo não mudou. Antes de ir à IA o texto passa pela máscara da 6.4 (telefone, e-mail, CPF e sobrenome do lead), e a lista da agência mostra quantos itens a máscara vai esconder. O offboarding não apaga a base, que fica enquanto o cliente existir; a agência pode apagar itens a qualquer momento, inclusive de cliente cancelado. A autoria guarda apenas IDs dos usuários internos, com SET NULL na exclusão deles. Down e CHECKs em `docs/SQL_MANUAL.md`.

- `backend/src/modules/ops/dataRetention.ts`: limpeza diária. Entregas de webhook com mais de 30 dias (linha 18) só são apagadas com `DATA_RETENTION_DELETE=1` (linha 77). A fila de WhatsApp finalizada com mais de 90 dias (linha 19) só é contada. Com `WHATSAPP_MASTER_CAP_ENABLED=1` e `WHATSAPP_TEMPLATES_ENABLED=1`, também apaga em lotes os contadores diários do número mestre (`app_settings`, `whatsapp.master.count:`) com mais de 7 dias. `DATA_RETENTION_DISABLED=1` desliga o job inteiro (linha 131). Com `WHATSAPP_INBOUND_RETENTION_ENABLED=1` (1.9/3), o mesmo job apaga os itens de entrada do WhatsApp fechados com mais de 14 dias (`backend/src/modules/whatsapp/entradaRetencao.ts`).
- `backend/src/modules/media/media.cleanup.ts`: limpeza diária da biblioteca de mídia. Cuida de sessões de upload vencidas, parciais, arquivos órfãos e registros sem arquivo. Só apaga mídia por idade a recebida (INBOUND) vencida, com `INBOUND_MEDIA_QUEUE_ENABLED=1`. `MEDIA_CLEANUP_DISABLED=1` desliga (linha 210).
- `backend/src/modules/tracking/tracking.retention.ts`: apaga rastreamento com mais de 90 dias e tira o dado pessoal em claro dos checkouts com mais de 7 dias. `TRACKING_RETENTION_DISABLED=1` desliga (linha 130).
- `backend/src/modules/crm/privacy.service.ts`: exclusão por lead (`eraseSubject`, linha 219) e por cliente (`eraseClientData`, linha 375). `eraseSubject` apaga as mensagens e as conversas do titular, a fila de WhatsApp dele e os checkouts (`checkout_intents`) ligados a ele. Não apaga `events_raw`. Os pedidos ficam, com nome e e-mail trocados (art. 16, I da LGPD). `eraseClientData` exige o cliente CANCELADO; os arquivos de mídia que ficam no disco sem linha são apagados pela limpeza diária. Os dois apagam também a fila de mídia recebida e a mídia INBOUND.
- `backend/src/modules/crm/crm.controller.ts`: as funções das rotas de exclusão, exportação e desligamento do cliente (`deleteLead`, `exportLeadData`, `offboardClientData`). Só a agência (dono ou administrador) usa a exportação e o desligamento.
- `frontend/src/components/crm/useLeads.ts:79` (`handleDeleteLead`): o botão "Excluir lead" do CRM. A confirmação (linha 82) chama `DELETE /api/crm/leads/:id` (linha 84). O botão é usado em `frontend/src/components/crm/CrmLeadsTab.tsx:364`.
- `frontend/src/components/crm/leadExport.ts:4` (`handleExportSubject`): baixa tudo do titular em JSON, chamando `/api/crm/leads/:id/export` (linha 6) e salvando `titular_<id>.json` (linha 15). O botão fica em `frontend/src/components/crm/LeadProfileDrawer.tsx:88`, com o título "Exportar todos os dados deste titular (LGPD)" (linha 90).
- `backend/src/routes/api.routes.ts`: as rotas `DELETE /api/crm/leads/:id` (linha 307), `GET /api/crm/leads/:id/export` (linha 343) e `POST /api/crm/offboard` (linha 344).

## Pedido LGPD

Quem pede: o titular (a pessoa dona dos dados), falando com o cliente da agência ou com a agência. Quem executa: a equipe da agência, pelo painel.

Existe hoje (FATO):

- Exportar tudo do titular em JSON: `GET /api/crm/leads/:id/export`. Só dono ou administrador. Na tela: botão no perfil do lead (`frontend/src/components/crm/LeadProfileDrawer.tsx:88`).
- Apagar o titular que é um lead: `DELETE /api/crm/leads/:id`, que chama `eraseSubject`. Atendente não pode. Na tela: botão "Excluir lead" (`frontend/src/components/crm/useLeads.ts:79`).
- Apagar os dados de um cliente que saiu: `POST /api/crm/offboard`, com o cliente já CANCELADO e o nome dele digitado para confirmar.
- Apagar por telefone, IGSID ou @usuario, com ou sem lead: a função `eraseSubjectByKey` existe em `backend/src/modules/crm/privacy.service.ts:423`, mas nenhuma rota a chama hoje.

O que é apagado: mensagens e conversas, fila de WhatsApp, recuperações, assinaturas, mensagens de lançamento, checkouts e fila de conversão do titular. O lead é apagado (`backend/src/modules/crm/privacy.service.ts:322`).

O que vira anônimo em vez de sumir: pedidos (nome e e-mail trocados e vínculo com o lead desfeito); participantes de lançamento (nome e telefone trocados e sem vínculo com o lead, `backend/src/modules/crm/privacy.service.ts:284`); leads do formulário Meta (perdem nome, e-mail, telefone e respostas do formulário, `backend/src/modules/crm/privacy.service.ts:303`); e o registro de conversões enviadas à Meta (nome trocado).

Falta (PROPOSTA):

- Uma tela para o desligamento do cliente: nenhuma tela chama `POST /api/crm/offboard` (a busca por `crm/offboard` em `frontend/` volta vazia).
- Uma rota e uma tela para o pedido por telefone ou @usuario quando não há lead: nenhuma rota chama `eraseSubjectByKey`.
- Um prazo interno para responder ao titular. Sem número aqui; o dono define.
- `events_raw` (identificador externo, dados do usuário, `fbp`/`fbc` e user agent) não é apagado por pedido LGPD: nenhum módulo registra a exclusão dele. Fica até 90 dias, quando `backend/src/modules/tracking/tracking.retention.ts` apaga. Resíduo aceito por enquanto (PROPOSTA); o dono confirma.
- `eraseClientData` (`backend/src/modules/crm/privacy.service.ts:499`) também não apaga `events_raw` nem `checkout_intents`. Os dois ficam até 90 dias pelo job de rastreamento (PROPOSTA: mesmo resíduo aceito).

## O que falta

- 2.5 (feita, desligada): `backend/src/modules/ops/guardaAutomatica.ts` roda no fim da limpeza diária e apaga conversa de cliente que não existe mais. 2.5-m (feita): ramo de mídia recebida velha (90 dias), pela função única descrita na tabela de prazos. Lead parado não é apagado.
- 1C.7: a tela que diz ao cliente que o número e as conversas são dele. Não é tela de LGPD; as telas de exclusão e exportação do titular já existem (ver `## O que já existe no código`).
- Entrada do Instagram: `inbound_events` e `inbound_items` existem desde a IG.2-e, e `privacy.service.ts` não os cita. O plano (L898) manda a exclusão LGPD apagar por contato em `inbound_items` e no corpo ainda vivo. O prazo do corpo é a D90 provisória (no máximo 7 dias). Fica para a tarefa que ligar a entrada (PROPOSTA); sem número novo aqui.
- 6.10: o texto de privacidade para o público. Ele só pode citar prazos depois que o dono responder a D17.
- A pergunta ampliada da D17: o que fazer com lead sem movimento. Até a resposta, nada é apagado.
- Impacto no disco: o plano (L1535) registra o disco a 69% e dividido com outros serviços. Não há número novo aqui sobre quanto 90 dias de mídia ocupam. Medir isso é parte da 2.5.
- Particionar `chat_messages` só vale acima de cerca de 20 milhões de linhas (INFERÊNCIA do plano, L1124). Fora desta tarefa.

## Decisões provisórias

DECISAO PROVISÓRIA: D17 = texto das conversas enquanto o cliente existir, mídia apagada depois de 90 dias, anonimização sob pedido (sugestão escrita na própria D17); lead sem movimento: não apagar nada até o dono responder (opção mais conservadora e reversível).

- O valor 90 dias é provisório. O dono pode trocar por outro número sem mudar o resto.
- A decisão não entra em `docs/DECISOES.md` por esta tarefa. Lá a D17 continua aberta.
- Nada aqui muda produção: nenhum prazo novo é aplicado.

A porta provisória da Evolution limpa recursivamente `apikey`, `token` e `instanceToken` antes de guardar o corpo em `inbound_events`; os itens usam o vínculo da conta no banco. A limpeza de corpos segue o ciclo inbound existente.
