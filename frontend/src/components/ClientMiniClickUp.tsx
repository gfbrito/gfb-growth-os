import React, { useMemo } from 'react';
import type { TaskScope } from './tasks/taskTypes';
import { TaskBoard } from './tasks/TaskBoard';

interface ClientMiniClickUpProps {
  clientId?: string;
  clientName?: string;
  userRole?: 'MASTER_AGENCY' | 'CLIENT_OWNER' | 'CLIENT_ATTENDANT';
  canManageRoutines?: boolean;
}

export function ClientMiniClickUp({
  clientId = '',
  clientName = 'Cliente',
  userRole = 'CLIENT_OWNER',
  canManageRoutines = true,
}: ClientMiniClickUpProps) {
  // Escopo estável: um objeto novo a cada render recarregava o quadro e resetava o formulário aberto
  const scope = useMemo<TaskScope>(() => ({ kind: 'client', clientId, clientName }), [clientId, clientName]);
  return (
    <TaskBoard
      scope={scope}
      viewerRole={userRole}
      canManageRoutines={canManageRoutines}
    />
  );
}

export default ClientMiniClickUp;
