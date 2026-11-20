import { useState } from 'react';
import type { LeadProfileData } from './useLeadProfile';

/** Simulador de webhook de venda (banner da agência e botão "Testar Compra" da ficha). */
export function useWebhookSimulator(clientId: string, reloadCrmData: () => void, profile: LeadProfileData) {
  const { selectedLead, handleOpenLeadProfile } = profile;
  const [isSimulating, setIsSimulating] = useState<boolean>(false);
  const [simulationStatus, setSimulationStatus] = useState<string | null>(null);

  const handleRunSimulation = (eventType: 'PURCHASE' | 'CART_ABANDON') => {
    if (!clientId) return;
    setIsSimulating(true);
    setSimulationStatus('Gravando venda de teste...');
    fetch(`/api/webhooks/simulate?clientId=${encodeURIComponent(clientId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: eventType === 'PURCHASE' ? 'PURCHASE' : 'CART_ABANDONED',
        customerEmail: selectedLead?.email || 'teste@exemplo.com',
        customerPhone: selectedLead?.phone || '',
        customerName: selectedLead?.name || 'Contato de teste',
        productName: 'Produto de teste',
        amountCents: 100,
      }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Falha na simulação');
        setSimulationStatus(
          eventType === 'PURCHASE'
            ? '✅ Venda de teste gravada (status TESTE: fora da receita e da Meta).'
            : '✅ Carrinho abandonado de teste gravado na recuperação.'
        );
        reloadCrmData();
        if (selectedLead) handleOpenLeadProfile(selectedLead);
      })
      .catch((err) => {
        setSimulationStatus(`❌ Falha na simulação: ${err.message}`);
      })
      .finally(() => {
        setTimeout(() => {
          setIsSimulating(false);
          setSimulationStatus(null);
        }, 5000);
      });
  };

  return { isSimulating, simulationStatus, handleRunSimulation };
}

export type WebhookSimulatorData = ReturnType<typeof useWebhookSimulator>;
