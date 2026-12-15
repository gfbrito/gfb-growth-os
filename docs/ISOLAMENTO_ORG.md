# Isolamento por organização

`orgScope` fecha o escopo para usuários sem organização e preserva a visão global de SUPER_ADMIN. Restrições de acesso por cliente e papel continuam valendo.

| Rotas | Filtro |
| --- | --- |
| `/api/tasks` e `/api/tasks/:id/*` | Cliente acessível via `clientWhere`; tarefa interna pelo criador ou responsável membro da organização. |
| `/api/clients/routines`, `/api/clients/:clientId/task-routines/*` | IDs de clientes acessíveis e validação do cliente antes de ler ou alterar inscrições. |
| `/api/task-routines/*`, `/api/agency/task-routines/*` | Dados globais sem coluna de organização; acesso para OWNER, ADMIN e SUPER_ADMIN. |
| `/api/reports/:clientId/*` | Cliente via `clientWhere` e permissões do módulo; modelos por `organizationId`. |
| `/api/media/*` | Cliente via `clientWhere`, inclusive arquivos e sessões de upload; exige organização. |
| `/api/launches/*` | Exige organização; lançamento e cliente validados pelos filtros existentes. O webhook público de participantes usa sua própria autenticação. |

Lacuna conhecida: rotinas globais não têm organização no schema; isolamento depende da migração que acrescenta organization_id (tarefa S-org4).
