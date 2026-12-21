/**
 * 1C.2: lógica pura da página de conexão do WhatsApp (Cadastro Incorporado da Meta).
 * Sem React e sem acesso ao SDK: o que dá para testar sem navegador fica aqui.
 */

/** Chave de build. Só "1" mostra a página; qualquer outra coisa mostra "indisponível" e não carrega o SDK. */
export function conectarUiLigada(env: string | undefined | null = import.meta.env?.VITE_WHATSAPP_CONNECT_UI_ENABLED): boolean {
  return env === '1';
}

/** Endereço do SDK da Meta. Mudou aqui, mude também o script-src do nginx (templates/default.conf.template). */
export const META_SDK_URL = 'https://connect.facebook.net/en_US/sdk.js';

/** Versão da API usada no FB.init quando o build não define VITE_WHATSAPP_META_GRAPH_VERSION. Conferir na Meta antes de ligar. */
export const META_GRAPH_VERSION_PADRAO = 'v23.0';

export interface ConfigMeta {
  appId: string;
  configId: string;
  graphVersion: string;
}

export type LeituraConfig = { ok: true; config: ConfigMeta } | { ok: false; faltando: string[] };

interface EnvMeta {
  VITE_WHATSAPP_META_APP_ID?: string;
  VITE_WHATSAPP_META_CONFIG_ID?: string;
  VITE_WHATSAPP_META_GRAPH_VERSION?: string;
}

/** O ID do app e o da configuração vêm do build; sem eles a página mostra o erro e não carrega o SDK. */
export function lerConfigMeta(env: EnvMeta = import.meta.env ?? {}): LeituraConfig {
  const appId = (env.VITE_WHATSAPP_META_APP_ID ?? '').trim();
  const configId = (env.VITE_WHATSAPP_META_CONFIG_ID ?? '').trim();
  const versao = (env.VITE_WHATSAPP_META_GRAPH_VERSION ?? '').trim();
  const faltando: string[] = [];
  if (!/^\d{5,25}$/.test(appId)) faltando.push('VITE_WHATSAPP_META_APP_ID');
  if (!/^\d{5,25}$/.test(configId)) faltando.push('VITE_WHATSAPP_META_CONFIG_ID');
  if (versao && !/^v\d{1,3}\.\d{1,2}$/.test(versao)) faltando.push('VITE_WHATSAPP_META_GRAPH_VERSION');
  if (faltando.length) return { ok: false, faltando };
  return { ok: true, config: { appId, configId, graphVersion: versao || META_GRAPH_VERSION_PADRAO } };
}

/** Cliente vem de ?cliente=<id>. Só aceita o formato de id do sistema; o backend confere de novo. */
export function lerClienteDaUrl(search: string): string | null {
  const v = new URLSearchParams(search).get('cliente');
  return v && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null;
}

/**
 * A mensagem do popup vem de facebook.com (a documentação da Meta confere o final do endereço).
 * Aqui confere o endereço inteiro: https e host facebook.com ou subdomínio; "evilfacebook.com" não passa.
 */
export function origemMetaValida(origin: string): boolean {
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  return u.protocol === 'https:' && u.port === '' && (u.hostname === 'facebook.com' || u.hostname.endsWith('.facebook.com'));
}

export type EventoSignup =
  | { tipo: 'finish'; wabaId: string; phoneNumberId: string }
  | { tipo: 'cancel'; etapa: string }
  | { tipo: 'erro' };

const ID_META = /^\d{1,30}$/;

/** Lê o corpo da mensagem (texto JSON ou objeto). Devolve null para o que não é do Cadastro Incorporado. */
export function lerEventoSignup(data: unknown): EventoSignup | null {
  let obj: unknown = data;
  if (typeof data === 'string') {
    if (data.length > 20_000) return null;
    try {
      obj = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const o = obj as Record<string, unknown>;
  if (o.type !== 'WA_EMBEDDED_SIGNUP') return null;
  const d = o.data && typeof o.data === 'object' ? (o.data as Record<string, unknown>) : {};
  if (o.event === 'FINISH') {
    const wabaId = String(d.waba_id ?? '');
    const phoneNumberId = String(d.phone_number_id ?? '');
    if (!ID_META.test(wabaId) || !ID_META.test(phoneNumberId)) return { tipo: 'erro' };
    return { tipo: 'finish', wabaId, phoneNumberId };
  }
  if (o.event === 'CANCEL') return { tipo: 'cancel', etapa: typeof d.current_step === 'string' ? d.current_step.slice(0, 60) : '' };
  if (o.event === 'ERROR') return { tipo: 'erro' };
  return null;
}

/** A Meta manda o evento e o código em momentos diferentes; só conclui quando tem os dois. */
export interface Coleta {
  codigoMeta: string | null;
  evento: Extract<EventoSignup, { tipo: 'finish' }> | null;
}

export const coletaVazia = (): Coleta => ({ codigoMeta: null, evento: null });

export function pronta(c: Coleta): c is { codigoMeta: string; evento: NonNullable<Coleta['evento']> } {
  return !!c.codigoMeta && !!c.evento;
}

/** Código devolvido pela Meta no callback do FB.login; descarta o que não é texto simples. */
export function lerCodigoMeta(authResponse: unknown): string | null {
  if (!authResponse || typeof authResponse !== 'object') return null;
  const c = (authResponse as { code?: unknown }).code;
  return typeof c === 'string' && /^[\w.~-]{10,2000}$/.test(c) ? c : null;
}

export interface CorpoConclusao {
  codigo: string;
  codigoMeta: string;
  wabaId: string;
  phoneNumberId: string;
  clientId: string;
}

export function corpoConclusao(codigo: string, clientId: string, c: Coleta): CorpoConclusao | null {
  if (!pronta(c)) return null;
  return { codigo, codigoMeta: c.codigoMeta, wabaId: c.evento.wabaId, phoneNumberId: c.evento.phoneNumberId, clientId };
}

/** Textos visíveis da página (lote de aprovação do dono). Sem travessão. */
export const TEXTOS = {
  titulo: 'Conectar WhatsApp',
  indisponivel: 'Esta página ainda não está liberada.',
  semCliente: 'Abra esta página pelo link do cliente. Faltou saber qual cliente conectar.',
  semConfig: 'A conexão com a Meta ainda não foi configurada. Fale com a equipe técnica.',
  intro: 'Você vai entrar na Meta, escolher a conta do WhatsApp Business e o número deste cliente.',
  passo1: 'Gerar código de conexão',
  gerando: 'Gerando…',
  codigoPronto: 'Código gerado. Ele vale por alguns minutos. Agora abra a Meta para escolher o número.',
  passo2: 'Continuar com a Meta',
  carregandoSdk: 'Carregando a Meta…',
  sdkFalhou: 'Não foi possível carregar a Meta. Confira a internet, desative bloqueadores de anúncio nesta página e tente de novo.',
  aguardando: 'Conclua o cadastro na janela da Meta.',
  concluindo: 'Conferindo a conexão…',
  sucesso: 'Número conectado.',
  canceladoPre: 'O cadastro foi cancelado',
  canceladoPos: 'Você pode tentar de novo.',
  erroMeta: 'A Meta informou um erro no cadastro. Tente de novo.',
  semLogin: 'Sua sessão não está ativa. Entre no painel e abra este link de novo.',
  semPermissao: 'Só a agência conecta o WhatsApp do cliente.',
  tentarDeNovo: 'Tentar de novo',
  voltar: 'Voltar ao painel',
} as const;

/** Mensagem para erro da API: usa a do servidor nos erros de pedido e uma fixa nos demais. */
export function mensagemErroApi(status: number, mensagemServidor: string): string {
  if (status === 401) return TEXTOS.semLogin;
  if (status === 403) return TEXTOS.semPermissao;
  if (status === 404) return 'Esta função ainda não está liberada ou o cliente não foi encontrado.';
  if (status === 429) return 'Muitas tentativas. Espere alguns minutos e tente de novo.';
  if (status >= 500 && status !== 503 && status !== 502) return 'O servidor falhou. Tente de novo em instantes.';
  return mensagemServidor || 'Não foi possível concluir o pedido.';
}

/** Trava de envio: enquanto um POST de conclusão está pendente, pegar() devolve false (o código é de uso único). */
export function travaEnvio() {
  let ocupada = false;
  return {
    pegar(): boolean {
      if (ocupada) return false;
      ocupada = true;
      return true;
    },
    soltar(): void {
      ocupada = false;
    },
  };
}
