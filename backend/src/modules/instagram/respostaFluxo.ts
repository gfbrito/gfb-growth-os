/**
 * IG.7b/2: a resposta da pessoa no Direct retoma a execução parada em botões ou pedir dado. Chamada pelo processador
 * do Direct (messagingTrigger.ts) antes dos gatilhos: entregue (ou já entregue antes), a mensagem não abre outro fluxo.
 *
 * Correções da revisão (F2, F3, decisão 4):
 * - Entrega durável: uma linha em `automation_run_replies` por evento da conta (único por conta e evento), gravada
 *   na mesma transação que escolhe a execução. Reprocessar o mesmo item (queda, aluguel vencido) acha a linha e não
 *   entrega de novo, nem a outra execução, mesmo com a primeira já concluída.
 * - Sem sobrescrita: com resposta ainda não consumida pelo executor, a execução está "ocupada" e o item volta para a
 *   fila (o processador lança; a ordem por contato segura as mensagens seguintes). Nada vai para os gatilhos.
 * - Escolha: só execuções que esperam resposta agora (status, nó botões/pedir dado e estado), filtradas no SQL, sem
 *   limite antes do filtro; vence a que mandou a pergunta por último. Botão com a marca da pergunta (payload
 *   `opcao:N:<marca>`) vai só para a execução que mandou aquela pergunta; botão de pergunta antiga é ignorado.
 * - As execuções do contato ficam travadas (FOR UPDATE) antes da escolha, que lê de novo depois das travas: o
 *   executor (que trava a mesma linha) não roda no meio e a escolha não usa estado velho.
 * Fica de fora: resposta a Story, menção, ig.me com ref, eco, mensagem apagada, só anexo e evento com mais de 24 h.
 * Atrás de IG_FLOW_STEPS_V1B_ENABLED (quem chama confere). Log só com ids.
 */
import { prisma } from "../../services/db.js";
import { PAYLOAD_OPCAO_RE, refDaPergunta } from "../automations/passosV1b.js";
import { acharMessaging } from "./instagram.webhook.js";
import { lerMensagem, MAX_IDADE_MS } from "./messagingTrigger.js";

type Db = typeof prisma;
type Tx = Parameters<Parameters<Db["$transaction"]>[0]>[0];

/** Texto guardado até o executor consumir: basta para validar e-mail, telefone ou opção. */
export const RESPOSTA_MAX_CHARS = 1000;

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

export type RespostaLida = { texto: string; em: Date | null; pergunta: string | null };

/**
 * Texto da resposta no evento da Meta: texto da mensagem, ou o número/título do botão (payload `opcao:N`).
 * `pergunta` é a marca do payload (botão ou resposta rápida), quando veio.
 */
export function textoDaResposta(ev: unknown, contaExternalId: string): RespostaLida | null {
  const m = lerMensagem(ev);
  if (!m || m.eco || m.apagada || (m.remetente !== null && m.remetente === contaExternalId)) return null;
  if (m.storyId || m.mencao || m.ref) return null;
  let texto = m.texto;
  let pergunta: string | null = null;
  if (m.botao && isObj(ev) && isObj(ev.postback)) {
    const payload = typeof ev.postback.payload === "string" ? ev.postback.payload : "";
    const p = PAYLOAD_OPCAO_RE.exec(payload);
    texto = p ? p[1]! : typeof ev.postback.title === "string" ? ev.postback.title : "";
    pergunta = p?.[2] ?? null;
  } else if (isObj(ev) && isObj(ev.message) && isObj(ev.message.quick_reply)) {
    const p = PAYLOAD_OPCAO_RE.exec(typeof ev.message.quick_reply.payload === "string" ? ev.message.quick_reply.payload : "");
    pergunta = p?.[2] ?? null;
  }
  texto = Array.from(texto.trim()).slice(0, RESPOSTA_MAX_CHARS).join("");
  return texto ? { texto, em: m.em, pergunta } : null;
}

type ItemDb = {
  channel_account_id: string | null;
  organization_id: string | null;
  client_id: string | null;
  scope: string;
  external_account_id: string;
  sender_external_id: string | null;
  dedupe_key: string;
  quando: Date;
  body: unknown;
};

type Candidata = {
  id: string;
  channel_contact_id: string;
  current_node_id: string;
  passagem: number;
  chave_pergunta: string | null;
  /** Hora em que a pergunta da passagem atual saiu (envio confirmado pela fila; fora de `real`, o passo simulado). */
  enviada_em: Date | null;
  pendente: boolean;
};

/** Só para teste: roda entre o 1º dedupe e a transação (simula outra tentativa do mesmo item no meio). */
export const ganchosTeste: { antesDaTransacao: null | (() => Promise<void>) } = { antesDaTransacao: null };

export type Entrega =
  | { tipo: "entregue"; runId: string }
  | { tipo: "ja_entregue"; runId: string }
  /** Execução certa, mas com resposta ainda não consumida: o item volta para a fila (não vai para os gatilhos). */
  | { tipo: "ocupada"; runId: string }
  /** Botão de uma pergunta que nenhuma execução espera mais: não abre fluxo. */
  | { tipo: "botao_antigo" }
  | { tipo: "sem_execucao" };

const SEM: Entrega = { tipo: "sem_execucao" };

/** Entrega a resposta do item à execução que espera por ela (ou diz por que não). Escolha e marca numa transação. */
export async function entregarResposta(db: Db, itemId: string, agora: Date): Promise<Entrega> {
  const [it] = await db.$queryRaw<ItemDb[]>`
    SELECT i.channel_account_id, i.organization_id, i.client_id, i.scope, i.external_account_id, i.sender_external_id,
      i.dedupe_key, coalesce(i.provider_at, i.created_at) AS quando, e.body
    FROM inbound_items i LEFT JOIN inbound_events e ON e.id = i.event_id
    WHERE i.id = ${itemId}::bigint`;
  if (!it || it.scope !== "CLIENT" || !it.client_id || !it.organization_id || !it.channel_account_id || !it.sender_external_id) return SEM;
  const contaId = it.channel_account_id;

  // Dedupe primeiro: vale mesmo depois que o corpo do evento foi limpo e com a execução já concluída.
  const ja = await jaEntregue(db, contaId, it.dedupe_key);
  if (ja) return { tipo: "ja_entregue", runId: ja };
  if (it.body == null) return SEM;
  const ev = acharMessaging(it.body, it.external_account_id, it.dedupe_key);
  const r = ev ? textoDaResposta(ev, it.external_account_id) : null;
  if (!r) return SEM;
  if (isObj(ev) && isObj(ev.sender) && ev.sender.id != null && String(ev.sender.id) !== it.sender_external_id) return SEM;
  const em = r.em ?? it.quando;
  if (agora.getTime() - em.getTime() > MAX_IDADE_MS) return SEM;
  const respondidaEm = new Date(Math.min(em.getTime(), agora.getTime()));
  if (ganchosTeste.antesDaTransacao) await ganchosTeste.antesDaTransacao();

  return db.$transaction(async (tx): Promise<Entrega> => {
    // 1) Trava as execuções abertas do contato (mesma conta, cliente e organização). O executor trava a mesma linha:
    // quem chega depois espera o outro terminar.
    await tx.$queryRaw`
      SELECT r.id FROM automation_runs r
      JOIN channel_contacts ct ON ct.id = r.channel_contact_id AND ct.client_id = r.client_id AND ct.channel_account_id = r.channel_account_id
      WHERE r.client_id = ${it.client_id} AND r.organization_id = ${it.organization_id}
        AND r.channel_account_id = ${contaId} AND ct.external_id = ${it.sender_external_id}
        AND r.status IN ('nova', 'esperando', 'aguardando')
      ORDER BY r.id
      FOR UPDATE OF r`;
    // Dedupe de novo, já com as travas e antes de qualquer retorno: outra tentativa do mesmo item pode ter entregado
    // (e o executor consumido e concluído) entre a 1ª consulta e aqui.
    const jaAgora = await jaEntregue(tx, contaId, it.dedupe_key);
    if (jaAgora) return { tipo: "ja_entregue", runId: jaAgora };
    // 2) Lê de novo, já com as travas: cada instrução vê o que o executor acabou de gravar (READ COMMITTED), inclusive
    // a resposta anterior consumida e a passagem nova.
    const candidatas = await tx.$queryRaw<Candidata[]>`
      SELECT r.id, r.channel_contact_id, r.current_node_id,
        coalesce((r.state->'exec'->'visitas'->>r.current_node_id)::int, 0) AS passagem,
        p.idempotency_key AS chave_pergunta,
        CASE WHEN p.passagem = coalesce((r.state->'exec'->'visitas'->>r.current_node_id)::int, 0)
          AND p.state = 'feito' AND coalesce(p.outcome, 'feito') = 'feito' THEN p.done_at END AS enviada_em,
        EXISTS (SELECT 1 FROM automation_run_replies q WHERE q.run_id = r.id AND q.client_id = r.client_id AND q.consumed_at IS NULL) AS pendente
      FROM automation_runs r
      JOIN channel_contacts ct ON ct.id = r.channel_contact_id AND ct.client_id = r.client_id
        AND ct.channel_account_id = r.channel_account_id
      JOIN automation_flow_versions v ON v.id = r.flow_version_id AND v.client_id = r.client_id
      LEFT JOIN LATERAL (
        SELECT s.idempotency_key, s.passagem, s.state, s.outcome, s.done_at FROM automation_run_steps s
        WHERE s.run_id = r.id AND s.client_id = r.client_id AND s.node_id = r.current_node_id
        ORDER BY s.passagem DESC, s.id DESC LIMIT 1
      ) p ON true
      WHERE r.client_id = ${it.client_id} AND r.organization_id = ${it.organization_id}
        AND r.channel_account_id = ${contaId} AND ct.external_id = ${it.sender_external_id}
        AND r.status IN ('esperando', 'aguardando') AND r.current_node_id IS NOT NULL
        AND r.state->'exec'->>'status' = 'esperando'
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v.graph->'nos') = 'array' THEN v.graph->'nos' ELSE '[]'::jsonb END) n
          WHERE n->>'id' = r.current_node_id AND n->>'tipo' IN ('botoes', 'pedir_dado'))
      ORDER BY enviada_em DESC NULLS LAST, r.id DESC`;
    let alvo: Candidata | undefined;
    if (r.pergunta) {
      alvo = candidatas.find((c) => c.chave_pergunta !== null && refDaPergunta(c.chave_pergunta) === r.pergunta);
      if (!alvo) return { tipo: "botao_antigo" };
    } else {
      // Texto livre: só pergunta que já saiu (a pessoa viu), a que saiu por último.
      alvo = candidatas.find((c) => c.enviada_em !== null);
    }
    if (!alvo) return SEM;
    if (alvo.pendente) return { tipo: "ocupada", runId: alvo.id };

    const n = await tx.$executeRaw`
      INSERT INTO automation_run_replies (id, run_id, client_id, organization_id, channel_account_id, event_key, node_id, passagem,
        texto, responded_at, created_at)
      VALUES (${novoIdResposta()}, ${alvo.id}, ${it.client_id}, ${it.organization_id}, ${contaId}, ${it.dedupe_key},
        ${alvo.current_node_id}, ${alvo.passagem}, ${r.texto}, ${respondidaEm}, ${agora})
      ON CONFLICT (channel_account_id, event_key) DO NOTHING`;
    if (!n) {
      const outro = await jaEntregue(tx, contaId, it.dedupe_key);
      return outro ? { tipo: "ja_entregue", runId: outro } : SEM;
    }
    await tx.$executeRaw`
      UPDATE automation_runs SET next_run_at = CASE WHEN status = 'esperando' THEN ${agora}::timestamptz ELSE next_run_at END,
        updated_at = ${agora}
      WHERE id = ${alvo.id} AND client_id = ${it.client_id}`;
    // A resposta abre a janela de 24 h (o envio do Instagram lê last_inbound_at).
    await tx.$executeRaw`
      UPDATE channel_contacts SET last_inbound_at = GREATEST(coalesce(last_inbound_at, ${respondidaEm}::timestamptz), ${respondidaEm}::timestamptz),
        updated_at = ${agora}
      WHERE id = ${alvo.channel_contact_id} AND client_id = ${it.client_id}`;
    return { tipo: "entregue", runId: alvo.id };
  });
}

async function jaEntregue(db: Db | Tx, contaId: string, eventKey: string): Promise<string | null> {
  const [l] = await db.$queryRaw<Array<{ run_id: string }>>`
    SELECT run_id FROM automation_run_replies WHERE channel_account_id = ${contaId} AND event_key = ${eventKey}`;
  return l?.run_id ?? null;
}

/** Id aleatório sem ler o relógio e sem importar o gerador do banco. */
function novoIdResposta(): string {
  return `arr_${globalThis.crypto.randomUUID().replace(/-/g, "")}`;
}
