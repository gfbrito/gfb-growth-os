# Margem por cliente

PROVISÓRIO: rascunho para o dono revisar; nenhum valor aqui foi medido.

Tarefa C9 do plano mestre (L986). Este documento descreve a página (hoje, uma planilha) de margem por cliente. Nenhum código muda e nenhum valor em reais está escrito: todo valor fica "a preencher", com a decisão que o traz. Todo número é SUPOSIÇÃO até a V0 e a 6.12.

Como ler as marcas:

- FATO: conferi lendo o arquivo citado no `main`.
- SUPOSIÇÃO: número ou regra que ainda não foi medida.

## Colunas da página

Uma linha por cliente e por mês. A página é só de leitura e exporta CSV (L499).

| Coluna | Para que serve | Valor |
|---|---|---|
| cliente | quem paga | texto |
| mês | período da linha (AAAA-MM) | texto |
| preço cobrado | o que a agência cobrou do cliente no mês | a preencher (D98 para a automação de Instagram) |
| custo Meta | tarifa de mensagem de WhatsApp da Meta que a agência absorve, se a D78 ficar como o plano recomenda | a preencher (6.12) |
| custo IA | uso de IA do cliente no mês, dentro da franquia da D78 | a preencher (6.12) |
| horas de montagem | horas para montar as automações do cliente (L917) | número, anotado à mão desde a IG.10a |
| horas de suporte | horas de atendimento do cliente (L917, L1112) | número, vem do registro de chamados da 1C.10b |
| margem | preço cobrado menos custos diretos, ver Regras | a preencher (D80, D80b) |
| automações ativas | quantas automações do cliente estão ligadas no mês | número |
| Directs no mês | mensagens de Direct do Instagram enviadas no mês | número |
| mensagens WhatsApp por categoria | contagem no mês por categoria da Meta: marketing, utilidade, autenticação, serviço | quatro números |
| renovou no mês | o cliente venceu e renovou? (L589) | sim, não ou sem vencimento no mês |

Cabeçalho CSV exato:

```
cliente,mes,preco_cobrado,custo_meta,custo_ia,horas_montagem,horas_suporte,margem,automacoes_ativas,directs_no_mes,mensagens_whatsapp_por_categoria,renovou_no_mes
```

## De onde vem cada número

| Coluna | Fonte hoje | Marca |
|---|---|---|
| cliente | `backend/prisma/schema.prisma` (modelo `Client`) | FATO |
| mês | calculado na página; não precisa de fonte | FATO |
| preço cobrado | não existe ainda; vem da pista H (mensalidade por cliente, L589) e da D98 | FATO |
| custo Meta | não existe ainda; vem da C1 (tabela de preços) e da 6.12. O `spend` de `AdsInsightDaily` em `backend/prisma/schema.prisma` é verba de anúncio, não tarifa de mensagem | FATO |
| custo IA | não existe ainda; vem da 6.12. Nenhuma tabela guarda uso de IA por cliente | FATO |
| horas de montagem | não existe ainda; vem da IG.10a | FATO |
| horas de suporte | não existe ainda; vem da 1C.10b. O campo `timeSpentMinutes` de `Task` em `backend/prisma/schema.prisma` mede tarefa, não chamado de cliente | FATO |
| margem | conta feita na página com as colunas acima | SUPOSIÇÃO |
| automações ativas | `isActive` de `AutomationRule` em `backend/prisma/schema.prisma`, contado por `clientId` | FATO |
| Directs no mês | não existe ainda; vem da IG.10a | FATO |
| mensagens WhatsApp por categoria | a fila `WhatsAppOutbox` em `backend/prisma/schema.prisma` conta envios por cliente, mas não guarda a categoria da Meta; a categoria vem da C1 | FATO |
| renovou no mês | não existe ainda; vem da pista H (L589) | FATO |

Referência de exportação em CSV já existente no código, para a página nova seguir o mesmo molde: `backend/src/modules/traffic/traffic.routes.ts`.

## Regras

1. Margem sem mão de obra: preço cobrado menos custo Meta menos custo IA. É o único cálculo da v1 da página. O rótulo na tela é "margem sem mão de obra", porque as horas não têm valor (D80 e D80b sem valor, regra do plano, L1598).
2. Margem prevista abaixo de 50% com a franquia da D78: a franquia diminui ou o preço sobe antes de oferecer o serviço ao cliente (L986).
3. Todo número é SUPOSIÇÃO até a V0 e a 6.12. A página mostra a marca ao lado de cada valor.
4. Horas de montagem e de suporte aparecem como horas. Não viram reais enquanto a D80b não tiver valor.
5. "Sem base" na coluna de renovação até 3 renovações medidas (L589).

## Teto de clientes

Regra do plano (L499): teto de clientes ativos na v1 é o que cabe nas horas da D109 com 20% de folga, medido por esta página.

- Horas disponíveis: as da D109 (padrão do plano: 1 h de aprovação por semana). Horas de montagem e de suporte desta página mostram quanto cada cliente consome.
- Cliente que passa do teto: escolha escrita do MASTER_AGENCY: cobrar a montagem à parte, abrir o autoatendimento (D96 = c) ou recusar.
- Nenhum cliente entra sem o contrato da H.1.

## Ponto de equilíbrio e opção 0

Ponto de equilíbrio da v1: quantos clientes e quantos meses pagam o custo fixo do serviço. Os valores ficam "a preencher" na D80b; o custo do VPS e da cópia externa fica "a preencher" na D80. Sem esses dois, a página não calcula o ponto de equilíbrio (L589, L1598).

Opção 0: manter o ManyChat e construir só o IG-B. A página deve permitir comparar a margem da v1 com esta opção. O preço do ManyChat vem da leitura datada do item 4 do portão comercial (L917), a preencher.

## Decisões provisórias

- DECISAO PROVISÓRIA: D78 = agência absorve o número dela e a IA com franquia por cliente; cliente paga a Meta direto (recomendação do plano, L1596 e DECISOES.md).
- DECISAO PROVISÓRIA: D96 = (a) serviço gerido pela agência (recomendação do plano, L1487).
- DECISAO PROVISÓRIA: D80 e D80b = sem valor; a página mostra só custo direto e o rótulo "margem sem mão de obra" (regra do próprio plano, L1598).

A D98 (preço de partida da automação de Instagram e quem cobra) não tem valor no plano. Enquanto ela estiver aberta, a coluna preço cobrado fica "a preencher".

## O que falta

- Valor de preço cobrado: D98.
- Custo mensal do VPS e da cópia externa: D80. Valores do ponto de equilíbrio: D80b.
- Custo Meta e custo IA por cliente: 6.12 e C1.
- Horas de montagem e Directs no mês: IG.10a.
- Horas de suporte: registro de chamados da 1C.10b.
- Medição real: V0. Até lá, nada aqui é número medido.
- Linha nova no `docs/DECISOES.md`: pedido ao coordenador, pois o arquivo é da leva 16.
- Revisão do dono da planilha, antes da V3.13.
