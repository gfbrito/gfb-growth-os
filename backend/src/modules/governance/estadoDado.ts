/**
 * Estado do dado (GOV-10): vocabulário único para dizer se um número pode ser lido como verde.
 * Biblioteca pura: sem banco, sem rota, sem chave. Relógio e política entram por parâmetro.
 *
 * Regra de ouro: sem política cadastrada, sem sincronização ou com sync velho, nunca devolve OK.
 * Os valores reais dos limiares são decisão D-14; aqui só existe o formato (e defaults nos testes).
 */
import type { AlertasResponse } from "../traffic/traffic.types.js";

export type ClasseDado = "insights" | "leads" | "organico";

/** Limiar de frescor por classe, em milissegundos. Classe ausente = sem política para ela. */
export type PoliticaFrescor = Partial<Record<ClasseDado, { maxIdadeMs: number }>>;

export type MotivoNaoAvaliado =
  | "SEM_POLITICA"
  | "politica_invalida"
  | "relogio_invalido"
  | "indisponivel_api"
  | "sync_invalido"
  | "sync_no_futuro"
  | "valor_invalido";

export type EstadoDado =
  | { estado: "OK" }
  | { estado: "ZERO" }
  | { estado: "SEM_DADOS" }
  | { estado: "DESATUALIZADO"; idadeMs: number; maxIdadeMs: number }
  | { estado: "NAO_AVALIADO"; motivo: MotivoNaoAvaliado }
  | { estado: "PAUSADO"; motivo: "pausado" | "folga" }
  | { estado: "ERRO_COLETA" };

export interface EntradaEstadoDado {
  classe: ClasseDado;
  /** Relógio injetado. */
  agora: Date;
  politica?: PoliticaFrescor | null;
  /** Último sync bem-sucedido da classe; null/undefined = nunca sincronizou. */
  ultimoSync?: Date | string | null;
  /** Valor lido (gasto, leads, alcance...). null/undefined = sem valor; 0 = zero real. */
  valor?: number | null;
  /** A última tentativa de coleta falhou. */
  erroColeta?: boolean;
  /** Conta/campanha pausada ou cliente em folga: ausência de dado é esperada. */
  pausado?: boolean;
  folga?: boolean;
  /** A API não devolveu a informação (ex.: saldo indisponível). */
  indisponivelApi?: boolean;
}

export function estadoDado(e: EntradaEstadoDado): EstadoDado {
  if (e.folga) return { estado: "PAUSADO", motivo: "folga" };
  if (e.pausado) return { estado: "PAUSADO", motivo: "pausado" };

  // Saldo/API indisponível vale mesmo sem política: o motivo é sempre indisponivel_api.
  if (e.indisponivelApi) return { estado: "NAO_AVALIADO", motivo: "indisponivel_api" };

  const lim = e.politica?.[e.classe];
  if (!lim) return { estado: "NAO_AVALIADO", motivo: "SEM_POLITICA" };
  if (!Number.isFinite(lim.maxIdadeMs) || lim.maxIdadeMs < 0) {
    return { estado: "NAO_AVALIADO", motivo: "politica_invalida" };
  }
  const agoraMs = e.agora instanceof Date ? e.agora.getTime() : NaN;
  if (!Number.isFinite(agoraMs)) return { estado: "NAO_AVALIADO", motivo: "relogio_invalido" };

  if (e.erroColeta) return { estado: "ERRO_COLETA" };

  if (e.ultimoSync == null) return { estado: "SEM_DADOS" };
  const sync = e.ultimoSync instanceof Date ? e.ultimoSync.getTime() : new Date(e.ultimoSync).getTime();
  if (!Number.isFinite(sync)) return { estado: "NAO_AVALIADO", motivo: "sync_invalido" };
  const idadeMs = agoraMs - sync;
  if (idadeMs < 0) return { estado: "NAO_AVALIADO", motivo: "sync_no_futuro" };
  // Fronteira: idade igual ao limiar ainda é fresca; só acima dele é velha.
  if (idadeMs > lim.maxIdadeMs) return { estado: "DESATUALIZADO", idadeMs, maxIdadeMs: lim.maxIdadeMs };

  if (e.valor == null) return { estado: "SEM_DADOS" };
  if (!Number.isFinite(e.valor)) return { estado: "NAO_AVALIADO", motivo: "valor_invalido" };
  return e.valor === 0 ? { estado: "ZERO" } : { estado: "OK" };
}

const MOTIVOS: Record<string, string> = {
  SEM_POLITICA: "Sem política de frescor cadastrada para este tipo de dado.",
  politica_invalida: "Política de frescor inválida para este tipo de dado.",
  relogio_invalido: "Relógio de avaliação inválido.",
  indisponivel_api: "A API não devolveu a informação.",
  sync_invalido: "Data da última sincronização inválida.",
  sync_no_futuro: "Data da última sincronização está no futuro.",
  valor_invalido: "Valor lido inválido.",
};

/**
 * Converte um estado que impede a avaliação para o formato de `puladas` do evaluateAlerts
 * (`AlertasResponse["regras_puladas"]`). OK e ZERO devolvem null: a regra pode ser avaliada.
 */
export function paraPulada(tipo: string, s: EstadoDado): AlertasResponse["regras_puladas"][number] | null {
  switch (s.estado) {
    case "OK":
    case "ZERO":
      return null;
    case "SEM_DADOS":
      return { tipo, motivo: "Dado ainda não sincronizado." };
    case "DESATUALIZADO":
      return { tipo, motivo: "Dado desatualizado: última sincronização acima do limite da política." };
    case "ERRO_COLETA":
      return { tipo, motivo: "A última coleta falhou." };
    case "PAUSADO":
      return { tipo, motivo: s.motivo === "folga" ? "Cliente em folga." : "Conta pausada." };
    case "NAO_AVALIADO":
      return { tipo, motivo: MOTIVOS[s.motivo] ?? "Não avaliado." };
  }
}
