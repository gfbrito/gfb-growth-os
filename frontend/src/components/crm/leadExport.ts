import { toast } from '../ui/Toast';

/** Export dos dados do titular (LGPD), só para a agência. */
export const handleExportSubject = async (id: string) => {
  try {
    const res = await fetch(`/api/crm/leads/${id}/export`);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'Não foi possível exportar os dados.');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `titular_${id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (err: any) {
    toast.error(err.message);
  }
};
