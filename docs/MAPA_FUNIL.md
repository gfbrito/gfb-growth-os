# Mapa do funil: o que existe e o que falta

Tarefa 5.0 do plano mestre (L1217). Documento só de leitura de código, sobre o `main` de 2bec022. Nenhum código muda.

Como ler as marcas:

- FATO: conferi lendo o arquivo citado.
- INFERÊNCIA: conclusão minha a partir do que li, ainda não provada por teste, tela ou consulta ao banco.

Nenhum número de uso aparece aqui. Saber quem usa o funil depende da V0 ou de uma consulta ao banco, e as duas ficam fora desta tarefa.

Resumo em quatro linhas:

1. O funil da aba Tráfego já existe inteiro: etapas, histórico, retorno à Meta, tela com menu e arrasto. FATO.
2. Esse funil é de `AdsLead`, o lead que vem de formulário de anúncio. O CRM tem outro campo de etapa, `Lead.stage`, com outro significado. FATO.
3. Do pronto proposto da Fase 5, quase tudo existe. Faltam provas: teste com banco de isolamento (0.5b) e conferência da tela em 360 px e 1280 px. INFERÊNCIA.
4. A escolha entre reaproveitar as etapas do Tráfego no CRM ou tornar o funil do Tráfego o funil único é do dono. Este documento traz as duas opções e uma recomendação, e não decide.

## O que existe

### Banco

| Item | Onde | O que é | Marca |
|---|---|---|---|
| `AdsLead.stage` | `backend/prisma/schema.prisma:1638` | texto com padrão `NOVO`. Valores: NOVO, CONTATO, QUALIFICADO, VENDA, DESQUALIFICADO | FATO |
| `stageChangedAt`, `stageChangedBy` | `backend/prisma/schema.prisma:1639-1640` | quando e quem mudou a etapa por último | FATO |
| Motivo, nota e valor | `backend/prisma/schema.prisma:1641-1645` | `disqualifyReason`, `disqualifyNote`, `saleValue`, `saleCurrency` | FATO |
| `crmLeadId` | `backend/prisma/schema.prisma:1647` | liga o lead de anúncio ao contato do CRM; preenchido quando chega a VENDA | FATO |
| `crmSyncPendingAt` | `backend/prisma/schema.prisma:1650` | marca a ligação com o CRM como pendente de reprocesso | FATO |
| `AdsLeadStageEvent` | `backend/prisma/schema.prisma:1664` | histórico de etapas e também a fila de envio à Meta (`metaEvent`, `metaStatus`, `metaNextAt`) | FATO |
| `Lead.stage` (CRM) | `backend/prisma/schema.prisma:390` | texto com padrão `LEAD` | FATO |
| `Client.stages` | `backend/prisma/schema.prisma:240` | lista de textos por cliente, padrão vazio | FATO |

As 5 etapas do Tráfego, com o evento que cada uma manda à Meta (`backend/src/modules/traffic/traffic.stages.ts:8-23`). FATO:

| Etapa | Texto na tela | Evento para a Meta |
|---|---|---|
| NOVO | Novo | nenhum |
| CONTATO | Em contato | Contact |
| QUALIFICADO | Qualificado | QualifiedLead |
| VENDA | Venda | Purchase |
| DESQUALIFICADO | Desqualificado | DisqualifiedLead |

A lista é fixa e igual para todos os clientes. Está duplicada de propósito no frontend (`frontend/src/components/traffic/leads/stages.ts:4`). FATO. A decisão de etapas fixas está em `docs/PLANO_FUNIL_LEADS_META.md:8`. FATO.

### Backend do Tráfego

| Item | Onde | O que faz | Marca |
|---|---|---|---|
| Mudar etapa | `backend/src/modules/traffic/traffic.pipeline.ts:211` (`aplicarMudanca`) | numa transação, grava o lead e um `AdsLeadStageEvent`. Etapa igual à de antes não grava nada. Se outra pessoa mudou antes, devolve CONFLITO | FATO |
| Validação | `backend/src/modules/traffic/traffic.pipeline.ts:63` (`validarEtapa`) | exige motivo para DESQUALIFICADO, nota para OUTRO, valor só com VENDA | FATO |
| Ligação com o CRM | `backend/src/modules/traffic/traffic.pipeline.ts:285` e `:294` | `precisaSincronizarCrm` e `sincronizarCrm` rodam depois do commit; venda com valor vira pedido no CRM | FATO |
| Reprocesso | `backend/src/modules/traffic/traffic.pipeline.ts:322` (`reprocessarCrmPendentes`) | pega leads pendentes há mais de 1 minuto; chamado a cada ciclo em `backend/src/modules/traffic/traffic.scheduler.ts:200` | FATO |
| Pedido e estorno | `backend/src/modules/crm/adsLeadLink.ts:44-48` | VENDA com valor cria ou ajusta o pedido; sair de VENDA estorna | FATO |
| Rotas | `backend/src/modules/traffic/traffic.routes.ts:437` (funil), `:552` (PATCH etapa), `:570` (lote) | funil por coluna, mudança individual e mudança em lote de até 100 | FATO |
| Retorno à Meta | `backend/src/modules/traffic/traffic.leadsMeta.ts:526` (`startLeadsMetaSender`) | laço de 1 minuto que reenvia PENDENTE e ERRO vencidos; `kickLeadsMetaSender` (`:492`) dispara logo após a mudança | FATO |
| Ligação do laço | `backend/src/boot/schedulers.ts:26` | registrado como `leads-meta`, desligável por `LEADS_META_SENDER_DISABLED` | FATO |

Correção de dado do plano: o plano cita `server.ts:236` para ligar o envio à Meta (L1219). No `main` atual a ligação está em `backend/src/boot/schedulers.ts:26`. FATO.

### Telas do Tráfego

| Item | Onde | O que faz | Marca |
|---|---|---|---|
| `LeadsFunnel.tsx` | `frontend/src/components/traffic/leads/LeadsFunnel.tsx` | quadro de 5 colunas com rolagem lateral (`:15`); abaixo de 720 px vira abas por etapa (`:28-33`, `:36`); cartão arrastável só fora do celular (`:67`); soltar na coluna chama a mudança (`:204`) | FATO |
| `StageChanger.tsx` | `frontend/src/components/traffic/leads/StageChanger.tsx` | menu de etapas (`:229`), botão em cada cartão (`:357`), pedidos de motivo e valor, e a chamada `PATCH .../etapa` (`:195`) | FATO |
| `StageBadge.tsx` | `frontend/src/components/traffic/leads/StageBadge.tsx` | etiqueta colorida com texto da etapa | FATO |
| Uso na aba | `frontend/src/components/traffic/TrafficLeads.tsx:440` | a aba Leads monta o funil | FATO |
| Menu e arrasto usam o mesmo caminho | `frontend/src/components/traffic/leads/LeadsFunnel.tsx:204` e `frontend/src/components/traffic/leads/StageChanger.tsx:195` | os dois gestos chamam `mudar`, que faz o mesmo `PATCH` | FATO |

### O que o CRM usa de fato em `Lead.stage`

O padrão é `LEAD` (`backend/prisma/schema.prisma:390`). FATO. Os valores que o código escreve ou lê:

| Valor | Onde | Marca |
|---|---|---|
| LEAD | `backend/src/modules/crm/orderStatus.ts:52-56` (zero compras), `backend/src/services/identityService.ts:209` (contato novo) | FATO |
| BUYER | `backend/src/modules/crm/orderStatus.ts:52-56` (1 compra), `backend/src/services/csvImporterService.ts:257` (importação) | FATO |
| RECURRING | `backend/src/modules/crm/orderStatus.ts:52-56` (2 compras) | FATO |
| VIP | `backend/src/modules/crm/orderStatus.ts:52-56` (3 ou mais compras) | FATO |

A lista `LEAD, BUYER, RECURRING, VIP` também está em `backend/src/modules/crm/broadcast.audience.ts:15` (filtro de disparo) e em `frontend/src/components/crm/CrmBroadcasts.tsx:56` (rótulos Leads, Compradores, Recorrentes, VIPs). FATO.

Leitura: o `Lead.stage` do CRM é uma faixa de cliente pelo número de compras, não um funil de venda. Nada no CRM tem NOVO, CONTATO ou QUALIFICADO. INFERÊNCIA a partir dos usos acima.

O `crm.controller.ts` aceita qualquer texto em `stage` ao criar e ao editar (`backend/src/modules/crm/crm.controller.ts:156` e `:263`), sem lista fixa. FATO. Então um contato pode ter etapa fora das 4 acima. INFERÊNCIA: não olhei os dados.

### Um terceiro vocabulário: etapas das regras de conversão

`Client.stages` (`backend/prisma/schema.prisma:240`) e o funil padrão de negócio local (`backend/src/modules/conversions/conversion.types.ts:109-116`: Novo Lead, Em Atendimento, Qualificado, Proposta, Venda, Perdido) alimentam a tela de regras (`frontend/src/components/ConversionRulesView.tsx:1051`). `handleStageChanged` (`backend/src/modules/conversions/ruleEngine.service.ts:473`) grava `Lead.stage` com esse texto. FATO. Não achei chamada dele fora de testes. INFERÊNCIA: a busca foi por nome, em `backend/src`, e pode ter perdido uma chamada indireta.

Resultado: hoje existem três listas de etapa que não conversam entre si (Tráfego, faixa de compras do CRM, regras de conversão). INFERÊNCIA a partir das três tabelas acima.

## O que falta

Pronto proposto da Fase 5 (L1214), item por item. Estado: existe, existe em parte, ou não existe.

| # | Item do pronto | Estado | O que falta | Marca |
|---|---|---|---|---|
| 1 | Funil em colunas por cliente | Existe em parte | As colunas existem e a consulta filtra pelo cliente da rota (`backend/src/modules/traffic/traffic.routes.ts:437-447`). As etapas são as mesmas 5 para todos. Se "por cliente" significar etapas diferentes para cada cliente, isso não existe e contraria a decisão de etapas fixas (`docs/PLANO_FUNIL_LEADS_META.md:8`). A pergunta ao dono fica na seção Decisão do dono | FATO para as colunas; INFERÊNCIA para o sentido de "por cliente" |
| 2 | Mover por menu | Existe | Nada | FATO (`frontend/src/components/traffic/leads/StageChanger.tsx:229`) |
| 3 | Mover por arrasto | Existe em parte | Existe no computador. No celular (abaixo de 720 px) o cartão não arrasta de propósito e só o menu muda a etapa (`frontend/src/components/traffic/leads/LeadsFunnel.tsx:67`). Se o dono quiser arrasto no toque, não existe | FATO |
| 4 | Gravar `AdsLeadStageEvent` uma vez | Existe em parte | Menu e arrasto usam o mesmo `PATCH`, e `aplicarMudanca` grava um evento por mudança e nenhum para etapa igual (`backend/src/modules/traffic/traffic.pipeline.ts:211-262`). Falta teste com banco que conte os eventos depois de menu e arrasto. Os testes de hoje cobrem o plano da mudança, não a contagem de linhas (`backend/src/modules/traffic/traffic.pipeline.test.ts:102`) | FATO para o código; INFERÊNCIA para "uma vez em todo caso", sem prova com banco |
| 5 | Chegar à Meta pelo caminho que já existe | Existe | Nada no código. A prova ponta a ponta com um cliente real e um dataset depende da V0 e de ambiente, fora desta tarefa | FATO para o código; INFERÊNCIA para o funcionamento em produção |
| 6 | Usuário de A não vê cartão de B (teste da 0.5b) | Existe em parte | A consulta e a mudança usam o `clientId` da rota. Existe teste de guarda de rota (`backend/src/middlewares/clientResourceGuard.test.ts:104-106` lista as rotas do funil) e de permissão (`backend/src/middlewares/access.test.ts:51-55`). Falta o teste com banco da 0.5b, que no roteiro depende da 0.25a (Postgres no CI) | FATO para o código e os testes citados; INFERÊNCIA para a falta de outro teste |
| 7 | Tela em 360 px e 1280 px (seção 9.3) | Existe em parte | O CSS tem a quebra em 719 px (`frontend/src/components/traffic/leads/LeadsFunnel.tsx:28`). Não abri a tela em 360 px nem em 1280 px, então não sei se passa na seção 9.3 | INFERÊNCIA |

Resumo do que falta de verdade para a Fase 5: (a) a decisão do dono sobre o que "por cliente" quer dizer e sobre o funil do CRM, (b) teste com banco de isolamento e de contagem de eventos, (c) conferência visual em 360 px e 1280 px, (d) se houver, a regra de arrasto no toque. INFERÊNCIA.

Dependência para a Fase 6: qualquer tarefa que use "etapa de lead" precisa saber de qual das três listas fala. Enquanto a decisão abaixo não sair, a tarefa de IA deve ler só `AdsLead.stage`, que tem lista fixa e testada. INFERÊNCIA.

## Decisão do dono

Pergunta: o funil do CRM reaproveita as etapas do Tráfego, ou o funil do Tráfego vira o funil único?

Esta decisão é do dono. O texto abaixo traz as duas opções e uma recomendação marcada. Não decide.

### Opção A: o funil do CRM reaproveita as etapas do Tráfego

O CRM passa a usar as mesmas 5 etapas (NOVO, CONTATO, QUALIFICADO, VENDA, DESQUALIFICADO), mas o `AdsLead` continua sendo a tabela do funil.

| Ponto | O que muda | Marca |
|---|---|---|
| Tabela | `Lead.stage` precisaria aceitar as 5 etapas ou ganhar um campo novo. Campo novo exige migração, que fica fora desta fase sem pedido à parte. Usar as 5 etapas no mesmo campo mistura com `LEAD`, `BUYER`, `RECURRING`, `VIP`, que o disparo e o cálculo de compras usam (`backend/src/modules/crm/broadcast.audience.ts:15`, `backend/src/modules/crm/orderStatus.ts:52`) | INFERÊNCIA |
| Tela | O CRM ganha um quadro novo ou o componente do Tráfego é reaproveitado com outra fonte de dados. O componente de hoje chama rotas de `/api/traffic/` (`frontend/src/components/traffic/leads/StageChanger.tsx:195`) | FATO para a rota; INFERÊNCIA para o custo |
| Retorno à Meta | Continua só para `AdsLead`. Contato do CRM sem formulário de anúncio não tem id de lead da Meta (`backend/src/modules/traffic/traffic.leadsMeta.ts:191` mostra a mensagem "Lead sem id da Meta") | FATO |
| Dois lugares com a mesma etapa | O lead de anúncio com venda já cria pedido e contato no CRM (`backend/src/modules/crm/adsLeadLink.ts:44-48`). Se o CRM também tem etapa, é preciso dizer qual manda quando as duas divergem | INFERÊNCIA |
| Custo | Menor mudança de tela, maior risco de dado misturado | INFERÊNCIA |

### Opção B: o funil do Tráfego vira o funil único

Uma só lista de etapas, um só histórico, uma só fila de envio. O CRM lê a etapa do funil em vez de ter a sua.

| Ponto | O que muda | Marca |
|---|---|---|
| Tabela | `AdsLead` e `AdsLeadStageEvent` seriam usados também por contato sem anúncio, ou o histórico passaria a apontar para `Lead`. As duas saídas exigem mudança de modelo e de migração. `AdsLead` tem chave composta (`clientId`, `id`) e id da Meta (`backend/prisma/schema.prisma:1603`) | FATO para a chave; INFERÊNCIA para o custo |
| Tela | O funil sai da aba Tráfego para um lugar comum. A aba Tráfego e o CRM passam a abrir o mesmo quadro. Permissões mudam: hoje o funil exige a área `traffic` (`backend/src/middlewares/access.test.ts:51-55`) | FATO para a permissão; INFERÊNCIA para o resto |
| Retorno à Meta | O envio fica como está, porque já nasce no funil. Contato sem id da Meta continua sem envio | FATO |
| Faixa de compras | `LEAD, BUYER, RECURRING, VIP` não some: continua como faixa de cliente, separada da etapa de venda. Só a palavra "etapa" passaria a ter um significado | INFERÊNCIA |
| Custo | Maior mudança, mas uma só verdade sobre a etapa. Ajuda a Fase 6, que lê etapa de lead | INFERÊNCIA |

### Recomendação (recomendação, não decisão)

Recomendação: começar pela Opção B em sentido estreito. A etapa do funil vive em `AdsLead`, que já tem lista fixa, histórico, fila para a Meta e testes. O CRM continua com a faixa de compras como está, com outro nome na tela para não confundir (por exemplo "Tipo de cliente"), e mostra a etapa do funil só como leitura quando o contato veio de um lead de anúncio (`crmLeadId`). Motivo: não precisa de migração agora, não mexe no que o disparo e o cálculo de compras usam, e evita um segundo funil sem retorno à Meta. Isto é INFERÊNCIA minha sobre custo e risco. O dono pode preferir outra.

Se o dono quiser funil para contato que não veio de anúncio, a Opção B pura ou a A passam a valer, e isso pede migração e pede nova ficha.

### Ligação com a D83 e com o gatilho da Fase 5

- D83 (`docs/DECISOES.md:101`): "Algum cliente usa hoje o funil de leads da aba Tráfego?". Está aberta, sem padrão, e a tarefa que depende dela espera. FATO.
- Sem a resposta da D83, este documento não diz se o funil do Tráfego tem uso. Uso real depende da V0 ou de consulta ao banco. FATO.
- Gatilho da Fase 5 (L1220): a V0 mostrar uso do funil da aba Tráfego por 30 dias, ou um cliente usar o CRM por 30 dias, o que vier primeiro. FATO do plano.
- Como a escolha muda com a D83: se a D83 vier "sim, usam", a Opção B estreita protege quem já usa e é a mais barata. Se vier "não, ninguém usa", a escolha fica livre e o dono pode preferir desenhar o funil único do zero. Se a V0 mostrar uso no CRM mas não no funil, a Opção A ganha peso. INFERÊNCIA.

### Pedido ao coordenador

A linha nova de decisão (escolha entre A e B) não foi escrita em `docs/DECISOES.md`, que está fora do escopo desta tarefa. Fica pedida no relatório de entrega.
