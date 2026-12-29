/**
 * HUB.20: registro rápido de episódio e confirmação semanal (PLANO_HUB 14.1; v06 3.1 e 3.2; emenda §4).
 * Parte pura: opções do formulário, mapa para a categoria do livro, validação e datas de São Paulo.
 *
 * Cultura justa: não se pergunta de quem foi a culpa. Fonte, confiança, fase, gravidade, valores em reais e
 * autor nunca vêm do corpo do pedido.
 */
import { maskFreeText } from "../../ai/context.js";

/** As 10 opções de "o que aconteceu". */
export const FORM_CATEGORIES = [
  "SALDO_PAGAMENTO", "CONTA_BLOQUEADA", "LOCALIZACAO_ERRADA", "WHATSAPP_TELEFONE_ERRADO", "PAGINA_LINK_ERRADO",
  "ORCAMENTO_ERRADO", "ANUNCIO_REPROVADO", "GASTO_ESTRANHO", "LOJA_NAO_ATENDE", "OUTRO",
] as const;
export type FormCategory = (typeof FORM_CATEGORIES)[number];

export type LedgerCategory =
  | "SALDO" | "CARTAO" | "TETO" | "GEO_CONFIG" | "GEO_UF" | "DST_WA" | "DST_PAGINA" | "ORCAMENTO" | "REPROVACAO" | "POS" | "OUTRO";

/** Opção do formulário → categoria do livro. A opção tocada fica em formCategory. */
export const CATEGORIA_DO_FORM: Record<FormCategory, LedgerCategory> = {
  SALDO_PAGAMENTO: "SALDO",
  CONTA_BLOQUEADA: "OUTRO",
  LOCALIZACAO_ERRADA: "GEO_CONFIG",
  WHATSAPP_TELEFONE_ERRADO: "DST_WA",
  PAGINA_LINK_ERRADO: "DST_PAGINA",
  ORCAMENTO_ERRADO: "ORCAMENTO",
  ANUNCIO_REPROVADO: "REPROVACAO",
  GASTO_ESTRANHO: "OUTRO",
  LOJA_NAO_ATENDE: "POS",
  OUTRO: "OUTRO",
};

/** Categoria do livro → categorias que o retro (R1 a R4) grava para o mesmo episódio. Ausente: sem classe retro. */
export const CLASSES_RETRO: Partial<Record<LedgerCategory, LedgerCategory[]>> = {
  SALDO: ["SALDO", "CARTAO", "TETO"],
  ORCAMENTO: ["ORCAMENTO"],
  GEO_CONFIG: ["GEO_UF"],
  DST_WA: ["DST_WA"],
};

export const QUANDO = ["HOJE", "ONTEM", "ESTA_SEMANA", "ANTES", "NAO_SEI"] as const;
export type Quando = (typeof QUANDO)[number];
export const COMO_DESCOBRI = ["CLIENTE", "GERENCIADOR", "LEAD", "AVISO_META", "COLEGA", "OUTRO"] as const;
export const FAIXAS_DE_VALOR = ["ATE_50", "DE_50_A_200", "DE_200_A_1000", "ACIMA_DE_1000", "NAO_SEI"] as const;
export const RESPOSTAS_SEMANAIS = ["NADA", "REGISTREI"] as const;
export type RespostaSemanal = (typeof RESPOSTAS_SEMANAIS)[number];
export type Precisao = "HORA" | "DIA" | "SEMANA" | "DESCONHECIDO";

export const NOTA_MAX = 80;
const LINK_MAX = 500;
const FOLGA_RELOGIO_MS = 5 * 60_000;
const DIA_MS = 86_400_000;
const IDADE_MAX_MS = 400 * DIA_MS;

// ---------------------------------------------------------------- datas (São Paulo)

const FORMATO_SP = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo", hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

function relogioSP(d: Date): Record<string, string> {
  return Object.fromEntries(FORMATO_SP.formatToParts(d).map((p) => [p.type, p.value]));
}

/** AAAA-MM-DD em São Paulo. */
export function diaSP(d: Date): string {
  const p = relogioSP(d);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Instante do relógio de parede de São Paulo (AAAA-MM-DD, HH:MM). */
export function instanteSP(dia: string, hora = "00:00"): Date {
  const chute = Date.parse(`${dia}T${hora}:00Z`);
  const p = relogioSP(new Date(chute));
  const parede = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);
  return new Date(chute - (parede - chute));
}

const somarDias = (dia: string, n: number): string => new Date(Date.parse(`${dia}T00:00:00Z`) + n * DIA_MS).toISOString().slice(0, 10);

/** Segunda-feira (AAAA-MM-DD) da semana de São Paulo em que `agora` cai. */
export function semanaSP(agora: Date): string {
  const hoje = diaSP(agora);
  const diaDaSemana = new Date(`${hoje}T00:00:00Z`).getUTCDay(); // 0 = domingo
  return somarDias(hoje, -((diaDaSemana + 6) % 7));
}

// ---------------------------------------------------------------- validação

export interface EpisodeInput {
  adAccountId: string | null;
  formCategory: FormCategory;
  category: LedgerCategory;
  note: string | null;
  startedAt: Date | null;
  startedAtPrecision: Precisao;
  discoveredAt: Date;
  discoveredVia: (typeof COMO_DESCOBRI)[number];
  endedAt: Date | null;
  moneyBandByManager: (typeof FAIXAS_DE_VALOR)[number];
  evidence: { quando: Quando; link?: string };
  formMs: number | null;
  requestKey: string | null;
}

export type Validacao = { ok: true; valor: EpisodeInput } | { ok: false; code: string; error: string };

const recusa = (code: string, error: string): Validacao => ({ ok: false, code, error });
const vazio = (v: unknown): boolean => v === undefined || v === null || v === "";
const um = <T extends string>(lista: readonly T[], v: unknown): v is T => typeof v === "string" && (lista as readonly string[]).includes(v);

/** Data com hora e fuso (ISO 8601). Sem fuso o servidor leria no relógio dele. */
function dataIso(v: unknown): Date | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Link https sem usuário e senha. Link de conversa leva o telefone no endereço: não entra. */
function linkSeguro(v: unknown): string | null {
  if (typeof v !== "string" || v.length > LINK_MAX) return null;
  let u: URL;
  try {
    u = new URL(v.trim());
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (u.protocol !== "https:" || u.username || u.password) return null;
  if (host === "wa.me" || host === "whatsapp.com" || host.endsWith(".whatsapp.com")) return null;
  return u.href.length <= LINK_MAX ? u.href : null;
}

export function normalizarEpisodio(corpo: unknown, agora: Date): Validacao {
  const b = (corpo && typeof corpo === "object" && !Array.isArray(corpo) ? corpo : {}) as Record<string, unknown>;
  const limite = agora.getTime() + FOLGA_RELOGIO_MS;

  if (!um(FORM_CATEGORIES, b.categoria)) return recusa("INVALID_CATEGORY", "Escolha o que aconteceu.");
  const formCategory = b.categoria;

  let note: string | null = null;
  const texto = typeof b.texto === "string" ? b.texto.replace(/\s+/g, " ").trim() : "";
  if (formCategory === "OUTRO") {
    if (!texto || Array.from(texto).length > NOTA_MAX) return recusa("INVALID_NOTE", "Escreva o que aconteceu em até 80 caracteres.");
    note = Array.from(maskFreeText(texto)).slice(0, NOTA_MAX).join("");
  } else if (texto) {
    return recusa("INVALID_NOTE", "O texto livre só vale na opção Outro.");
  }

  const quando = vazio(b.quando) ? "NAO_SEI" : b.quando;
  if (!um(QUANDO, quando)) return recusa("INVALID_WHEN", "Informe quando começou.");
  const hora = vazio(b.hora) ? null : b.hora;
  if (hora !== null && (typeof hora !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hora) || (quando !== "HOJE" && quando !== "ONTEM"))) {
    return recusa("INVALID_HOUR", "A hora só vale para hoje ou ontem, no formato 14:30.");
  }
  const hoje = diaSP(agora);
  let startedAt: Date | null = null;
  let startedAtPrecision: Precisao = "DESCONHECIDO";
  if (quando === "HOJE" || quando === "ONTEM") {
    startedAt = instanteSP(quando === "HOJE" ? hoje : somarDias(hoje, -1), (hora as string | null) ?? "00:00");
    startedAtPrecision = hora === null ? "DIA" : "HORA";
    if (startedAt.getTime() > limite) return recusa("INVALID_HOUR", "O começo não pode estar no futuro.");
  } else if (quando === "ESTA_SEMANA") {
    startedAt = instanteSP(semanaSP(agora));
    startedAtPrecision = "SEMANA";
  }

  const discoveredAt = vazio(b.descobertoEm) ? agora : dataIso(b.descobertoEm);
  if (!discoveredAt || discoveredAt.getTime() > limite || discoveredAt.getTime() < agora.getTime() - IDADE_MAX_MS) {
    return recusa("INVALID_DISCOVERED_AT", "Informe quando você descobriu (data e hora que já passaram).");
  }
  if (startedAtPrecision === "HORA" && startedAt!.getTime() > discoveredAt.getTime() + FOLGA_RELOGIO_MS) {
    return recusa("INVALID_DISCOVERED_AT", "A descoberta não pode ser antes do começo.");
  }
  if (!um(COMO_DESCOBRI, b.comoDescobri)) return recusa("INVALID_VIA", "Escolha como você descobriu.");

  const faixa = vazio(b.faixaValor) ? "NAO_SEI" : b.faixaValor;
  if (!um(FAIXAS_DE_VALOR, faixa)) return recusa("INVALID_AMOUNT_BAND", "Escolha a faixa de valor.");

  if (typeof b.corrigido !== "boolean") return recusa("INVALID_FIXED", "Informe se você já corrigiu.");
  let endedAt: Date | null = null;
  if (b.corrigido) {
    endedAt = vazio(b.corrigidoEm) ? agora : dataIso(b.corrigidoEm);
    if (!endedAt || endedAt.getTime() > limite || (startedAt && endedAt.getTime() < startedAt.getTime())) {
      return recusa("INVALID_FIXED_AT", "A hora da correção precisa ser depois do começo e não pode estar no futuro.");
    }
  }

  const evidence: EpisodeInput["evidence"] = { quando };
  if (!vazio(b.link)) {
    const link = linkSeguro(b.link);
    if (!link) return recusa("INVALID_LINK", "Cole um link que comece com https e não seja de conversa do WhatsApp.");
    evidence.link = link;
  }

  let formMs: number | null = null;
  if (!vazio(b.tempoMs)) {
    if (typeof b.tempoMs !== "number" || !Number.isInteger(b.tempoMs) || b.tempoMs < 0 || b.tempoMs > 3_600_000) {
      return recusa("INVALID_FORM_TIME", "Tempo do formulário inválido.");
    }
    formMs = b.tempoMs;
  }
  let requestKey: string | null = null;
  if (!vazio(b.chaveEnvio)) {
    if (typeof b.chaveEnvio !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(b.chaveEnvio)) return recusa("INVALID_REQUEST_KEY", "Chave de envio inválida.");
    requestKey = b.chaveEnvio;
  }
  let adAccountId: string | null = null;
  if (!vazio(b.adAccountId)) {
    if (typeof b.adAccountId !== "string" || b.adAccountId.length > 64) return recusa("INVALID_AD_ACCOUNT", "Conta de anúncio inválida.");
    adAccountId = b.adAccountId;
  }

  return {
    ok: true,
    valor: {
      adAccountId, formCategory, category: CATEGORIA_DO_FORM[formCategory], note, startedAt, startedAtPrecision,
      discoveredAt, discoveredVia: b.comoDescobri, endedAt, moneyBandByManager: faixa, evidence, formMs, requestKey,
    },
  };
}
