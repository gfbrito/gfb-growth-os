/**
 * 1.9/2: conta, e só com --aplicar --esperado N devolve a 'recebido', os itens de entrada do WhatsApp
 * ignorados com last_error 'adiado:echo' (1.9/2), 'adiado:status' (1.8a-status) ou, só com WHATSAPP_SUPPRESSIONS_ENABLED=1
 * e WHATSAPP_SUPPRESSION_REVOKE_ENABLED=1 no ambiente do script, 'adiado:optout' (1.10b-1b), criados há menos de 23 h.
 * O optout devolvido só pergunta se tem menos de 6 h e ainda não há pergunta ao contato; senão fecha sem mandar nada.
 * Os mais velhos (até 14 dias) só aparecem na contagem e ficam intocados: o ciclo fecha como 'falhou'
 * qualquer item 'recebido' com mais de 24 h. Exceção (1.9-boot): o SAIR volta inteiro, até 14 dias, quando o ciclo
 * não o fecha por idade: 'adiado:optout' no descadastro direto (WHATSAPP_SUPPRESSIONS_ENABLED=1 sem
 * WHATSAPP_SUPPRESSION_REVOKE_ENABLED) e 'adiado:optout_mestre' (SAIR no número mestre; só com
 * WHATSAPP_MASTER_REPLIES_ENABLED=1 no ambiente).
 * Nada roda sozinho: só quando alguém chama este script. Só precisa de DATABASE_URL.
 * Nunca imprime texto, nome ou telefone: só contagens e datas.
 *
 * Uso (dentro do container do backend):
 *   node scripts/devolver-adiados.mjs                          # só conta (padrão)
 *   node scripts/devolver-adiados.mjs --aplicar --esperado N   # devolve, se a contagem ainda for N
 * Fora do container (dev): node --import tsx scripts/devolver-adiados.mjs ...
 *
 * Código de saída: 0 = ok; 1 = erro de banco ou configuração; 2 = opção inválida; 3 = a contagem mudou.
 */
import { pathToFileURL } from "node:url";

export const USO = `Uso: node scripts/devolver-adiados.mjs [--aplicar --esperado N]
  (sem opção)      conta os itens 'adiado:echo' e 'adiado:status' (voltam os de até 23 h); não muda nada.
                   Com as chaves da 1.10b-1 ligadas no ambiente, conta e devolve também 'adiado:optout'
                   (só pergunta se o item tem menos de 6 h e ainda não há pergunta; senão fecha sem mandar).
                   Só com WHATSAPP_SUPPRESSIONS_ENABLED=1 (sem REVOKE), 'adiado:optout' descadastra direto e volta
                   até 14 dias. Com WHATSAPP_MASTER_REPLIES_ENABLED=1, 'adiado:optout_mestre' (SAIR no mestre) também
                   volta, até 14 dias
  --aplicar        devolve a 'recebido' (exige --esperado)
  --esperado N     a contagem que o dono viu; se a de agora for outra, nada muda
  --help           esta ajuda`;

/** Devolve { ajuda } | { erro } | { modo, esperado }. */
export function lerArgs(argv) {
  let aplicar = false;
  let esperado;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") return { ajuda: true };
    if (a === "--aplicar") aplicar = true;
    else if (a === "--esperado" || a.startsWith("--esperado=")) {
      if (esperado !== undefined) return { erro: "--esperado repetido" };
      const v = a === "--esperado" ? argv[++i] : a.slice("--esperado=".length);
      if (v === undefined || !/^[0-9]+$/.test(v) || !Number.isSafeInteger(Number(v))) return { erro: "--esperado precisa de um número inteiro de 0 para cima" };
      esperado = Number(v);
    } else return { erro: `opção desconhecida: ${a}` };
  }
  if (aplicar && esperado === undefined) return { erro: "--aplicar precisa de --esperado N (a contagem que o dono viu)" };
  if (!aplicar && esperado !== undefined) return { erro: "--esperado só vale junto com --aplicar" };
  return { modo: aplicar ? "aplicar" : "contar", esperado };
}

async function carregar() {
  try {
    return await import("../dist/modules/whatsapp/adiadosEntrada.js");
  } catch (err) {
    if (err?.code !== "ERR_MODULE_NOT_FOUND") throw err;
    return import("../src/modules/whatsapp/adiadosEntrada.ts");
  }
}

const data = (d) => (d ? new Date(d).toISOString() : "nenhum");

export async function main(argv) {
  const a = lerArgs(argv);
  if (a.ajuda) {
    console.log(USO);
    return 0;
  }
  if (a.erro) {
    console.error(`${a.erro}\n${USO}`);
    return 2;
  }
  if (!(process.env.DATABASE_URL ?? "").trim()) {
    console.error("DATABASE_URL não definida.");
    return 1;
  }
  const { contarAdiados, devolverAdiados } = await carregar();
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    if (a.modo === "contar") {
      const c = await contarAdiados(prisma);
      console.log(`Itens que voltam (até 23 h): ${c.total}`);
      for (const [m, n] of Object.entries(c.porMotivo)) console.log(`  ${m}: ${n}`);
      console.log(`Mais antigo: ${data(c.maisAntigo)}; mais novo: ${data(c.maisNovo)}`);
      console.log(`Mais velhos, até 14 dias (não voltam; o ciclo os fecharia como falhou): ${c.velhos}`);
      console.log("Só contagem: nada mudou. Para devolver, rode com --aplicar --esperado N.");
      return 0;
    }
    const r = await devolverAdiados(prisma, { esperado: a.esperado });
    console.log(`Devolvidos a 'recebido': ${r.devolvidos}`);
    return 0;
  } catch (err) {
    if (err?.code === "CONTAGEM_MUDOU") {
      console.error(`A contagem mudou: agora são ${err.atual}, você informou ${a.esperado}. Nada mudou.`);
      return 3;
    }
    console.error(`Falhou: ${err?.meta?.code ?? err?.errorCode ?? err?.code ?? err?.name ?? "erro"}`);
    return 1;
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
