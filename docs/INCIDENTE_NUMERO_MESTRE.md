# Plano de incidente do número mestre

O número mestre é o número oficial de WhatsApp da agência. Ele manda o aviso de lead e fala em nome da agência com todos os clientes. Se ele para, para o aviso de todos. Este plano diz o que fazer quando algo dá errado com ele.

Leia este plano antes de guardar o token do mestre (V3.11a). Sem ele pronto, o token não entra no sistema.

Os nomes das chaves vêm da V3.1 (já no código) e da 1B.14. Os passos de operação (ligar e desligar o freio sem a tela) ficam no `docs/RUNBOOK.md` (0.44). Este documento só aponta para ele. Os termos com o cliente ficam no contrato (1.22).

## Como usar

1. Quem reconhece o sinal abre a nota de incidente na hora (ver "Registro").
2. Faz a primeira ação do cenário. Parar primeiro, investigar depois.
3. Quem decide, decide. Os demais seguem.
4. Avisa quem está na lista do cenário.

## Os freios

As duas chaves ficam em `app_settings` e guardam o mesmo valor, `{ desligado: boolean }` (V3.1, já no código). O valor que para o envio é sempre `desligado: true`.

**As chaves só valem com a variável ligada.** As duas variáveis abaixo vêm desligadas. Gravar a chave sem a variável em 1 não para nada:

- `SEND_SWITCHES_ENABLED=1`: a fila do WhatsApp (outbox) e os lançamentos passam a ler `master.send` e `sends.all`.
- `DIRECT_SEND_BRAKE_ENABLED=1`: os envios diretos à EvoGo (aviso de lead, relatório, alerta, teste) passam a ler `sends.all` e `WHATSAPP_SENDS_DISABLED`.

Neste documento, "freio no ar" quer dizer: o código está no ar e a variável está em 1. Confira as duas variáveis no Easypanel antes do primeiro incidente e, no incidente, como primeira ação. Se a variável estiver em 0 ou ausente, ligar a variável exige reinício pelo Easypanel. Nesse caso use os freios por variável (`WHATSAPP_SENDS_DISABLED=1`, `LEAD_NOTIFY_DISABLED=1`) junto, que também pedem reinício.

- `master.send` com `desligado: true` para o envio pelo número mestre. **Grave sempre a linha com `desligado: true`. Não conte com linha ausente:** o código de hoje deixa o mestre enviar quando não há linha (`sendAllowed.ts`). Só `desligado: true` segura.
- `sends.all` com `desligado: true` para todo envio, de qualquer canal. Com `desligado: false` ou sem linha, o envio segue.

| Chave ou freio | Estado que segura | O que segura | Onde se muda |
|---|---|---|---|
| `master.send` | `desligado: true` gravado, com `SEND_SWITCHES_ENABLED=1` | Só o envio pelo número mestre, na fila e nos lançamentos | Chave em `app_settings` (V3.1, 1B.14), sem deploy |
| `sends.all` | `desligado: true` gravado, com `SEND_SWITCHES_ENABLED=1` (fila e lançamentos) e `DIRECT_SEND_BRAKE_ENABLED=1` (envios diretos à EvoGo) | Todo envio, de qualquer canal, inclusive o aviso de lead pela EvoGo | Chave em `app_settings` (V3.1), sem deploy |
| Pausa do cliente | Preenchida | Todo envio de um cliente | `clients.whatsapp_sends_paused_at` |
| Aviso de lead por variável | Variável com valor 1 | Só o despachante do aviso de lead (relatório, alerta e botão de teste seguem saindo) | `LEAD_NOTIFY_DISABLED=1`, exige reinício pelo Easypanel |
| Freio geral por variável | Variável com valor 1 | A fila de envio do WhatsApp. Também os envios diretos à EvoGo (aviso de lead, relatório, alerta, teste), mas só com `DIRECT_SEND_BRAKE_ENABLED=1` | `WHATSAPP_SENDS_DISABLED=1`, exige reinício pelo Easypanel |

Limite: `sendEvoGoText` (`backend/src/modules/notifications/leadNotify.ts`) só passa pelo freio quando `DIRECT_SEND_BRAKE_ENABLED=1`. Com a variável em 0, o freio geral por variável e `sends.all` não seguram o que sai pela EvoGo. Nesse caso só `LEAD_NOTIFY_DISABLED=1` segura o aviso de lead, e nada segura relatório, alerta e teste.

MASTER_AGENCY é o responsável da agência, a mesma pessoa em todo este documento. Só MASTER_AGENCY grava `master.send` com `desligado: false` depois que a qualidade vermelha ou a queda de nível a grava sozinha com `desligado: true` (1B.14). Os passos de operação ficam no runbook.

Se uma das duas variáveis estiver desligada, o freio por chave não funciona naquele caminho. A lista no fim deste documento pede as duas em 1 antes de guardar o token.

## Reserva: EvoGo (D16)

Quando o mestre para, o aviso de lead cai para a EvoGo, o caminho que já existe hoje. Isso vale em todo cenário abaixo em que o mestre fica parado. Dois cuidados:

- A reserva só entra depois que `master.send` estiver com `desligado: true` (envio do mestre parado). Não deixe a reserva sair com o mestre ainda ligado, para o aviso não sair duas vezes.
- Se o cenário for envio errado em massa ou dado exposto, a reserva fica parada também, até quem decide liberar. Grave `sends.all` com `desligado: true`. A reserva só para com `DIRECT_SEND_BRAKE_ENABLED=1`. Com a variável em 0, só `LEAD_NOTIFY_DISABLED=1` segura o aviso de lead pela EvoGo (ver "Os freios").

## Cenário 1: Token vazado

**Sintoma:** o token do mestre aparece fora do sistema (repositório, conversa, captura de tela, log). Ou a Meta mostra envio que a agência não fez. Ou chega alerta de acesso estranho na conta do app.

**Primeira ação:** conferir `SEND_SWITCHES_ENABLED` e `DIRECT_SEND_BRAKE_ENABLED`. Com as duas em 1, gravar `master.send` com `desligado: true` e `sends.all` com `desligado: true` na hora. Com alguma em 0, usar também o freio geral por variável (`WHATSAPP_SENDS_DISABLED=1`) e, se o token foi usado pelo aviso de lead, `LEAD_NOTIFY_DISABLED=1`, ambos com reinício. Depois, girar o token no painel da Meta e trocar o segredo guardado. Não apague o token antigo antes de o novo estar valendo.

**Quem decide:** MASTER_AGENCY. Sozinho, sem esperar reunião.

**Como desfazer:** com o token novo guardado, gravar `sends.all` com `desligado: false` e `master.send` com `desligado: false` (só MASTER_AGENCY grava esse último) e mandar um envio de teste para o número da própria agência. Se o teste falhar, gravar `master.send` com `desligado: true` de novo. Conferir na Meta que o token antigo não vale mais. A EvoGo cobre o aviso de lead enquanto `master.send` estiver com `desligado: true`.

**Quem avisar:** MASTER_AGENCY primeiro. Se o token foi usado para mandar mensagem a clientes ou contatos, avisar também cada cliente afetado pelo `incident_contact` e seguir o cenário 5 se houver dado pessoal exposto.

## Cenário 2: Número bloqueado ou com qualidade baixa

**Sintoma:** a Meta limita ou bloqueia o número mestre, ou o painel mostra a qualidade em baixa. Mensagens voltam com erro de limite ou de política. Aumenta o número de pessoas que respondem "parar" ou denunciam. Pela 1B.14, qualidade vermelha ou queda de nível já desliga `master.send` sozinha: se ela aparece desligada sem ninguém ter mexido, é este cenário.

**Primeira ação:** conferir `SEND_SWITCHES_ENABLED`. Com ela em 1, conferir `master.send` e, se não estiver com `desligado: true`, gravar esse valor, mesmo que a linha não exista. Com ela em 0, usar o freio geral por variável (`WHATSAPP_SENDS_DISABLED=1`, com reinício). Não insistir no envio: tentar de novo piora a qualidade. A EvoGo assume o aviso de lead (D16). Anotar quais modelos saíram nas últimas horas.

**Quem decide:** MASTER_AGENCY decide se pede revisão à Meta e se o número volta ou é trocado. Só MASTER_AGENCY grava `master.send` com `desligado: false`.

**Como desfazer:** quando a Meta voltar a qualidade a média ou alta, gravar `master.send` com `desligado: false` (só MASTER_AGENCY) e subir o volume aos poucos, olhando a qualidade no painel a cada degrau. Se o número foi perdido, abrir número novo e repetir a V3.11a. Até lá, a EvoGo segue como reserva.

**Quem avisar:** MASTER_AGENCY. Aviso por e-mail ao `incident_contact` de cada cliente em até 2 h, sem condição (plano 3.02, L377). Vale mesmo que o aviso de lead tenha ficado parado por menos de 30 minutos.

## Cenário 3: App desativado pela Meta

**Sintoma:** o app da Meta aparece como desativado, restrito ou em revisão. Todas as chamadas à API do mestre falham ao mesmo tempo.

**Primeira ação:** conferir `SEND_SWITCHES_ENABLED`. Com ela em 1, gravar `master.send` com `desligado: true`. Com ela em 0, usar o freio geral por variável (`WHATSAPP_SENDS_DISABLED=1`, com reinício). Abrir o caso no painel da Meta e guardar a mensagem exata que a Meta mandou. A EvoGo assume o aviso de lead (D16).

**Quem decide:** MASTER_AGENCY decide a resposta à Meta. Quem nunca fez isso consulta o runbook antes de responder.

**Como desfazer:** só a Meta reativa o app. Depois da reativação, gravar `master.send` com `desligado: false` (só MASTER_AGENCY), conferir um envio de teste e voltar ao volume normal. Se a Meta negar, o aviso fica na EvoGo e a agência decide o próximo passo.

**Quem avisar:** MASTER_AGENCY e, em seguida, aviso por e-mail ao `incident_contact` de cada cliente em até 2 h, sem condição (plano 3.02, L395).

## Cenário 4: Envio errado em massa pelo mestre

**Sintoma:** uma mensagem errada (texto errado, lista errada, repetida) sai para muitos contatos. Sinais: fila andando mais rápido que o normal, reclamações, resposta de clientes perguntando o que foi isso.

**Primeira ação:** conferir `SEND_SWITCHES_ENABLED` e `DIRECT_SEND_BRAKE_ENABLED`. Com as duas em 1, gravar `sends.all` com `desligado: true`. Ela segura tudo, inclusive o mestre e a EvoGo. Depois gravar `master.send` com `desligado: true`, para o mestre seguir parado quando `sends.all` voltar a `desligado: false`. Com alguma em 0, usar o freio geral por variável (`WHATSAPP_SENDS_DISABLED=1`, com reinício) e `LEAD_NOTIFY_DISABLED=1` para o aviso de lead (ver "Os freios"). Só depois, ver na fila o que já saiu e o que ainda está esperando.

**Quem decide:** MASTER_AGENCY decide quando soltar e o que fazer com as mensagens que ainda estão na fila (soltar ou descartar). A reserva EvoGo fica parada até essa decisão, o que vale com `DIRECT_SEND_BRAKE_ENABLED=1`. Com ela em 0, só `LEAD_NOTIFY_DISABLED=1` segura o aviso de lead.

**Como desfazer:** o que já saiu não volta. Descartar as linhas erradas da fila, corrigir o texto, gravar `sends.all` com `desligado: false` e só então `master.send` com `desligado: false` (só MASTER_AGENCY). Quando houver pedido de quem recebeu, mandar uma mensagem de correção curta, com texto aprovado.

**Quem avisar:** MASTER_AGENCY na hora. O cliente cujos contatos receberam a mensagem, em até 2 h, pelo `incident_contact`: o que saiu, desde quando, o que fazer, quando volta. Quem pediu para parar entra na lista de descadastro no mesmo dia.

## Cenário 5: Dado pessoal exposto

**Sintoma:** nome, telefone, mensagem ou outro dado de lead ou de cliente aparece onde não devia: mensagem enviada ao número errado, exportação com permissão errada, log com dado, backup acessível.

**Primeira ação:** parar o que expõe. Se o vazamento vem de envio, conferir `SEND_SWITCHES_ENABLED` e `DIRECT_SEND_BRAKE_ENABLED` e, com as duas em 1, gravar `sends.all` e `master.send` com `desligado: true`. Com alguma em 0, usar o freio geral por variável (`WHATSAPP_SENDS_DISABLED=1`, com reinício) e, se o vazamento vem do aviso de lead pela EvoGo, `LEAD_NOTIFY_DISABLED=1`. Se vem de arquivo, página ou log, tirar do ar o que está público. Não apagar nada antes de guardar uma cópia para a investigação.

**Quem decide:** MASTER_AGENCY, com o advogado, decide se é preciso comunicar à ANPD e aos titulares. Quem reconheceu o sinal não decide isso sozinho.

**Como desfazer:** fechar a causa, conferir que o dado não está mais acessível e pedir a remoção a quem recebeu, quando for possível. Só soltar os freios com a causa fechada e conferida: gravar `sends.all` e `master.send` com `desligado: false` (só MASTER_AGENCY grava `master.send`). A reserva EvoGo fica parada até lá, o que vale com `DIRECT_SEND_BRAKE_ENABLED=1`.

**Quem avisar:** MASTER_AGENCY e o advogado na hora. O cliente dono do dado, pelo `incident_contact`. A ANPD e os titulares, se o advogado decidir que cabe.

## Comunicação

### Cliente

- Quem recebe: o `incident_contact` do cliente (nome, e-mail, celular), gravado na ativação (0.44, 1C.10). Sem ele o cliente não é ativado, então ele existe para todo cliente ativo.
- Canal: e-mail. O celular serve para chamar quando o caso é grave.
- Prazo, regra geral: aviso curto em até 2 h quando o incidente crítico dura mais de 30 minutos ou há perda de mensagem recebida (0.44, L823).
- Exceção: número mestre restrito (cenário 2) ou app desativado pela Meta (cenário 3) pedem aviso por e-mail ao `incident_contact` em até 2 h, sem condição. O plano 3.02 (L377 e L395) vale sobre a regra geral de 30 minutos.
- Conteúdo, em 4 linhas: o que parou, desde quando, o que fazer enquanto isso, quando volta.
- Escreva em português simples. Sem culpa e sem promessa que a agência não pode provar.

### ANPD

O prazo para comunicar incidente à ANPD está a conferir (N32). Ele depende do regulamento da ANPD e do advogado. Este plano não fixa prazo. Até a N32 ser respondida, trate todo caso do cenário 5 como urgente: leve ao advogado no mesmo dia em que for reconhecido, para ele dizer o prazo que vale.

Quando a N32 for respondida, o prazo entra aqui e no contrato (1.22).

## Registro

- Quem escreve: quem reconheceu o sinal, a nota de incidente (0.44 a).
- Quando: abrir na hora, completar até o fim do dia.
- Onde: a nota fica junto do registro de operação do runbook (0.44). Se o incidente envolveu dado pessoal, a nota também entra no registro de pedidos de titular (0.29).
- O que anotar:
  1. Hora do sinal e hora em que foi reconhecido.
  2. Cenário (1 a 5) e o que se viu.
  3. Qual freio foi ligado, por quem e a que horas.
  4. Quem decidiu e o quê.
  5. Quem foi avisado, por qual canal e a que horas.
  6. Quantas mensagens ou contatos foram afetados, se houver.
  7. Causa e o que muda para não repetir.
  8. Hora em que os freios foram soltos.
- Revisão: a nota é lida na reunião semanal (0.44 a). Cada incidente sai dela com uma pergunta fechada: o plano funcionou? O que mudar neste documento?

## O que precisa existir antes de guardar o token

Cada item tem uma tarefa que o entrega. O token do mestre só é guardado com todos prontos.

| Item | Tarefa que entrega | Pronto quando |
|---|---|---|
| Chaves `master.send` e `sends.all` no ar | V3.1 | Código no ar e `SEND_SWITCHES_ENABLED=1`. `master.send` com `desligado: true` segura o mestre e `sends.all` com `desligado: true` segura a fila, com tempo medido. Linha ausente de `master.send` ainda não segura o mestre: até a V3.1 ou a 1B.14 mudar isso, grave sempre `desligado: true` |
| Aviso de lead obedece ao freio | 0.12 e V3.1 | Código no ar e `DIRECT_SEND_BRAKE_ENABLED=1`. Com o freio ligado, o aviso pela EvoGo não sai |
| Qualidade vermelha desliga `master.send` | 1B.14 | Só MASTER_AGENCY grava `desligado: false` |
| Contato de incidente de cada cliente ativo | 0.44 e 1C.10 | Cada cliente tem `incident_contact` confirmado por e-mail de teste |
| Runbook com o freio geral e a nota de incidente | 0.44 | Outra pessoa liga e desliga o freio só com o runbook |
| Contrato com os termos de incidente | 1.22 | Contrato em vigor, com o prazo da ANPD revisto pelo advogado (N32) |
| Reserva EvoGo parável | V3.1 e 0.12 | `DIRECT_SEND_BRAKE_ENABLED=1`. Aviso de lead sai pela EvoGo com o mestre parado e para com `sends.all` com `desligado: true` |
| Ensaio deste plano | V3.9 (este documento) com as duas variáveis em 1 | Cenário 4 ensaiado: `sends.all` com `desligado: true`, fila parada, `desligado: false` de volta |
| Cifragem do segredo | V3.8 (1B.6) | Token cifrado em repouso |
| Conta mestre com token guardado | V3.11a (1B.1a) | Token nunca aparece em log nem em tela |

## Mudanças neste documento

Todo incidente real e todo ensaio podem mudar este plano. Quem muda escreve o que aprendeu no corpo do pull request, e o título do PR leva o código da tarefa.
