/**
 * Regras puras do bloco "Controle de envios" (IG.9d): chave, papel e os textos de estado, camada e confirmação.
 * O servidor repete a regra de papel; aqui só evitamos o ida e volta.
 */

/** VITE_IG_SENDS_CONTROL_UI_ENABLED: só "1" mostra o bloco Controle de envios na aba Automações. */
export function igEnviosUiLigada(env: string | undefined | null = import.meta.env?.VITE_IG_SENDS_CONTROL_UI_ENABLED): boolean {
  return env === '1';
}

export type EstadoEnvio = 'ligado' | 'pausado' | 'segurado_teto';
export type CamadaEnvio = 'geral' | 'instagram' | 'motor' | 'cliente';

export interface CamadaStatus { camada: CamadaEnvio; origem?: 'tela' | 'emergencia' | null; segura: boolean; motivo: string | null; desde: string | null; porNome: string | null }
export interface FluxoEnvio { id: string; nome: string; estado: EstadoEnvio; motivo: string | null; usadoHoje: number | null; teto: number | null; voltaEm: string | null }
export interface EstadoEnvios { clientId: string; estado: EstadoEnvio; camadas: CamadaStatus[]; fluxos: FluxoEnvio[]; tetosLigados: boolean }

export const MOTIVO_MAX = 200;

/** Pausar e retomar: OWNER e ADMIN (SUPER_ADMIN passa no servidor). */
export function podePausarEnvios(role: string | null | undefined): boolean {
  return role === 'SUPER_ADMIN' || role === 'OWNER' || role === 'ADMIN';
}

export const ROTULO_ESTADO: Record<EstadoEnvio, string> = {
  ligado: 'Ligado',
  pausado: 'Pausado',
  segurado_teto: 'Segurado pelo limite do dia',
};

const ROTULO_CAMADA: Record<CamadaEnvio, string> = {
  geral: 'Chave geral de envios',
  instagram: 'Chave de envios do Instagram',
  motor: 'Motor de automações',
  cliente: 'Pausa deste cliente',
};
export const rotuloCamada = (c: CamadaEnvio): string => ROTULO_CAMADA[c];

/** HH:MM de Brasília e o dia, para "desde". */
export function horaBrasilia(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const f = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  return f.replace(',', ' às');
}

export const TEXTO_EMERGENCIA = 'Pausado pelo freio de emergência. Só o freio de emergência solta esta pausa.';

/** Pausa do cliente que esta tela pode retomar: só a que ela mesma gravou. */
export function podeRetomarPelaTela(e: Pick<EstadoEnvios, 'camadas'>): boolean {
  const c = e.camadas.find((x) => x.camada === 'cliente');
  return !!c && c.segura && c.origem === 'tela';
}
export function pausadoPorEmergencia(e: Pick<EstadoEnvios, 'camadas'>): boolean {
  const c = e.camadas.find((x) => x.camada === 'cliente');
  return !!c && c.segura && c.origem !== 'tela';
}

/** Uma frase por camada: "Ligado" ou "Desligado desde 17/12 às 09:30 por Ana: motivo". */
export function textoCamada(c: CamadaStatus): string {
  if (!c.segura) return 'Ligado';
  if (c.camada === 'cliente' && c.origem !== 'tela') return TEXTO_EMERGENCIA;
  const quando = horaBrasilia(c.desde);
  const por = c.porNome ? ` por ${c.porNome}` : c.camada === 'cliente' ? '' : ' pela agência';
  const verbo = c.camada === 'cliente' ? 'Pausado' : 'Desligado';
  const motivo = c.motivo ?? (c.camada === 'motor' ? 'o motor ainda não foi liberado' : 'sem motivo registrado');
  return `${verbo}${quando ? ` desde ${quando}` : ''}${por}: ${motivo}`;
}

/** Frase do alto do bloco, para a pessoa que só quer saber se está saindo. */
export function resumoEstado(e: Pick<EstadoEnvios, 'estado' | 'fluxos'>): string {
  if (e.estado === 'pausado') return 'Os envios automáticos deste cliente estão parados. Nada sai até a retomada.';
  if (e.estado === 'segurado_teto') {
    const n = e.fluxos.filter((f) => f.estado === 'segurado_teto').length;
    return `${n === 1 ? '1 automação bateu' : `${n} automações bateram`} o limite do dia. As mensagens voltam amanhã às 08h.`;
  }
  return e.fluxos.length === 0 ? 'Os envios estão liberados. Não há automação ligada.' : 'Os envios automáticos estão liberados.';
}

export function textoFluxo(f: FluxoEnvio, tetosLigados: boolean): string {
  if (f.estado === 'pausado') return 'Pausado junto com o cliente.';
  if (f.estado === 'segurado_teto') {
    const volta = horaBrasilia(f.voltaEm);
    return `Segurado: usou ${f.usadoHoje ?? 0} de ${f.teto ?? 'sem limite'} mensagens hoje${volta ? `; volta em ${volta}` : ''}.`;
  }
  if (!tetosLigados || f.teto === null) return 'Ligado.';
  return `Ligado: usou ${f.usadoHoje ?? 0} de ${f.teto} mensagens hoje.`;
}

export const CONFIRMA_PAUSAR = {
  title: 'Pausar os envios automáticos?',
  message: (cliente: string) => `Nenhuma automação de "${cliente}" envia mensagem enquanto estiver pausado. Quem já está na fila não sai até a retomada.`,
  label: 'Pausar envios',
};
export const CONFIRMA_RETOMAR = {
  title: 'Retomar os envios automáticos?',
  message: (cliente: string) => `As automações de "${cliente}" voltam a enviar. Mensagens que ficaram na fila durante a pausa podem sair.`,
  label: 'Retomar envios',
};

export function validarMotivo(texto: string): string | null {
  const t = texto.trim();
  if (!t) return 'Escreva o motivo da pausa.';
  if (Array.from(t).length > MOTIVO_MAX) return `O motivo pode ter até ${MOTIVO_MAX} caracteres.`;
  return null;
}

const MSG_CODIGO: Record<string, string> = {
  MOTIVO_OBRIGATORIO: 'Escreva o motivo da pausa.',
  FORBIDDEN_ROLE: 'Só o dono ou um administrador pausa ou retoma os envios.',
  PAUSA_DE_EMERGENCIA: TEXTO_EMERGENCIA,
  NOT_FOUND: 'Controle de envios não está disponível para este cliente.',
};
export function mensagemErroEnvios(status: number, code?: string | null): string {
  if (code && MSG_CODIGO[code]) return MSG_CODIGO[code];
  if (status === 0) return 'Sem conexão com o servidor. Verifique a internet e tente de novo.';
  if (status === 403) return MSG_CODIGO.FORBIDDEN_ROLE!;
  if (status === 404) return MSG_CODIGO.NOT_FOUND!;
  return 'Não foi possível concluir. Tente de novo.';
}
