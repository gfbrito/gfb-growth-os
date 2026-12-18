/**
 * Regras puras da IG.9c: chave, tipos das leituras, filtro, exportação em CSV e textos de contatos,
 * histórico por contato ("por que recebeu isso") e contadores dos últimos 7 dias.
 * Rótulos seguem o glossário do DESIGN.md: execução vira "Disparo", modo sem envio vira "Teste sem enviar".
 */

/** VITE_IG_CONTACTS_ENABLED: só "1" mostra contatos e contadores na aba Automações. */
export function igContatosLigados(env: string | undefined | null = import.meta.env?.VITE_IG_CONTACTS_ENABLED): boolean {
  return env === '1';
}

export interface ContatoLista {
  id: string;
  usuario: string | null;
  nome: string | null;
  etiquetas: string[];
  campos: Record<string, string>;
  origem: { tipo: string | null; ref: string | null; em: string | null };
  ultimoContatoEm: string | null;
  criadoEm: string;
  disparos: number;
}

export interface PassoHistorico {
  passo: string;
  passagem: number;
  estado: string;
  simulado: boolean;
  resultado: string | null;
  feitoEm: string | null;
  whatsapp?: { janela: 'aberta' | 'fechada' | 'modelo' | 'nao_identificada'; modelo: string | null; idioma: string | null; motivo: string | null };
}

export interface ExecucaoHistorico {
  id: string;
  automacao: string;
  /** Como entrou, só quando a própria execução prova; nulo: origem não registrada. */
  gatilho: 'comentario' | null;
  modo: string;
  estado: string;
  motivo: string | null;
  criadaEm: string;
  terminouEm: string | null;
  passos: PassoHistorico[];
}

export interface ResumoSemana {
  /** Dia de Brasília (AAAA-MM-DD) em que a contagem começa e hoje, incluído. */
  desdeDia: string;
  ateDia: string;
  disparos: number;
  concluidos: number;
  paradas: number;
  comPessoa: number;
  contatosNovos: number;
  passosFeitos: number;
}

/** Quem vê pessoas (contatos e histórico): o mesmo conjunto que o servidor aceita (OWNER, ADMIN e GESTOR). */
export function podeVerContatos(role: string | null | undefined): boolean {
  return role === 'SUPER_ADMIN' || role === 'OWNER' || role === 'ADMIN' || role === 'GESTOR';
}

export function nomeDoContato(c: Pick<ContatoLista, 'usuario' | 'nome'>): string {
  const usuario = c.usuario ? `@${c.usuario.replace(/^@/, '')}` : '';
  if (c.nome && usuario) return `${c.nome} (${usuario})`;
  return c.nome || usuario || 'Contato sem nome';
}

const semAcento = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function textoOrigem(o: ContatoLista['origem']): string {
  if (!o.tipo) return 'Origem não registrada';
  const base = o.tipo === 'post' ? 'Comentou em um post' : o.tipo === 'ref' ? 'Veio por um link' : o.tipo === 'anuncio' ? 'Veio de um anúncio' : 'Origem registrada';
  return o.ref ? `${base}: ${o.ref}` : base;
}

export function textoUltimoContato(iso: string | null, agora: Date = new Date()): string {
  if (!iso) return 'Sem mensagem recebida';
  const ms = agora.getTime() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return 'Sem mensagem recebida';
  const min = Math.floor(Math.max(ms, 0) / 60000);
  if (min < 1) return 'Última mensagem agora há pouco';
  if (min < 60) return `Última mensagem há ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `Última mensagem há ${h} h`;
  const d = Math.floor(h / 24);
  return `Última mensagem há ${d} ${d === 1 ? 'dia' : 'dias'}`;
}

export function textoDisparos(n: number): string {
  if (n === 0) return 'Nenhum disparo';
  return n === 1 ? '1 disparo' : `${n} disparos`;
}

/** "chave: valor" por campo, na ordem recebida. */
export function textoCampos(campos: Record<string, string>): string[] {
  return Object.entries(campos).map(([k, v]) => `${k}: ${v}`);
}

// ---- CSV (o arquivo é montado no servidor) ----

export interface ExportacaoCsv {
  csv: string;
  total: number;
  exportados: number;
  parte: number;
  partes: number;
  de: number;
  ate: number;
}

/** Diz com exatidão o que foi baixado e, se a busca tem mais de uma parte, qual botão baixa a próxima. */
export function avisoDoCsv(e: Pick<ExportacaoCsv, 'total' | 'exportados' | 'parte' | 'partes' | 'de' | 'ate'>): string {
  if (e.partes <= 1) return e.exportados === 1 ? 'Baixamos 1 contato.' : `Baixamos ${e.exportados} contatos.`;
  const feito = `Parte ${e.parte} de ${e.partes} baixada: contatos ${e.de} a ${e.ate} de ${e.total}.`;
  return e.parte < e.partes ? `${feito} Faltam os outros. Use o botão "Baixar parte ${e.parte + 1} de ${e.partes}".` : `${feito} Esta era a última parte.`;
}

/** Número da próxima parte a baixar, ou null quando não há. */
export function proximaParte(e: Pick<ExportacaoCsv, 'parte' | 'partes'>): number | null {
  return e.parte < e.partes ? e.parte + 1 : null;
}

/** Só o 404 com este código (chave do backend desligada) esconde a seção; qualquer outro 404 é erro comum. */
export const CODIGO_CHAVE_DESLIGADA = 'AUTOMATIONS_UI_OFF';
export function chaveDesligadaNoServidor(status: number, code?: string | null): boolean {
  return status === 404 && code === CODIGO_CHAVE_DESLIGADA;
}

/** Contador de pedidos: só a resposta do pedido mais novo vale; resposta que chega fora de ordem é ignorada. */
export function criarSequencia(): { nova: () => number; atual: (n: number) => boolean } {
  let ultimo = 0;
  return { nova: () => (ultimo += 1), atual: (n) => n === ultimo };
}

export function nomeDoArquivoCsv(clienteNome: string, agora: Date = new Date(), parte = 0): string {
  const slug = semAcento(clienteNome).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'cliente';
  return `contatos-${slug}-${agora.toISOString().slice(0, 10)}${parte > 0 ? `-parte${parte}` : ''}.csv`;
}

// ---- Histórico por contato ----

export function rotuloModo(modo: string): string {
  if (modo === 'real') return 'Envio real';
  if (modo === 'sem_envio') return 'Teste sem enviar';
  if (modo === 'simulacao') return 'Simulação, nada foi enviado';
  return 'Teste sem enviar';
}

export function rotuloEstadoDisparo(estado: string): string {
  const m: Record<string, string> = {
    nova: 'Na fila',
    esperando: 'Esperando',
    aguardando: 'Aguardando o envio',
    concluida: 'Concluído',
    parada: 'Parado',
    humano: 'Passado para uma pessoa',
    cancelada: 'Cancelado',
  };
  return m[estado] ?? 'Em andamento';
}

export function rotuloEstadoPasso(p: Pick<PassoHistorico, 'estado' | 'simulado'>): string {
  if (p.estado === 'feito') return p.simulado ? 'Simulado, não foi enviado' : 'Feito';
  if (p.estado === 'falhou') return 'Falhou';
  if (p.estado === 'cancelado') return 'Cancelado';
  if (p.estado === 'aguardando') return 'Aguardando o envio';
  return 'Na fila';
}

export function detalheWhatsApp(p: PassoHistorico | null | undefined): string | null {
  if (!p?.whatsapp) return null;
  const w = p.whatsapp;
  const label = `Modelo${w.modelo ? ` “${w.modelo}”${w.idioma ? ` (${w.idioma})` : ''}` : ''}`;
  if (p.simulado) return null;
  if (p.estado === 'feito' && !p.simulado && !w.motivo && w.janela === 'modelo') return `Modelo usado${w.modelo ? ` “${w.modelo}”${w.idioma ? ` (${w.idioma})` : ''}` : ''}.`;
  if (p.estado === 'falhou' && w.janela === 'modelo') return w.motivo ? `${label} não saiu: ${w.motivo}.` : `${label} não saiu.`;
  if (p.estado === 'aguardando' && w.janela === 'modelo') return `${label} na fila.`;
  if (w.janela === 'modelo' && w.motivo) return `${label} não saiu: ${w.motivo}.`;
  if (p.estado !== 'feito') return null;
  if (w.janela === 'aberta') return 'Enviado dentro da janela de 24 h.';
  if (w.janela === 'fechada') return `Pulado: ${w.motivo || 'a janela de 24 h estava fechada'}.`;
  return w.motivo ? `Pulado: ${w.motivo}.` : null;
}

/** Frase que responde "por que recebeu isso", só com o que a própria execução prova. */
export function porQueRecebeu(e: Pick<ExecucaoHistorico, 'automacao' | 'gatilho' | 'modo' | 'estado' | 'motivo'>): string {
  const entrada = e.gatilho === 'comentario' ? `A pessoa comentou e entrou em "${e.automacao}".` : `Entrou em "${e.automacao}". Origem não registrada.`;
  const fim = e.modo === 'real' ? '' : ' Foi um teste: nada foi enviado ao Instagram.';
  const motivo = e.motivo && (e.estado === 'parada' || e.estado === 'cancelada') ? ` Motivo: ${e.motivo}.` : '';
  return `${entrada}${fim}${motivo}`;
}

export function dataCurta(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---- Contadores dos últimos 7 dias ----

export interface Contador {
  chave: string;
  rotulo: string;
  valor: number;
}

export function contadoresDaSemana(r: ResumoSemana): Contador[] {
  return [
    { chave: 'disparos', rotulo: 'Disparos', valor: r.disparos },
    { chave: 'concluidos', rotulo: 'Concluídos', valor: r.concluidos },
    { chave: 'comPessoa', rotulo: 'Passados para uma pessoa', valor: r.comPessoa },
    { chave: 'paradas', rotulo: 'Parados', valor: r.paradas },
    { chave: 'contatosNovos', rotulo: 'Contatos novos', valor: r.contatosNovos },
  ];
}

export function resumoVazio(r: ResumoSemana): boolean {
  return contadoresDaSemana(r).every((c) => c.valor === 0);
}

export const TEXTO_RESUMO_VAZIO = 'Nenhum disparo real e nenhum contato novo nestes 7 dias.';

const ddmm = (dia: string): string => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`;

/** Diz o que a faixa conta: os 7 dias de calendário de Brasília, hoje incluído, só envio real do Instagram. */
export function textoPeriodo(r: Pick<ResumoSemana, 'desdeDia' | 'ateDia'>): string {
  return `De ${ddmm(r.desdeDia)} até hoje (${ddmm(r.ateDia)}), horário de Brasília. Conta os disparos reais do Instagram que começaram no período e os contatos que chegaram nele. Testes e simulações ficam de fora.`;
}

export interface PaginaInfo {
  pagina: number;
  porPagina: number;
  total: number;
}

export function faixaDaPagina(p: PaginaInfo): string {
  if (p.total === 0) return 'Nenhum resultado';
  const de = (p.pagina - 1) * p.porPagina + 1;
  const ate = Math.min(p.pagina * p.porPagina, p.total);
  return `Mostrando ${de} a ${ate} de ${p.total}`;
}
export const temAnterior = (p: PaginaInfo): boolean => p.pagina > 1;
export const temProxima = (p: PaginaInfo): boolean => p.pagina * p.porPagina < p.total;

export function mensagemDoErroContatos(status: number, code?: string | null): string {
  if (status === 403) return 'Você não tem acesso aos contatos deste cliente. Peça ao responsável da agência.';
  if (status === 404) return 'Não encontramos esse cliente ou contato.';
  if (status === 0) return 'Sem conexão com o servidor. Verifique a internet e tente de novo.';
  void code;
  return 'Não deu para carregar. Tente de novo. Se continuar, fale com a agência.';
}
