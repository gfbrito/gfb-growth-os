import { useState } from 'react';
import type { SpintaxPreview, WhatsAppInstance } from './types';

export const DEFAULT_SPINTAX =
  '{Olá|Oi|Tudo bem}, {nome}! Seu {acesso exclusivo|desconto especial} foi {liberado|ativado}.';

// SendGate Spintax & Pacing Tester (simulador da sub-aba Chips)
// Usa o chip escolhido no próprio simulador (não o do modal de QR Code), com o primeiro chip como padrão.
export function useSpintaxPreview(instances: WhatsAppInstance[]) {
  const [selectedKey, setSelectedKey] = useState('');
  const simInstanceKey = instances.some((i) => i.instanceKey === selectedKey) ? selectedKey : instances[0]?.instanceKey || '';
  const [spintaxInput, setSpintaxInput] = useState(DEFAULT_SPINTAX);
  const [spintaxResult, setSpintaxResult] = useState<SpintaxPreview>(null);
  const [isTestingSpintax, setIsTestingSpintax] = useState(false);

  const handleTestSpintax = () => {
    setIsTestingSpintax(true);
    fetch('/api/whatsapp/sendgate/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: spintaxInput,
        leadName: 'Beatriz',
        instanceKey: simInstanceKey,
      }),
    })
      .then((res) => res.json())
      .then((data) => setSpintaxResult(data))
      .catch((err) => console.error(err))
      .finally(() => setIsTestingSpintax(false));
  };

  return { simInstanceKey, setSimInstanceKey: setSelectedKey, spintaxInput, setSpintaxInput, spintaxResult, isTestingSpintax, handleTestSpintax };
}

export type SpintaxPreviewState = ReturnType<typeof useSpintaxPreview>;
