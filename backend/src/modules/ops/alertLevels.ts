/**
 * Níveis do alertOps (0.20a): crítico sai na hora (repete a cada 1 h), aviso vai para o resumo das 08h.
 * Puro, com relógio injetável. Só vale com OPS_ALERT_LEVELS_ENABLED=1 (ver alertOps.ts).
 */
const BRT_OFFSET_MS = -3 * 3600_000;
const HORA_RESUMO = 8;
const HORA_FIM_COBERTURA = 21;
export const MAX_ITENS_RESUMO = 200;
export const DEDUP_DESLIGADO_MS = 6 * 3600_000;
export const DEDUP_CRITICO_MS = 3600_000;

export type Nivel = "critico" | "aviso";

/** Uma linha por prefixo: nível e primeira ação. A ordem não importa, os prefixos não se cobrem. */
const TABELA: ReadonlyArray<{ prefixo: string; nivel: Nivel; acao: string }> = [
  { prefixo: "scheduler-stale:", nivel: "critico", acao: "Veja se o backend está de pé e reinicie o serviço se estiver parado." },
  { prefixo: "scheduler-stuck:", nivel: "critico", acao: "Leia o log da tarefa que travou e reinicie o backend se ela não andar." },
  { prefixo: "scheduler-failing:", nivel: "critico", acao: "Leia o erro no log desta tarefa e corrija a causa." },
  { prefixo: "chip-down:", nivel: "critico", acao: "Abra o painel do WhatsApp e reconecte o chip." },
  { prefixo: "lead-notify-failed", nivel: "critico", acao: "Confira o SMTP e a EvoGo em Avisos de leads: há lead sem aviso." },
  { prefixo: "lead-notify-expired", nivel: "aviso", acao: "Abra a tela Leads do Tráfego, ache os leads com a nota de 6 h na fila e avise o cliente." },
  { prefixo: "meta-token:", nivel: "aviso", acao: "Reconecte o token da Meta no cadastro do cliente." },
  { prefixo: "monthly-report:", nivel: "aviso", acao: "Abra o relatório do mês na tela do cliente e envie de novo." },
  { prefixo: "media-missing-files", nivel: "aviso", acao: "Rode a limpeza de mídia ou restaure os arquivos que faltam." },
  { prefixo: "master-cap:", nivel: "aviso", acao: "Confira o volume de envios do número mestre e o teto diário; ao fechar o teto, novos envios pelo mestre ficam recusados até a meia-noite." },
  { prefixo: "master-marketing:", nivel: "critico", acao: "Revise o modelo reclassificado como MARKETING na Meta; novos envios com esse modelo pelo mestre ficam recusados até voltar a utilidade." },
  { prefixo: "master-quality-critical:", nivel: "critico", acao: "Envios pelo número mestre foram desligados automaticamente (chave master.send). Confira a qualidade e o nível no painel da Meta e siga o plano de incidente do número mestre." },
  { prefixo: "master-quality-yellow:", nivel: "aviso", acao: "Confira a qualidade do número mestre no painel da Meta; o teto diário foi reduzido pela metade para proteger o número." },
  { prefixo: "master-quality-ambiguous:", nivel: "critico", acao: "Evento de qualidade recebido sem conta mestre única no WABA. Confira o cadastro das contas oficiais mestre e se master.send foi desligada." },
  { prefixo: "master-quality-unknown-waba:", nivel: "aviso", acao: "Evento de qualidade recebido para um WABA sem conta mestre cadastrada; nenhuma pausa foi acionada. Confira se o WABA pertence a um cliente inativo ou a uma conta ainda não vinculada." },
];
const ACAO_PADRAO = "Leia o log do backend e procure a chave deste alerta.";

/** Saem na hora mesmo fora da cobertura (L368). Nenhuma chave de hoje casa. */
export const URGENTE_FORA_DA_COBERTURA: readonly string[] = ["sistema-fora", "envio-fora-do-freio", "vazamento"];

const achar = (chave: string) => TABELA.find((l) => chave.startsWith(l.prefixo));

/** Chave fora da tabela é crítica: nunca cala por engano. */
export function nivelDaChave(chave: string): Nivel {
  return achar(chave)?.nivel ?? "critico";
}

export function primeiraAcao(chave: string): string {
  return achar(chave)?.acao ?? ACAO_PADRAO;
}

export const ehUrgente = (chave: string): boolean => URGENTE_FORA_DA_COBERTURA.some((p) => chave.startsWith(p));

/** Relógio de Brasília (UTC-3 fixo): data, hora e dia da semana (0 = domingo). */
function relogioBrt(now: Date): { data: string; hora: number; dia: number } {
  const b = new Date(now.getTime() + BRT_OFFSET_MS);
  return { data: b.toISOString().slice(0, 10), hora: b.getUTCHours(), dia: b.getUTCDay() };
}

/** Segunda a sábado, das 08h00 às 20h59. Domingo nunca. */
export function naCobertura(now: Date): boolean {
  const { hora, dia } = relogioBrt(now);
  return dia !== 0 && hora >= HORA_RESUMO && hora < HORA_FIM_COBERTURA;
}

export interface Decisao {
  destino: "agora" | "resumo";
  /** Janela do dedupe, só quando sai na hora. */
  janelaMs: number;
}

/** Desligado: sempre na hora, 6 h (como antes). Ligado: crítico na cobertura ou urgente sai, o resto vai ao resumo. */
export function decidir(chave: string, now: Date, ligado: boolean): Decisao {
  if (!ligado) return { destino: "agora", janelaMs: DEDUP_DESLIGADO_MS };
  if (nivelDaChave(chave) === "critico" && (naCobertura(now) || ehUrgente(chave))) return { destino: "agora", janelaMs: DEDUP_CRITICO_MS };
  return { destino: "resumo", janelaMs: 0 };
}

interface Item {
  chave: string;
  nivel: Nivel;
  primeira: number;
  ultima: number;
  vezes: number;
  texto: string;
}

/** Data e hora de Brasília, ex.: 15/12 09:00. */
const horaBrt = (t: number) => {
  const [, m, d, hh, mm] = /^\d{4}-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(new Date(t + BRT_OFFSET_MS).toISOString())!;
  return `${d}/${m} ${hh}:${mm}`;
};

/** Avisos guardados em memória até o resumo das 08h. Um reinício perde o que estava guardado. */
export function createResumo(inicio = new Date()) {
  const itens = new Map<string, Item>();
  // Subiu depois das 08h: o resumo de hoje já passou. Aviso novo espera o dia seguinte.
  const b = relogioBrt(inicio);
  let ultimoDia: string | null = b.hora >= HORA_RESUMO ? b.data : null;
  return {
    guardar(chave: string, mensagem: string, now = new Date()): void {
      const t = now.getTime();
      const atual = itens.get(chave);
      if (atual) {
        atual.ultima = t;
        atual.vezes++;
        atual.texto = mensagem;
        return;
      }
      if (itens.size >= MAX_ITENS_RESUMO) {
        // Cheio: sai o aviso mais antigo; se só há críticos, o novo é descartado.
        const velho = [...itens.values()].find((i) => i.nivel === "aviso");
        if (!velho) return;
        itens.delete(velho.chave);
      }
      itens.set(chave, { chave, nivel: nivelDaChave(chave), primeira: t, ultima: t, vezes: 1, texto: mensagem });
    },
    tamanho: () => itens.size,
    /** Passou das 08h em Brasília e o resumo de hoje ainda não saiu. */
    devido(now: Date): boolean {
      const { data, hora } = relogioBrt(now);
      return hora >= HORA_RESUMO && ultimoDia !== data;
    },
    /** Fecha o dia sem enviar nada (resumo vazio às 08h). */
    marcarFeito(now: Date): void {
      ultimoDia = relogioBrt(now).data;
    },
    /** Monta assunto e texto (críticos primeiro) e esvazia. */
    montar(now: Date): { assunto: string; texto: string } {
      const lista = [...itens.values()].sort((a, b) => (a.nivel === b.nivel ? a.primeira - b.primeira : a.nivel === "critico" ? -1 : 1));
      ultimoDia = relogioBrt(now).data;
      itens.clear();
      const n = lista.length;
      const blocos = lista.map((i) =>
        [
          `${i.nivel === "critico" ? "CRÍTICO" : "Aviso"}: ${i.texto}`,
          `Primeira ação: ${primeiraAcao(i.chave)}`,
          `Chave: ${i.chave} | ${i.vezes} ${i.vezes === 1 ? "vez" : "vezes"} | primeira: ${horaBrt(i.primeira)} | última: ${horaBrt(i.ultima)}`,
        ].join("\n"),
      );
      return {
        assunto: `[Growth OS] Resumo da manhã: ${n} ${n === 1 ? "item" : "itens"}`,
        texto: `Resumo do que ficou guardado desde o último resumo.\n\n${blocos.join("\n\n")}`,
      };
    },
  };
}
