# Isolamento por organização

`orgScope` fecha o escopo para usuários sem organização e preserva a visão global de SUPER_ADMIN. Restrições de acesso por cliente e papel continuam valendo.

| Rotas | Filtro |
| --- | --- |
| `/api/tasks` e `/api/tasks/:id/*` | `taskOrgFilter` (tasks/taskOrg.ts): `organization_id` = organização (com cliente, só clientes de `clientWhere`) OU `organization_id` nulo com a regra antiga (cliente acessível ou interna por `internalTaskWhere`). |
| `/api/clients/routines`, `/api/clients/:clientId/task-routines/*` | IDs de clientes acessíveis e validação do cliente antes de ler ou alterar inscrições. |
| `/api/task-routines/*`, `/api/agency/task-routines/*` | `routineOrgWhere`: `organization_id` = organização OU nulo (rotina antiga). Rotina de outra organização = 404 em editar, excluir e ativar; inscrições da agência listadas só das rotinas visíveis. Acesso para OWNER, ADMIN e SUPER_ADMIN. |
| `/api/reports/:clientId/*` | Cliente via `clientWhere` e permissões do módulo; modelos por `organizationId`. |
| `/api/media/*` | Cliente via `clientWhere`, inclusive arquivos e sessões de upload; exige organização. |
| `/api/launches/*` | Exige organização; lançamento e cliente validados pelos filtros existentes. O webhook público de participantes usa sua própria autenticação. |


## Tarefas e rotinas com organização (S-org4)

A lacuna das rotinas globais está fechada: `tasks` e `task_routines` têm `organization_id` (anulável, FK `NOT VALID`).

Quem grava:
- tarefa manual (`POST /api/tasks`): organização do cliente; interna, a de quem cria;
- tarefa de rotina: organização do cliente; rotina da agência, a da rotina ou (rotina antiga) a de quem ativou;
- próxima ocorrência da série: herda a da anterior;
- tarefa de sistema (`ensureSystemTask`): explícita → cliente → chip (`instanceKey`; chip compartilhado sem cliente);
- rotina nova: a organização de quem cria.

Até o backfill nada some: linha com `organization_id` nulo segue a regra antiga.

Lacunas que ficam até o backfill: rotina antiga (nula) aparece para todas as organizações, e a inscrição da agência dela (chave `__agency__`) é uma só para todas; editar uma rotina antiga reconcilia inscrições de clientes de qualquer organização (comportamento antigo). Depois de preenchida, cada rotina é de uma organização só.

### Backfill

Depois do deploy, dentro do container do backend:

```
node scripts/backfill-s-org4.mjs            # só conta (READ ONLY), não grava
node scripts/backfill-s-org4.mjs --aplicar  # grava em lotes (padrão 500, --lote N), lock_timeout 3s, pausa entre lotes
```

Uma organização só no banco: tudo recebe ela. Mais de uma: tarefa com cliente → organização do cliente; interna → a de criador/responsável só se for uma; rotina → a dos clientes inscritos só se for uma e sem inscrição da agência. O resto fica nulo, é contado como "ambíguas" e continua visível pela regra antiga. Idempotente; se "travados" > 0, rode de novo. Validar as FKs só depois (ver SQL_MANUAL.md).

### Guarda das rotas

`backend/src/middlewares/orgScopeRoutes.test.ts` lê (AST) as rotas de `api.routes.ts` e dos routers que ele monta, confere com as rotas montadas no express e falha se uma rota não chegar a um helper de `middlewares/orgScope.ts` (no handler, num middleware da rota ou num `router.use` anterior) e não estiver na lista de exceções com motivo.
