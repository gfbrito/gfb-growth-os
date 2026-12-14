# Adendo 4.0: o WhatsApp no motor único da IG.0

PROVISÓRIO: rascunho para o dono aprovar antes de qualquer migração da Fase 4 (L1187).

Nenhuma tarefa da Fase 4 abre por causa deste documento. Ele só diz o que o WhatsApp acrescenta ao motor descrito em `docs/PLANO_AUTOMACOES_INSTAGRAM.md` (a IG.0) e não repete o que já está lá: aponta para a seção certa.

Como ler:

- Fonte: `/root/auditorias/growthos-plano-mestre-20261212.md`. `L<n>` é a linha dele. Vale a emenda mais nova (3.04 sobre 3.03, 3.03 sobre 3.01).
- FATO: conferido no código do `main` (commit `c274ec7`), com arquivo e linha. INFERÊNCIA: dedução sem prova. PROPOSTA: desenho deste adendo, que o dono aprova ou muda.
- "IG.0 seção N" e "IG.0 (letra)" apontam para `docs/PLANO_AUTOMACOES_INSTAGRAM.md`.
- Rótulos de tela citados aqui são nomes de trabalho. O texto final passa pela 9.3 quando a tela existir e segue o glossário da IG.0 (b2).
- Nenhum número aqui foi medido. Esforços são do plano e são estimativas.

## O que este adendo acrescenta à IG.0

Com a Fase IG, a Fase 4 deixa de construir o motor e passa a ligar o WhatsApp a ele (L1168-1181). O que vem pronto da Fase IG fica como está:

| Peça | Onde está descrita | Quem constrói |
|---|---|---|
| Entrada, motor e filas, em uma página | IG.0 seção 1 | IG.2, IG.3 |
| Tabelas do motor (`automation_flows`, `automation_runs`, `automation_run_steps`) | IG.0 seção 2.2 | IG.3 (absorve 4.1, 4.2 e 4.5) |
| Contato do canal e dono da execução | IG.0 (h) | IG.4 |
| Fila por canal atrás da porta `OutboundQueue` | IG.0 (i), (q) e (r) | IG.3, IG.6 |
| Chave do passo | IG.0 L463 (seção 5) | IG.3 |
| Simulação, tetos por contato, parada por descadastro e por resposta da equipe | IG.0 L468 (seção 5) | IG.8 |
| Telas, histórico por pessoa | IG.0 (b) | IG.9 |
| Mapa de falhas do Instagram | IG.0 seção 7 | IG.5 a IG.8 |

O que o WhatsApp acrescenta, e é o assunto deste adendo:

1. Gatilhos do CRM e do WhatsApp (4.3).
2. Passos que só o WhatsApp e o CRM têm: enviar texto pela `whatsapp_outbox`, mover etapa, criar tarefa (4.4).
3. Condições do WhatsApp (4.9, só na 4B).
4. Paradas por compra e por mudança de etapa (4.7) e tetos por lead, por fluxo e por chip (4.8).
5. Janela de 24 h e modelo no número oficial (4.10, só na 4B).
6. A regra do chip não oficial (D31).
7. O mapa de falhas próprio do WhatsApp.

FATO sobre o ponto de partida:

- A tela de automações de hoje é uma casca: `AutomationRule` só tem gatilho, chave, atraso, texto e contadores (`backend/prisma/schema.prisma:478-493`), e só `backend/src/modules/crm/crm.controller.ts` lê e grava a tabela (`:533`, `:561`, `:572`); fora dele, só `backend/src/middlewares/clientResourceGuard.ts:46` lê o `clientId` da regra para checar o acesso. Nenhum executor lê a regra.
- O núcleo puro do motor já existe em `backend/src/modules/automations/` (IG.0 seção 2.4): `decideNext` em `backend/src/modules/automations/engine.ts`, grafo com 10 tipos de nó em `backend/src/modules/automations/graph.ts:8-19`, chave do passo em `backend/src/modules/automations/stepKey.ts`.
- O grafo só aceita gatilho de comentário (`backend/src/modules/automations/graph.ts:77`). Os gatilhos do WhatsApp entram como tipos novos.
- A fila do WhatsApp já existe, com chave única `@@unique([sourceType, sourceId, recipient])` (`backend/prisma/schema.prisma:700`) e os estados PENDING, SENDING, RETRY, SENT, FAILED, NOT_SENT, SKIPPED e CANCELED (`backend/prisma/schema.prisma:688`). Hoje o código grava quatro tipos de origem: LAUNCH_MESSAGE, LAUNCH_INBOX, CHAT e CRM_BROADCAST (`backend/src/modules/whatsapp/sendGate.ts:134-139`; o CRM_BROADCAST vem de `backend/src/modules/crm/crm.broadcasts.ts:32` e a linha nasce em `backend/src/modules/crm/crm.broadcasts.ts:231`). O comentário do schema ainda lista só os três primeiros (`backend/prisma/schema.prisma:675`).
- O WhatsApp só fala com EvoGo e Evolution: `GatewayProvider = "evogo" | "evolution"` (`backend/src/modules/whatsapp/gateway.ts:23`). Não há envio pela API oficial no código.

## Gatilhos

Todo gatilho do CRM entra no motor por `emitTrigger(tx, {clientId, channelAccountId, channelContactId, tipo, payload, occurredAt, triggerKey})` (IG.3 (c), L901). O gatilho cria ou acha o `channel_contact` pelo telefone do lead e pela conta que o fluxo declara ao publicar (L1205). A `triggerKey` impede duas execuções do mesmo evento, pelo único `(flow_id, trigger_key)` da IG.3 (a).

| Gatilho | O que dispara | Chave do evento (PROPOSTA) | Quem constrói | Da IG.0 | Chip não oficial (D31) |
|---|---|---|---|---|---|
| Lead criado | lead novo no cliente, pela `leadIntake` | `lead-criado:<leadId>` | 4.3 | IG.0 3.02 (a) | recusado na publicação |
| Etapa mudou | `ads_leads.stage` muda (L461) | `etapa:<leadId>:<stageChangedAt>` | 4.3 | IG.0 (h), alvo do lead | recusado na publicação |
| Etiqueta aplicada | etiqueta posta no contato do canal | `etiqueta:<contactId>:<etiqueta>:<data>` | 4.3, sobre a ação de etiqueta da IG.7 | IG.0 seção 2.1 (`channel_contacts`) | só age se a pessoa escreveu nas últimas 24 h |
| Mensagem recebida | item novo de WhatsApp no ciclo de entrada | `inbound_items.id` | 4.3, sobre o ciclo da IG.2 | IG.0 (w) | permitido: a pessoa acabou de escrever |
| Sem resposta há N horas | a pessoa não escreveu há N horas depois do último envio | `sem-resposta:<runId>:<N>` | 4.3 | IG.0 seção 2.1 (`last_inbound_at`) | só com N menor que 24 |
| Aniversário | varredura diária com chave por ano | `aniversario:<leadId>:<ano>` | 4.3, quando voltar (fora agora, D33 provisória) | nenhuma | recusado na publicação |

FATO e INFERÊNCIA por gatilho:

- Etapa: FATO, as etapas são NOVO, CONTATO, QUALIFICADO, VENDA e DESQUALIFICADO (`backend/prisma/schema.prisma:1645-1646`), mudadas por `backend/src/modules/traffic/traffic.pipeline.ts`. INFERÊNCIA: o gancho do gatilho fica nesse arquivo, depois do commit da mudança.
- Sem resposta: FATO, a busca por `lastInboundAt` em `backend/src` e em `backend/prisma/schema.prisma` volta zero; a data da última mensagem ainda não existe. O gatilho depende da 1.7 (`last_inbound_at` no contato, IG.3).
- Aniversário: FATO, `checkBirthdayLeads` só lista os aniversariantes do dia e devolve JSON (`backend/src/modules/crm/crm.controller.ts:577-630`); o comentário de `:581` promete anti-duplicação no ano, e o código não grava nada. A 4.3 corrige o comentário ou faz a chave anual (L2691) quando o aniversário voltar.
- Lead criado e etapa: L461 diz que gatilho sobre o CRM espera a decisão de reativar o CRM. PROPOSTA: na 4A, "lead" é o lead do anúncio (`ads_leads`) e o que entrar pela `leadIntake`.

## Passos

O grafo publicado segue `backend/src/modules/automations/graph.ts` (IG.0 L661). Tipo novo de nó exige `schemaVersion` novo e conversor com teste (IG.0 L661).

| Passo | O que faz no WhatsApp | Quem constrói | Da IG.0 |
|---|---|---|---|
| Enviar texto | grava uma linha na `whatsapp_outbox` com `sourceType = AUTOMATION` e `sourceId` = chave do passo; o passo fica aguardando até a linha chegar a estado final | 4.4 | IG.0 (i) e IG.0 L463; nó `mensagem` da seção 2.4 |
| Mover etapa | muda `ads_leads.stage` pelo mesmo caminho da tela | 4.4 | nenhuma |
| Criar tarefa | abre tarefa para a equipe do cliente | 4.4 | nenhuma |
| Esperar | tempo fixo; não ocupa o ciclo | IG.7 | nó `espera` da seção 2.4 |
| Etiqueta | põe ou tira etiqueta no contato do canal | IG.7 | nó `etiqueta` da seção 2.4 |
| Passar para humano | para a execução e avisa a equipe | IG.7 | nó `humano` da seção 2.4 |
| Enviar modelo | modelo aprovado fora da janela no número oficial | 4.10 (4B) | nenhuma |

Detalhes:

- Chave: o plano escreve `runId:passo:ciclo` (L1172). FATO: a única fonte da chave é `stepKey`, no formato `<clientId>:<runId>:<nodeId>:<passagem>`, com passagem de 1 a 3 (`backend/src/modules/automations/stepKey.ts`). O `sourceId` da linha é esse valor. Repetir o passo dá a mesma chave, e a chave única da fila (`backend/prisma/schema.prisma:700`) recusa a segunda linha.
- FATO: tipo de origem fora da tabela de horários respeita a janela 08h-21h (`backend/src/modules/whatsapp/sendGate.ts:134-143`). INFERÊNCIA: `AUTOMATION` já nasce dentro do horário sem mudar o portão.
- Mover etapa, PROPOSTA: o passo só aceita NOVO, CONTATO e QUALIFICADO. VENDA pede valor e manda evento de compra para a Meta (`backend/src/modules/traffic/traffic.pipeline.ts:2-3`, envio em traffic.leadsMeta.ts), e DESQUALIFICADO pede motivo; os dois ficam com a pessoa.
- Criar tarefa, INFERÊNCIA: reaproveita `ensureSystemTask` (`backend/src/modules/tasks/systemTasks.service.ts:22`), que já evita tarefa repetida pela origem.
- Mover etapa e criar tarefa entram como portas registradas (IG.3, regra de import da rodada 2): o motor não importa `traffic` nem `tasks`.
- Botões e pedir dado (IG.7) ficam fora do WhatsApp na 4A. PROPOSTA: a `ChannelPolicy` do WhatsApp recusa esses nós na publicação.
- Esperar até o horário comercial (L1191) fica como está no portão: a linha segura até 08h05.

## Condições

As condições do WhatsApp são da 4.9, que fica na 4B (D32). Na 4A valem só as condições que a IG.7 já traz.

| Condição | Lida de | Quem constrói | Da IG.0 |
|---|---|---|---|
| Etiqueta | contato do canal | IG.7 | nó `condicao` da seção 2.4 |
| Campo | contato do canal | IG.7 | nó `condicao` da seção 2.4 |
| Etapa | `ads_leads.stage` | 4.9 (4B) | IG.0 (h), alvo do lead |
| Origem | origem do lead ou `ref` do contato | 4.9 (4B) | IG.0 (b2), "Origem do link" |
| Horário | hora de Brasília no momento do passo | 4.9 (4B) | nenhuma |
| Janela aberta | `windowFor(contato, conta, agora)` | 4.9 e 4.10 (4B) | IG.3 (d) e IG.0 seção 2.1 (`ChannelPolicy`) |
| Pediu para sair | supressão do contato | 4.9 (4B) | IG.0 seção 2.1 (`contact_suppressions`) |
| Já recebeu este fluxo | execução anterior do mesmo fluxo e contato | 4.9 (4B) | IG.0 (h) |

Duas checagens não são condição de fluxo e valem sempre, na 4A e na 4B: descadastro e janela. FATO: o portão de hoje já pula contato com opt-out (`backend/src/modules/whatsapp/sendGate.ts:161`). Os tetos da seção seguinte também valem sempre.

## Paradas e limites

Paradas (cancelam as linhas abertas da execução pela `cancelOpenFor`, IG.0 (i)):

| Parada | O que acontece | Alcance | Quem constrói |
|---|---|---|---|
| Lead respondeu | a execução para de vez; voltar é ação do atendente (D29) | `automacao` | 4.7 |
| Equipe respondeu | pausa de 12 h (D93) | `automacao` | IG.8 |
| Pediu para sair | supressão na mesma transação e cancelamento | `todos` | IG.8, com a 1.10 |
| Mudou de etapa | a execução para, salvo quando a mudança é o próprio gatilho do fluxo | `automacao` | 4.7 |
| Comprou | etapa VENDA: para toda execução do lead, em todas as contas do cliente | `automacao` | 4.7 |
| Lead apagado (LGPD) | execuções canceladas | `todos` | IG.4 |

PROPOSTA sobre "lead respondeu": resposta a um passo que espera resposta (botões ou pedir dado, quando existirem no WhatsApp) é entrada do passo e não para a execução. Qualquer outra mensagem da pessoa durante a execução para. FATO: o motor já tem o estado terminal `parada` com motivo (`backend/src/modules/automations/engine.ts:12-21`).

Limites:

| Limite | Valor | Onde conta | Quem constrói |
|---|---|---|---|
| Por lead por semana | 3 mensagens automáticas, igual para todos os clientes (D30) | linhas `AUTOMATION` em SENDING ou SENT do contato nos últimos 7 dias, em todos os fluxos e chips do cliente | 4.8 |
| Por contato por dia | o da IG.8 | IG.8 | IG.8 |
| Por fluxo por dia | escrito por quem publica, nunca acima do teto do chip | linhas `AUTOMATION` do fluxo no dia de Brasília | 4.8 |
| Por chip por dia | o teto do chip que já existe | FATO: `dailySendCap`, padrão 50 (`backend/prisma/schema.prisma:615`), reservado no portão (`backend/src/modules/whatsapp/sendGate.ts:1-16`) | 4.8 |
| Pausa por falha | mais de 20% de falha na última hora, com 20 ou mais envios (D93) | por conta | IG.8 |

PROPOSTA: teto do lead atingido para a execução; teto do fluxo atingido segura a execução até o dia seguinte. O teto do lead é a proteção da pessoa e não deve virar fila; o teto do fluxo é proteção do chip e pode esperar.

## Janela e modelo no número oficial

Esta seção é da 4.10, que fica na 4B (D32).

- FATO: não há envio pela API oficial (`backend/src/modules/whatsapp/gateway.ts:23`). A janela de 24 h e os modelos vêm da 1B.9 e da 1B.10.
- A `windowFor(contato, conta, agora)` do WhatsApp (IG.3 (d)) diz se a janela está aberta. No número oficial, aberta quer dizer que a pessoa escreveu há menos de 24 h. FATO: a porta local já tem essa forma e a janela de 24 h do Instagram (`backend/src/modules/automations/policy.ts:31-40`).
- Dentro da janela: texto livre. Fora: só modelo aprovado. Sem modelo: o passo fica SKIPPED, "pulado, sem modelo", sem chamar o provedor; a execução segue ou para conforme o passo (PROPOSTA: o padrão é parar).
- Nunca sai texto livre fora da janela em número oficial. A janela é conferida duas vezes: pelo motor, antes de gravar a linha, e pelo portão da 1B.10, na hora do envio, porque a janela pode fechar com a linha na fila. As bordas 23h59, 24h00 e 24h10 da 1B.10 rodam contra a `windowFor` do WhatsApp.
- PROPOSTA para a 4A: fluxo em número oficial é recusado na publicação até a 4.10 existir.
- Chip não oficial (D31): a regra das 24 h vale também na EvoGo e na Evolution, por escolha nossa e não da Meta (L1206). A automação só age se a pessoa escreveu nas últimas 24 h e nunca manda para lista fria. Fora disso, o passo fica SKIPPED, "pulado, janela fechada", e a execução para.

## Estados da execução

O plano fixa seis estados (L1204). FATO: o código de hoje tem cinco, com outros nomes (`backend/src/modules/automations/engine.ts:21`).

| Estado (plano) | Estado no código | Quando, no WhatsApp |
|---|---|---|
| ATIVA | `nova` | criada pelo gatilho ou rodando passos sem envio |
| AGUARDANDO | `esperando` | passo de espera, linha da fila sem estado final, chip parado, teto do fluxo |
| PAUSADA | nenhum | freio geral, chave do canal, cliente pausado, equipe respondeu (12 h) |
| CONCLUÍDA | `concluida` | chegou ao nó `fim` |
| PARADA (com motivo) | `parada` e `humano` | lead respondeu, pediu para sair, comprou, mudou de etapa, teto do lead, número recusado, passou para humano |
| FALHOU | nenhum | erro do motor que não é do destinatário nem do chip |

INFERÊNCIA: a IG.3b acrescenta PAUSADA e FALHOU ao código antes da 4.2 ligar o WhatsApp; este adendo não muda `engine.ts`.

Regras:

- Uma execução ativa por `(fluxo, channel_contact)` (IG.0 (h)). Reentrada só depois de CONCLUÍDA ou PARADA, se o fluxo permitir, com intervalo mínimo (L1205).
- Fluxo editado: a execução segue na versão em que entrou (IG.3).
- Depois de PARADA por "lead respondeu", a volta é do atendente. INFERÊNCIA: a ação "iniciar fluxo para o lead" é da v2 (IG.0 (x)); até lá, a pessoa só volta a um fluxo por um gatilho novo.

## Mapa de falhas

Complementa o mapa do Instagram (IG.0 seção 7). Falhas que são iguais nos dois canais (freio, handler de fim de linha, laço no grafo) não se repetem aqui.

| Falha | O que o motor faz | O que a tela mostra (rótulo, sem texto final) |
|---|---|---|
| Chip desconectado | a linha segura e a execução fica AGUARDANDO; depois de 6 h a linha vira NOT_SENT e o passo decide entre pular e parar (padrão: parar). FATO: `backend/src/modules/whatsapp/sendGate.ts:160` e `:32` | "Chip desconectado" |
| Chip em quarentena | igual ao chip desconectado; a quarentena só sai por decisão humana e abre tarefa de sistema. FATO: `backend/src/modules/whatsapp/sendGate.ts:159`, `backend/src/modules/whatsapp/chipStatus.job.ts:8`, `backend/src/modules/whatsapp/outbox.executor.ts:229-235` | "Chip em quarentena" |
| Número recusado | NOT_SENT sem contar falha no chip (0.8); a execução para e o contato fica marcado. FATO: `backend/src/modules/whatsapp/outbox.executor.ts:64`, atrás de `PROVIDER_ERROR_CLASSES_ENABLED` | "Número recusado" |
| Janela fechada sem modelo | SKIPPED "pulado, sem modelo", zero chamada ao provedor; segue ou para conforme o passo (4.10, 4B) | "Fora das 24 h, sem modelo" |
| Janela fechada no chip não oficial | SKIPPED "pulado, janela fechada"; a execução para (D31) | "Fora das 24 h" |
| Teto do lead atingido | nenhuma linha nova; passo SKIPPED; a execução para (D30) | "Limite da semana da pessoa" |
| Teto do fluxo atingido | nenhuma linha nova; a execução fica AGUARDANDO até 00h de Brasília | "Limite do dia da automação" |
| Lead pediu para sair | supressão e `cancelOpenFor` com alcance `todos`; a execução para | "Pediu para sair" (glossário da IG.0 (b2)) |
| Lead comprou | etapa VENDA: para todas as execuções do lead e cancela as linhas abertas (alcance `automacao`) | "Comprou" |
| Lead respondeu | a execução para (D29); linhas abertas canceladas | "A pessoa respondeu" |
| Mudou de etapa | a execução para, salvo quando a mudança é o gatilho | "Mudou de etapa" |
| Reinício no meio do passo | o aluguel vence e a execução volta; a chave única impede segunda linha (`backend/prisma/schema.prisma:700`). FATO: a linha em SENDING volta depois do aluguel e o gateway pode repetir (`backend/src/modules/whatsapp/outbox.executor.ts:15`, `:35`); risco aceito pela D22 | nada para o cliente |
| Erro passageiro do provedor | RETRY em 1, 5 e 15 min; na 4ª falha, FAILED (FATO: `backend/src/modules/whatsapp/outbox.executor.ts:11`) | nada, salvo atraso |
| Fluxo em número oficial na 4A | recusado na publicação | "Número oficial ainda sem automação" |
| Gatilho do CRM em chip não oficial | recusado na publicação (D31) | "Este chip só responde quem escreveu" |
| Dois gatilhos no mesmo instante | o único `(flow_id, trigger_key)` deixa uma execução só (IG.3 (a)) | nada |

## 4A e 4B

D32 provisória: só a 4A agora. A 4B volta ao dono depois.

| Tarefa | O que fica na Fase 4 | Onda | Esforço que fica (estimado, L1170-1181) |
|---|---|---|---|
| 4.0 | este adendo | antes da 4A | 0,25 |
| 4.3 | gatilhos da seção "Gatilhos", sem aniversário | 4A | 1,5 |
| 4.4 | enviar texto, mover etapa, criar tarefa | 4A | 0,75 |
| 4.6 | teto estimado do chip na simulação e jornada no navegador | 4A | 0,75 |
| 4.7 | paradas por compra e por mudança de etapa, e a D29 | 4A | 0,75 |
| 4.8 | teto por lead por semana, por fluxo e por chip por dia | 4A | 0,5 |
| 4.12 | o editor da IG.9 ganha os passos do WhatsApp | 4A | 1 |
| 4.9 | condições da seção "Condições" que não vêm da IG.7 | 4B | 0,75 (parte de 2,25) |
| 4.10 | passo "enviar modelo" e regra da janela no número oficial | 4B | 1,5 (parte de 2,25) |
| 4.11 | janela e modelo do WhatsApp na tela de histórico da IG.9 | 4B | 0,75 |

INFERÊNCIA, efeito das provisórias juntas: com só a 4A (D32) e a regra do chip não oficial (D31), a automação do WhatsApp só fala com quem escreveu nas últimas 24 h. Os gatilhos úteis na 4A são "mensagem recebida", "etiqueta aplicada" e "sem resposta há N horas" com N menor que 24. "Lead criado" e "etapa mudou" só servem quando houver número oficial com modelo (4B) ou se o dono mudar a D31.

## Decisões provisórias

Nem o plano nem o `docs/DECISOES.md` trazem recomendação para D29 a D33 (`docs/DECISOES.md:46-50`: "sem padrão: a tarefa que depende espera"). Vale a opção mais conservadora e que se desfaz sem migração. Este adendo não escreve no `docs/DECISOES.md`.

### D29

- Pergunta: quando o lead responde no meio de uma sequência, a automação para de vez ou só pausa até o atendente devolver?
- Opção provisória: para de vez. Voltar é ação do atendente; nada sai depois de uma resposta.
- Motivo: é a opção que nunca manda mensagem automática para quem acabou de falar. Uma execução parada não precisa de prazo, de lembrete nem de tela para devolver.
- Se o dono escolher a outra: a execução fica PAUSADA com motivo "lead respondeu", a tela da IG.9 ganha o botão de devolver, e a 4.7 precisa de prazo máximo de pausa e de teste de devolução. Não muda tabela: PAUSADA já está entre os estados do plano.

### D30

- Pergunta: teto de mensagens automáticas por lead por semana: um padrão (por exemplo 3) ou por cliente?
- Opção provisória: um padrão de 3 por lead por semana, igual para todos os clientes na v1. O número é o exemplo da própria pergunta.
- Motivo: um número só é mais fácil de testar e de explicar. A L1206 manda usar o menor valor já usado em produção enquanto a D30 não vem; FATO: mensagens de lançamento e disparos do CRM já saem sozinhos pela fila e o portão os trata como automáticos (`backend/src/modules/whatsapp/sendGate.ts:130`, `backend/src/modules/whatsapp/sendGate.ts:162`), mas a busca no código de backend/src não encontra teto de mensagens por contato por semana. Sem valor em produção para esse teto, vale o 3.
- Se o dono escolher a outra: o teto vira campo por cliente, com o 3 como padrão e máximo escrito só pela agência (mesmo desenho dos tetos da IG.8 (i)). Isso pede uma coluna, que entra na migração da 4.8.

### D31

- Pergunta: automação em número não oficial (EvoGo) fica limitada a conversas que o lead começou, por causa das restrições recentes?
- Opção provisória: sim. No chip não oficial, a automação só age em conversa que a pessoa começou e onde escreveu nas últimas 24 h; "lead criado", "etapa mudou" e "aniversário" são recusados na publicação (L1206).
- Motivo: protege o chip de bloqueio, que derruba o envio de todos os clientes que usam o mesmo número. A H.1 já avisa no contrato que a Meta pode banir o número (L493).
- Se o dono escolher a outra: os gatilhos do CRM passam a valer no chip não oficial, com o teto do chip e o teto do lead como única proteção. A recusa na publicação sai da `ChannelPolicy` do WhatsApp; nada no banco muda.

### D32

- Pergunta: Fase 4 completa em duas ondas, ou só a 4A?
- Opção provisória: só a 4A agora. A 4B (4.9, 4.10 e 4.11) volta ao dono depois.
- Motivo: a 4A já entrega fluxos no chip com paradas e tetos; a 4B depende da API oficial (1B.9 e 1B.10), que ainda não existe no código (`backend/src/modules/whatsapp/gateway.ts:23`).
- Se o dono escolher a outra: entram as condições da 4.9, o passo de modelo e a janela da 4.10, e a tela da 4.11 (cerca de 3 dias, L1183). Número oficial deixa de ser recusado na publicação.

### D33

- Pergunta: o aviso de aniversário entra na 4A ou fica para depois?
- Opção provisória: fica para depois.
- Motivo: no chip não oficial ele seria recusado pela D31 e no número oficial precisa de modelo (4B). FATO: o código de hoje só lista os aniversariantes (`backend/src/modules/crm/crm.controller.ts:577-630`), então nada se perde.
- Se o dono escolher a outra: a 4.3 ganha a varredura diária no horário de Brasília com chave `aniversario:<leadId>:<ano>` e corrige o comentário de `backend/src/modules/crm/crm.controller.ts:581`; o fluxo só publica em número oficial com modelo ou se a D31 mudar.
