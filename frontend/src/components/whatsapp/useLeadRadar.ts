import { useState } from 'react';
import { toast } from '../ui/Toast';
import type { RadarResult } from './types';

// Estado e ações do LeadRadar. Fica no contêiner (não na aba) para que a busca
// e os resultados sobrevivam à troca de sub-aba, como antes da divisão.
// O LeadRadar só busca quando o usuário clica em Buscar (nada de chamada no carregamento da tela).
export function useLeadRadar(clientId: string) {
  const [radarNiche, setRadarNiche] = useState('');
  const [radarLocation, setRadarLocation] = useState('');
  const [radarMessage, setRadarMessage] = useState<string | null>(null);
  const [radarConfigured, setRadarConfigured] = useState(false);
  const [radarOnlyWpp] = useState(true);
  const [radarResults, setRadarResults] = useState<RadarResult[]>([]);
  const [isSearchingRadar, setIsSearchingRadar] = useState(false);
  const [importedRadarIds, setImportedRadarIds] = useState<Set<string>>(new Set());
  const [radarFeedback, setRadarFeedback] = useState<string | null>(null);

  const handleSearchRadar = () => {
    setIsSearchingRadar(true);
    fetch(`/api/whatsapp/leadradar?niche=${encodeURIComponent(radarNiche)}&location=${encodeURIComponent(radarLocation)}&onlyWithWhatsApp=${radarOnlyWpp}`)
      .then((res) => res.json())
      .then((data) => {
        setRadarResults(data.results || []);
        setRadarConfigured(!!data.configured);
        setRadarMessage(data.message || null);
      })
      .catch((err) => console.error(err))
      .finally(() => setIsSearchingRadar(false));
  };

  const handleImportRadarLead = (item: RadarResult) => {
    fetch('/api/whatsapp/leadradar/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: clientId || '',
        items: [item],
      }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Falha ao importar');
        setImportedRadarIds((prev) => new Set([...prev, item.id]));
        setRadarFeedback(`Lead "${item.contactName || item.businessName}" importado para o CRM!`);
        setTimeout(() => setRadarFeedback(null), 3000);
      })
      .catch((err) => setRadarMessage(err.message));
  };

  const handleImportAllRadar = () => {
    const toImport = radarResults.filter((r) => !importedRadarIds.has(r.id) && !r.isImported);
    if (toImport.length === 0) return;

    fetch('/api/whatsapp/leadradar/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: clientId || '',
        items: toImport,
      }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Falha ao importar');
        toImport.forEach((i) => setImportedRadarIds((prev) => new Set([...prev, i.id])));
        setRadarFeedback(`${data.importedCount} leads importados para o CRM com sucesso!`);
        setTimeout(() => setRadarFeedback(null), 3500);
      })
      .catch((err) => toast.error(err?.message || 'Falha ao importar os leads do LeadRadar'));
  };

  return {
    radarNiche,
    setRadarNiche,
    radarLocation,
    setRadarLocation,
    radarMessage,
    radarConfigured,
    radarResults,
    isSearchingRadar,
    importedRadarIds,
    radarFeedback,
    handleSearchRadar,
    handleImportRadarLead,
    handleImportAllRadar,
  };
}

export type LeadRadarState = ReturnType<typeof useLeadRadar>;
