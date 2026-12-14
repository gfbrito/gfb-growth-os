// Reservas do dia de um número. O contador só zera no próximo envio,
// então o dia gravado é conferido aqui (fuso de Brasília, como o backend).
export interface CotaInstancia {
  sentTodayCount?: number | null;
  sentCountDay?: string | null;
}

const FUSO = 'America/Sao_Paulo';

function diaEmBrasilia(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(d);
}

export function reservasDeHoje(inst: CotaInstancia, agora: Date): number {
  if (!inst.sentCountDay) return 0;
  const dia = String(inst.sentCountDay).slice(0, 10);
  return dia === diaEmBrasilia(agora) ? (inst.sentTodayCount ?? 0) : 0;
}
