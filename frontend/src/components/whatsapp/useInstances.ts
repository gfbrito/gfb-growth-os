import { useState } from 'react';
import type { WhatsAppInstance } from './types';

// Lista de chips (instâncias) do cliente. Sem efeito próprio: o contêiner
// chama reloadInstances() junto com as outras cargas, na mesma ordem de antes.
export function useInstances(clientId: string) {
  const [instances, setInstances] = useState<WhatsAppInstance[]>([]);
  // Chip usado pelo teste de SendGate e mostrado no modal de QR Code
  const [activeInstanceKey, setActiveInstanceKey] = useState<string>('');

  const reloadInstances = () => {
    fetch(`/api/whatsapp/instances?clientId=${encodeURIComponent(clientId)}`)
      .then((res) => res.json())
      .then((data) => {
        const list = data.instances || [];
        setInstances(list);
        // Chip padrão do teste de SendGate: o primeiro chip real deste cliente (sem chave fixa)
        setActiveInstanceKey((cur) => cur || list[0]?.instanceKey || '');
      })
      .catch((err) => console.error(err));
  };

  return { instances, activeInstanceKey, setActiveInstanceKey, reloadInstances };
}
