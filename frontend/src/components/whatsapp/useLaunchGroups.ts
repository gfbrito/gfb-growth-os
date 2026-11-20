import { useState } from 'react';
import type { LaunchGroup } from './types';

// Grupos VIP do cliente (carregados junto com conversas e chips no loadData).
// Hoje nenhuma tela lê esta lista: a sub-aba de Grupos usa LaunchList/LaunchDetail,
// que buscam os próprios dados. Mantido para preservar as mesmas chamadas de API.
export function useLaunchGroups(clientId: string) {
  const [groups, setGroups] = useState<LaunchGroup[]>([]);

  const reloadGroups = () => {
    fetch(`/api/launches/groups?clientId=${encodeURIComponent(clientId)}`)
      .then((res) => res.json())
      .then((data) => setGroups(data.groups || []))
      .catch((err) => console.error(err));
  };

  const handleToggleGroup = (groupId: string, currentStatus: string) => {
    const nextStatus = currentStatus === 'RECEIVING' ? 'PAUSED' : 'RECEIVING';
    setGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, status: nextStatus } : g))
    );
  };

  return { groups, reloadGroups, handleToggleGroup };
}
