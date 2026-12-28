# Runbook do Growth OS

PROVISÓRIO: texto para o dono revisar. Os modelos de aviso e a resposta ao lead são proposta e ficam como "texto a aprovar pelo dono". Quem decide é sempre o dono (MASTER_AGENCY). O substituto do dono está pendente (0.45, D43).

Este documento serve para resolver, sem contexto prévio, qualquer alerta que o Growth OS manda hoje. Cada alerta tem uma página com cinco campos: sintoma, causa provável, primeira ação, quem decide e como desfazer.

Impostos de mídia e virada de 2027: [`docs/RUNBOOK_VIRADA_FISCAL.md`](RUNBOOK_VIRADA_FISCAL.md).

## Como usar

1. Reconheça o alerta: ache a página pela chave (ex.: `chip-down:`) ou pelo assunto da mensagem (ex.: `Backup da VPS falhou`).
2. Faça a primeira ação. Parar primeiro, investigar depois.
3. Veja quem decide. Quem decide, decide; os demais seguem.
4. Quem reconheceu o alerta escreve a nota de incidente (modelo em "Modelos de aviso") em até 3 dias úteis e diz se o runbook mudou.

Os níveis (crítico, aviso, urgente), os canais e a frequência estão na tabela "Níveis do alerta no backend" de [`docs/VIGIA.md`](VIGIA.md#níveis-do-alerta-no-backend). Não são copiados aqui, para ter uma fonte só. Os níveis só valem com `OPS_ALERT_LEVELS_ENABLED=1`; sem a variável, todo alerta sai na hora, uma vez a cada 6 h por chave.

Onde reiniciar um serviço: Easypanel, projeto `grupos`, serviços `growthos-backend`, `growthos-frontend` e `growthos-db` (lista completa em `docs/RECONSTRUCAO.md`).

## Alertas do backend

Todos saem de `alertOps(chave, mensagem)` em `backend/src/modules/ops/alertOps.ts`. A mensagem traz a chave; procure a página por ela.

### Agendador sem tick (`scheduler-stale:`)

**Sintoma:** mensagem "Agendador "nome" sem tick há N min". Sai de `backend/src/modules/ops/monitor.ts:31`, com a conta em `backend/src/modules/ops/heartbeat.ts`. Hoje o nível é crítico.
**Causa provável:** o agendador morreu ou travou com o backend de pé. Esse alerta sai de dentro do backend; com o backend fora do ar, quem avisa é o alerta "Growth OS fora do ar" do vigia.
**Primeira ação:** Veja se o backend está de pé e reinicie o serviço se estiver parado. Hoje o nível é crítico. Confira `/health` (público) e, se precisar do detalhe, `/health/ready` com o cabeçalho `X-Health-Token`.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43).
**Como desfazer:** não há o que desfazer. Se o reinício não resolveu, o alerta volta numa das próximas checagens (a cada 5 min); leia o log do backend e chame o dono.

### Agendador travado (`scheduler-stuck:`)

**Sintoma:** mensagem "Agendador "nome" com tick rodando há N min (limite M min)". Mesma origem da página anterior (`backend/src/modules/ops/monitor.ts:31`).
**Causa provável:** uma tarefa ficou presa (consulta lenta, serviço externo que não responde).
**Primeira ação:** Leia o log da tarefa que travou e reinicie o backend se ela não andar. Hoje o nível é crítico.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43).
**Como desfazer:** o reinício corta a tarefa no meio. As tarefas do backend repetem no próximo ciclo; se a tarefa envia mensagem, confira a fila (página "Fila parada") antes de reiniciar.

### Agendador falhando (`scheduler-failing:`)

**Sintoma:** mensagem "Agendador "nome" falhou N vezes seguidas: erro". Mesma origem (`backend/src/modules/ops/monitor.ts:31`).
**Causa provável:** a mesma falha se repete: serviço externo fora, credencial vencida ou erro no código.
**Primeira ação:** Leia o erro no log desta tarefa e corrija a causa. Hoje o nível é crítico.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43).
**Como desfazer:** quando a tarefa roda sem erro, o contador zera sozinho. Se a causa for um deploy recente, volte pela página "Deploy que falhou".

### Chip caiu ou em quarentena (`chip-down:`)

**Sintoma:** mensagem "Chip de WhatsApp "nome" caiu". Sai de `backend/src/modules/whatsapp/chipStatus.job.ts:114`. Os envios por esse chip ficam segurados. Chip em quarentena é o mesmo efeito: o executor da fila põe o chip em quarentena depois de falhas seguidas (`backend/src/modules/whatsapp/outbox.executor.ts:281`) e abre uma tarefa de sistema "Chip ... em quarentena".
**Causa provável:** o celular perdeu a sessão do WhatsApp, o número foi desconectado ou a EvoGo está com problema. Na quarentena, a causa é falha seguida no envio.
**Primeira ação:** Abra o painel do WhatsApp e reconecte o chip. Hoje o nível é crítico. Se muitos chips caíram juntos, suspeite da EvoGo e não de cada número.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43). Aviso ao cliente: veja "Modelos de aviso" se passar de 30 min.
**Como desfazer:** reconectado o chip, ele sai da quarentena e a tarefa de sistema fecha sozinha (`backend/src/modules/whatsapp/whatsapp.controller.ts:158`). A fila segurada volta a andar sozinha.

### Aviso de lead falhou (`lead-notify-failed`)

**Sintoma:** mensagem "N aviso(s) de novo lead falharam em todas as tentativas (status FAILED)". Sai de `backend/src/modules/notifications/leadNotify.ts (função `tick`)`. Há lead que o cliente não foi avisado.
**Causa provável:** SMTP fora, EvoGo fora, ou chip do aviso caído.
**Primeira ação:** Confira o SMTP e a EvoGo em Avisos de leads: há lead sem aviso. Hoje o nível é crítico. Veja a tela Leads do Tráfego para achar os leads sem aviso.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43). Avisar o cliente: contato de incidente do cliente (`incident_contact`, pendente da 1C.10).
**Como desfazer:** corrigido o canal, abra a tela Leads do Tráfego, selecione os leads com o aviso "falhou" e use "Reenviar aviso". O botão só aparece com os avisos do cliente ligados (painel admin, "Avisos de leads"). Dá para marcar vários leads de uma vez: eles saem um a cada N segundos (o intervalo vem da configuração dos avisos; padrão 10 s). O reenvio é manual; o aviso FAILED não volta sozinho para a fila. Para parar o despachante enquanto isso, use `LEAD_NOTIFY_DISABLED=1` (exige reinício; ver "Freio geral").

### Lead descartado depois de 6 h (`lead-notify-expired`)

**Sintoma:** mensagem "N lead(s) passaram de 6 h na fila e o cliente não foi avisado". Sai de `backend/src/modules/notifications/leadNotify.ts` (função `alertasDoCiclo`), só com `LEAD_NOTIFY_EXPIRED_ALERT_ENABLED=1`. Hoje o nível é aviso: vai ao resumo das 08h.
**Causa provável:** canal do aviso fora por mais de 6 h, aviso segurado pelo freio ou lead parado na fila.
**Primeira ação:** Abra a tela Leads do Tráfego, ache os leads com a nota de 6 h na fila e avise o cliente. Hoje o nível é aviso.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43). Avisar o cliente: contato de incidente do cliente (`incident_contact`, pendente da 1C.10).
**Como desfazer:** o lead descartado não volta sozinho para a fila. Corrigida a causa, use "Reenviar aviso" na tela Leads do Tráfego, se o aviso do cliente estiver ligado.

### Token da Meta inválido (`meta-token:`)

**Sintoma:** mensagem "Token da Meta inválido do cliente X (detectado no sync de ...)". Sai de `backend/src/modules/ops/alertOps.ts:170`, chamado pelo sync de tráfego (`backend/src/modules/traffic/traffic.graph.ts:300`) e pelo de orgânico (`backend/src/modules/organic/organic.graph.ts:261`). O sync desse cliente parou. Hoje o nível é aviso: vai ao resumo das 08h.
**Causa provável:** o token venceu, foi revogado ou o cliente trocou a senha do Facebook.
**Primeira ação:** Reconecte o token da Meta no cadastro do cliente. Hoje o nível é aviso.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43). Quem reconecta precisa do acesso do cliente à conta da Meta.
**Como desfazer:** o sync volta no ciclo seguinte ao reconectar. Se o novo token também der erro, volte a anotar o caso e veja a página "App ou conta da Meta restringido".

### Relatório mensal não enviado (`monthly-report:`)

**Sintoma:** mensagem "Relatório de ... de X não foi enviado: motivo". Sai de `backend/src/modules/reports/report.send.ts:268`. A chave traz o cliente e o destino. Hoje o nível é aviso.
**Causa provável:** o destino recusou (e-mail inválido, número sem WhatsApp) ou o canal de envio estava fora.
**Primeira ação:** Abra o relatório do mês na tela do cliente e envie de novo. Hoje o nível é aviso. Leia o motivo na mensagem antes de reenviar.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43).
**Como desfazer:** o reenvio não apaga nada. Se o destino estiver errado, corrija o cadastro do cliente antes de reenviar.

### Arquivos de mídia sumidos (`media-missing-files`)

**Sintoma:** mensagem "Biblioteca de mídia: N registro(s) sem arquivo". Sai de `backend/src/modules/media/media.cleanup.ts:169`. A limpeza não apagou esses registros. Hoje o nível é aviso.
**Causa provável:** o volume de uploads não está montado ou foi trocado, e os arquivos sumiram.
**Primeira ação:** Rode a limpeza de mídia ou restaure os arquivos que faltam. Hoje o nível é aviso. Antes, confira se o volume de uploads do `growthos-backend` está montado; limpar com o volume desmontado apagaria registros bons.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43).
**Como desfazer:** a limpeza protege os registros enquanto os arquivos faltam. Restaurados os arquivos, o alerta para sozinho.

### Código de teste da Meta no pixel (`tracking-test-code`)

**Sintoma:** mensagem "Código de teste da Meta ativo em N pixel(s)", com cliente e pixel. Sai de `backend/src/modules/tracking/tracking.retention.ts:103`. Enquanto o código estiver preenchido, os eventos reais entram como teste e não otimizam as campanhas.
**Causa provável:** alguém deixou o código de teste no pixel depois de um teste.
**Primeira ação:** Leia o log do backend e procure a chave deste alerta. Esta chave não está na tabela de `backend/src/modules/ops/alertLevels.ts`: com os níveis ligados ela sai como crítica e com a primeira ação padrão (o texto desta linha). Depois, apague o código na tela do pixel.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43). O nível certo da chave fica pendente (proposta 0.44-b).
**Como desfazer:** para voltar ao teste, ponha o código de volta no pixel. Os eventos que entraram como teste nesse período não otimizaram as campanhas.

### Teto diário do número mestre em 80% (`master-cap:`)

**Sintoma:** mensagem "Número da agência: 80% do teto de hoje (N de M envios). Ao atingir o teto, novos envios pelo mestre ficam recusados até a meia-noite." Sai de `backend/src/modules/channels/masterCap.ts` (função `reserveMasterDailySlot`), só com `WHATSAPP_MASTER_CAP_ENABLED=1` e `WHATSAPP_TEMPLATES_ENABLED=1`. Hoje o nível é aviso.
**Causa provável:** pico de envios ou teto diário reduzido abaixo do volume do dia.
**Primeira ação:** Confira o volume de envios do número mestre e o teto diário; ao fechar o teto, novos envios pelo mestre ficam recusados até a meia-noite. Hoje o nível é aviso. Se o volume for inesperado, reduza o teto ou acione a chave `master.send`.
**Quem decide:** o dono (MASTER_AGENCY) pode subir ou baixar o teto; o ADMIN só pode reduzir o teto. Substituto pendente (0.45, D43).
**Como desfazer:** o contador zera sozinho à meia-noite de Brasília. Se precisar ajustar o teto no mesmo dia, o OWNER ajusta por `PUT /api/admin/whatsapp/master/:id/cap` com motivo registrado em `governance_events`.

### Modelo reclassificado como MARKETING no mestre (`master-marketing:`)

**Sintoma:** mensagem "Número da agência: o modelo X (idioma) foi classificado como MARKETING pela Meta e ficou bloqueado no número mestre." Sai de `backend/src/modules/channels/whatsappTemplates.ts` e `backend/src/modules/channels/whatsappCloud.webhook.ts`, só com `WHATSAPP_MASTER_CAP_ENABLED=1` e `WHATSAPP_TEMPLATES_ENABLED=1`. Hoje o nível é crítico.
**Causa provável:** a Meta aprovou ou reclassificou um modelo do número mestre como MARKETING, cujo custo é muito maior que UTILITY.
**Primeira ação:** Revise o modelo reclassificado como MARKETING na Meta; novos envios com esse modelo pelo mestre ficam recusados até voltar a utilidade. Hoje o nível é crítico. O portão bloqueia o modelo automaticamente no número mestre.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43).
**Como desfazer:** o bloqueio é automático enquanto a categoria na Meta for MARKETING. Depois de ajustar o modelo para UTILITY na Meta (ou receber a atualização pelo webhook e sincronizar os modelos), o envio pelo mestre volta a passar.

### Qualidade vermelha ou queda de nível no mestre (`master-quality-critical:`)

**Sintoma:** mensagem "Número da agência: qualidade caiu para vermelha..." ou "Número da agência: nível de envio caiu... Envio pelo mestre foi desligado (master.send); só o administrador da plataforma pode religar." Sai de `backend/src/modules/channels/masterQuality.ts` pelo webhook `phone_number_quality_update` (`RED`, `FLAGGED` tratado como `RED` em decisão provisória até a V3.12, ou `DOWNGRADE`/queda de tier), só com `WHATSAPP_MASTER_QUALITY_ENABLED=1`. Os OWNER ativos da organização também recebem push. Hoje o nível é crítico.
**Causa provável:** aumento de denúncias, bloqueios pelos destinatários, envio fora da política da Meta ou queda de nível de envio (downgrade).
**Primeira ação:** Envios pelo número mestre foram desligados automaticamente (chave master.send). Confira a qualidade e o nível no painel da Meta e siga o plano de incidente do número mestre. Hoje o nível é crítico. Confira `docs/INCIDENTE_NUMERO_MESTRE.md` (cenário 2) e não force novos envios enquanto a causa não for tratada.
**Quem decide:** o dono (MASTER_AGENCY) e o administrador da plataforma (`SUPER_ADMIN`). Substituto pendente (0.45, D43). Como `master.send` é chave global (`_system`), pela rota `PUT /api/admin/whatsapp/master/:id/send` somente `SUPER_ADMIN` religa ou desliga (decisão provisória; `OWNER` e `ADMIN` recebem 403).
**Como desfazer:** mesmo quando a Meta devolver `UNFLAGGED`, `GREEN` ou `UPGRADE`, o sistema não religa o mestre sozinho. Depois que a qualidade voltar a média ou alta e a causa for corrigida, o `SUPER_ADMIN` religa `master.send` (`desligado: false`) por `PUT /api/admin/whatsapp/master/:id/send` com motivo registrado em `governance_events` na organização da conta (ou pelo comando de "Freio geral" em `_system`) e manda um envio de teste para o número da própria agência. Atenção a eventos antigos: uma reentrega antiga de `DOWNGRADE` ou `FLAGGED` depois de religar pode desligar de novo se o item não estiver mais em `inbound_items` ou se um evento inédito atrasado chegar com `entry.time` mais recente; na prática normal, reentregas já gravadas em `inbound_items` e eventos com `entry.time` anterior ao último aplicado são ignorados.

### Qualidade amarela no número mestre (`master-quality-yellow:`)

**Sintoma:** mensagem "Número da agência: qualidade caiu para amarela... Teto diário reduzido pela metade (N para M envios)." Sai de `backend/src/modules/channels/masterQuality.ts` pelo webhook `phone_number_quality_update` quando o evento traz a cor `YELLOW` ou `MEDIUM` explicitamente, só com `WHATSAPP_MASTER_QUALITY_ENABLED=1`. Hoje o nível é aviso.
**Causa provável:** sinais iniciais de denúncia ou bloqueio pelos contatos nos modelos enviados pelo número mestre.
**Primeira ação:** Confira a qualidade do número mestre no painel da Meta; o teto diário foi reduzido pela metade para proteger o número. Hoje o nível é aviso. Revise os modelos enviados recentemente e as respostas de descadastro antes que ocorra `FLAGGED`, `DOWNGRADE` ou qualidade vermelha.
**Quem decide:** o dono (MASTER_AGENCY) decide se sobe o teto de volta ou pede ao administrador da plataforma para pausar o mestre. Substituto pendente (0.45, D43).
**Como desfazer:** o corte pela metade vale uma vez por degradação (a marca só limpa quando a qualidade volta a `GREEN`/`UNFLAGGED`, mesmo passando por `RED`), é gravado no teto diário em `app_settings` e registrado em `governance_events`. Quando a qualidade voltar a verde na Meta, o sistema não sobe o teto sozinho: o OWNER ajusta o teto por `PUT /api/admin/whatsapp/master/:id/cap` com motivo.

### Evento de qualidade sem conta única (`master-quality-ambiguous:`)

**Sintoma:** mensagem "Número da agência: evento de qualidade sem conta única (WABA X, N conta(s) mestre)..." ou "evento de qualidade em WABA só com conta mestre inativa (WABA X)...". Sai de `backend/src/modules/channels/masterQuality.ts` pelo webhook `phone_number_quality_update`, só com `WHATSAPP_MASTER_QUALITY_ENABLED=1`: quando há 2 ou mais contas `MASTER` (ativas ou inativas) no mesmo WABA, eventos `RED`, `FLAGGED` ou `DOWNGRADE` desligam `master.send` por segurança; quando o WABA tem apenas 1 conta `MASTER` inativa (decisão provisória), gera alerta crítico sem pausar `master.send`. Hoje o nível é crítico.
**Causa provável:** cadastro duplicado de conta `MASTER` para o mesmo WABA ou conta `MASTER` marcada como inativa (`released`) ainda recebendo eventos da Meta.
**Primeira ação:** Evento de qualidade recebido sem conta mestre única no WABA. Confira o cadastro das contas oficiais mestre e se master.send foi desligada. Hoje o nível é crítico. Corrija a duplicidade ou o estado da conta mestre antes de religar os envios pelo mestre.
**Quem decide:** o administrador da plataforma (`SUPER_ADMIN`) e o dono (MASTER_AGENCY). Substituto pendente (0.45, D43).
**Como desfazer:** corrigido o cadastro em `channel_accounts`/`whatsapp_cloud_accounts` para haver uma única conta `MASTER` ativa por WABA e conferida a qualidade no painel da Meta, o `SUPER_ADMIN` religa `master.send` (`desligado: false`) por `PUT /api/admin/whatsapp/master/:id/send` com motivo registrado em `governance_events`.

### WABA sem conta mestre cadastrada (`master-quality-unknown-waba:`)

**Sintoma:** mensagem "Número da agência: evento de qualidade recebido para WABA sem conta mestre cadastrada (WABA X)... Nenhuma pausa foi acionada." Sai de `backend/src/modules/channels/masterQuality.ts` pelo webhook `phone_number_quality_update` quando o WABA não possui nenhuma conta `MASTER` (ativa ou inativa), como WABA desconhecido ou conta `CLIENT` inativa/desconectada, só com `WHATSAPP_MASTER_QUALITY_ENABLED=1`. Hoje o nível é aviso.
**Causa provável:** webhook entregue para um WABA ainda não cadastrado no Growth OS ou para um WABA de cliente cuja conta está inativa/desconectada.
**Primeira ação:** Evento de qualidade recebido para um WABA sem conta mestre cadastrada; nenhuma pausa foi acionada. Confira se o WABA pertence a um cliente inativo ou a uma conta ainda não vinculada. Hoje o nível é aviso. O `master.send` global não é pausado nesse caso.
**Quem decide:** o dono (MASTER_AGENCY) ou o administrador da plataforma (`SUPER_ADMIN`). Substituto pendente (0.45, D43).
**Como desfazer:** não há pausa para desfazer. Se o WABA for do número mestre e ainda não estiver cadastrado, cadastre a conta oficial mestre e confira a qualidade no painel da Meta; se for de cliente desligado, remova a inscrição do webhook no app da Meta.

## Alertas do vigia

Os dois vigias rodam por cron fora do backend. Os scripts, as variáveis e o cron estão em `docs/VIGIA.md`; aqui está só o que fazer quando a mensagem chega. Chegam por Telegram e e-mail.

### Sistema fora do ar (`Growth OS fora do ar`)

Cobre as quatro mensagens do `scripts/vigia.sh`: `Growth OS fora do ar`, `Growth OS continua fora do ar`, `Growth OS voltou` e `TESTE: alerta do Growth OS`.

**Sintoma:** o `/health` respondeu diferente de 200 por 3 rodadas seguidas (`VIGIA_FALHAS`). "Continua fora do ar" repete a cada `VIGIA_REPETIR_MIN` (60 min). "Voltou" chega uma vez. "TESTE" é o teste do dia 1 de cada mês e não é incidente: só confira que chegou no Telegram e no e-mail.
**Causa provável:** o backend caiu ou ficou sem banco; deploy recente com erro; VPS sem memória ou sem disco.
**Primeira ação:** Abra o Easypanel, veja se `growthos-backend` e `growthos-db` estão rodando e leia o fim do log do backend. Se o último deploy foi há pouco, volte pela página "Deploy que falhou". Se o disco estiver cheio, veja "Disco acima de 80%".
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43). Passou de 30 min: aviso ao cliente (modelo em "Modelos de aviso").
**Como desfazer:** o vigia manda "voltou" sozinho quando o `/health` dá 200. Limite conhecido: se a VPS inteira cair, o vigia cai junto e nada avisa (`docs/VIGIA.md`, "Limite conhecido").

### Backup falho (`Backup da VPS falhou`)

Cobre cinco das seis mensagens do `scripts/vigia-backup.sh`: `Backup da VPS falhou`, `Backup da VPS sem cópia nova`, `Backup da VPS: não achei o resumo`, `Backup da VPS: não achei o log` e `Backup da VPS voltou ao normal`. A sexta, `Vigia do backup não conseguiu rodar`, tem página própria abaixo.

**Sintoma:** o fim da última rodada no log do backup é `backup_failed`, ou o `completed_at` do `latest.json` passou de `BACKUP_MAX_H` horas (26), ou um dos dois arquivos sumiu. O aviso repete uma vez por dia enquanto o motivo seguir.
**Causa provável:** o `backup-dbs.sh` falhou (disco cheio, banco fora, cópia externa sem acesso) ou o cron do backup parou.
**Primeira ação:** Leia as últimas linhas de `/var/log/vps-backups.log` e o `completed_at` de `/opt/backups/vps/latest.json`. Se o disco estiver cheio, veja "Disco acima de 80%". Nunca apague backup para abrir espaço sem o dono dizer.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43).
**Como desfazer:** rode o backup à mão e espere o vigia mandar "voltou ao normal". Sem `backup_complete` novo no log, ele não manda. A cópia fora da VPS está pendente (P1 completo, D42). Para restaurar, veja `docs/RESTAURACAO.md`.

### Vigia do backup não rodou (`Vigia do backup não conseguiu rodar`)

**Sintoma:** a mensagem diz que o node não foi achado ou a leitura falhou. Sem a leitura, o vigia não sabe do backup e avisa em vez de calar.
**Causa provável:** o cron não tem o PATH do node (nesta VPS o node fica só no nvm do root).
**Primeira ação:** Ponha `NODE_BIN=...` com o caminho do node em `/etc/growthos-vigia.env`, ou `PATH=...` no topo do crontab, e rode `scripts/vigia-backup.sh` à mão como root.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43).
**Como desfazer:** tire a linha de `NODE_BIN` do arquivo de ambiente. O vigia volta a procurar o node no nvm.

## Casos sem alerta automático

Nestes casos ninguém manda mensagem. Quem vê o sintoma abre a página.

### Fila parada (sem alerta automático)

**Sintoma:** mensagens não saem, ou saem muito atrasadas. Leia `fila.whatsapp` no `/health/ready` (o campo vem do `backend/src/modules/ops/health.ts`; chame com o cabeçalho `X-Health-Token`, o token é o `HEALTH_TOKEN` do backend): `oldestQueuedAgeS` é a idade, em segundos, do item mais antigo que já devia ter saído (nulo quer dizer fila em dia); `sending` é quantos estão em envio agora; `failed24h` é quantos falharam nas últimas 24 h. Os limites que indicam problema não estão decididos: pendente (0.20/0.19b, alerta automático).
**Causa provável:** freio ligado por engano (`sends.all`, `master.send` ou variável); chip caído ou em quarentena; EvoGo fora; `sending` alto e fixo, que indica envio preso.
**Primeira ação:** nesta ordem. 1) Veja se há alerta `chip-down:` aberto: se houver, siga a página do chip. 2) Veja se algum freio está ligado: página "Freio geral". 3) Se `sending` não baixa e `oldestQueuedAgeS` só sobe, leia o log do backend e reinicie o `growthos-backend`. 4) Se `failed24h` sobe, leia o erro no log: o motivo costuma ser o mesmo para todos.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43). Os passos 1 a 3 qualquer um faz; no passo 4, chame o dono.
**Como desfazer:** a fila é só espera: ao reiniciar, os itens voltam a ser tentados. Cuidado: uma mensagem que estava saindo na hora do reinício pode sair repetida (caso `SENT_UNSAVED` em `backend/src/modules/whatsapp/outbox.executor.test.ts`: o envio deu certo, mas o banco não gravou). Se você ligou um freio, desligue pela página "Freio geral".

### Disco acima de 80% (sem alerta automático)

**Sintoma:** o `/health` ou o backup falham por falta de espaço, ou `df -h` mostra a VPS acima de 80%. Não há alerta automático hoje (pendente 0.20/0.19b).
**Causa provável:** log grande, backups acumulados, dump de deploy em `/root/backups`, uploads de mídia.
**Primeira ação:** rode `df -h` e ache o que ocupa: `du -xh --max-depth=1 /var /root /opt | sort -h | tail`. Para ver a tendência, use `scripts/medir-recursos.sh` (só lê; regras em `docs/RECURSOS.md`). Não apague backup nem upload sem o dono dizer.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43). Apagar dado de cliente exige decisão do dono.
**Como desfazer:** apagar não se desfaz. Por isso a regra é medir primeiro e apagar só o que o dono autorizar.

### Deploy que falhou (sem alerta automático)

**Sintoma:** o `scripts/deploy.sh` terminou com erro, o `/health` não voltou a 200 depois do deploy, ou o sha no ar não é o esperado.
**Causa provável:** erro no código novo, migração que falhou, ou o build da imagem estourou o tempo.
**Primeira ação:** leia a saída do `scripts/deploy.sh` e o `/health`. Para voltar, no clone de deploy (`/root/gfb-wt/deploy`), dê `git fetch --tags`, ache a tag da versão anterior com `git tag -l 'prod/*' 'rollback/*'` e rode `scripts/deploy.sh backend <tag-anterior> --autorizou <nome> --tarefa <id> --motivo <texto>`. Troque `backend` por `frontend` ou `all` conforme o caso. O script reconhece que a ref é mais antiga e faz a volta; ela exige `--tarefa` e `--motivo`. O script recusa árvore suja, trava ocupada e carga alta; `FORCE=1` aceita ref divergente e carga acima do limite, só com o dono. Só o dono autoriza (`--autorizou`).
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43).
**Como desfazer:** a volta gera uma tag `rollback/...` e uma linha no `deploys.log`. Para refazer o deploy novo, rode o mesmo comando com a ref nova. Migração de banco já aplicada não volta com a imagem: o dump `pre-<sha>` fica em `/root/backups` e a restauração é em `docs/RESTAURACAO.md`. O script não tem outro modo de volta.

### Freio geral: ligar e desligar (com e sem a tela)

**Sintoma:** é preciso parar todo envio de WhatsApp agora: número errado, mensagem errada em massa, dado exposto, conta restringida.
**Causa provável:** não se aplica; é uma ação de contenção. A tabela "Os freios" de `docs/INCIDENTE_NUMERO_MESTRE.md` lista cada freio, o que ele segura e onde se muda. Não é copiada aqui.
**Primeira ação:** a tela das chaves ainda não existe (pendente: ver "Páginas pendentes"). Hoje a chave se grava pelo contêiner, e a linha tem que ficar na organização `_system`: uma chave gravada na organização do cliente não vale. No terminal do contêiner `growthos-backend` (Easypanel), rode `cd /app && node --input-type=module -e "const m = await import('./dist/modules/channels/sendAllowed.js'); await m.setSwitch('sends.all', true, { userId: 'SEU-NOME', motivo: 'TEXTO DO MOTIVO' }); process.exit(0)"`. `sends.all` para todo envio. A chave `master.send` bloqueia o adaptador de modelos do mestre antes da chamada à Meta; esse adaptador ainda não está ligado a nenhum fluxo. O `setSwitch` grava em `app_settings` com `organizationId = _system` e os campos `desligado`, `motivo` e `por`, e escreve uma linha de log que começa com `GOV`. Confira que a linha `GOV` apareceu no log do backend. Se o comando falhar, use a variável: no Easypanel, ponha `WHATSAPP_SENDS_DISABLED=1` no `growthos-backend` (freio geral) ou `LEAD_NOTIFY_DISABLED=1` (só o aviso de lead) e reinicie o serviço. Atenção: na fila e nos lançamentos as chaves exigem `SEND_SWITCHES_ENABLED=1`; nos envios diretos à EvoGo, exigem `DIRECT_SEND_BRAKE_ENABLED=1`. O adaptador do mestre consulta as chaves sem essas variáveis. Confira as variáveis primeiro. A variável não depende da chave: se o terminal do contêiner não abrir, use só ela.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43). Só o dono grava `master.send` com `desligado: false`. O adaptador do mestre consulta essa chave independentemente de `SEND_SWITCHES_ENABLED`.
**Como desfazer:** rode o mesmo comando com `false` no lugar de `true` (a chave vira `desligado: false`, com novo `motivo` e `por`), ou volte a variável para 0 ou apague-a e reinicie. Depois, mande um envio de teste para o número da própria agência e olhe a fila. Linha ausente não segura nada: para parar, grave sempre `desligado: true`.

### Cliente saiu

**Sintoma:** o cliente encerrou o contrato ou pediu para sair.
**Causa provável:** não se aplica; é um procedimento.
**Primeira ação:** 1) Pause os fluxos e os envios do cliente. 2) Desconecte o número do WhatsApp do cliente. 3) Revogue os tokens da Meta e de outros acessos que o cliente deu. 4) Exporte os dados do cliente e entregue a ele. 5) Apague no prazo que o dono definir: a regra de guarda e o apagamento do cliente (`eraseClientData` em `backend/src/modules/crm/privacy.service.ts`) estão em `docs/POLITICA_GUARDA.md`. O prazo da D17 ainda não foi respondido pelo dono: pendente (D17). Até lá, não apague.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43). A data do apagamento é decisão do dono.
**Como desfazer:** os passos 1 a 3 se desfazem: reative os fluxos e reconecte o número e os tokens, se o cliente voltar. O passo 5 não se desfaz; por isso o apagamento é o último e só com ordem do dono.

### Lead reclama ou pede para parar (fora das palavras exatas)

**Sintoma:** um lead escreve para parar em frase que o sistema não reconhece como descadastro (por exemplo uma reclamação em vez de SAIR, PARAR ou CANCELAR; a lista de palavras ainda aguarda a D27).
**Causa provável:** o lead não conhece a palavra, ou está irritado.
**Primeira ação:** quem recebe a mensagem (hoje o dono) grava o descadastro do lead em `contact_suppressions`, em todos os canais do cliente, em até 1 dia útil. Responda com uma linha. Resposta-modelo (texto a aprovar pelo dono): "Tudo certo, você não receberá mais mensagens nossas." Registre como pedido de titular (tarefa 0.29). Proposta: mais de 2 reclamações do mesmo fluxo em 7 dias pausam o fluxo.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43). Pausar o fluxo é decisão do dono.
**Como desfazer:** o lead só volta a receber se ele pedir por escrito. Fluxo pausado volta quando o dono reativar.

### Número mestre restrito

**Sintoma:** a Meta restringiu, limitou ou baniu o número mestre, ou a qualidade ficou vermelha.
**Causa provável:** muitas denúncias, mensagem fora da regra, ou envio em volume acima do nível do número.
**Primeira ação:** pare o envio pelo mestre: grave `master.send` com `desligado: true` pelo comando do contêiner descrito em "Freio geral" (organização `_system`), substituindo `sends.all` por `master.send`. O adaptador de modelos consulta essa chave antes de chamar a Meta; ele ainda não está ligado a nenhum fluxo. Siga o cenário do `docs/INCIDENTE_NUMERO_MESTRE.md`. Avise o cliente por e-mail em até 2 h, para o contato de incidente do cliente (`incident_contact`, pendente da 1C.10), com o modelo "Aviso ao cliente".
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43).
**Como desfazer:** só o dono manda gravar `master.send` com `desligado: false` (mesmo comando de "Freio geral", com `false`), depois que a Meta liberar. Mande um teste para o número da própria agência antes.

### App ou conta da Meta restringido

**Sintoma:** a Meta restringiu o app ou a conta de anúncios: sync parado em vários clientes, e-mail da Meta sobre violação, app em modo restrito.
**Causa provável:** violação de política, denúncia ou revisão pendente do app.
**Primeira ação:** 1) Pause o que depende do app: os syncs de tráfego e de orgânico e qualquer envio ligado à conta. 2) Avise os clientes afetados (modelo "Aviso ao cliente"). 3) Peça a revisão no painel de desenvolvedores da Meta, anexando o que a Meta pedir. 4) Plano de saída, se a revisão demorar: exporte os dados de cada cliente e oriente a conexão direta da conta dele.
**Quem decide:** o dono (MASTER_AGENCY). Substituto pendente (0.45, D43).
**Como desfazer:** liberado o app, reconecte os tokens de cada cliente (página `meta-token:`) e religue os syncs. A saída para conexão direta só se desfaz com a volta do cliente à agência.

## Modelos de aviso

Texto a aprovar pelo dono. Nenhum deles foi usado ainda.

#### Aviso ao cliente (até 2 h depois)

Use quando um incidente crítico passa de 30 min, ou quando houve perda de mensagem recebida. Mande por e-mail ao contato de incidente do cliente (`incident_contact`, pendente da 1C.10).

```
Assunto: Aviso: [o que parou] desde [hora]

Olá, [nome].
O que parou: [o que parou].
Desde quando: [dia e hora, horário de Brasília].
O que fazer enquanto isso: [ação simples; ex.: atender os leads direto pelo celular].
Quando volta: [hora prevista ou "ainda não sabemos; avisamos de novo em 1 hora"].
[assinatura da agência]
```

#### Aviso de manutenção (24 h antes)

```
Assunto: Manutenção em [dia] às [hora]

Olá, [nome].
Em [dia], das [hora] às [hora], o Growth OS fica parado para manutenção.
Durante esse tempo: [o que não funciona e o que fazer].
Depois, tudo volta ao normal sozinho.
```

#### Nota de incidente (até 3 dias úteis)

Escrita por quem reconheceu o alerta, com até 10 linhas:

```
Alerta: [chave ou assunto]. Reconhecido por [nome] em [data e hora].
O que houve: [2 linhas].
Causa: [1 ou 2 linhas; se não souber, "não confirmada"].
Impacto: [quem ficou sem o quê e por quanto tempo].
O que fizemos: [passos].
O que mudou para não repetir: [mudança no código, no processo ou "nada"].
O runbook foi atualizado: [sim, página X / não, porque Y].
```

## Páginas pendentes

O plano pede estas páginas, mas o código que as abre ainda não está no main.

- Direct do Instagram duplicado: página abre com a tarefa IG.8 d.
- ManyChat na mesma conta do Instagram: página abre com a decisão D91.
- Alerta automático de fila parada e de disco: tarefas 0.20 e 0.19b. Quando existirem, as duas páginas de "Casos sem alerta automático" ganham a chave.
- Link da página do runbook na primeira ação do alerta, e nível para `tracking-test-code`: proposta 0.44-b (muda `backend/src/modules/ops/alertLevels.ts`).
- Tela para ligar e desligar as chaves de envio (`sends.all`, `master.send` e as outras): ainda não existe rota nem tela; hoje só o `setSwitch` em `backend/src/modules/channels/sendAllowed.ts`. Sem tarefa aberta: pendente de abrir.
- Contato de incidente do cliente (`incident_contact`): tarefa 1C.10.
- Substituto do dono (quem decide na ausência): tarefa 0.45, decisão D43.

## Regra para quem cria alerta

Toda tarefa que cria alerta novo acrescenta a página aqui. O teste `backend/src/docs/runbook.test.ts` reprova o `npm test` se uma chave de `alertOps` ou um assunto do vigia não tiver página.
