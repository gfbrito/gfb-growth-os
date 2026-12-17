// PROVISÓRIA, não capturada; trocar pela captura real (V3.12)
// Data: 2026-12-15 | Origem: escrita à mão | Graph API: v22.0
//
// Webhook do Instagram, campo messaging (IG.5/b). Formato da documentação da Meta
// (Instagram Messaging, webhooks `messages`, `messaging_postbacks`, `messaging_referral`).
// DOC = forma descrita na documentação; INFERIDO = forma deduzida por analogia (Messenger) e
// a conferir na captura real:
//   - texto, eco, apagada, resposta a Story (reply_to.story), menção em Story (attachments
//     type story_mention): DOC.
//   - referral no topo do messaging (ig.me em conversa que já existe): DOC; o valor de
//     `source` ("IGME") é INFERIDO.
//   - postback.referral (ig.me em conversa nova, com ice breakers): INFERIDO pelo Messenger.
//   - message.referral (ig.me com texto na mesma mensagem): INFERIDO.

export const IG_CONTA = "17841400000000077";
export const IG_PESSOA = "5550100200300";
export const IG_TS = 1765713600000;

type Messaging = Record<string, unknown>;

export function igCorpo(messaging: Messaging[], conta = IG_CONTA, time = IG_TS) {
  return { object: "instagram", entry: [{ id: conta, time, messaging }] };
}

const base = (conta = IG_CONTA, de = IG_PESSOA, ts = IG_TS) => ({ sender: { id: de }, recipient: { id: conta }, timestamp: ts });

/** DOC: mensagem de texto no Direct. */
export const igDirectTexto = (mid: string, text: string, o: { conta?: string; de?: string; ts?: number } = {}): Messaging => ({
  ...base(o.conta, o.de, o.ts),
  message: { mid, text },
});

/** DOC: resposta a Story. O `url` é da CDN e vence; não é guardado. */
export const igRespostaStory = (mid: string, text: string, storyId: string, o: { conta?: string; de?: string; ts?: number } = {}): Messaging => ({
  ...base(o.conta, o.de, o.ts),
  message: { mid, text, reply_to: { story: { url: "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1", id: storyId } } },
});

/** DOC: menção da conta num Story da pessoa. Sem texto; a mídia não é guardada (Meta). */
export const igMencaoStory = (mid: string, o: { conta?: string; de?: string; ts?: number } = {}): Messaging => ({
  ...base(o.conta, o.de, o.ts),
  message: { mid, attachments: [{ type: "story_mention", payload: { url: "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=2" } }] },
});

/** DOC (source INFERIDO): link ig.me com ref em conversa que já existe. Sem mid. */
export const igReferral = (ref: string, o: { conta?: string; de?: string; ts?: number } = {}): Messaging => ({
  ...base(o.conta, o.de, o.ts),
  referral: { ref, source: "IGME", type: "OPEN_THREAD" },
});

/** INFERIDO (Messenger): link ig.me com ref em conversa nova, pelo toque no ice breaker. */
export const igPostbackRef = (mid: string, ref: string, o: { conta?: string; de?: string; ts?: number } = {}): Messaging => ({
  ...base(o.conta, o.de, o.ts),
  postback: { mid, title: "Quero saber mais", payload: "ICE_1", referral: { ref, source: "IGME", type: "OPEN_THREAD" } },
});

/** INFERIDO: texto com referral na mesma mensagem. */
export const igDirectComRef = (mid: string, text: string, ref: string, o: { conta?: string; de?: string; ts?: number } = {}): Messaging => ({
  ...base(o.conta, o.de, o.ts),
  message: { mid, text, referral: { ref, source: "IGME", type: "OPEN_THREAD" } },
});

/** DOC: eco do que a própria conta mandou (remetente é a conta). */
export const igEco = (mid: string, text: string, o: { conta?: string; de?: string; ts?: number } = {}): Messaging => ({
  sender: { id: o.conta ?? IG_CONTA },
  recipient: { id: o.de ?? IG_PESSOA },
  timestamp: o.ts ?? IG_TS,
  message: { mid, text, is_echo: true },
});

/** DOC: mensagem apagada pela pessoa. */
export const igApagada = (mid: string, o: { conta?: string; de?: string; ts?: number } = {}): Messaging => ({
  ...base(o.conta, o.de, o.ts),
  message: { mid, is_deleted: true },
});
