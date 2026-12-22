/**
 * HUB.6: backfill dos Insights da Meta por HORA, nível conta, de 10/11/2025 a 10/01/2026 (Black Friday 2025),
 * de cada conta de anúncio ligada aos clientes. Grava em hub_retro_account_hour; progresso em hub_backfill_progress.
 * A lógica está em src/modules/hub/baseline/retro.ts (regras, fonte da Meta e limites no topo daquele arquivo).
 *
 * - Só GET na Meta (nenhum POST), sem seguir redirecionamento, só https://graph.facebook.com.
 * - Uma conta por vez, uma chamada por vez. Uma cópia por vez (trava consultiva no banco).
 * - Não depende de exclusão mútua com o resto do app (a tela "Atualizar agora" e leituras ao vivo chamam a Meta sem
 *   registro): a proteção é a COTA, lida em toda resposta, inclusive no meio da paginação. Para a rodada ao atingir
 *   50% de uso do app ou quando a resposta não traz cabeçalho de uso (cota desconhecida); para a conta ao atingir 50%
 *   na conta e segue. O guard (trava + ads_sync_log "rodando") é defesa a mais, não a garantia.
 * - Idempotente e retomável: rodar de novo só pede o que falta (contas "ok" do mesmo período são puladas).
 * - Token: Client.metaToken pelo Prisma com a extensão de segredos (decifrado em memória). Nunca é impresso.
 *
 * Uso (dentro do container do backend, de madrugada, só com o ok do dono e com o sync desligado):
 *   node scripts/hub-backfill.mjs --dry-run                         # não chama a Meta nem grava: lista contas e progresso
 *   HUB_BACKFILL_ENABLED=1 node scripts/hub-backfill.mjs            # roda
 *   HUB_BACKFILL_ENABLED=1 node scripts/hub-backfill.mjs --contas act_1,act_2
 * Opções: --contas a,b  --dias-por-pedido N (1..31, padrão 7)  --refazer (refaz contas "ok")
 *         --versao-api vNN.0 (padrão v25.0)  --desde AAAA-MM-DD --ate AAAA-MM-DD  --job nome (padrão hub6_bf2025)
 * Fora do container (dev): npx tsx scripts/hub-backfill.mjs ...
 * Saída: 0 = TERMINOU (todas as contas pedidas ok); 2 = PENDENTE (rodar de novo: depois de "retomar após", se houver,
 *        ou depois de 1 h); 3 = AÇÃO HUMANA (contas sem permissão ou pedidas e não elegíveis; não terminou);
 *        1 = recusa (inclusive opção sem valor) ou erro.
 */
const retro = await import("../dist/modules/hub/baseline/retro.js").catch(() => import("../src/modules/hub/baseline/retro.ts"));
const a = retro.parseBackfillArgs(process.argv.slice(2));
if (a.error) {
  // opção sem valor nunca vira "todas as contas"
  console.error(`Recusado: ${a.error}`);
  process.exit(1);
}
const store = await import("../dist/modules/hub/baseline/retro.store.js").catch(() => import("../src/modules/hub/baseline/retro.store.ts"));
const { prisma } = await import("../dist/services/db.js").catch(() => import("../src/services/db.ts"));
const { job, since, until, apiVersion, chunkDays, contas: only } = a;
const DRY = a.dry;

const log = (msg, data) => console.log(`[hub-backfill] ${new Date().toISOString()} ${msg}${data ? " " + JSON.stringify(data) : ""}`);

class Recusa extends Error {}
let code = 0;
let trava = null;
try {
  const { accounts, notFound } = await store.listBackfillAccounts(prisma, only);
  if (notFound.length) log("contas pedidas que não estão ligadas a cliente ativo com token válido (ficam de fora)", { contas: notFound });
  log("contas", { total: accounts.length, job, desde: since, ate: until, diasPorPedido: chunkDays, versaoApi: apiVersion, seco: DRY });

  if (DRY) {
    for (const l of await retro.dryRunLines(store.prismaRetroStore(prisma), accounts, { job, since, until, chunkDays, refazer: a.refazer })) console.log(l);
    log("seco: nada foi chamado na Meta nem gravado", { contasNaoElegiveis: notFound, syncRodandoAgora: await store.syncRodando(prisma) });
  } else {
    if (!retro.backfillHabilitado()) throw new Recusa("HUB_BACKFILL_ENABLED=1 é obrigatório para rodar (use --dry-run para ver o plano).");
    trava = await store.tomarTrava(process.env.DATABASE_URL);
    if (!trava.ok) throw new Recusa("outra cópia do backfill está rodando (trava consultiva ocupada).");
    const rodando = await store.syncRodando(prisma);
    if (rodando > 0) throw new Recusa(`${rodando} sync do Meta Ads rodando agora (ads_sync_log). Desligue o sync (TRAFFIC_SYNC_DISABLED=1 no serviço) e espere terminar.`);
    const res = await retro.runBackfill(
      {
        // só GET e sem seguir redirecionamento: o leitor nunca passa outra coisa; aqui também se recusa por garantia
        fetch: (url, init) => {
          if (init.method !== "GET" || init.redirect !== "manual") throw new Error("Só GET sem redirecionamento é permitido no backfill");
          return fetch(url, init);
        },
        store: store.prismaRetroStore(prisma),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        log,
        guard: store.backfillGuard(prisma, trava),
      },
      { job, since, until, accounts, chunkDays, apiVersion, refazer: a.refazer }
    );
    const by = {};
    for (const r of res.accounts) by[r.status] = (by[r.status] ?? 0) + 1;
    const naoAlcancadas = accounts.length - res.accounts.length;
    if (naoAlcancadas > 0) by.nao_alcancada = naoAlcancadas;
    for (const r of res.accounts) {
      console.log(`  ${r.adAccountId}  ${r.status}  linhas=${r.rows} chamadas=${r.calls} diasComGasto=${r.spendDays ?? "-"} primeiroDiaComHora=${r.firstHourlyDay ?? "-"} foraDaJanela=${r.daysOutOfWindow}${r.error ? `  motivo=${r.error}` : ""}`);
    }
    if (notFound.length) by.nao_elegivel = notFound.length;
    code = retro.exitCodeFor(res, accounts.length, notFound);
    log("resumo", { porStatus: by, contasNaoElegiveis: notFound, chamadas: res.calls, usoMaxPct: res.maxUsagePct, versaoApiEfetiva: res.apiVersionEfetiva, parouPor: res.stoppedBy, detalhe: res.stopDetail, retomarApos: res.retomarApos });
    if (res.calls > 0 && !res.apiVersionEfetiva) log("ATENÇÃO: a Meta não informou a versão efetiva (facebook-api-version); conferir antes de seguir");
    console.log(retro.situacao(code, res.retomarApos));
  }
} catch (err) {
  if (err instanceof Recusa) {
    console.error(`Recusado: ${err.message}`);
  } else {
    const { redactToken } = await import("../dist/modules/traffic/graph.usage.js").catch(() => import("../src/modules/traffic/graph.usage.ts"));
    console.error(`Erro: ${redactToken(String(err?.message || err))}`);
  }
  code = 1;
} finally {
  if (trava) await trava.soltar();
  await prisma.$disconnect();
}
process.exit(code);
