# Inventário dos webhooks da EvoGo e da Evolution (tarefa 0.15, P6)

> **ATENÇÃO: nada neste roteiro troca webhook.** O script só faz GET. O chip final 3763 também serve o sistema Grupos (D26). Não mude nenhum endereço, nem a URL global da EvoGo, antes de o dono escolher a saída da D26.

Quem roda: o coordenador. O agente que escreveu o script nunca o rodou contra servidor de verdade.

## 1. Como rodar

Passe as variáveis só no ambiente da sessão. Não grave em arquivo do repositório.

| Variável | Para que serve |
|---|---|
| `EVOGO_URL`, `EVOGO_ADMIN_KEY` | endereço da EvoGo e chave global (cabeçalho `apikey`) |
| `EVOLUTION_URL`, `EVOLUTION_KEY` | endereço da Evolution e sua chave |
| `EVOGO_GLOBAL_WEBHOOK` | opcional: valor de `WEBHOOK_URL` do serviço EvoGo (passo 2.1) |
| `GOS_WEBHOOK_HOSTS` | hosts do Growth OS, separados por vírgula (ex.: `cliente.gfbdigital.com.br`) |
| `GRUPOS_WEBHOOK_HOSTS` | hosts do Grupos, separados por vírgula |

Servidor sem as duas variáveis é pulado com aviso. Variável mal escrita (sem `http://` ou `https://`) faz o script sair com código 2.

```
node scripts/inventario-webhooks.mjs > /root/gfb-wt/coord/logs/inventario-webhooks.md
node scripts/inventario-webhooks.mjs --json > /root/gfb-wt/coord/logs/inventario-webhooks.json
```

Salve fora do repositório. A saída mostra só os 4 últimos dígitos do número e a URL sem query string. Nunca mostra token nem apikey. Mesmo assim, confira antes de colar em qualquer lugar.

O script lê: `GET /instance/all` (EvoGo), `GET /instance/fetchInstances` e `GET /webhook/find/{instância}` (Evolution v2, rotas da documentação, não conferidas em código). Se uma delas responder 404, a linha sai como "não lido".

## 2. Passos que o script não alcança

### 2.1 URL global da EvoGo
Ela é a variável `WEBHOOK_URL` do serviço EvoGo no Easypanel e não sai na API. Leia no painel (leitura liberada, D45), copie para `EVOGO_GLOBAL_WEBHOOK` e rode de novo. Só leia. Nunca mude.

A EvoGo manda cada evento para a URL da instância e para a global. Trocar a global muda todos os chips, inclusive os do Grupos.

### 2.2 Quem chama as rotas antigas
Rotas: `/api/whatsapp/inbound-webhook` (`routes/api.routes.ts:351`) e `/api/launches/participant-webhook` (`routes/api.routes.ts:229`). A `inbound-webhook` está fechada por `middlewares/auth.ts:255` até a Fase 1.

Leia o log do proxy do Growth OS por 24 horas. Conte só origem (IP ou host) e caminho. Não copie corpo, cabeçalho nem token.

| Caminho | Origem | Chamadas em 24 h | Observação |
|---|---|---|---|
| `/api/whatsapp/inbound-webhook` | | | |
| `/api/launches/participant-webhook` | | | |

## 3. Tabela da P6 (colar o resultado)

| Chip (final) | Sistema | Webhook da instância | URL global | Quem recebe | Observação |
|---|---|---|---|---|---|
| | | | | | |

A linha "quem recebe a URL global" não pode ficar vazia: a 1.5-evogo recusa ligar o primeiro chip sem ela. O dono revisa a tabela.

## 4. Saídas da D26 para a URL global

O dono escolhe. Este roteiro não escolhe.

- (a) Servidor EvoGo separado para o Growth OS, com URL global própria.
- (b) O receptor da URL global descarta as instâncias que não estão numa lista.
- (c) O Growth OS fica com a URL global e repassa ao Grupos só as instâncias dele.

Lembrete da D102: o aviso ao lead vale pelos dois caminhos, chip não oficial (EvoGo ou Evolution) e número oficial da Meta, tudo atrás de chave desligada.

A porta de entrada Evolution é provisória e fica fechada por padrão. Para uso futuro, exige URL assinada para a conta e cabeçalho `x-webhook-secret` dedicado; a compatibilidade dessa configuração com o gateway real ainda precisa ser confirmada na N12. A identificação do cliente vem da conta no banco.
