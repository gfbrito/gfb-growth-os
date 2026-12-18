/**
 * 6.6/2: regras puras da tela "Base de conhecimento" da agência (D36). O servidor repete chave, papel, limites e versão;
 * aqui só evitamos o ida e volta e escolhemos os textos. Os limites e a normalização são iguais aos de
 * backend/src/modules/ai/knowledge.ts (título até 200, conteúdo até 50.000, em code points).
 */

/** VITE_AI_KNOWLEDGE_UI_ENABLED: só "1" mostra a tela. Precisa de AI_KNOWLEDGE_ENABLED no backend. */
export function conhecimentoUiLigada(env: string | undefined | null = import.meta.env?.VITE_AI_KNOWLEDGE_UI_ENABLED): boolean {
  return env === '1';
}

/** Mesmos papéis do servidor (requireRole OWNER, ADMIN, GESTOR; SUPER_ADMIN passa). */
export function podeUsarConhecimento(role: string | null | undefined): boolean {
  return role === 'SUPER_ADMIN' || role === 'OWNER' || role === 'ADMIN' || role === 'GESTOR';
}

/** Módulos que o servidor aceita para GESTOR (MODULE_PATHS de /api/ai/knowledge). null = sem restrição. */
export const MODULOS_ACEITOS = ['automacoes', 'crm'] as const;

/** A entrada do menu só existe com a chave ligada, papel aceito e (para quem tem lista) um dos módulos. */
export function abaConhecimentoVisivel(ligada: boolean, role: string | null | undefined, modulos: readonly string[] | null): boolean {
  if (!ligada || !podeUsarConhecimento(role)) return false;
  return modulos === null || modulos.some((m) => (MODULOS_ACEITOS as readonly string[]).includes(m));
}

export const TITLE_MAX = 200;
export const CONTENT_MAX = 50_000;
export const MAX_ITENS = 100;

export const TIPOS = ['NUNCA_PROMETER', 'TOM', 'SERVICOS', 'PRECOS', 'HORARIOS', 'OUTROS'] as const;
export type Tipo = (typeof TIPOS)[number];

const ROTULO_TIPO: Record<Tipo, string> = {
  NUNCA_PROMETER: 'O que nunca prometer',
  TOM: 'Tom de voz',
  SERVICOS: 'Serviços',
  PRECOS: 'Preços',
  HORARIOS: 'Horários',
  OUTROS: 'Outros',
};
/** Tipo desconhecido aparece como Outros (igual ao servidor). */
export const rotuloTipo = (k: string): string => ROTULO_TIPO[k as Tipo] ?? ROTULO_TIPO.OUTROS;

export interface Item {
  id: string;
  kind: string;
  title: string;
  content: string;
  isActive: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  updatedBy: string | null;
  mascaras: { telefone: number; email: number; cpf: number };
}

export interface Resumo {
  total: number;
  ativos: number;
  semBase: boolean;
  teto: number;
  usoNaIa: boolean;
  previa: { enviados: string[]; cortado: string | null; omitidos: number };
}

export interface Lista {
  itens: Item[];
  pessoas: Record<string, string>;
  resumo: Resumo;
}

const cps = (s: string) => Array.from(s).length;
export const contar = cps;

/** Igual ao servidor: \r\n vira \n, tabulação vira espaço, espaços no fim das linhas e nas pontas saem. */
export function normalizarConteudo(s: string): string {
  return s.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').split('\n').map((l) => l.replace(/\s+$/u, '')).join('\n').trim();
}
export const normalizarTitulo = (s: string): string => s.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();

export interface Formulario { title: string; content: string; kind: string; isActive: boolean }
export type ErrosForm = { title?: string; content?: string; kind?: string };

export function validarFormulario(f: Formulario): ErrosForm {
  const e: ErrosForm = {};
  const t = normalizarTitulo(f.title);
  if (!t) e.title = 'Escreva o título.';
  else if (cps(t) > TITLE_MAX) e.title = `O título passa de ${TITLE_MAX} caracteres.`;
  const c = normalizarConteudo(f.content);
  if (!c) e.content = 'Escreva o conteúdo.';
  else if (cps(c) > CONTENT_MAX) e.content = `O conteúdo passa de ${CONTENT_MAX} caracteres.`;
  if (!(TIPOS as readonly string[]).includes(f.kind)) e.kind = 'Escolha o tipo.';
  return e;
}

export const formVazio = (): Formulario => ({ title: '', content: '', kind: 'OUTROS', isActive: true });
export const formDe = (i: Item): Formulario => ({ title: i.title, content: i.content, kind: i.kind, isActive: i.isActive });

/** Quanto do teto o texto escrito ocupa. O texto enviado à IA leva também o tipo e o recuo, por isso é aproximado. */
export function usoDoTeto(itens: readonly Item[], teto: number): { itens: number; maxItens: number; caracteres: number; teto: number; passou: boolean; itensCheio: boolean } {
  const ativos = itens.filter((i) => i.isActive);
  const caracteres = ativos.reduce((n, i) => n + cps(i.title) + cps(i.content), 0);
  return { itens: itens.length, maxItens: MAX_ITENS, caracteres, teto, passou: caracteres > teto, itensCheio: itens.length >= MAX_ITENS };
}

export type SituacaoNaIa = 'inativo' | 'inteiro' | 'cortado' | 'fora';
/** Como o item entra no que a IA recebe hoje, segundo a prévia do servidor. */
export function situacaoNaIa(item: Pick<Item, 'id' | 'isActive'>, previa: Resumo['previa']): SituacaoNaIa {
  if (!item.isActive) return 'inativo';
  if (!previa.enviados.includes(item.id)) return 'fora';
  return previa.cortado === item.id ? 'cortado' : 'inteiro';
}

const ROTULO_SITUACAO: Record<SituacaoNaIa, string> = {
  inativo: 'Desativado: não entra na simulação',
  inteiro: 'Simulação: entraria inteiro',
  cortado: 'Simulação: entraria só o começo (o teto cortou)',
  fora: 'Simulação: ficaria de fora (não cabe no teto)',
};
/** O rótulo é sempre simulação; com o uso na IA desligado, diz que a base não está sendo enviada. */
export function rotuloSituacao(s: SituacaoNaIa, usoNaIa: boolean): string {
  return usoNaIa ? `${ROTULO_SITUACAO[s]}.` : `${ROTULO_SITUACAO[s]}. A base não está sendo enviada à IA agora.`;
}

/** Rascunhos de conflito: um por 409, ficam até o "Descartar" explícito. Nada os apaga sozinho. */
export type MotivoRascunho = 'conflito' | 'apagado';
export interface Rascunho { chave: number; itemId: string; meu: Formulario; motivo: MotivoRascunho; /** O item foi salvo depois deste conflito: confira se o texto ainda é necessário. */ salvoDepois?: boolean }
export interface EstadoRascunhos { proximo: number; lista: Rascunho[] }
export type AcaoRascunho =
  | { tipo: 'conflito'; itemId: string; meu: Formulario; motivo?: MotivoRascunho }
  | { tipo: 'descartar'; chave: number }
  /** Salvamento bem-sucedido daquele item: o rascunho NÃO sai (só com Descartar); ganha a marca salvoDepois. */
  | { tipo: 'salvou'; itemId: string };
export const rascunhosVazio = (): EstadoRascunhos => ({ proximo: 1, lista: [] });
export function reduzirRascunhos(s: EstadoRascunhos, a: AcaoRascunho): EstadoRascunhos {
  if (a.tipo === 'conflito') return { proximo: s.proximo + 1, lista: [...s.lista, { chave: s.proximo, itemId: a.itemId, meu: { ...a.meu }, motivo: a.motivo ?? 'conflito' }] };
  if (a.tipo === 'salvou') return { ...s, lista: s.lista.map((r) => (r.itemId === a.itemId ? { ...r, salvoDepois: true } : r)) };
  return { ...s, lista: s.lista.filter((r) => r.chave !== a.chave) };
}

/**
 * Roda um salvamento e, se der conflito de versão, devolve o rascunho com o texto que está no formulário NO MOMENTO da
 * resposta (`formAgora`), não o do envio: o que a pessoa digitou enquanto esperava também fica guardado.
 */
export async function executarSalvamento(
  chamada: () => Promise<void>,
  itemId: string | null,
  formAgora: () => Formulario,
): Promise<{ ok: true } | { ok: false; erro: ErroUi; rascunho: { itemId: string; meu: Formulario; motivo: MotivoRascunho } | null }> {
  try {
    await chamada();
    return { ok: true };
  } catch (e) {
    const x = e as { status?: number; code?: string; message?: string; data?: unknown };
    const erro = erroDoServidor(typeof x?.status === 'number' ? x.status : 0, x?.code, x?.message, x?.data);
    // 409 de versão: rascunho "conflito". 404 de um item que estava em edição: "apagado por outra pessoa". Outros erros
    // (rede, 5xx, 400) não geram rascunho: o formulário continua aberto com o texto.
    const motivo: MotivoRascunho | null = !itemId ? null : erro.conflito ? 'conflito' : x?.status === 404 ? 'apagado' : null;
    return { ok: false, erro, rascunho: motivo && itemId ? { itemId, meu: { ...formAgora() }, motivo } : null };
  }
}

/** Frase da contagem de mascarados; null quando não há nada escondido. */
export function textoMascarados(m: Item['mascaras']): string | null {
  const p: string[] = [];
  if (m.telefone) p.push(`${m.telefone} ${m.telefone === 1 ? 'telefone' : 'telefones'}`);
  if (m.email) p.push(`${m.email} ${m.email === 1 ? 'e-mail' : 'e-mails'}`);
  if (m.cpf) p.push(`${m.cpf} ${m.cpf === 1 ? 'CPF' : 'CPFs'}`);
  return p.length ? `A IA não vê ${p.join(', ')} deste item. Eles chegam como [telefone], [email] ou [cpf].` : null;
}

export const nomeDaPessoa = (id: string | null, pessoas: Record<string, string>, eu?: string | null): string => {
  if (!id) return 'Não informado';
  if (eu && id === eu) return 'Você';
  return pessoas[id] ?? 'Pessoa que não está mais na equipe';
};

export const TEXTOS = {
  titulo: 'Base de conhecimento',
  intro: 'O que a IA pode saber sobre este negócio. Só a agência escreve aqui, e nada vale até a agência ligar o uso na IA.',
  avisoTitulo: 'Escreva só informação do negócio',
  avisoCorpo: 'Serviços, preços, horários, tom de voz e o que nunca prometer. Não coloque dados de clientes finais: nome, conversa, CPF, e-mail ou telefone de quem compra.',
  avisoMascara: 'Telefone e e-mail escritos aqui são escondidos da IA. Isso inclui o telefone e o e-mail da própria loja: se a IA precisar citar o contato, escreva só "fale com a loja".',
  carregando: 'Carregando a base.',
  vazio: 'Este cliente ainda não tem base',
  vazioProximoPasso: 'Sem base, os fluxos que exigirem a base recusam sugerir resposta; a nota de qualificação de lead segue sem ela. Crie o primeiro item, por exemplo "O que nunca prometer".',
  semBaseAviso: 'Sem item ativo, os fluxos que exigirem a base recusam sugerir resposta para este cliente. A nota de qualificação de lead continua funcionando sem base.',
  simulacaoNota: 'A situação de cada item é uma simulação feita sem o sobrenome do lead. No envio real, o sobrenome é escondido antes do corte e o resultado pode mudar de um lead para outro.',
  simulacaoDesligada: 'A base não está sendo enviada à IA agora (o uso está desligado). A simulação mostra o que seria enviado quando ligarem.',
  usoNaIaLigado: 'O uso da base pela IA está ligado.',
  usoNaIaDesligado: 'A base não está sendo enviada à IA agora (uso desligado). Você pode escrever e revisar.',
  desligadaNoServidor: 'A base de conhecimento ainda não está ligada no servidor. Peça ao responsável técnico.',
  semPermissao: 'Só a agência vê e edita a base de conhecimento.',
  novo: 'Novo item',
  salvar: 'Salvar',
  cancelar: 'Cancelar',
  criar: 'Criar item',
  desativar: 'Desativar',
  reativar: 'Reativar',
  apagar: 'Apagar',
  editar: 'Editar',
  apagarTitulo: 'Apagar este item?',
  apagarMensagem: 'O item sai da base e não volta. Para só pausar, use Desativar.',
  conflitoTitulo: 'Outra pessoa alterou este item',
  conflitoCorpo: 'Seu texto não foi salvo. Ele está logo abaixo para você copiar. Recarregue para ver a versão atual e refazer a alteração.',
  semArmazem: 'Não foi possível guardar seu texto neste navegador; não troque de aba ou cliente antes de salvar ou copiar.',
  salvoDepois: 'O item foi salvo depois deste conflito. Confira se este texto ainda é necessário.',
  apagadoTitulo: 'Item apagado por outra pessoa',
  apagadoCorpo: 'O item não existe mais, então seu texto não foi salvo. Ele está logo abaixo: copie se quiser criar um novo item.',
  itemSumiu: 'Este item não está mais na lista. Seu texto continua aqui; copie e cancele, ou salve de novo.',
  descartarTitulo: 'Descartar o que você escreveu?',
  descartarMensagem: 'Você mudou o texto e ainda não salvou. Se continuar, essa alteração é perdida.',
  descartarConfirmar: 'Descartar alteração',
  conflitoRecarregar: 'Recarregar a versão atual',
  conflitoMeuTexto: 'O que você escreveu',
  teto: 'Teto de caracteres que a IA recebe',
  tetoPassou: 'Os itens ativos passam do teto. O que não couber fica de fora, começando pelos últimos da ordem.',
  itensCheio: 'A base chegou a 100 itens. Apague ou junte itens para criar outro.',
  ordemNota: 'A IA lê nesta ordem: o que nunca prometer, tom de voz, serviços, preços, horários e outros. Se faltar espaço, os últimos saem primeiro.',
} as const;

export interface ErroUi { mensagem: string; conflito: boolean; recarregar: boolean; versaoAtual?: number }

/** Traduz a resposta do servidor. 409 VERSION_CONFLICT é o conflito de versão; os outros 409 têm texto próprio. */
export function erroDoServidor(status: number, code: string | null | undefined, msg: string | undefined, dados?: unknown): ErroUi {
  const versaoAtual = typeof (dados as { versaoAtual?: unknown } | undefined)?.versaoAtual === 'number' ? (dados as { versaoAtual: number }).versaoAtual : undefined;
  if (status === 409 && code === 'VERSION_CONFLICT') return { mensagem: TEXTOS.conflitoTitulo, conflito: true, recarregar: true, versaoAtual };
  if (status === 409 && code === 'LIMITE') return { mensagem: TEXTOS.itensCheio, conflito: false, recarregar: true };
  if (status === 409 && code === 'CANCELADO') return { mensagem: 'Este cliente está cancelado: a base não pode mais mudar. Apagar ainda é possível.', conflito: false, recarregar: false };
  if (status === 404) return { mensagem: 'Este item não existe mais. A lista foi atualizada.', conflito: false, recarregar: true };
  if (status === 403) return { mensagem: TEXTOS.semPermissao, conflito: false, recarregar: false };
  if (status === 400 && msg) return { mensagem: msg, conflito: false, recarregar: false };
  return { mensagem: 'Não foi possível concluir. Tente de novo.', conflito: false, recarregar: false };
}

export function mensagemDaLista(status: number): string {
  if (status === 404) return TEXTOS.desligadaNoServidor;
  if (status === 403) return TEXTOS.semPermissao;
  return 'Não foi possível carregar a base. Tente de novo.';
}

/* ---------- edição aberta, troca de item e persistência (sessionStorage, por organização e cliente) ---------- */

export interface Edicao { id: string | null; version: number; form: Formulario; /** Texto de quando o formulário abriu. */ original: Formulario }

export const abrirEdicao = (i: Item | null): Edicao => (i ? { id: i.id, version: i.version, form: formDe(i), original: formDe(i) } : { id: null, version: 0, form: formVazio(), original: formVazio() });

/** O formulário difere do que foi aberto (comparando o texto normalizado, como é enviado)? */
export function formAlterado(e: Edicao | null): boolean {
  if (!e) return false;
  const n = (f: Formulario) => [normalizarTitulo(f.title), normalizarConteudo(f.content), f.kind, f.isActive].join('\u0000');
  return n(e.form) !== n(e.original);
}

export type DecisaoTroca = 'bloqueado' | 'confirmar' | 'livre';
/** Pode abrir outro item, abrir um novo ou cancelar? Salvando: não. Com texto alterado: só depois de confirmar. */
export function decidirTroca(e: Edicao | null, salvando: boolean): DecisaoTroca {
  if (salvando) return 'bloqueado';
  return formAlterado(e) ? 'confirmar' : 'livre';
}

export interface Persistido { rascunhos: EstadoRascunhos; edicao: Edicao | null }
export const PREFIXO_ARMAZEM = 'gfb:kb:v1:';
export const chaveArmazem = (organizacaoId: string | null | undefined, clientId: string): string => `${PREFIXO_ARMAZEM}${organizacaoId ?? '-'}:${clientId}`;

/** Só o que a sessionStorage precisa ter: nada de conteúdo de outro lugar. */
export interface Armazem { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void; readonly length: number; key(i: number): string | null }

const ehForm = (f: unknown): f is Formulario => !!f && typeof f === 'object' && typeof (f as Formulario).title === 'string' && typeof (f as Formulario).content === 'string' && typeof (f as Formulario).kind === 'string' && typeof (f as Formulario).isActive === 'boolean';

/** Lê com defesa: valor corrompido ou de outro formato vira estado vazio. */
export function lerPersistido(raw: string | null): Persistido {
  const vazio: Persistido = { rascunhos: rascunhosVazio(), edicao: null };
  if (!raw) return vazio;
  try {
    const o = JSON.parse(raw) as { rascunhos?: { proximo?: unknown; lista?: unknown }; edicao?: unknown };
    const lista = Array.isArray(o?.rascunhos?.lista) ? (o.rascunhos!.lista as Rascunho[]).filter((r) => r && typeof r.chave === 'number' && typeof r.itemId === 'string' && ehForm(r.meu) && (r.motivo === 'conflito' || r.motivo === 'apagado')) : [];
    const proximo = Math.max(typeof o?.rascunhos?.proximo === 'number' ? o.rascunhos.proximo : 1, ...lista.map((r) => r.chave + 1));
    const e = o?.edicao as Edicao | null | undefined;
    const edicao = e && ehForm(e.form) && ehForm(e.original) && typeof e.version === 'number' && (e.id === null || typeof e.id === 'string') ? e : null;
    return { rascunhos: { proximo, lista }, edicao };
  } catch {
    return vazio;
  }
}

export function lerArmazem(st: Armazem | null | undefined, chave: string): Persistido {
  try { return lerPersistido(st?.getItem(chave) ?? null); } catch { return { rascunhos: rascunhosVazio(), edicao: null }; }
}

/**
 * Grava; sem rascunho e sem edição alterada, apaga a chave. Devolve false quando havia texto a guardar e não foi
 * possível (cota cheia, storage bloqueado ou ausente): a tela avisa. Sem nada a guardar, devolve true.
 */
export function gravarArmazem(st: Armazem | null | undefined, chave: string, p: Persistido): boolean {
  const vazio = p.rascunhos.lista.length === 0 && !formAlterado(p.edicao);
  try {
    if (!st) return vazio;
    if (vazio) st.removeItem(chave);
    else st.setItem(chave, JSON.stringify(p));
    return true;
  } catch {
    return vazio;
  }
}

/** Logout: apaga todos os rascunhos desta sessão. */
export function limparArmazemKb(st: Armazem | null | undefined): void {
  try {
    if (!st) return;
    const ks: string[] = [];
    for (let i = 0; i < st.length; i++) { const k = st.key(i); if (k && k.startsWith(PREFIXO_ARMAZEM)) ks.push(k); }
    for (const k of ks) st.removeItem(k);
  } catch { /* sem storage */ }
}
