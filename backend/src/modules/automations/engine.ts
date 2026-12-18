/**
 * decideNext: lógica pura do motor. Sem banco, sem relógio próprio (o tempo vem em `agora`),
 * sem import de canal. O executor (IG.3b) carrega os dados, chama, grava o estado e aplica os efeitos.
 */
import { avaliarCondicaoV2, condicoesV2On, usaCondicaoV2 } from "./condicao.js";
import { destino, RE_VARIAVEL, validarGrafo, type Grafo, type No, type Variavel } from "./graph.js";
import { casaPalavra, dadoValido, opcaoEscolhida, pediuSaida } from "./match.js";
import { comAlternativa, estiloDoNo, opcaoPorNumero, passosV1On, type EstiloOpcoes } from "./passosV1.js";
import type { ContaCanal, ContatoCanal, PoliticaCanal } from "./policy.js";
import { MAX_PASSAGENS, stepKey } from "./stepKey.js";
import { MOTIVO_MODELO, modelosMotorOn, type RefModelo, type SemModelo } from "./modeloMotor.js";
import { avaliarCondicaoRef, CAMPOS_MAX_CONTATO, ehCondicaoRef, idAuxiliar, MARCA_LINK, NOTA_AJUDA, passosV1bOn, pediuAjuda, SUFIXO_AJUDA, SUFIXO_DADO, TENTATIVAS_DADO, validarDado } from "./passosV1b.js";
import type { NoPedirDado } from "./graph.js";

export type { ContaCanal, ContatoCanal, PoliticaCanal } from "./policy.js";

export const MOTIVO = {
  semGatilho: "sem gatilho",
  aguardando: "aguardando",
  saida: "saída",
  limite: `limite de ${MAX_PASSAGENS} passagens`,
  humano: "passado para humano",
  semSaida: "grafo sem saída",
  tetoPassos: "passos seguidos demais",
} as const;

/** D95 provisória: vai no 1º envio de cada execução, depois de uma linha em branco. */
export const AVISO_AUTOMATICO = "Mensagem automática.";

export type Variaveis = Partial<Record<Variavel, string | null>>;

const MAX_PRIMEIRO_NOME = 40;

/** Valor limpo para o texto: sem chaves (não vira variável) e sem quebra de linha. */
function limparValor(v: string | null | undefined): string {
  return (v ?? "").replace(/[{}\u0000]/g, "").replace(/\s+/g, " ").trim();
}

/** first_name = 1ª palavra do nome de exibição (até 40 caracteres); username sem mudança. */
export function variaveisDoContato(c: { display_name?: string | null; username?: string | null }): Variaveis {
  const primeiro = Array.from(limparValor(c.display_name).split(" ")[0] ?? "").slice(0, MAX_PRIMEIRO_NOME).join("");
  const username = limparValor(c.username);
  return { first_name: primeiro || null, username: username || null };
}

const VAZIA = "\u0000";

/**
 * Troca {{first_name}} e {{username}} numa passada só. Variável sem valor ou desconhecida some,
 * levando junto o espaço que sobraria (e a vírgula antes de pontuação).
 */
export function preencherTexto(texto: string, vars: Variaveis): string {
  const cheio = texto.replace(/\u0000/g, "").replace(RE_VARIAVEL, (_, nome: string) => {
    const v = nome === "first_name" || nome === "username" ? limparValor(vars[nome]) : "";
    if (!v) return VAZIA;
    return nome === "username" && !v.startsWith("@") ? `@${v}` : v;
  });
  return cheio.replace(/,?[ \t]*\u0000(?:[ \t]*\u0000)*[ \t]*([,;:][ \t]*)?/g, (m: string, rabo: string | undefined, pos: number, str: string) => {
    const antes = str[pos - 1];
    // No começo da linha some também a vírgula que vinha depois ("{{first_name}}, oi" = "oi").
    if (antes === undefined || antes === "\n") return "";
    const nucleo = rabo ? m.slice(0, m.length - rabo.length) : m;
    const depois = str[pos + nucleo.length];
    const virgula = m.startsWith(",") ? "," : "";
    if (depois !== undefined && /[!?,.;:]/.test(depois)) return rabo ?? "";
    if (depois === undefined || depois === "\n") return virgula;
    return `${virgula} `;
  });
}

export type StatusExecucao = "nova" | "esperando" | "concluida" | "parada" | "humano";
const TERMINAIS: ReadonlySet<StatusExecucao> = new Set(["concluida", "parada", "humano"]);

/** Estado persistível da execução (só JSON: datas em ISO). */
export interface Execucao {
  clientId: string;
  runId: string;
  grafoId: string;
  conta: ContaCanal;
  status: StatusExecucao;
  noAtual: string | null;
  /** Visitas por nó; a visita é a `passagem` da chave. */
  visitas: Record<string, number>;
  esperandoDesde: string | null;
  motivo: string | null;
  /** Etiquetas e campos escritos nesta execução. */
  etiquetas: string[];
  campos: Record<string, string>;
  /** Nó que falta rodar depois do teto de `maxNos`; a chamada seguinte começa nele. */
  continuarEm?: string | null;
  /** Já saiu o aviso de mensagem automática; ausente = não. */
  avisou?: boolean;
  /** IG.7b/2: respostas erradas por nó de pedir dado nesta visita; ausente = nenhuma. */
  dadoTentativas?: Record<string, number>;
}

export type Evento =
  | { id: string; tipo: "comentario"; texto: string; em: Date }
  | { id: string; tipo: "mensagem"; texto: string; em: Date }
  | { id: string; tipo: "tempo"; em: Date };

type Comum = { chave: string; nodeId: string; passagem: number };
/**
 * 4.10: modelo aprovado com as variáveis já preenchidas. Vai pela fila de modelo (mesma da 3.1c);
 * `semModelo` diz o que fazer se a fila recusar (modelo sumiu, deixou de ser aprovado...).
 */
export interface ModeloEnvio {
  nome: string;
  idioma: string;
  valores: string[];
  semModelo: SemModelo;
}
export type Efeito =
  /**
   * 4.10: `modelo` só no WhatsApp. IG.7b/1: `imagem` (texto vazio) e `estilo` só no Instagram, com
   * IG_FLOW_STEPS_V1_ENABLED.
   */
  /** IG.7b/2: `link` = o texto leva MARCA_LINK, trocada pela URL rastreada na hora de enfileirar. */
  | (Comum & { tipo: "enviar"; texto: string; opcoes?: string[]; modelo?: ModeloEnvio; estilo?: EstiloOpcoes; imagem?: string; link?: true })
  /** 4.10: passo de envio que não saiu e a execução segue ("pulado, sem modelo"). Só grava o passo. */
  /** IG.7b/2: `dadoDaPessoa` = dado do pedir dado que não coube no contato (vale sem a chave da 4.10). */
  | (Comum & { tipo: "pular"; motivo: string; dadoDaPessoa?: true })
  | (Comum & { tipo: "etiqueta"; etiqueta: string; acao: "adicionar" | "remover" })
  /** IG.7b/2: `dadoDaPessoa` = valor respondido no pedir dado; a linha do passo não guarda o valor. */
  | (Comum & { tipo: "campo"; campo: string; valor: string; dadoDaPessoa?: true })
  | (Comum & { tipo: "humano"; nota: string })
  | (Comum & { tipo: "iniciar_lead"; campos: Record<string, string> })
  | (Comum & { tipo: "mover_etapa"; etapa: string })
  | (Comum & { tipo: "criar_tarefa"; titulo: string })
  /** IG.6/c: resposta pública no comentário que abriu a execução. */
  | (Comum & { tipo: "responder_publico"; texto: string });

export interface EntradaDecisao {
  grafo: Grafo;
  execucao: Execucao;
  evento?: Evento;
  contato: ContatoCanal;
  politica: PoliticaCanal;
  agora: Date;
  /** Valores de {{first_name}} e {{username}}; ausentes somem do texto. */
  variaveis?: Variaveis;
}

/** 4.9: condição avaliada nesta chamada (só com AUTOMATION_CONDITIONS_V2_ENABLED e chave nova). */
export interface AvaliacaoCondicao {
  nodeId: string;
  sim: boolean;
  texto: string;
}

export interface Decisao {
  efeitos: Efeito[];
  /** 4.9: ausente com a chave desligada. */
  avaliacoes?: AvaliacaoCondicao[];
  proximoEstado: Execucao;
  /** Visita ao nó em que a execução parou (0 se não entrou em nenhum). */
  passagem: number;
}

// Trava contra laço sem espera dentro de uma única chamada.
const MAX_NOS_POR_CHAMADA = 50;

/** Opções do executor; sem elas o comportamento é o do simulador. */
export interface OpcoesDecisao {
  /** Para logo depois do primeiro `enviar` ou `responder_publico` (a execução espera o envio sair). */
  pararNoEnvio?: boolean;
  /** Teto de nós seguidos nesta chamada; ao bater, espera com MOTIVO.tetoPassos e segue na próxima. */
  maxNos?: number;
  /**
   * 4.4: o gatilho já casou fora do grafo (gatilho do CRM, 4.3, em automation_triggers). A execução
   * nova começa no início com o evento "tempo", sem conferir palavra.
   */
  gatilhoExterno?: boolean;
  /**
   * IG.5/b: o gatilho do Direct, Story ou ig.me já casou no módulo do canal (automation_triggers).
   * A execução nova com evento "mensagem" começa no início, sem conferir a palavra do grafo.
   */
  gatilhoCasado?: boolean;
}

export function novaExecucao(p: { clientId: string; runId: string; grafo: Grafo; conta: ContaCanal }): Execucao {
  return {
    clientId: p.clientId,
    runId: p.runId,
    grafoId: p.grafo.id,
    conta: p.conta,
    status: "nova",
    noAtual: null,
    visitas: {},
    esperandoDesde: null,
    motivo: null,
    etiquetas: [],
    campos: {},
  };
}

export function decideNext(entrada: EntradaDecisao, opcoes: OpcoesDecisao = {}): Decisao {
  const { grafo, evento, politica, agora } = entrada;
  const erros = validarGrafo(grafo, { paraExecucao: true });
  if (erros.length) throw new Error(`grafo inválido: ${erros.join("; ")}`);

  const est = structuredClone(entrada.execucao);
  const efeitos: Efeito[] = [];
  // Texto final do envio: variáveis trocadas e aviso no 1º da execução. A chave não depende dele.
  // O aviso é do Instagram (IG.7a); a execução do WhatsApp (4.4) segue sem ele, como no main.
  // IG.7b/1 é só do Instagram; a execução do WhatsApp (4.4, 4.10) segue como antes.
  const v1 = passosV1On() && est.conta.provider !== "whatsapp";
  // IG.7b/2 também é só do Instagram (a condição `ref` vale em qualquer canal: sem ref de origem, "não").
  const v1b = passosV1bOn() && est.conta.provider !== "whatsapp";
  const textoFinal = (bruto: string, comLink = false): string => {
    const preenchido = preencherTexto(bruto, entrada.variaveis ?? {});
    const t = comLink ? `${preenchido.trimEnd()}\n${MARCA_LINK}` : preenchido;
    if (est.avisou || est.conta.provider === "whatsapp") return t;
    est.avisou = true;
    return `${t}\n\n${AVISO_AUTOMATICO}`;
  };
  const avaliacoes: AvaliacaoCondicao[] = [];
  const saida = (): Decisao => ({
    efeitos,
    ...(avaliacoes.length ? { avaliacoes } : {}),
    proximoEstado: est,
    passagem: est.noAtual ? (est.visitas[est.noAtual] ?? 0) : 0,
  });

  if (TERMINAIS.has(est.status)) return saida();

  const textoDaPessoa = evento && evento.tipo !== "tempo" ? evento.texto : null;
  // A mensagem que chega agora já abre a janela, mesmo que o contato ainda não tenha sido gravado.
  // 4.12: no WhatsApp (regra da 4.10) o gatilho do CRM chega como "comentario" sintético e não é mensagem da pessoa:
  // só mensagem recebida abre a janela; o início do fluxo preserva a última mensagem real do contato.
  const soMensagemAbreJanela = modelosMotorOn() && est.conta.provider === "whatsapp";
  const contato: ContatoCanal =
    evento && evento.tipo !== "tempo" && (!soMensagemAbreJanela || evento.tipo === "mensagem") && (!entrada.contato.ultimaMensagemEm || entrada.contato.ultimaMensagemEm < evento.em)
      ? { ...entrada.contato, ultimaMensagemEm: evento.em }
      : entrada.contato;

  // 4.9: com a chave ligada e uma condição "descadastrado" no grafo, `contato.saiu` deixa o fluxo decidir o ramo;
  // o primeiro nó de envio ainda para (abaixo). O pedido de saída escrito pela pessoa para sempre na hora.
  const saiuDecideNoRamo = condicoesV2On() && grafo.nos.some((n) => n.tipo === "condicao" && (n.se as object as Record<string, unknown>)?.descadastrado === true);
  // 4.9: a janela da condição vem só de mensagem recebida; comentário não abre janela.
  const contatoJanela: ContatoCanal =
    evento?.tipo === "mensagem" && (!entrada.contato.ultimaMensagemEm || entrada.contato.ultimaMensagemEm < evento.em)
      ? { ...entrada.contato, ultimaMensagemEm: evento.em }
      : entrada.contato;
  if ((contato.saiu && !saiuDecideNoRamo) || (textoDaPessoa !== null && pediuSaida(textoDaPessoa))) {
    est.status = "parada";
    est.motivo = MOTIVO.saida;
    return saida();
  }

  let proximo: string | null;
  if (est.status === "esperando" && est.continuarEm) {
    proximo = est.continuarEm;
    est.continuarEm = null;
  } else if (est.status === "nova") {
    const externo = (opcoes.gatilhoExterno === true && evento?.tipo === "tempo") || (opcoes.gatilhoCasado === true && evento?.tipo === "mensagem");
    if (!externo && (evento?.tipo !== "comentario" || !casaPalavra(evento.texto, grafo.gatilho.palavras))) {
      est.motivo = MOTIVO.semGatilho;
      return saida();
    }
    proximo = grafo.inicio;
  } else {
    const no = acharNo(grafo, est.noAtual);
    if (v1b && no.tipo === "pedir_dado") {
      // IG.7b/2: a saída ("SAIR") já parou acima, sem contar tentativa nem gravar campo; depois vem o pedido de ajuda,
      // depois a validação. Errada pede de novo uma vez; na 2ª errada segue por "invalido" (não informou).
      const r = retomarDado(no, est, evento);
      const passagemAtual = est.visitas[no.id] ?? 1;
      // Linha extra com id que não colide com nó do grafo (idAuxiliar).
      const extra = (sufixo: string) => {
        const nodeId = idAuxiliar(grafo, no.id, sufixo);
        return { chave: stepKey({ clientId: est.clientId, runId: est.runId, nodeId, passagem: passagemAtual }), nodeId, passagem: passagemAtual };
      };
      if (r.acao === "esperar") {
        est.motivo = MOTIVO.aguardando;
        return saida();
      }
      if (r.acao !== "repetir" && est.dadoTentativas) delete est.dadoTentativas[no.id];
      if (r.acao === "ajuda") {
        efeitos.push({ ...extra(SUFIXO_AJUDA), tipo: "humano", nota: NOTA_AJUDA });
        est.status = "humano";
        est.motivo = MOTIVO.humano;
        return saida();
      }
      // Contato sem espaço para campo novo (o efeito seria recusado): não conta como dado gravado; segue por
      // "invalido" com o passo extra pulado e o motivo.
      const semEspaco = r.acao === "valido" && !Object.hasOwn(contato.campos, no.campo) && Object.keys(contato.campos).length >= CAMPOS_MAX_CONTATO;
      if (r.acao === "valido" && semEspaco) {
        efeitos.push({ ...extra(SUFIXO_DADO), tipo: "pular", motivo: MOTIVO_DADO_SEM_ESPACO, dadoDaPessoa: true });
      } else if (r.acao === "valido") {
        est.campos[no.campo] = r.valor;
        efeitos.push({ ...extra(SUFIXO_DADO), tipo: "campo", campo: no.campo, valor: r.valor, dadoDaPessoa: true });
      }
      proximo = r.acao === "repetir" ? no.id : destino(grafo, no.id, r.acao === "valido" && !semEspaco ? "valido" : "invalido");
    } else {
      const rotulo = retomar(grafo, no, est, evento, agora);
      if (rotulo === null) {
        est.motivo = MOTIVO.aguardando;
        return saida();
      }
      proximo = destino(grafo, no.id, rotulo);
    }
  }

  const maxNos = opcoes.maxNos ?? MAX_NOS_POR_CHAMADA;
  for (let n = 0; ; n++) {
    if (proximo !== null && n >= maxNos && opcoes.maxNos !== undefined) {
      // As visitas ficam no estado: o limite de passagens vale entre chamadas.
      est.continuarEm = proximo;
      est.motivo = MOTIVO.tetoPassos;
      return esperar(est, agora, saida);
    }
    if (proximo === null || n >= maxNos) {
      est.status = "parada";
      est.motivo = MOTIVO.semSaida;
      return saida();
    }
    const no = acharNo(grafo, proximo);
    const passagem = (est.visitas[no.id] ?? 0) + 1;
    est.noAtual = no.id;
    est.esperandoDesde = null;
    est.motivo = null;
    if (passagem > MAX_PASSAGENS) {
      est.status = "parada";
      est.motivo = MOTIVO.limite;
      return saida();
    }
    est.visitas[no.id] = passagem;
    const comum = { chave: stepKey({ clientId: est.clientId, runId: est.runId, nodeId: no.id, passagem }), nodeId: no.id, passagem };
    /** 4.10: passo de envio que não sai. "seguir" grava o passo pulado e vai para "proximo"; "parar" para a execução. */
    const pularOuParar = (motivo: string, semModelo: SemModelo): Decisao | null => {
      if (semModelo === "seguir") {
        efeitos.push({ ...comum, tipo: "pular", motivo });
        proximo = destino(grafo, no.id, "proximo");
        return null;
      }
      est.status = "parada";
      est.motivo = motivo;
      return saida();
    };

    // 4.10: modelo no lugar do texto (número oficial, janela fechada, ou nó `modelo`). null = texto de sempre.
    let modeloDoPasso: { ref: RefModelo | undefined; semModelo: SemModelo } | null = null;
    if (no.sideEffect === "envio") {
      if (contato.saiu) {
        est.status = "parada";
        est.motivo = MOTIVO.saida;
        return saida();
      }
      const regra410 = modelosMotorOn() && est.conta.provider === "whatsapp";
      if (no.tipo === "modelo") {
        // Só existe com a chave ligada (validarGrafo). Fora do número oficial não há modelo.
        modeloDoPasso = { ref: est.conta.oficial === true && regra410 ? no.modelo : undefined, semModelo: no.semModelo ?? "parar" };
        if (!modeloDoPasso.ref) {
          const r = pularOuParar(MOTIVO_MODELO.naoOficial, modeloDoPasso.semModelo);
          if (r) return r;
          continue;
        }
      } else {
        const janela = politica.windowFor(contato, est.conta, agora);
        if (!janela.aberta) {
          if (!regra410 || est.conta.oficial !== true) {
            // Chave desligada ou número não oficial (D31): igual a antes.
            est.status = "parada";
            est.motivo = janela.motivo ?? "janela fechada";
            return saida();
          }
          if (no.tipo !== "mensagem") {
            est.status = "parada";
            est.motivo = MOTIVO_MODELO.janelaInterativo;
            return saida();
          }
          modeloDoPasso = { ref: no.modelo, semModelo: no.semModelo ?? "parar" };
          if (!modeloDoPasso.ref) {
            const r = pularOuParar(MOTIVO_MODELO.janelaSemModelo, modeloDoPasso.semModelo);
            if (r) return r;
            continue;
          }
        }
      }
      if (modeloDoPasso?.ref) {
        const ref = modeloDoPasso.ref;
        const valores = ref.valores.map((v) => preencherTexto(v, entrada.variaveis ?? {}).trim());
        if (valores.some((v) => !v)) {
          const r = pularOuParar(MOTIVO_MODELO.variavelVazia, modeloDoPasso.semModelo);
          if (r) return r;
          continue;
        }
        efeitos.push({
          ...comum,
          tipo: "enviar",
          texto: `Modelo "${ref.nome}" (${ref.idioma})`,
          modelo: { nome: ref.nome, idioma: ref.idioma, valores, semModelo: modeloDoPasso.semModelo },
        });
        if (opcoes.pararNoEnvio) return esperar(est, agora, saida);
        proximo = destino(grafo, no.id, "proximo");
        continue;
      }
    }

    switch (no.tipo) {
      case "modelo":
        // Sempre tratado acima (envio).
        throw new Error(`nó de modelo sem envio: ${no.id}`);
      case "mensagem":
        // IG.7b/1: a imagem vai sozinha e não gasta o aviso, que segue no próximo texto.
        // No WhatsApp a imagem vai no efeito com ou sem a chave: o efeito fecha o passo como pulado (efeito.ts).
        if (typeof no.imagem === "string" && (v1 || est.conta.provider === "whatsapp")) efeitos.push({ ...comum, tipo: "enviar", texto: "", imagem: no.imagem });
        // IG.7b/2: o link vai no fim do texto (antes do aviso); a URL rastreada entra na hora de enfileirar.
        else if (v1b && typeof no.link === "string") efeitos.push({ ...comum, tipo: "enviar", texto: textoFinal(no.texto, true), link: true });
        else efeitos.push({ ...comum, tipo: "enviar", texto: textoFinal(no.texto) });
        if (opcoes.pararNoEnvio) return esperar(est, agora, saida);
        proximo = destino(grafo, no.id, "proximo");
        continue;
      case "botoes":
        // IG.7b/1: a alternativa "responda com o número" vai no texto, para quem não vê o botão.
        if (v1) {
          const texto = textoFinal(comAlternativa(no.texto, no.opcoes));
          efeitos.push({ ...comum, tipo: "enviar", texto, opcoes: [...no.opcoes], estilo: estiloDoNo(no) });
        } else {
          efeitos.push({ ...comum, tipo: "enviar", texto: textoFinal(no.texto), opcoes: [...no.opcoes] });
        }
        return esperar(est, agora, saida);
      case "pedir_dado": {
        // IG.7b/2: o texto de nova tentativa sai só quando o robô pede de novo (não numa volta de laço).
        const repetindo = v1b ? (est.dadoTentativas?.[no.id] ?? 0) > 0 : passagem > 1;
        efeitos.push({ ...comum, tipo: "enviar", texto: textoFinal(repetindo ? (no.textoInvalido ?? no.texto) : no.texto) });
        return esperar(est, agora, saida);
      }
      case "espera":
        return esperar(est, agora, saida);
      case "condicao": {
        // IG.7b/2: origem `ref` do contato (ig.me). Desligada, a forma segue o caminho de antes.
        if (passosV1bOn() && ehCondicaoRef(no.se)) {
          const r = avaliarCondicaoRef(no.se, contato);
          avaliacoes.push({ nodeId: no.id, sim: r.sim, texto: r.texto });
          proximo = destino(grafo, no.id, r.sim ? "sim" : "nao");
          continue;
        }
        if (condicoesV2On()) {
          const bruto = no.se as unknown;
          const legado = typeof bruto === "object" && bruto !== null && (typeof (bruto as { etiqueta?: unknown }).etiqueta === "string" || typeof (bruto as { campo?: unknown }).campo === "string") && !usaCondicaoV2(bruto);
          if (!legado) {
            const r = avaliarCondicaoV2(bruto, contatoJanela, agora);
            avaliacoes.push({ nodeId: no.id, sim: r.sim, texto: r.texto });
            proximo = destino(grafo, no.id, r.sim ? "sim" : "nao");
            continue;
          }
        }
        const se = no.se as { etiqueta?: string; campo?: string };
        const sim =
          "etiqueta" in se
            ? new Set([...contato.etiquetas, ...est.etiquetas]).has(se.etiqueta as string)
            : Boolean(est.campos[se.campo as string] ?? contato.campos[se.campo as string]);
        proximo = destino(grafo, no.id, sim ? "sim" : "nao");
        continue;
      }
      case "etiqueta":
        efeitos.push({ ...comum, tipo: "etiqueta", etiqueta: no.etiqueta, acao: no.acao });
        est.etiquetas =
          no.acao === "adicionar"
            ? [...new Set([...est.etiquetas, no.etiqueta])]
            : est.etiquetas.filter((e) => e !== no.etiqueta);
        proximo = destino(grafo, no.id, "proximo");
        continue;
      case "campo":
        efeitos.push({ ...comum, tipo: "campo", campo: no.campo, valor: no.valor });
        est.campos[no.campo] = no.valor;
        proximo = destino(grafo, no.id, "proximo");
        continue;
      case "humano":
        efeitos.push({ ...comum, tipo: "humano", nota: no.nota });
        est.status = "humano";
        est.motivo = MOTIVO.humano;
        return saida();
      case "iniciar_lead":
        efeitos.push({ ...comum, tipo: "iniciar_lead", campos: { ...contato.campos, ...est.campos } });
        proximo = destino(grafo, no.id, "proximo");
        continue;
      case "mover_etapa":
        efeitos.push({ ...comum, tipo: "mover_etapa", etapa: no.etapa });
        proximo = destino(grafo, no.id, "proximo");
        continue;
      case "criar_tarefa":
        efeitos.push({ ...comum, tipo: "criar_tarefa", titulo: no.titulo });
        proximo = destino(grafo, no.id, "proximo");
        continue;
      case "resposta_publica":
        efeitos.push({ ...comum, tipo: "responder_publico", texto: no.texto });
        if (opcoes.pararNoEnvio) return esperar(est, agora, saida);
        proximo = destino(grafo, no.id, "proximo");
        continue;
      case "fim":
        est.status = "concluida";
        return saida();
    }
  }
}

function esperar(est: Execucao, agora: Date, saida: () => Decisao): Decisao {
  est.status = "esperando";
  est.esperandoDesde = agora.toISOString();
  return saida();
}

function acharNo(grafo: Grafo, id: string | null): No {
  const no = grafo.nos.find((n) => n.id === id);
  if (!no) throw new Error(`nó ${String(id)} não existe no grafo ${grafo.id}`);
  return no;
}

/** IG.7b/2: dado válido, mas o contato já tem o máximo de campos e o campo é novo. */
export const MOTIVO_DADO_SEM_ESPACO = "contato sem espaço para mais um campo";

type RetomadaDado = { acao: "esperar" | "ajuda" | "repetir" | "nao_informou" } | { acao: "valido"; valor: string };

/** IG.7b/2: resposta no pedir dado (a palavra de saída já foi tratada no início de decideNext). */
function retomarDado(no: NoPedirDado, est: Execucao, evento: Evento | undefined): RetomadaDado {
  if (evento?.tipo !== "mensagem") return { acao: "esperar" };
  if (pediuAjuda(evento.texto)) return { acao: "ajuda" };
  // Mesma validação e normalização do que o contato aceita gravar (passosV1b.validarDado).
  const valor = validarDado(no.dado, evento.texto);
  if (valor !== null) return { acao: "valido", valor };
  const erradas = (est.dadoTentativas?.[no.id] ?? 0) + 1;
  if (erradas < TENTATIVAS_DADO) {
    est.dadoTentativas = { ...(est.dadoTentativas ?? {}), [no.id]: erradas };
    return { acao: "repetir" };
  }
  return { acao: "nao_informou" };
}

/** Rótulo da aresta para sair do nó em espera, ou null para continuar esperando. */
function retomar(grafo: Grafo, no: No, est: Execucao, evento: Evento | undefined, agora: Date): string | null {
  switch (no.tipo) {
    // Só com pararNoEnvio: a mensagem já saiu, segue para o próximo.
    case "mensagem":
    case "resposta_publica":
    case "modelo":
      return "proximo";
    case "espera": {
      const desde = Date.parse(est.esperandoDesde ?? "");
      if (Number.isNaN(desde)) throw new Error(`execução ${est.runId} esperando sem data`);
      return agora.getTime() >= desde + no.horas * 3_600_000 ? "proximo" : null;
    }
    case "botoes":
      if (evento?.tipo !== "mensagem") return null;
      // Fora das opções: sai por "outro" se o grafo tiver; senão segue esperando.
      return opcaoEscolhida(evento.texto, no.opcoes) ?? (passosV1On() && est.conta.provider !== "whatsapp" ? opcaoPorNumero(evento.texto, no.opcoes) : null) ??
        (destino(grafo, no.id, "outro") ? "outro" : null);
    case "pedir_dado": {
      if (evento?.tipo !== "mensagem") return null;
      const valor = evento.texto.trim();
      if (!dadoValido(no.dado, valor)) return "invalido";
      est.campos[no.campo] = valor;
      return "valido";
    }
    default:
      throw new Error(`execução ${est.runId} esperando em nó que não espera: ${no.id}`);
  }
}

