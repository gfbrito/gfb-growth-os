import type {
  Task,
  TaskCounts,
  AssignableUser,
  TaskStatus,
  ClientRoutineSubscription,
  RoutineReconcilePreview,
  RoutineScheduleOverrides,
} from './taskTypes';

/**
 * O perfil vem do usuário autenticado no backend; o antigo header X-User-Role foi removido.
 * O parâmetro viewerRole das funções abaixo é mantido só para não quebrar as chamadas.
 */
function getHeaders(_viewerRole?: string, clientId?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (clientId) headers['X-Client-Id'] = clientId;
  return headers;
}

/** Erro da API de tarefas com status HTTP e código (ex.: TASK_CONFLICT no 409). */
export class TaskApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'TaskApiError';
    this.status = status;
    this.code = code;
  }
}

export function isTaskConflict(err: unknown): boolean {
  return err instanceof TaskApiError && (err.code === 'TASK_CONFLICT' || err.status === 409);
}

async function toApiError(res: Response, fallback: string): Promise<TaskApiError> {
  const data = await res.json().catch(() => ({} as any));
  return new TaskApiError(data?.error || fallback, res.status, data?.code);
}

export interface FetchTasksParams {
  clientId?: string | null;
  status?: string;
  priority?: string;
  kind?: string;
  area?: string;
  assignedUserId?: string;
  overdue?: boolean;
  dueToday?: boolean;
  q?: string;
}

export async function fetchTasks(
  params: FetchTasksParams = {},
  viewerRole?: string,
  signal?: AbortSignal
): Promise<{ tasks: Task[]; counts: TaskCounts }> {
  const query = new URLSearchParams();
  if (params.clientId) query.set('clientId', params.clientId);
  if (params.status) query.set('status', params.status);
  if (params.priority) query.set('priority', params.priority);
  if (params.kind) query.set('kind', params.kind);
  if (params.area) query.set('area', params.area);
  if (params.assignedUserId) query.set('assignedUserId', params.assignedUserId);
  if (params.overdue) query.set('overdue', 'true');
  if (params.dueToday) query.set('dueToday', 'true');
  if (params.q) query.set('q', params.q);

  const url = `/api/tasks${query.toString() ? `?${query.toString()}` : ''}`;
  // "internal" é filtro (tarefas sem cliente), não um cliente para o header
  const headerClientId = params.clientId && params.clientId !== 'internal' ? params.clientId : undefined;
  const res = await fetch(url, { headers: getHeaders(viewerRole, headerClientId), signal });
  if (!res.ok) {
    throw await toApiError(res, 'Falha ao carregar tarefas');
  }
  return res.json();
}

export async function fetchTaskById(id: string, viewerRole?: string): Promise<{ task: Task }> {
  const res = await fetch(`/api/tasks/${id}`, { headers: getHeaders(viewerRole) });
  if (!res.ok) {
    throw await toApiError(res, 'Falha ao carregar detalhes da tarefa');
  }
  return res.json();
}

export async function createTask(
  taskData: Partial<Task>,
  viewerRole?: string
): Promise<{ task: Task }> {
  const res = await fetch('/api/tasks', {
    method: 'POST',
    headers: getHeaders(viewerRole, taskData.clientId || undefined),
    body: JSON.stringify(taskData),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao criar tarefa');
  }
  return res.json();
}

export async function updateTask(
  id: string,
  taskData: Partial<Task>,
  viewerRole?: string
): Promise<{ task: Task }> {
  const res = await fetch(`/api/tasks/${id}`, {
    method: 'PATCH',
    headers: getHeaders(viewerRole),
    body: JSON.stringify(taskData),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao atualizar tarefa');
  }
  return res.json();
}

export async function updateTaskStatus(
  id: string,
  status: TaskStatus,
  viewerRole?: string
): Promise<{ task: Task }> {
  return updateTask(id, { status }, viewerRole);
}

export async function toggleChecklistItem(
  taskId: string,
  checklistId: string,
  viewerRole?: string
): Promise<{ success: boolean; task: Task }> {
  const res = await fetch(`/api/tasks/${taskId}/checklist/${checklistId}`, {
    method: 'PATCH',
    headers: getHeaders(viewerRole),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao atualizar checklist');
  }
  return res.json();
}

export async function deleteTask(
  id: string,
  viewerRole?: string
): Promise<{ success: boolean }> {
  const res = await fetch(`/api/tasks/${id}`, {
    method: 'DELETE',
    headers: getHeaders(viewerRole),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao excluir tarefa');
  }
  return { success: true };
}

export async function fetchAssignableUsers(viewerRole?: string): Promise<{ users: AssignableUser[] }> {
  const res = await fetch('/api/users?assignable=true', { headers: getHeaders(viewerRole) });
  if (!res.ok) {
    return { users: [] };
  }
  return res.json();
}

export interface TaskComment {
  id: string;
  taskId: string;
  authorId: string;
  authorName: string;
  body: string;
  internal: boolean;
  createdAt: string;
}

export interface TaskHistoryEvent {
  id: string;
  taskId: string;
  type: string;
  from?: any;
  to?: any;
  authorId?: string | null;
  authorName: string;
  createdAt: string;
}

export async function fetchTaskComments(taskId: string, viewerRole?: string): Promise<{ comments: TaskComment[] }> {
  const res = await fetch(`/api/tasks/${taskId}/comments`, { headers: getHeaders(viewerRole) });
  if (!res.ok) throw await toApiError(res, 'Não foi possível carregar os comentários');
  return res.json();
}

export async function createTaskComment(
  taskId: string,
  data: { body: string; internal: boolean },
  viewerRole?: string
): Promise<{ comment: TaskComment }> {
  const res = await fetch(`/api/tasks/${taskId}/comments`, {
    method: 'POST',
    headers: getHeaders(viewerRole),
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao criar comentário');
  }
  return res.json();
}

export async function fetchTaskHistory(taskId: string, viewerRole?: string): Promise<{ events: TaskHistoryEvent[] }> {
  const res = await fetch(`/api/tasks/${taskId}/history`, { headers: getHeaders(viewerRole) });
  if (!res.ok) throw await toApiError(res, 'Não foi possível carregar o histórico');
  return res.json();
}

export async function fetchTaskConfig(viewerRole?: string): Promise<{ timeTrackingEnabled: boolean }> {
  const res = await fetch('/api/tasks/config', { headers: getHeaders(viewerRole) });
  if (!res.ok) return { timeTrackingEnabled: false };
  return res.json();
}

export async function updateTaskConfig(
  enabled: boolean,
  viewerRole?: string
): Promise<{ timeTrackingEnabled: boolean }> {
  const res = await fetch('/api/tasks/config', {
    method: 'PATCH',
    headers: getHeaders(viewerRole),
    body: JSON.stringify({ timeTrackingEnabled: enabled }),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao atualizar configuração');
  }
  return res.json();
}

export async function approveTask(taskId: string, viewerRole?: string): Promise<{ success: boolean; task: Task }> {
  const res = await fetch(`/api/tasks/${taskId}/approve`, {
    method: 'POST',
    headers: getHeaders(viewerRole),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao aprovar tarefa');
  }
  return res.json();
}

export async function requestTaskChanges(
  taskId: string,
  comment: string,
  viewerRole?: string
): Promise<{ success: boolean; task: Task }> {
  const res = await fetch(`/api/tasks/${taskId}/request-changes`, {
    method: 'POST',
    headers: getHeaders(viewerRole),
    body: JSON.stringify({ comment }),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao solicitar ajustes');
  }
  return res.json();
}

export async function endTaskSeries(
  taskId: string,
  viewerRole?: string
): Promise<{ success: boolean; message: string }> {
  const res = await fetch(`/api/tasks/${taskId}/end-series`, {
    method: 'POST',
    headers: getHeaders(viewerRole),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao encerrar série');
  }
  return res.json();
}

export async function fetchTaskRoutines(
  viewerRole?: string
): Promise<{ routines: any[] }> {
  const res = await fetch('/api/task-routines', {
    headers: getHeaders(viewerRole),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao carregar rotinas operacionais');
  }
  return res.json();
}

export async function createTaskRoutine(
  routineData: any,
  viewerRole?: string
): Promise<{ routine: any }> {
  const res = await fetch('/api/task-routines', {
    method: 'POST',
    headers: getHeaders(viewerRole),
    body: JSON.stringify(routineData),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao criar rotina');
  }
  return res.json();
}

export async function updateTaskRoutine(
  id: string,
  routineData: any,
  viewerRole?: string
): Promise<{ routine: any }> {
  const res = await fetch(`/api/task-routines/${id}`, {
    method: 'PATCH',
    headers: getHeaders(viewerRole),
    body: JSON.stringify(routineData),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao atualizar rotina');
  }
  return res.json();
}

/** Prévia da edição: quantas tarefas a mudança de dias cria/encerra nos clientes ativos. */
export async function previewTaskRoutineUpdate(
  id: string,
  routineData: any,
  viewerRole?: string
): Promise<RoutineReconcilePreview> {
  const res = await fetch(`/api/task-routines/${id}?dryRun=1`, {
    method: 'PATCH',
    headers: getHeaders(viewerRole),
    body: JSON.stringify(routineData),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao calcular as mudanças da rotina');
  }
  return (await res.json()).preview;
}

export async function deleteTaskRoutine(
  id: string,
  viewerRole?: string
): Promise<void> {
  const res = await fetch(`/api/task-routines/${id}`, {
    method: 'DELETE',
    headers: getHeaders(viewerRole),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao excluir rotina');
  }
}

export async function fetchClientRoutines(
  clientId: string,
  viewerRole?: string
): Promise<{ subscriptions: ClientRoutineSubscription[] }> {
  const url = `/api/clients/${encodeURIComponent(clientId)}/task-routines`;
  const res = await fetch(url, {
    headers: getHeaders(viewerRole),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao carregar rotinas do cliente');
  }
  return res.json();
}

export interface RoutineSubscriptionPayload {
  enabled: boolean;
  assignedUserId?: string;
  /** null = voltar aos dias padrão; ausente = não mexe */
  scheduleOverrides?: RoutineScheduleOverrides | null;
}

export interface RoutineSubscriptionResult {
  success: boolean;
  enabled: boolean;
  createdCount?: number;
  endedCount?: number;
  removedTaskCount?: number;
  subscription?: any;
}

/** Destino da inscrição: cliente ou a própria agência ('__agency__'). */
function subscriptionUrl(targetId: string, routineId: string): string {
  return targetId === '__agency__'
    ? `/api/agency/task-routines/${encodeURIComponent(routineId)}`
    : `/api/clients/${encodeURIComponent(targetId)}/task-routines/${encodeURIComponent(routineId)}`;
}

/** Prévia de ativar/ajustar dias de uma inscrição (nada é gravado). */
export async function previewRoutineSubscription(
  targetId: string,
  routineId: string,
  data: RoutineSubscriptionPayload,
  viewerRole?: string
): Promise<RoutineReconcilePreview> {
  const res = await fetch(`${subscriptionUrl(targetId, routineId)}?dryRun=1`, {
    method: 'PUT',
    headers: getHeaders(viewerRole),
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao calcular as mudanças');
  }
  return (await res.json()).preview;
}

export async function setClientRoutine(
  clientId: string,
  routineId: string,
  data: RoutineSubscriptionPayload,
  viewerRole?: string
): Promise<RoutineSubscriptionResult> {
  const res = await fetch(`/api/clients/${encodeURIComponent(clientId)}/task-routines/${encodeURIComponent(routineId)}`, {
    method: 'PUT',
    headers: getHeaders(viewerRole),
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao alterar rotina do cliente');
  }
  return res.json();
}


/** Inscrições de rotinas da própria agência (tarefas internas, clientId "__agency__"). */
export async function fetchAgencyRoutines(
  viewerRole?: string
): Promise<{ subscriptions: ClientRoutineSubscription[] }> {
  const res = await fetch('/api/agency/task-routines', { headers: getHeaders(viewerRole) });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao carregar rotinas da agência');
  }
  return res.json();
}

export async function setAgencyRoutine(
  routineId: string,
  data: RoutineSubscriptionPayload,
  viewerRole?: string
): Promise<RoutineSubscriptionResult> {
  const res = await fetch(`/api/agency/task-routines/${encodeURIComponent(routineId)}`, {
    method: 'PUT',
    headers: getHeaders(viewerRole),
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    throw await toApiError(res, 'Erro ao alterar rotina da agência');
  }
  return res.json();
}
