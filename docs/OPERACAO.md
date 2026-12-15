# Operação: rotina diária, semanal e mensal

PROVISÓRIO: D43 sem substituto; rotina só do dono até a resposta.

Quem faz: o dono (MASTER_AGENCY); substituto a definir (D43). Sem substituto, a rotina é só do dono e o risco fica anotado (L329 do plano).

Como usar: faça os itens na ordem. Cada item diz onde olhar. Se estiver vermelho, abra a página do `docs/RUNBOOK.md` pelo título exato. Anote o dia em `docs/operacao-log.md`. Item "pendente" ainda não existe no código: a tarefa que o traz está escrita ao lado, e até lá o item não se faz.

## Diária (5 min)

1. Vigia verde. O vigia só avisa quando o sistema cai ou volta, então dia verde é dia sem mensagem. Verde: nenhum "Growth OS fora do ar" sem um "Growth OS voltou" depois. Na dúvida, chame `/health` e espere 200. Vermelho: página "Sistema fora do ar (`Growth OS fora do ar`)".
2. Linha mais velha da fila. Chame `/health/ready` com o cabeçalho `X-Health-Token` e leia `fila.whatsapp.oldestQueuedAgeS`. Nulo quer dizer fila em dia. Número que só sobe: página "Fila parada (sem alerta automático)". O limite de alerta ainda não está decidido: pendente do alerta automático da fila (0.20).
3. Backup de ontem. Verde: nenhum "Backup da VPS falhou" nas últimas 24 h. Vermelho: página "Backup falho (`Backup da VPS falhou`)" e, se o vigia não rodou, página "Vigia do backup não rodou (`Vigia do backup não conseguiu rodar`)".
4. Chips em quarentena. Olhe se há alerta `chip-down:` aberto ou tarefa de sistema "Chip ... em quarentena". Se houver: página "Chip caiu ou em quarentena (`chip-down:`)".
5. Leads descartados. Pendente da 0.11: a contagem ainda não existe.
6. Três linhas do Instagram no resumo da manhã. Pendente das tarefas IG.2b e IG.8: o resumo ainda não traz essas linhas.

## Semanal (30 min)

1. Relatório V0. Pendente: a V0-c já grava os dados, mas o relatório ainda não existe.
2. Teste de restauração. Rode como está em `docs/RESTAURACAO.md` e anote o tempo. Falhou: página "Backup falho (`Backup da VPS falhou`)".
3. PRs de segurança. No GitHub, no repositório do Growth OS, abra a aba Pull requests e filtre os do Dependabot (branch `dependabot/`) e os com "segurança" no título. Vermelho: PR de segurança aberto há mais de 7 dias ou com o CI falhando. Então anote no `docs/operacao-log.md` e chame o dono; o dono decide o merge.
4. Custo e teto (C2). Compare o gasto da semana com o teto. Passou do teto: chame o dono.
5. Qualidade do número mestre (1B.14) e situação do app da Meta. Qualidade caiu ou app restrito: página "Número mestre restrito" e página "App ou conta da Meta restringido".
6. Bugs abertos. No GitHub, no mesmo repositório, abra a aba Issues e leia as abertas. Marque as que mexem em envio. Vermelho: bug de envio aberto. Então chame o dono e não ative cliente novo até ele decidir.
7. `governance_events` da semana (5 min). Hoje não há tela: o dono roda, só para leitura, no console do serviço `growthos-db` (Easypanel, projeto `grupos`): `SELECT created_at, kind, target, before, after, motivo, approval_via FROM governance_events WHERE created_at > now() - interval '7 days' ORDER BY created_at;`. Escreva "lido" na linha da semana em `docs/operacao-log.md`. Subida de teto sem motivo, ou fora da cobertura, vira pergunta ao responsável (L445 a). Pendente da 0.41b: marcar "lido" no resumo de sexta (`coord/STATUS.md`); esse resumo ainda não traz os `governance_events`, então até lá o registro é o log.

## Mensal (1 h)

1. Metas da 3.0 contra o medido. Escreva o número medido ao lado da meta. Sem número, escreva "sem medida".
2. Margem por cliente (C9). Preencha a página descrita em `docs/MARGEM_POR_CLIENTE.md`.
3. Revisão do runbook. Releia as páginas que foram usadas no mês e corrija o que estava errado.
4. Preços (C8). Confira se a tabela de preços ainda vale. A data fica em `docs/VENCIMENTOS.md`.
5. Teste do freio `sends.all`. Não existe "modo teste" separado no código: gravar `sends.all` (organização `_system`) para todo envio de todos os clientes, não só o da agência. Faça numa janela sem disparo agendado (horário a definir pelo dono). Antes de ligar, confira no Easypanel (projeto `grupos`, serviço `growthos-backend`) se `SEND_SWITCHES_ENABLED=1` e `DIRECT_SEND_BRAKE_ENABLED=1` estão em 1; sem as duas em 1, gravar a chave não segura os envios e o teste dá falso verde (nesse caso anote no `docs/operacao-log.md` e não marque verde). Com as duas em 1, siga a página "Freio geral: ligar e desligar (com e sem a tela)" para gravar `sends.all` com `desligado: true`, confira a linha `GOV` no log, dispare um envio de teste para o número da própria agência e confirme a fila parada em `/health/ready` (com `X-Health-Token`): `fila.whatsapp.sending` em `0` e `fila.whatsapp.oldestQueuedAgeS` subindo (ou o item segurado sem sair, com o motivo "envios desligados pela chave geral"). Solte logo em seguida (`desligado: false`), confirme que o envio de teste volta a sair e anote o tempo no `docs/operacao-log.md` (L445 b; o plano diz "no runbook", mas o RUNBOOK fica fora desta tarefa).
6. Alertas por nível. Duas linhas: quantos alertas houve por nível e quantos não pediram ação; e quantos incidentes o cliente achou antes do alerta. Alerta mudo vira tarefa na pista S. Mais de 30% de ruído num nível: suba o limite ou tire o alerta (30% é proposta, L445 c).
7. Tempo médio de reconhecimento. Só conta dentro da cobertura (0.20a). Pendente: a medida ainda não existe.
8. Linhas de suporte da 3.00. Pendente: o registro de chamados vem da 1C.10b.

## A cada 3 meses

Ensaio de 30 min, também antes do segundo cliente externo (L445 d). No ambiente de ensaio, quem ensaia liga e desliga o freio, faz a volta de versão e escreve a nota de incidente. Modelos: página "Deploy que falhou (sem alerta automático)" e a seção "Modelos de aviso" do `docs/RUNBOOK.md`. O registro do ensaio vai para o `ESTADO.md`.

Troca do segredo do app da Meta (IG.2r). Só pelo nome das variáveis, no Easypanel (projeto `grupos`, serviço `growthos-backend`); toda troca de variável no Easypanel exige reiniciar o `growthos-backend`. As rotas do WhatsApp (`/api/webhooks/meta/whatsapp`: `META_APP_SECRET_WHATSAPP` e `META_APP_SECRET_WHATSAPP_PREV`) e do Instagram (`/api/webhooks/meta/instagram`: `META_APP_SECRET_INSTAGRAM` e `META_APP_SECRET_INSTAGRAM_PREV`) aceitam o segredo atual e o `_PREV` juntos por até 24 h. Nunca deixe a variável atual vazia: com ela vazia, a rota dá 401 mesmo com o `_PREV` preenchido. Ordem para WhatsApp e Instagram:

1. Copie o valor atual de `META_APP_SECRET_WHATSAPP` (ou `META_APP_SECRET_INSTAGRAM`) para `META_APP_SECRET_WHATSAPP_PREV` (ou `META_APP_SECRET_INSTAGRAM_PREV`) no Easypanel e reinicie o `growthos-backend`.
2. Gere o segredo novo no painel do app na Meta.
3. Ponha o segredo novo em `META_APP_SECRET_WHATSAPP` (ou `META_APP_SECRET_INSTAGRAM`) no Easypanel e reinicie o `growthos-backend`.
4. Confira um POST assinado na rota correspondente (resposta 200, sem 401 no log).
5. Em até 24 h, apague `META_APP_SECRET_WHATSAPP_PREV` (ou `META_APP_SECRET_INSTAGRAM_PREV`) no Easypanel e reinicie o `growthos-backend`.

Aviso sobre anúncios (`leadgen`): a rota `/api/webhooks/meta/leadgen` usa só `META_APP_SECRET_LEADGEN` e não tem `_PREV`, então ainda não tem troca sem interrupção. Durante a troca, o webhook devolve 401 até atualizar `META_APP_SECRET_LEADGEN` no Easypanel e reiniciar o `growthos-backend` (os leads que não entrarem pelo webhook ficam para a busca periódica de leads; faça em horário de pouco movimento, a definir pelo dono).

## Ausência

Avise as datas de ausência na janela de aprovação anterior (L329).

- Dono ausente por mais de 2 dias: o substituto faz a rotina diária e as pistas ficam só com a S e com revisão de leitura. Hoje não há substituto (D43). Então a rotina diária para, o risco fica aceito e anotado, e as pistas de escrita não andam sem alguém olhando.
- Os dois ausentes: nenhum deploy e nenhuma ativação de cliente novo.
- Cliente novo só entra se as horas medidas do cliente anterior (C9) couberem no teto da D99 (hoje na D109). Sem medida, não entra.
- Alerta crítico sem reconhecimento em 30 min vai também ao substituto (0.20a). Sem substituto, não há segundo destino por pessoa; vale o segundo canal fora do WhatsApp da D43.

## Horas por semana

Anote em `docs/operacao-log.md` quanto tempo a rotina levou. Metas: diária 5 min, semanal 30 min, mensal 1 h. A conta fecha por semana: 5 dias de 5 min, mais 30 min, mais 1 h dividida pelas semanas do mês.

| Linha | Dono | Reserva | Horas por semana |
|---|---|---|---|
| Rotina | o dono | substituto a definir (D43) | metas acima |
| Suporte e montagem por cliente | o dono | substituto a definir (D43) | pendente da 1C.10b |
| Teto da D99 (hoje na D109) | o dono | substituto a definir (D43) | a definir pelo dono (a D109 fixa 1 h de aprovação por semana) |

Teto da D99 (hoje na D109): horas por semana que o dono dá a aprovar, montar e atender.
Passou do teto da D99 (hoje na D109) por 2 semanas seguidas: não entra cliente novo (plano, L825).
