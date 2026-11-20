import { useState } from 'react';
import { toast } from '../ui/Toast';

/**
 * Assistente de importação de CSV em 4 etapas (sub-aba import). O estado vive no contêiner, então a
 * etapa e o texto colado sobrevivem à troca de sub-aba.
 */
export function useCsvImport(clientId: string, reloadCrmData: () => void) {
  const [importStep, setImportStep] = useState<1 | 2 | 3 | 4>(1);
  const [csvRawText, setCsvRawText] = useState('');
  const [parsedRows, setParsedRows] = useState<any[]>([]);
  const [columnMapping, setColumnMapping] = useState({
    name: 'Nome',
    email: 'Email',
    phone: 'WhatsApp',
    product: 'Produto',
    amount: 'Valor',
    date: 'Data',
  });
  const [importSuccessResult, setImportSuccessResult] = useState<any>(null);
  // Base legal dos contatos da planilha (LGPD-10): obrigatória para importar
  const [importLegalBasis, setImportLegalBasis] = useState<'' | 'CONTRATO' | 'CONSENTIMENTO' | 'LEGITIMO_INTERESSE'>('');

  const handleParseCsv = () => {
    if (!csvRawText.trim()) return;
    const lines = csvRawText.trim().split('\n');
    if (lines.length < 2) return;
    const headers = lines[0].split(',').map((h) => h.trim().replace(/^"|"$/g, ''));
    const rows = lines.slice(1).map((line) => {
      const vals = line.split(',').map((v) => v.trim().replace(/^"|"$/g, ''));
      const obj: any = {};
      headers.forEach((h, idx) => {
        obj[h] = vals[idx] || '';
      });
      return obj;
    });
    setParsedRows(rows);
    setImportStep(2);
  };

  const handleExecuteImport = () => {
    setImportStep(3);
    const mapped = parsedRows.map((r) => ({
      name: r[columnMapping.name] || '',
      email: r[columnMapping.email] || '',
      phone: r[columnMapping.phone] || '',
      product: r[columnMapping.product] || '',
      amount: r[columnMapping.amount] || '',
      date: r[columnMapping.date] || '',
    }));

    // Em lotes de 500 linhas por requisição (PERF-2); falha mostra a causa e o que já entrou (UX-11)
    (async () => {
      const BATCH = 500;
      const total = { totalProcessed: 0, createdCount: 0, mergedCount: 0, ordersCreatedCount: 0, skippedCount: 0, executionTimeMs: 0, sampleLeads: [] as any[], detectedPlatform: 'GENERIC' };
      try {
        for (let i = 0; i < mapped.length; i += BATCH) {
          const res = await fetch('/api/crm/import-csv', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clientId, rows: mapped.slice(i, i + BATCH), legalBasis: importLegalBasis }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(`${data.error || 'Falha na importação'}${i > 0 ? ` (as primeiras ${i} linhas já foram importadas)` : ''}`);
          total.totalProcessed += data.totalProcessed || 0;
          total.createdCount += data.createdCount || 0;
          total.mergedCount += data.mergedCount || 0;
          total.ordersCreatedCount += data.ordersCreatedCount || 0;
          total.skippedCount += data.skippedCount || 0;
          total.executionTimeMs += data.executionTimeMs || 0;
          if (total.sampleLeads.length < 5) total.sampleLeads.push(...(data.sampleLeads || []).slice(0, 5 - total.sampleLeads.length));
          total.detectedPlatform = data.detectedPlatform || total.detectedPlatform;
        }
        setImportSuccessResult(total);
        setImportStep(4);
        reloadCrmData();
      } catch (err: any) {
        toast.error(err.message || 'Erro ao processar importação.');
        setImportStep(2);
        reloadCrmData();
      }
    })();
  };

  return {
    importStep, setImportStep,
    csvRawText, setCsvRawText,
    parsedRows, setParsedRows,
    columnMapping, setColumnMapping,
    importSuccessResult, setImportSuccessResult,
    importLegalBasis, setImportLegalBasis,
    handleParseCsv, handleExecuteImport,
  };
}

export type CsvImportData = ReturnType<typeof useCsvImport>;
