# Plano: funil de leads na aba Tráfego, com retorno para a Meta

Este documento descreve como o cliente vai classificar cada lead de formulário da Meta e como essa classificação volta para a Meta pela API de Conversões. O objetivo é que a Meta aprenda quem vira **lead qualificado e venda**, e não só quem preenche o formulário.

Decisões já tomadas (14/11/2026):

1. **Quem move os leads:** o cliente e a equipe GFB.
2. **Etapas:** fixas e iguais para todos. Nenhum cliente edita nome por enquanto.
3. **Venda:** pede valor (opcional), e esse valor vai para a Meta.

Fica separado do módulo CRM, que continua para infoproduto e e-commerce.

---

## 1. Etapas

| Ordem | Etapa | Cor | Evento enviado para a Meta |
|---|---|---|---|
| 1 | **Novo** | cinza | nenhum (o próprio lead já é o evento inicial da Meta) |
| 2 | **Em contato** | azul | `Contact` |
| 3 | **Qualificado** | verde | `QualifiedLead` (evento principal da otimização) |
| 4 | **Venda** | verde escuro | `Purchase`, com `value` e `currency` |
| — | **Desqualificado** | vermelho | `DisqualifiedLead`, com o motivo |

Regras:

- Todo lead entra como **Novo**, inclusive os 127 que já existem.
- É possível pular etapas (de Novo direto para Qualificado).
- **Desqualificado** pode ser marcado a partir de qualquer etapa e **exige um motivo**:
  - Não atende / sem resposta
  - Sem perfil
  - Sem orçamento
  - Duplicado
  - Dados falsos
  - Outro, com texto livre
- **Voltar uma etapa** é permitido, para corrigir um engano. O evento já enviado continua valendo na Meta e não é reenviado. O histórico mostra a correção.
- **Venda:**
  - abre uma janelinha pedindo o valor, opcional, com a moeda da conta de anúncios;
  - sem valor, envia `Purchase` sem `value`;
  - o valor pode ser corrigido depois, mas a Meta não recebe a correção.
- Os nomes ficam no código, num único lugar (`LEAD_STAGES`), para virarem configuráveis por cliente no futuro sem mudar o banco.

---

## 2. Banco de dados

Arquivo `backend/prisma/schema.prisma`, migration `ads_lead_pipeline`.

### 2.1 Colunas novas em `AdsLead` (`ads_leads`)

| Campo | Tipo | Observação |
|---|---|---|
| `stage` | String, padrão `"NOVO"` | `NOVO`, `CONTATO`, `QUALIFICADO`, `VENDA` ou `DESQUALIFICADO` |
| `stageChangedAt` | DateTime? | |
| `stageChangedBy` | String? | id do usuário |
| `disqualifyReason` | String? | código do motivo |
| `disqualifyNote` | String? | texto do "Outro" (até 300 caracteres) |
| `saleValue` | Decimal(14,2)? | |
| `saleCurrency` | String? | |

Índice novo: `@@index([clientId, stage, createdTime(sort: Desc)])`, para os filtros e as colunas do funil.

> A sincronização de leads (`jobLeads`) faz upsert. É **obrigatório** que o `update` dela não mexa nessas colunas. Teste específico na etapa 8.

### 2.2 Tabela nova `AdsLeadStageEvent` (`ads_lead_stage_events`): histórico e fila de envio

| Campo | Tipo | Observação |
|---|---|---|
| `id` | cuid | |
| `clientId`, `leadId` | String | |
| `fromStage`, `toStage` | String | |
| `userId` | String | quem mudou |
| `createdAt` | DateTime | |
| `metaEvent` | String? | `Contact`, `QualifiedLead`, `Purchase` ou `DisqualifiedLead`; null quando não envia |
| `metaStatus` | String | `NAO_ENVIA`, `PENDENTE`, `ENVIADO`, `ERRO` ou `IGNORADO` |
| `metaAttempts` | Int, padrão 0 | |
| `metaSentAt` | DateTime? | |
| `metaError` | String? | já sem token |
| `metaTraceId` | String? | `fbtrace_id` da resposta |
| `value`, `currency` | | cópia do momento, só para `Purchase` |

Índices: `@@index([clientId, leadId, createdAt])` e `@@index([metaStatus, createdAt])`.

**Cada evento da Meta é enviado no máximo uma vez por lead.** Antes de criar um `PENDENTE`, o sistema confere se já existe `ENVIADO` ou `PENDENTE` do mesmo `metaEvent` para esse lead. Se existir, grava `IGNORADO`.

### 2.3 Configuração por cliente: conjunto de dados (dataset)

O evento vai para um **conjunto de dados** (dataset, o antigo pixel) da Meta. Proposta:

- Campo novo em `Client`: `leadsDatasetId String?`.
- Token:
  - usar o `metaToken` do cliente (usuário de sistema), que já tem `ads_management` e `business_management`;
  - o usuário de sistema precisa ter acesso ao dataset no Gerenciador de Negócios;
  - se o cliente já tiver `client_pixels` com `capiToken`, usar esse token em vez do `metaToken`.
- Na tela **Configurações** do Tráfego, um seletor "Conjunto de dados para os leads", listado por `GET /{conta}/adspixels?fields=id,name`, mais um botão **Testar envio**.

Sem dataset configurado, o funil funciona normalmente e os eventos ficam com `metaStatus = NAO_ENVIA`. A tela mostra um aviso: "Classificação não está indo para a Meta: escolha o conjunto de dados".

---

## 3. Backend

Novo arquivo `backend/src/modules/traffic/traffic.pipeline.ts`, com as rotas em `traffic.routes.ts`. Tudo já passa pelo `access.ts` com a área `traffic`.

### 3.1 Rotas

| Rota | O que faz |
|---|---|
| `GET /api/traffic/:clientId/leads` (já existe) | ganha o filtro `etapa=` e passa a devolver `etapa`, `etapa_em`, `etapa_por`, `motivo` e `valor_venda` |
| `GET /api/traffic/:clientId/leads/funil` | contagem por etapa no período e nos filtros atuais, mais até 50 cartões por coluna (paginação por coluna) |
| `PATCH /api/traffic/:clientId/leads/:leadId/etapa` | body `{ etapa, motivo?, nota?, valor? }`; valida, grava o lead e o histórico na mesma transação, coloca o envio na fila |
| `GET /api/traffic/:clientId/leads/:leadId` (já existe) | ganha o `historico` (lista de `AdsLeadStageEvent`) |
| `GET /api/traffic/:clientId/leads.csv` (já existe) | ganha as colunas Etapa, Motivo, Valor da venda e Data da etapa |
| `POST /api/traffic/:clientId/leads/etapas` | mudança em lote: até 100 ids, mesma etapa (ex.: marcar 10 como "Em contato") |
| `GET/PUT /api/traffic/:clientId/leads-dataset` | ler e escolher o dataset |
| `POST /api/traffic/:clientId/leads-dataset/teste` | envia 1 evento com `test_event_code` para conferir |

### 3.2 Permissões

- **Podem mudar a etapa:** OWNER e ADMIN; GESTOR, CLIENT e COLLABORATOR com a área `traffic` liberada no cliente.
- **CLIENT_ATTENDANT:** pode mudar a etapa (é quem atende o lead), mas não pode escolher o dataset.
- **Escolher o dataset:** só OWNER, ADMIN e GESTOR.
- Limite de pedidos: no máximo 60 mudanças por minuto por usuário.

### 3.3 Validação de `PATCH .../etapa`

1. O lead existe e é do cliente.
2. `etapa` está na lista fixa.
3. `DESQUALIFICADO` exige `motivo`; `OUTRO` exige `nota`.
4. `valor` só é aceito com `VENDA`: número ≥ 0 com até 2 casas decimais.
5. Mesma etapa de antes → responde 200 sem gravar nada.

---

## 4. Envio para a Meta (API de Conversões, integração de CRM)

### 4.1 Chamada

```
POST https://graph.facebook.com/{versão}/{dataset_id}/events
{
  "data": [{
    "event_name": "QualifiedLead",
    "event_time": 1794680000,                    // momento da mudança de etapa (segundos)
    "action_source": "system_generated",
    "user_data": {
      "lead_id": 1234567890123456,               // AdsLead.id (o leadgen_id da Meta)
      "em": ["<sha256 do e-mail normalizado>"],  // opcional, ajuda a casar
      "ph": ["<sha256 do telefone só dígitos com DDI>"]
    },
    "custom_data": {
      "event_source": "crm",
      "lead_event_source": "GFB Growth OS",
      "value": 1500.00, "currency": "BRL"        // só no Purchase com valor
    },
    "event_id": "<AdsLeadStageEvent.id>"          // evita duplicar na Meta se reenviar
  }],
  "test_event_code": "TEST123"                    // só no botão de teste
}
```

Detalhes:

- **`lead_id`** é o que liga o evento ao anúncio. Todos os leads de formulário já têm esse id.
- **`event_time`** deve ser o momento da mudança. A Meta recusa eventos com mais de 7 dias, então os envios pendentes há mais de 6 dias viram `ERRO` com o aviso "passou do prazo da Meta".
- **E-mail e telefone** saem com hash SHA-256 depois de normalizados: minúsculas e sem espaços no e-mail; só dígitos e DDI 55 no telefone. O valor sem hash nunca sai do servidor.
- **`DisqualifiedLead`** não é um evento padrão da Meta. Vai como evento personalizado, e o motivo vai em `custom_data.motivo`. Ele serve para relatório; a otimização usa `QualifiedLead` ou `Purchase`.

### 4.2 Fila (`traffic.pipeline.ts`, mesmo padrão dos agendadores atuais)

1. O `PATCH` grava o evento como `PENDENTE` e tenta enviar **na hora**, em segundo plano, sem segurar a resposta da tela.
2. Um `setInterval` de 1 min pega os `PENDENTE` e `ERRO` com menos de 5 tentativas e reenvia.
   - Espera entre tentativas: 1, 5, 15 e 60 min.
   - Agrupa até 50 eventos por chamada e por dataset.
3. Erros que não adianta repetir: token inválido, sem permissão no dataset, evento com mais de 7 dias. Esses viram `ERRO` final e aparecem na tela Status.
4. Na resposta, guardar `events_received` e `fbtrace_id`.

### 4.3 Tela Status (já existe)

- Novo cartão **"Retorno para a Meta"**:
  - eventos enviados nos últimos 7 dias, por tipo;
  - pendentes e erros, com o motivo;
  - dataset em uso;
  - último envio.
- Alerta no **"Atenção agora"** quando houver eventos com erro há mais de 24 h, ou dataset não configurado num cliente com leads.

---

## 5. Frontend

Arquivos em `frontend/src/components/traffic/leads/` e `TrafficLeads.tsx`.

### 5.1 Lista (o que já existe, com a etapa)

- Coluna nova **Etapa**, logo depois do Nome: etiqueta colorida (`StageBadge`).
- Ao clicar, abre um menu com as 5 etapas:
  - **Desqualificado** abre uma janelinha de motivo;
  - **Venda** abre uma janelinha de valor.
- A troca aparece na hora, antes da resposta do servidor. Se der erro, volta ao que era e mostra um aviso.
- **Seleção em lote:** caixa de seleção em cada linha mais a barra "Mover 8 selecionados para…".
- **Filtro de etapa** junto dos filtros atuais (Formulário e Campanha), com contagem: "Novo (12)".
- **Celular:** a etiqueta fica no cartão e abre o menu como folha que sobe da parte de baixo da tela.

### 5.2 Funil (nova visão)

- Botões **Lista | Funil** no topo da aba. A escolha fica guardada no navegador.
- Cinco colunas, uma por etapa:
  - no topo de cada coluna, a contagem e, na coluna Venda, a soma dos valores;
  - cada cartão mostra nome, data, campanha e conjunto, e o tempo naquela etapa ("há 2 dias").
- **Arrastar** o cartão para outra coluna muda a etapa, com as mesmas janelinhas de motivo e valor.
- Teclado e leitor de tela: cada cartão tem também o menu "Mover para…". Arrastar não é o único jeito.
- **Celular:** as colunas viram abas horizontais (uma etapa por vez) e o cartão usa o menu "Mover para…".

### 5.3 Detalhe do lead (já existe)

- No topo, a etapa atual com o mesmo menu.
- Seção **Histórico**: "14/11 15:32 · Ana · Novo → Qualificado · enviado para a Meta ✅".
  - Pendente: ⏳.
  - Erro: ⚠️, com o motivo.

### 5.4 Números novos (depois que houver dados)

No Tráfego, ao lado do CPL, aparecem:

- **Custo por lead qualificado** = investimento ÷ leads que chegaram a Qualificado ou Venda;
- **Taxa de qualificação** = qualificados ÷ leads.

Os dois aparecem por campanha, conjunto e anúncio, sempre como razão das somas. O período conta pela **data do lead**, não pela data da mudança de etapa.

---

## 6. Configuração que você faz na Meta (por cliente)

1. No **Gerenciador de Eventos**, use o dataset que o cliente já tem (pixel do site) ou crie um "Conjunto de dados" só para CRM.
2. Em **Configurações do negócio → Fontes de dados → Conjuntos de dados**, dê ao **usuário de sistema** do token acesso a esse dataset.
3. No painel, em Tráfego → Configurações, escolha o dataset e clique em **Testar envio**. O evento de teste aparece em segundos na aba "Testar eventos" do Gerenciador de Eventos.
4. **Otimização "Leads de conversão" (opcional):**
   - nas campanhas de cadastro, mude a meta de desempenho do conjunto para "Maximizar o número de leads de conversão" e escolha a etapa `QualifiedLead`;
   - a Meta pede volume mínimo de leads e eventos por mês e envio frequente para isso funcionar;
   - clientes pequenos usam primeiro só o relatório.

---

## 7. Ordem de trabalho

| Bloco | Conteúdo | Esforço |
|---|---|---|
| A | Banco (2.1, 2.2, 2.3) + `PATCH` de etapa + histórico + filtro na lista | 1 dia |
| B | Etiqueta e menu na lista, janelinhas de motivo e valor, seleção em lote, detalhe com histórico | 1 dia |
| C | Envio para a Meta: fila, normalização e hash, botão de teste, seletor de dataset, cartão no Status | 1 dia |
| D | Visão Funil (colunas, arrastar, celular) | 1 dia |
| E | Custo por lead qualificado e taxa de qualificação nas telas e no CSV | meio dia |

O bloco A + B já entrega valor sozinho: o cliente classifica e você enxerga. O C liga o retorno para a Meta.

---

## 8. Testes

### Unitários

- Transições:
  - todas as combinações;
  - Desqualificado sem motivo → 400;
  - Venda com valor negativo → 400;
  - mesma etapa → nada é gravado.
- Envio único: Novo → Qualificado → Contato → Qualificado gera **um** `QualifiedLead` só.
- Normalização e hash:
  - e-mail com maiúsculas e espaços;
  - telefone com máscara, sem DDI e com DDI.
- Montagem do corpo da Meta: `lead_id` numérico, `event_time` em segundos, `value` só no `Purchase`.
- **A sincronização de leads não apaga etapa, motivo nem valor:** rodar o upsert de `jobLeads` sobre um lead já classificado e conferir que nada mudou.
- Prazo de 7 dias: pendente antigo vira `ERRO` final sem chamar a Meta.

### Em produção (cliente de teste)

1. Escolher o dataset e usar **Testar envio**. O evento aparece em "Testar eventos".
2. Mover um lead real para Qualificado. Em até 1 min, o evento aparece no Gerenciador de Eventos (aba Visão geral, evento `QualifiedLead`, origem "CRM").
3. Venda com R$ 100. `Purchase` chega com o valor.
4. Desqualificar com motivo. O evento personalizado chega e o histórico mostra ✅.
5. Revogar o acesso do usuário de sistema ao dataset → erro aparece no Status e no histórico, sem ficar repetindo sem parar.
