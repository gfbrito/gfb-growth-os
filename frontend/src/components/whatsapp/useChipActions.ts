import { useState } from 'react';
import type React from 'react';
import { toast } from '../ui/Toast';

interface ChipActionsDeps {
  /** Recarrega grupos, conversas e chips (o loadData do contêiner). */
  reloadAll: () => void;
  setActiveInstanceKey: (key: string) => void;
}

// Ações da sub-aba Chips: QR Code, cadastro de instância, "Atualizar status"
// e a marcação manual de conexão. O estado fica no contêiner porque os modais
// são renderizados fora da sub-aba.
export function useChipActions({ reloadAll, setActiveInstanceKey }: ChipActionsDeps) {
  const [showQrModal, setShowQrModal] = useState(false);
  const [qrCodeData, setQrCodeData] = useState<string>('');
  const [qrError, setQrError] = useState<string | null>(null);
  const [showAddInstanceModal, setShowAddInstanceModal] = useState(false);
  const [newInstanceName, setNewInstanceName] = useState('');
  const [newInstancePhone, setNewInstancePhone] = useState('');
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Instance QR Connect
  const handleOpenQrModal = (instanceKey: string) => {
    setActiveInstanceKey(instanceKey);
    setQrCodeData('');
    setQrError(null);
    fetch(`/api/whatsapp/connect/${encodeURIComponent(instanceKey)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.qrCodeBase64) setQrError(data.error || 'Não foi possível gerar o QR Code agora.');
        else setQrCodeData(data.qrCodeBase64);
        setShowQrModal(true);
      })
      .catch(() => {
        setQrError('Não foi possível gerar o QR Code agora.');
        setShowQrModal(true);
      });
  };

  // Atualizar status: consulta o gateway agora (o mesmo trabalho do job de 5 min)
  const handleRefreshStatus = () => {
    setRefreshingStatus(true);
    setStatusMsg(null);
    fetch('/api/whatsapp/instances/refresh-status', { method: 'POST' })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Não foi possível atualizar o status agora.');
        setStatusMsg(
          data.failed > 0
            ? `O gateway não respondeu para ${data.failed} chip(s); o status anterior foi mantido.`
            : data.gatewayReported
              ? 'Status atualizado pelo gateway.'
              : 'O gateway não informa o status destes chips: use os botões manuais.',
        );
        reloadAll();
      })
      .catch((err) => setStatusMsg(err?.message || 'Não foi possível atualizar o status agora.'))
      .finally(() => setRefreshingStatus(false));
  };

  // Fallback manual (só quando o gateway não informa o status do chip): Connected <-> Disconnected
  const handleToggleInstanceStatus = (instanceKey: string) => {
    fetch(`/api/whatsapp/instances/${encodeURIComponent(instanceKey)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Não foi possível alterar o status do chip');
        reloadAll();
      })
      .catch((err) => toast.error(err?.message || 'Não foi possível alterar o status do chip'));
  };

  // Create Instance
  const handleCreateInstance = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newInstanceName.trim()) return;

    fetch('/api/whatsapp/instances', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: newInstanceName,
        phone: newInstancePhone || undefined,
      }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Não foi possível criar a instância');
        setShowAddInstanceModal(false);
        setNewInstanceName('');
        setNewInstancePhone('');
        reloadAll();
      })
      .catch((err) => toast.error(err?.message || 'Não foi possível criar a instância'));
  };

  return {
    showQrModal,
    setShowQrModal,
    qrCodeData,
    qrError,
    showAddInstanceModal,
    setShowAddInstanceModal,
    newInstanceName,
    setNewInstanceName,
    newInstancePhone,
    setNewInstancePhone,
    refreshingStatus,
    statusMsg,
    handleOpenQrModal,
    handleRefreshStatus,
    handleToggleInstanceStatus,
    handleCreateInstance,
  };
}

export type ChipActions = ReturnType<typeof useChipActions>;
