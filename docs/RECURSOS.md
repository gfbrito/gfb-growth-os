# Medição de recursos e tetos

Quem mede e escolhe os valores é o coordenador (D45). O script só mede. Nenhum valor abaixo está escolhido.

## Como rodar

O script `scripts/medir-recursos.sh` só lê. Roda na VPS, com docker, e grava só dentro de `MEDIR_DIR`.

```
MEDIR_DIR=/root/medicao MEDIR_PG_CONTAINER=<contêiner do Postgres> \
  nohup scripts/medir-recursos.sh coletar > /root/medicao/coleta.log 2>&1 &
```

Pode ir no cron também (uma coleta de 24 h por dia). Padrões: amostra a cada 900 s (`MEDIR_INTERVALO_S`) por 24 h (`MEDIR_DURACAO_H`), contêineres com `growthos` no nome (`MEDIR_FILTRO`), `/proc` real (`MEDIR_PROC`), usuário `postgres` (`MEDIR_PG_USER`). `MEDIR_AMOSTRAS` fixa o número de amostras e vence a duração. Sem `MEDIR_PG_CONTAINER` a coluna `pg` fica vazia. A consulta é um `SELECT` em `pg_stat_activity` e só mostra contagem por estado.

Para a linha de base da VPS, repita por 7 dias.

Resumo do arquivo gerado:

```
scripts/medir-recursos.sh resumo /root/medicao/recursos-AAAA-MM-DD.csv
```

Ele mostra, por contêiner, pico e p95 de memória e CPU; e, da VPS, pico de conexões, pico de load e menor memória disponível. Ao lado de cada número vai a regra deste arquivo. O script não escolhe valor.

## O que olhar no Easypanel

Só o coordenador lê o Easypanel. Para cada serviço `growthos-*`:

- limite de memória configurado hoje;
- prazo de parada (tempo que o contêiner tem para encerrar antes de ser morto);
- quais instâncias do EvoGo cada sistema usa.

Anote os três ao lado do resumo da medição.

## Valores a decidir

As regras são propostas, não decisão. A coluna "valor escolhido" só é preenchida depois da medição.

| Valor | Onde fica | Regra | Valor escolhido |
|---|---|---|---|
| `NODE_OPTIONS=--max-old-space-size` | variável de ambiente do serviço, no Easypanel | proposta: 75% do limite de memória do serviço, em MiB | a medir |
| Limite de memória do serviço | configuração do serviço, no Easypanel | proposta: pico de memória medido + 50% | a medir |
| `DB_CONNECTION_LIMIT` | variável de ambiente do serviço (tarefa 0.18-a) | a definir com o pico de conexões medido, somando todos os serviços que usam o mesmo Postgres | a medir |
| `DB_POOL_TIMEOUT` | variável de ambiente do serviço (tarefa 0.18-a) | a definir com o pico de conexões e o p95 de CPU medidos | a medir |
| Prazo de parada | configuração do serviço, no Easypanel | a definir depois de ver quanto tempo um desligamento limpo leva | a medir |

## Teste de carga

Só nesta VPS, de madrugada, com teto de CPU e nunca contra produção (D53).
