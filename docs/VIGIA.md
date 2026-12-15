# Vigia do /health e alerta por Telegram e e-mail

Dois scripts sem dependência nova (bash, curl, flock, base64), que rodam fora do processo do backend.

- `scripts/alerta.sh <assunto> <texto>`: manda a mesma mensagem por Telegram e por e-mail.
- `scripts/vigia.sh`: chama o `/health` e usa o `alerta.sh` quando o Growth OS cai, segue fora ou volta.

## Variáveis do alerta.sh

| Variável | Para que serve |
|---|---|
| `TELEGRAM_BOT_TOKEN` ou `TELEGRAM_BOT_TOKEN_FILE` | token do bot (direto ou arquivo com o token) |
| `TELEGRAM_CHAT_ID` | conversa ou grupo que recebe |
| `ALERT_EMAIL_TO` | destino; vários separados por vírgula |
| `ALERT_EMAIL_FROM` | remetente |
| `ALERT_SMTP_URL` | ex.: `smtps://smtp.exemplo.com:465` ou `smtp://smtp.exemplo.com:587` (TLS é obrigatório nos dois) |
| `ALERT_SMTP_USER` | usuário do SMTP |
| `ALERT_SMTP_PASS` ou `ALERT_SMTP_PASS_FILE` | senha do SMTP (direto ou arquivo com a senha) |

Regras:

- Sem nenhuma dessas variáveis, nada sai: o alerta vai só para o stderr com "sem destino" e o script sai 0.
- Canal configurado pela metade (ex.: token sem `TELEGRAM_CHAT_ID`) conta como falha e aparece no stderr.
- Cada canal falha sozinho. Sai 0 se pelo menos um entregou; sai 1 se todos os configurados falharam.
- Token e senha vão num arquivo de configuração do curl (`-K`, modo 600, apagado no fim). Não aparecem no `ps` nem no log.
- Prefira `*_FILE` com o arquivo em modo 600 a pôr o segredo direto na linha do cron.

## Variáveis do vigia.sh

| Variável | Padrão | Para que serve |
|---|---|---|
| `VIGIA_URL` | `https://cliente.gfbdigital.com.br/health` | endereço checado |
| `VIGIA_FALHAS` | `3` | falhas seguidas antes do primeiro alerta |
| `VIGIA_REPETIR_MIN` | `60` | minutos entre avisos enquanto seguir fora |
| `VIGIA_TIMEOUT_S` | `10` | segundos de espera pela resposta |
| `VIGIA_ESTADO_DIR` | `/var/lib/growthos-vigia` | pasta do estado e do lock |
| `VIGIA_PING_URL` | vazio (desligado) | URL externa de "estou vivo" pingada ao fim de cada rodada |
| `VIGIA_PING_FAIL` | `0` | com `1`, pinga `<VIGIA_PING_URL>/fail` se a rodada detectar problema |
| `VIGIA_PING_TIMEOUT_S` | `10` | segundos de espera pelo ping externo |

Falha é qualquer código diferente de 200 ou nenhuma resposta no prazo. Com cron de 1 minuto, o primeiro alerta sai em cerca de 3 minutos. Se o alerta não sair, o vigia escreve no stderr, sai 1 e tenta de novo na rodada seguinte. O `flock` impede duas rodadas ao mesmo tempo.

Mensagens (assunto na primeira linha):

- `Growth OS fora do ar`: quantas falhas, desde quando e a primeira ação.
- `Growth OS continua fora do ar`: a cada `VIGIA_REPETIR_MIN` enquanto seguir fora.
- `Growth OS voltou`: uma vez, quando o `/health` volta a dar 200.
- `TESTE: alerta do Growth OS`: o teste mensal.

As horas saem no horário de Brasília.

## Cron sugerido

Arquivo de ambiente `/etc/growthos-vigia.env` (modo 600, dono root) com as variáveis acima, usando `*_FILE` para os segredos. Linha do cron do root:

```
* * * * * set -a; . /etc/growthos-vigia.env; set +a; /caminho/do/repo/scripts/vigia.sh >> /var/log/growthos-vigia.log 2>&1
```

## Teste mensal

No dia 1 de cada mês (ou à mão):

```
0 10 1 * * set -a; . /etc/growthos-vigia.env; set +a; /caminho/do/repo/scripts/vigia.sh --teste >> /var/log/growthos-vigia.log 2>&1
```

Conferir que a mensagem "TESTE: alerta do Growth OS" chegou no Telegram e no e-mail. Se não chegou, ver o fim de `/var/log/growthos-vigia.log`.

## Ping externo ("estou vivo")

Se `VIGIA_PING_URL` existir no ambiente (por exemplo, uma URL do Healthchecks.io ou de outro serviço de heartbeat), o `vigia.sh` pinga essa URL com `curl` ao fim de cada rodada. Sem a variável, nada muda e nenhum ping externo é feito.

Regras:

- Timeout curto (`--max-time`, padrão `10` segundos, ajustável por `VIGIA_PING_TIMEOUT_S`).
- A URL pode conter token secreto: ela vai num arquivo de configuração do `curl` (`-K`, modo 600, apagado no fim) e nunca aparece no `ps` nem no log.
- Se o ping externo falhar (rede, timeout ou resposta de erro), o vigia não cai: apenas registra `ping externo falhou` no stderr e mantém o próprio resultado da rodada.
- Se a rodada detectar problema (falha no `/health` ou erro ao alertar/gravar estado), o vigia continua pingando a URL normal por padrão (mostrando que o vigia segue rodando). Com `VIGIA_PING_FAIL=1`, nesse caso ele pinga a URL com o sufixo `/fail`.
- `--teste` e rodadas puladas pelo `flock` não disparam ping externo.
- Só o `vigia.sh` lê `VIGIA_PING_URL`, então ela pode ficar no mesmo `/etc/growthos-vigia.env` sem afetar o `vigia-backup.sh`.

## Limite conhecido

Hoje o vigia roda por cron nesta mesma VPS. Ele pega o backend fora do ar, mas não pega a VPS inteira fora do ar sozinho (o cron cai junto). Para cobrir queda da VPS ou do cron sem mover o script, configure `VIGIA_PING_URL` apontando para um serviço externo de "estou vivo"; também continua possível rodar o mesmo script num host externo, sem mudar o código.

## Vigia do backup da VPS

`scripts/vigia-backup.sh` lê o log e o `latest.json` do backup diário, sem alterar nenhum dos dois, e chama o `alerta.sh`. Precisa de `bash`, `node`, `flock` e `date`. Roda como root, porque os dois arquivos são modo 600.

| Variável | Padrão | Para que serve |
|---|---|---|
| `BACKUP_LOG` | `/var/log/vps-backups.log` | log do backup (uma linha JSON por evento; linha que não é JSON é ignorada) |
| `BACKUP_LATEST_JSON` | `/opt/backups/vps/latest.json` | resumo do último backup completo |
| `BACKUP_MAX_H` | `26` | idade máxima do `completed_at`, em horas |
| `NODE_BIN` | `node` do PATH, senão o mais novo em `~/.nvm` | caminho do node; o cron não tem o PATH do usuário |
| `VIGIA_ESTADO_DIR` | `/var/lib/growthos-vigia` | mesma pasta do vigia do /health; o arquivo é `backup.estado` |

O alerta usa as mesmas variáveis do `alerta.sh` (Telegram e e-mail). Sem elas, nada sai.

Quando avisa:

- `Backup da VPS falhou`: o último evento de fim de rodada do log (`backup_failed` ou `backup_complete`, o nome que o backup-dbs.sh grava) é `backup_failed`. Traz a data e o número de `failures`. Evento com outro nome não alerta. Se o backup quebrar por exceção, o backup-dbs.sh grava só `failure` e nenhum `backup_failed`; nesse caso só o limite de `BACKUP_MAX_H` horas do `latest.json` pega, com até esse atraso.
- `Backup da VPS sem cópia nova`: o `completed_at` do `latest.json` tem mais de `BACKUP_MAX_H` horas.
- `Backup da VPS: não achei o resumo` e `Backup da VPS: não achei o log`: arquivo ausente ou ilegível.
- `Vigia do backup não conseguiu rodar`: o node não foi achado ou a leitura falhou. Sem leitura não há como saber do backup, então o vigia avisa em vez de calar. Ajuste `NODE_BIN` no `/etc/growthos-vigia.env`.
- `Backup da VPS voltou ao normal`: uma vez, quando nenhum motivo segue ativo.

Se o log novo (depois de rotação) não tiver nenhum fim de rodada, o vigia mantém o aviso de falha e não manda "voltou" até aparecer um `backup_complete`. Só o último 1 MB do log é lido.

Cada motivo avisa uma vez por dia (dia de Brasília). Se o envio falhar, o script sai 1 e tenta de novo na rodada seguinte.

Cron sugerido, duas conferências por dia (usar o mesmo arquivo de ambiente do vigia do /health). Nesta VPS o node só existe em `/root/.nvm/versions/node/*/bin/node`: ponha `NODE_BIN=...` no arquivo de ambiente ou `PATH=...` no topo do crontab. Sem isso o vigia ainda procura no nvm.

```
0 7 * * * set -a; . /etc/growthos-vigia.env; set +a; /caminho/do/repo/scripts/vigia-backup.sh >> /var/log/growthos-vigia.log 2>&1
0 13 * * * set -a; . /etc/growthos-vigia.env; set +a; /caminho/do/repo/scripts/vigia-backup.sh >> /var/log/growthos-vigia.log 2>&1
```

Enquanto o `latest.json` seguir parado desde 03/12 e o log terminar em `backup_failed`, o aviso sai todo dia. É esperado até o backup ser consertado.

## Níveis do alerta no backend

Só valem com `OPS_ALERT_LEVELS_ENABLED=1`. Sem a variável, o `alertOps` age como sempre: todo alerta sai na hora, uma vez a cada 6 h por chave.

| Nível | Canal | Frequência | Cobertura |
|---|---|---|---|
| Crítico | Telegram, e-mail e WhatsApp, na hora | repete a cada 1 h enquanto a causa seguir chamando | segunda a sábado, 08h às 20h59 (Brasília) |
| Crítico fora da cobertura | vai para o resumo da manhã, no topo | uma vez | domingo e fora do horário |
| Urgente (`sistema-fora`, `envio-fora-do-freio`, `vazamento`) | na hora, como crítico | a cada 1 h | 24 h por dia (hoje nenhuma chave casa; "sistema fora" é do `vigia.sh`) |
| Aviso | só no resumo da manhã | uma vez por dia, às 08h | sempre |

Chave fora da tabela vale como crítica.

| Chave | Nível | Primeira ação |
|---|---|---|
| `scheduler-stale:` | crítico | Veja se o backend está de pé e reinicie o serviço se estiver parado. |
| `scheduler-stuck:` | crítico | Leia o log da tarefa que travou e reinicie o backend se ela não andar. |
| `scheduler-failing:` | crítico | Leia o erro no log desta tarefa e corrija a causa. |
| `chip-down:` | crítico | Abra o painel do WhatsApp e reconecte o chip. |
| `lead-notify-failed` | crítico | Confira o SMTP e a EvoGo em Avisos de leads: há lead sem aviso. |
| `meta-token:` | aviso | Reconecte o token da Meta no cadastro do cliente. |
| `monthly-report:` | aviso | Abra o relatório do mês na tela do cliente e envie de novo. |
| `lead-notify-expired` | aviso | Abra a tela Leads do Tráfego, ache os leads com a nota de 6 h na fila e avise o cliente. |
| `media-missing-files` | aviso | Rode a limpeza de mídia ou restaure os arquivos que faltam. |

O reinício do backend perde os avisos guardados para o resumo (ficam em memória, como o controle de repetição). Se o backend subir depois das 08h, o resumo daquele dia é considerado feito: o aviso novo espera as 08h do dia seguinte. Resumo vazio às 08h também fecha o dia. Se os três canais falharem no envio do resumo, ele não é reenviado. O resumo guarda no máximo 200 chaves.
