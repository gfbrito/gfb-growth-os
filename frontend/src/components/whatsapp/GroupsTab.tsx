import { useState } from 'react';
import { LaunchList } from '../launches/LaunchList';
import { LaunchDetail } from '../launches/LaunchDetail';

const SELECTED_LAUNCH_KEY = 'growth_selected_launch_id';

interface GroupsTabProps {
  clientId: string;
  /** Abre o inbox na conversa com este telefone (vindo do detalhe do lançamento). */
  onOpenChatWithPhone: (phone: string) => void;
}

// Sub-aba "Grupos VIP & Lançamentos": lista de lançamentos ou o detalhe do
// lançamento escolhido. A escolha fica no sessionStorage (sobrevive à troca
// de sub-aba e ao recarregar a página).
export function GroupsTab({ clientId, onOpenChatWithPhone }: GroupsTabProps) {
  // Groups & Launches state (Bloco B)
  const [selectedLaunchId, setSelectedLaunchId] = useState<string | null>(() => {
    return sessionStorage.getItem(SELECTED_LAUNCH_KEY) || null;
  });

  const handleSelectLaunch = (id: string | null) => {
    setSelectedLaunchId(id);
    if (id) {
      sessionStorage.setItem(SELECTED_LAUNCH_KEY, id);
    } else {
      sessionStorage.removeItem(SELECTED_LAUNCH_KEY);
    }
  };

  return selectedLaunchId ? (
    <LaunchDetail
      launchId={selectedLaunchId}
      onBack={() => handleSelectLaunch(null)}
      onOpenChatWithPhone={onOpenChatWithPhone}
    />
  ) : (
    <LaunchList
      clientId={clientId}
      onSelectLaunch={(id) => handleSelectLaunch(id)}
    />
  );
}
