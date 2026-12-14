# Carga: roteiro do coordenador

Só o coordenador roda. Só nesta VPS, de madrugada, com teto de CPU e nunca contra produção (D53). O gerador só fala com `127.0.0.1` ou `localhost`.

## Cenário 1: webhook do Instagram

O que faz: POSTs em `/api/webhooks/meta/instagram`, cada um com `CARGA_MUDANCAS` mudanças (padrão 1000), assinados com HMAC-SHA256 em `x-hub-signature-256`. Contas e ids são sintéticos (prefixo 99), então o app grava tudo como "sem dono". Cada POST tem ids novos, para não cair em "já recebido".

Conferido por leitura em `instagram.webhook.ts`: o POST não chama rede externa. Ele só lê `channel_accounts` e grava `inbound_events` e `inbound_items` numa transação. O corpo de 1000 mudanças tem cerca de 190 KB (188028 bytes medidos), abaixo do limite de 2 MB.

### Passo a passo

1. Confira a janela: 01h às 05h de Brasília. Fora dela o `carga.sh` recusa.
2. Crie o arquivo de ambiente do ensaio (fora do repositório, valor de teste, nunca o de produção):
   ```
   PUBLIC_INGEST_ENABLED=meta_webhooks
   META_APP_SECRET_INSTAGRAM=<valor de teste, 8 a 256 caracteres>
   ```
3. Fixe o carimbo do ensaio e suba: `export STAGE_STAMP=$(date -u +%Y%m%d%H%M%S)` e depois `STAGE_ENV_EXTRA=<arquivo> scripts/stage-up.sh <ref>`. Sem fixar, o carimbo é gerado dentro do stage-up e aparece nos nomes dos contêineres (`docker ps --filter label=growthos-stage=1`). O app fica em `127.0.0.1:3901` (`STAGE_APP_PORT`).
4. Em outro terminal, comece a medir recursos:
   ```
   MEDIR_DIR=<pasta> MEDIR_INTERVALO_S=15 MEDIR_DURACAO_H=1 \
   MEDIR_FILTRO=growthos-stage-app scripts/medir-recursos.sh coletar
   ```
   `MEDIR_FILTRO` limita a coluna `conteineres` ao app do ensaio; o padrão `growthos` pegaria também os contêineres de produção desta VPS. Não use `MEDIR_PG_CONTAINER` aqui: o script conecta sem `-d`, o banco `stage` não existe (o stage-up cria só `stage_<STAGE_STAMP>_test`) e a coluna `pg` sairia vazia, sem aviso. As conexões do banco se leem à mão, no passo 5.
5. Rode a carga, com o mesmo valor de teste em `CARGA_META_SECRET`:
   ```
   CARGA_META_SECRET=<mesmo valor de teste> \
   scripts/carga.sh --alvo http://127.0.0.1:3901 --cenario scripts/carga/cenarios/meta-instagram.mjs --degraus 1,5 --segundos 30
   ```
   Degrau 1 é um POST por vez. Degrau 5 são 5 POSTs juntos.

   Durante cada degrau, num terceiro terminal, a cada poucos segundos, leia as conexões do banco e anote o maior total:
   ```
   docker exec growthos-stage-db-<STAGE_STAMP> psql -U stage -d stage_<STAGE_STAMP>_test -tAc \
     "SELECT coalesce(state,'sem_estado'), count(*) FROM pg_stat_activity GROUP BY 1"
   ```
6. Piso: se a memória livre cair abaixo de `CARGA_PISO_MB` (1500), a carga para sozinha com saída 3. Anote e não repita sem ver o motivo.
7. Pare a medição (Ctrl+C ou fim da duração) e rode `scripts/medir-recursos.sh resumo <csv>`.
8. Desmonte: `scripts/stage-down.sh`. Confira que não sobrou contêiner nem banco do ensaio.

O relatório da carga fica em `CARGA_SAIDA` (padrão `/root/backups/carga`), em `.json` e `.md`.

### Tabela do relatório

| Degrau | Mudanças por POST | Total de POSTs | p50 ms | p95 ms | p99 ms | Memória do app (MB) | Conexões do banco (pico) | Atraso do loop do gerador p99 ms | Status |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 1000 | | | | | | | | |
| 5 | 1000 | | | | | | | | |

Memória do app vem da coluna `conteineres` do csv (campo `nome|cpu|MB` do `growthos-stage-app-<STAGE_STAMP>`). Conexões do banco vêm da consulta manual do passo 5 (soma das contagens por estado; pico = maior soma). Percentis e atraso do loop do gerador vêm do relatório da carga. Esse atraso é do próprio gerador, não do app: ele não serve de medida do app. O atraso do loop do app não tem fonte até existir a 0.19.

### Meta

p95 abaixo de 100 ms para responder o webhook: **a confirmar**. O número é uma hipótese do plano (L746). Só vira meta depois da primeira medição.
