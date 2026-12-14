// Cenário da carga: webhook do Instagram com N mudanças assinadas por POST.
// Uso: carga.sh --alvo http://127.0.0.1:PORTA --cenario scripts/carga/cenarios/meta-instagram.mjs
// Ambiente: CARGA_META_SECRET (obrigatório, o mesmo META_APP_SECRET_INSTAGRAM do ensaio),
//   CARGA_MUDANCAS (padrão 1000, de 1 a 10000, para o corpo caber nos 2 MB do webhook).
// Contas e ids são sintéticos (prefixo 99, nunca 17841 das contas reais): o webhook grava como "sem dono".
import crypto from "node:crypto";

const CAMINHO = "/api/webhooks/meta/instagram";
const PADRAO = 1000;
// 10000 mudanças dão cerca de 1,9 MB; acima disso o webhook responde 413.
const MAXIMO = 10000;
const POR_ENTRADA = 500;
// Muda a cada processo: duas cargas seguidas não repetem id e não caem no "já recebido".
const EXECUCAO = crypto.randomBytes(4).toString("hex");
let contador = 0;

function mudancas() {
  const bruto = process.env.CARGA_MUDANCAS;
  if (bruto === undefined || bruto === "") return PADRAO;
  const n = Number(bruto);
  if (!Number.isInteger(n) || n < 1 || n > MAXIMO) {
    throw new Error(`CARGA_MUDANCAS deve ser um inteiro de 1 a ${MAXIMO}`);
  }
  return n;
}

export function montar(i) {
  const segredo = process.env.CARGA_META_SECRET;
  if (!segredo) throw new Error("defina CARGA_META_SECRET (o segredo do ensaio)");
  const total = mudancas();
  const lote = contador++;
  const agora = Math.floor(Date.now() / 1000);
  const entry = [];
  for (let ini = 0; ini < total; ini += POR_ENTRADA) {
    const changes = [];
    for (let k = ini; k < Math.min(total, ini + POR_ENTRADA); k++) {
      changes.push({
        field: "comments",
        value: {
          id: `carga_${EXECUCAO}_${lote}_${k}`,
          text: "comentário de carga",
          from: { id: `99000${String(k).padStart(6, "0")}`, username: "carga" },
          media: { id: "99100000001" },
          timestamp: agora,
        },
      });
    }
    entry.push({ id: `9900000000${String(entry.length).padStart(3, "0")}`, time: agora, changes });
  }
  const body = JSON.stringify({ object: "instagram", entry });
  const assinatura = "sha256=" + crypto.createHmac("sha256", segredo).update(body).digest("hex");
  return {
    method: "POST",
    path: CAMINHO,
    headers: { "content-type": "application/json", "x-hub-signature-256": assinatura },
    body,
  };
}
