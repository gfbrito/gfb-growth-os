// Contrato do relatório mensal completo (aba Relatórios, link público e envio agendado).
// Espelhado em frontend/src/components/reports/report.types.ts — mudou aqui, muda lá.

export type SecaoKey = "resumo" | "metas" | "vendas" | "trafego" | "funil" | "instagram" | "linha_do_tempo" | "entregas";
export const SECOES: SecaoKey[] = ["resumo", "metas", "vendas", "trafego", "funil", "instagram", "linha_do_tempo", "entregas"];

export type Formato = "moeda" | "numero" | "pct" | "decimal";
export type Polaridade = "maior_melhor" | "menor_melhor" | "neutro";
export type Origem = "pago" | "organico" | "vendas" | "crm" | "misto";

export interface Metric {
  chave: string;
  rotulo: string;
  valor: number | null; // null = sem dado/sem histórico (nunca 0 inventado)
  formato: Formato;
  polaridade: Polaridade;
  anterior: number | null; // mês anterior
  ano_anterior: number | null; // mesmo mês do ano anterior
  ajuda: string; // texto curto para leigo: o que é + como é calculado
  origem: Origem;
  escopo: "periodo" | "total"; // soma do mês x valor do fim do mês (ex.: seguidores)
}

export interface Insight {
  tipo: "positivo" | "negativo" | "neutro";
  secao: SecaoKey;
  texto: string; // frase pronta em pt-BR, ex.: "O custo por lead caiu 12% em relação a outubro."
}

export interface MetaItem {
  rotulo: string;
  formato: Formato;
  alvo: number;
  atual: number | null;
  esperado_ate_hoje: number | null; // só no mês corrente
  status: "verde" | "amarelo" | "vermelho";
}

export interface ReportData {
  versao: 1;
  cliente: { id: string; nome: string; logo_url: string | null };
  mes: string; // AAAA-MM
  rotulo_mes: string; // "novembro de 2026"
  periodo: { inicio: string; fim: string }; // datas AAAA-MM-DD (BRT)
  parcial: boolean; // mês corrente ainda em andamento
  emitido_em: string; // ISO
  resumo: { metricas: Metric[]; destaques: Insight[] };
  metas: { itens: MetaItem[] };
  vendas: null | {
    metricas: Metric[];
    diario: { data: string; valor: number; pedidos: number }[];
    top_produtos: { nome: string; valor: number; pedidos: number }[];
    pendentes: number;
  };
  trafego: null | {
    contas: { id: string; nome: string }[];
    tipo_resultado: string; // ex.: "Leads", "Conversas", "Compras"
    metricas: Metric[];
    diario: { data: string; investimento: number; resultados: number }[];
    campanhas: { id: string; nome: string; investimento: number; resultados: number; custo_por_resultado: number | null; ctr: number | null }[];
    criativos: { key: string; titulo: string; tipo: string; thumb_key: string | null; investimento: number; resultados: number; custo_por_resultado: number | null; ctr: number | null }[];
    aviso_reprocessamento: string | null;
  };
  funil: null | { etapas: { chave: string; rotulo: string; valor: number | null; taxa_da_anterior: number | null; ajuda: string }[] };
  instagram: null | {
    contas: {
      id: string;
      username: string;
      boletim: unknown; // BoletimResponse do módulo orgânico (frontend: organic.types.ts)
      seguidores_diario: { data: string; seguidores: number }[];
    }[];
  };
  linha_do_tempo: { data: string; texto: string; origem: "marco" | "tarefa" }[];
  entregas: { titulo: string; concluida_em: string }[];
}

export interface ReportNote { texto: string; autor: string | null; atualizado_em: string }

// Payload final entregue ao frontend (aba interna e link público).
export interface ReportPayload extends ReportData {
  secoes_visiveis: SecaoKey[];
  notas: Partial<Record<SecaoKey | "geral", ReportNote>>;
  pode_editar: boolean; // false no link público e para CLIENT
  layout: ReportLayout | null; // layout do construtor; null = padrão por seções
}

export interface ReportConfig {
  secoes_visiveis: SecaoKey[];
  layout: ReportLayout | null;
  envio: {
    ativo: boolean;
    dia: number; // 1..28 — dia do mês em que o relatório do mês anterior é enviado
    hora: number; // 0..23 BRT
    canais: ("whatsapp" | "email")[];
    whatsapp: string[]; // números E.164 sem +
    emails: string[];
    ultimo_envio_mes: string | null; // AAAA-MM já enviado (evita duplicar)
  };
}

// ---------- Layout montado no construtor (arrastar e soltar) ----------
// Grade de 4 colunas. Sem layout (null) = relatório padrão por seções (secoes_visiveis).
export type BlockTipo =
  | "secao" // seção pronta inteira; ref = SecaoKey
  | "metrica" // card de uma métrica; ref = "<resumo|vendas|trafego>.<chave da Metric>"
  | "grafico" // ref = "trafego.diario" | "vendas.diario" | "instagram.seguidores"
  | "tabela" // ref = "trafego.campanhas" | "trafego.criativos" | "vendas.top_produtos"
  | "funil"
  | "metas"
  | "destaques"
  | "linha_do_tempo"
  | "entregas"
  | "instagram" // boletim; ref = id da conta IG (opcional; sem ref = todas)
  | "nota" // comentário do analista; ref = SecaoKey | "geral"
  | "titulo" // texto = título de bloco
  | "texto"; // texto fixo do modelo (markdown simples não; texto puro com quebras)

export interface ReportBlock {
  id: string; // único dentro do layout
  tipo: BlockTipo;
  ref?: string;
  texto?: string;
  titulo?: string; // título opcional exibido acima do bloco
  largura: 1 | 2 | 3 | 4; // colunas de 4 (no celular tudo vira 4)
}

export interface ReportLayout {
  versao: 1;
  blocos: ReportBlock[];
}

export interface ReportTemplate {
  id: string;
  nome: string;
  descricao: string | null;
  layout: ReportLayout;
  atualizado_em: string;
}
