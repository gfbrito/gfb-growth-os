import test from "node:test";
import assert from "node:assert/strict";
import type { MockRoutineTemplate } from "../../services/domainTypes.js";
import {
  parseWeekdays,
  templateWeekdays,
  withWeekdays,
  effectiveSchedule,
  desiredSlots,
  normalizeOverrides,
  firstDueDateForSlot,
  planSubscriptionReconcile,
  resolveSeriesTemplate,
  describeSchedule,
  ExistingSeries,
} from "./routineSchedule.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
const { getNextOccurrenceDate } = await import("./recurrence.service.js");
const { normalizeTemplate } = await import("./task.mapper.js");

const TODAY = "2026-11-26"; // quinta-feira

function tpl(over: Partial<MockRoutineTemplate> = {}): MockRoutineTemplate {
  return {
    id: "tpl_a",
    title: "Checar campanhas",
    area: "META_ADS",
    priority: "NORMAL",
    visibility: "INTERNAL",
    frequency: "WEEKLY",
    weekdays: [1, 3, 5],
    weekday: 1,
    ...over,
  };
}

function series(over: Partial<ExistingSeries> & { seriesId: string }): ExistingSeries {
  return {
    templateId: "tpl_a",
    title: "Checar campanhas",
    frequency: "WEEKLY",
    weekday: 1,
    dayOfMonth: null,
    anchorDate: "2026-11-02",
    ended: false,
    openTodo: 1,
    openStarted: 0,
    position: 0,
    ...over,
  };
}

// ---------------------------------------------------------------------------
// Validação e compatibilidade
// ---------------------------------------------------------------------------

test("parseWeekdays: aceita 1-7 dias distintos 0-6 e ordena seg→dom", () => {
  assert.deepEqual(parseWeekdays([5, 1, 3]), [1, 3, 5]);
  assert.deepEqual(parseWeekdays([0, 6, 1]), [1, 6, 0]);
  assert.deepEqual(parseWeekdays(["2"]), [2]);
  assert.equal(parseWeekdays([0, 1, 2, 3, 4, 5, 6]).length, 7);
});

test("parseWeekdays: rejeita vazio, repetido, fora de 0-6, não inteiro e não-lista", () => {
  for (const bad of [[], [1, 1], [7], [-1], [1.5], "1,2", null, [0, 1, 2, 3, 4, 5, 6, 0]]) {
    assert.throws(() => parseWeekdays(bad), (e: any) => e.status === 400, JSON.stringify(bad));
  }
});

test("legado: modelo só com weekday continua funcionando (weekdays ?? [weekday ?? 1])", () => {
  assert.deepEqual(templateWeekdays({ weekday: 4 }), [4]);
  assert.deepEqual(templateWeekdays({}), [1]);
  assert.deepEqual(templateWeekdays({ weekday: 9 as any }), [1]);
  const legacy = withWeekdays({ ...tpl(), weekdays: undefined, weekday: 5 });
  assert.deepEqual(legacy.weekdays, [5]);
  assert.equal(legacy.weekday, 5);
  // Mensal não ganha weekdays
  assert.equal(withWeekdays(tpl({ frequency: "MONTHLY", weekdays: undefined, dayOfMonth: 10 })).weekdays, undefined);
});

test("normalizeTemplate: weekdays validado; weekday legado vira weekdays de 1 item", () => {
  const multi = normalizeTemplate({ id: "t1", title: "X", frequency: "WEEKLY", weekdays: [5, 1, 3] }, 0);
  assert.deepEqual(multi.weekdays, [1, 3, 5]);
  assert.equal(multi.weekday, 1);
  const legacy = normalizeTemplate({ id: "t2", title: "Y", frequency: "BIWEEKLY", weekday: 4 }, 0);
  assert.deepEqual(legacy.weekdays, [4]);
  const monthly = normalizeTemplate({ id: "t3", title: "Z", frequency: "MONTHLY", dayOfMonth: 15, weekdays: [1] }, 0);
  assert.equal(monthly.weekdays, undefined);
  assert.equal(monthly.dayOfMonth, 15);
  assert.throws(() => normalizeTemplate({ title: "W", frequency: "WEEKLY", weekdays: [1, 1] }, 0), (e: any) => e.status === 400);
  assert.throws(() => normalizeTemplate({ title: "W", frequency: "WEEKLY", weekdays: [] }, 0), (e: any) => e.status === 400);
});

test("describeSchedule: resumo em pt-BR", () => {
  assert.equal(describeSchedule(effectiveSchedule(tpl())), "3× por semana: seg, qua, sex");
  assert.equal(describeSchedule(effectiveSchedule(tpl({ weekdays: [2] }))), "Semanal: ter");
  assert.equal(describeSchedule(effectiveSchedule(tpl({ frequency: "BIWEEKLY", weekdays: [2, 4] }))), "A cada 15 dias: ter, qui");
  assert.equal(describeSchedule(effectiveSchedule(tpl({ frequency: "MONTHLY", dayOfMonth: 5 }))), "Mensal: dia 5");
});

// ---------------------------------------------------------------------------
// Ajuste por cliente
// ---------------------------------------------------------------------------

test("override do cliente tem precedência sobre o padrão do modelo", () => {
  const t = tpl();
  assert.deepEqual(effectiveSchedule(t, { weekdays: [2, 4] }).weekdays, [2, 4]);
  assert.deepEqual(effectiveSchedule(t, null).weekdays, [1, 3, 5]);
  const m = tpl({ id: "tpl_m", frequency: "MONTHLY", dayOfMonth: 5, weekdays: undefined });
  assert.equal(effectiveSchedule(m, { dayOfMonth: 20 }).dayOfMonth, 20);
  // weekdays num modelo mensal é ignorado
  assert.equal(effectiveSchedule(m, { weekdays: [1] }).dayOfMonth, 5);
  assert.deepEqual(desiredSlots(t, { weekdays: [2] }).map((s) => s.key), ["WEEKLY:w2"]);
});

test("normalizeOverrides: valida, descarta modelo inexistente, campo que não se aplica e ajuste igual ao padrão", () => {
  const templates = [tpl(), tpl({ id: "tpl_m", frequency: "MONTHLY", dayOfMonth: 5, weekdays: undefined })];
  assert.deepEqual(normalizeOverrides({ tpl_a: { weekdays: [4, 2] } }, templates), { tpl_a: { weekdays: [2, 4] } });
  assert.equal(normalizeOverrides({ tpl_a: { weekdays: [5, 3, 1] } }, templates), null); // = padrão
  assert.equal(normalizeOverrides({ ghost: { weekdays: [2] } }, templates), null);
  assert.equal(normalizeOverrides({ tpl_m: { weekdays: [2] } }, templates), null);
  assert.deepEqual(normalizeOverrides({ tpl_m: { dayOfMonth: 28 } }, templates), { tpl_m: { dayOfMonth: 28 } });
  assert.equal(normalizeOverrides(null, templates), null);
  assert.equal(normalizeOverrides({ tpl_a: null }, templates), null);
  assert.throws(() => normalizeOverrides({ tpl_a: { weekdays: [8] } }, templates), (e: any) => e.status === 400);
  assert.throws(() => normalizeOverrides([1], templates), (e: any) => e.status === 400);
  assert.throws(() => normalizeOverrides({ tpl_m: { dayOfMonth: 0 } }, templates), (e: any) => e.status === 400);
});

// ---------------------------------------------------------------------------
// Datas
// ---------------------------------------------------------------------------

test("primeira data: semanal com vários dias (cada dia sua própria data)", () => {
  const dates = desiredSlots(tpl()).map((s) => firstDueDateForSlot(s, TODAY));
  assert.deepEqual(dates, ["2026-11-30", "2026-12-02", "2026-11-27"]); // seg, qua, sex
  // hoje conta se for o dia
  assert.equal(firstDueDateForSlot({ frequency: "WEEKLY", weekday: 4 }, TODAY), TODAY);
});

test("primeira data: quinzenal com vários dias cai na mesma semana do ciclo", () => {
  const t = tpl({ frequency: "BIWEEKLY", weekdays: [1, 5] });
  const all = [1, 5];
  const [mon, fri] = desiredSlots(t).map((s) => firstDueDateForSlot(s, TODAY, { allWeekdays: all }));
  // sexta 27/11 está mais perto; a segunda da mesma semana (23/11) já passou → +14
  assert.equal(fri, "2026-11-27");
  assert.equal(mon, "2026-12-07");
  // com uma série existente ancorada em 02/11 (seg): quarta nova segue a mesma paridade
  assert.equal(firstDueDateForSlot({ frequency: "BIWEEKLY", weekday: 3 }, TODAY, { refAnchor: "2026-11-02" }), "2026-12-02");
  // âncora futura distante também é trazida para o ciclo mais próximo
  assert.equal(firstDueDateForSlot({ frequency: "BIWEEKLY", weekday: 3 }, TODAY, { refAnchor: "2027-01-11" }), "2026-12-02");
});

test("primeira data: mensal usa o último dia quando o mês é curto", () => {
  assert.equal(firstDueDateForSlot({ frequency: "MONTHLY", dayOfMonth: 31 }, TODAY), "2026-11-30");
  assert.equal(firstDueDateForSlot({ frequency: "MONTHLY", dayOfMonth: 10 }, TODAY), "2026-12-10");
});

test("recorrência: cada série de um modelo 3×/semana avança só no seu dia", () => {
  const next = (weekday: number, due: string) =>
    getNextOccurrenceDate({ frequency: "WEEKLY", weekday, anchorDate: due }, TODAY, due);
  assert.equal(next(1, "2026-11-30"), "2026-12-07");
  assert.equal(next(3, "2026-12-02"), "2026-12-09");
  assert.equal(next(5, "2026-11-27"), "2026-12-04");
  // quinzenal: mesma âncora → 14 dias depois
  assert.equal(
    getNextOccurrenceDate({ frequency: "BIWEEKLY", weekday: 5, anchorDate: "2026-11-27" }, TODAY, "2026-11-27"),
    "2026-12-11"
  );
});

// ---------------------------------------------------------------------------
// Reconciliação
// ---------------------------------------------------------------------------

test("ativação: 3× por semana cria 3 séries (uma por dia)", () => {
  const plan = planSubscriptionReconcile({ previousTemplates: [], templates: [tpl()], existing: [], today: TODAY, allTemplates: true });
  assert.equal(plan.create.length, 3);
  assert.deepEqual(plan.create.map((c) => c.slot.weekday), [1, 3, 5]);
  assert.equal(plan.end.length, 0);
});

test("ativação com ajuste do cliente usa os dias do cliente", () => {
  const plan = planSubscriptionReconcile({
    previousTemplates: [],
    templates: [tpl()],
    overrides: { tpl_a: { weekdays: [2] } },
    existing: [],
    today: TODAY,
    allTemplates: true,
  });
  assert.deepEqual(plan.create.map((c) => [c.slot.weekday, c.dueDate]), [[2, "2026-12-01"]]);
});

test("reconcile: adicionar dias cria só os novos; dias mantidos ficam intactos", () => {
  const before = tpl({ weekdays: [1] });
  const after = tpl({ weekdays: [1, 3, 5] });
  const plan = planSubscriptionReconcile({
    previousTemplates: [before],
    templates: [after],
    existing: [series({ seriesId: "s_mon", weekday: 1 })],
    today: TODAY,
  });
  assert.deepEqual(plan.create.map((c) => c.slot.weekday).sort(), [3, 5]);
  assert.equal(plan.end.length, 0);
});

test("reconcile: remover dias encerra só as séries desses dias", () => {
  const before = tpl({ weekdays: [1, 3, 5] });
  const after = tpl({ weekdays: [3] });
  const existing = [
    series({ seriesId: "s_mon", weekday: 1, position: 0 }),
    series({ seriesId: "s_wed", weekday: 3, position: 1 }),
    series({ seriesId: "s_fri", weekday: 5, position: 2, openTodo: 0, openStarted: 1 }),
  ];
  const plan = planSubscriptionReconcile({ previousTemplates: [before], templates: [after], existing, today: TODAY });
  assert.deepEqual(plan.end.map((s) => s.seriesId).sort(), ["s_fri", "s_mon"]);
  assert.equal(plan.create.length, 0);
});

test("reconcile: trocar dia (seg → ter) encerra um e cria outro", () => {
  const plan = planSubscriptionReconcile({
    previousTemplates: [tpl({ weekdays: [1] })],
    templates: [tpl({ weekdays: [2] })],
    existing: [series({ seriesId: "s_mon", weekday: 1 })],
    today: TODAY,
  });
  assert.deepEqual(plan.end.map((s) => s.seriesId), ["s_mon"]);
  assert.deepEqual(plan.create.map((c) => c.slot.weekday), [2]);
});

test("reconcile: modelo sem mudança de agenda não é tocado (nem outros modelos)", () => {
  const other = tpl({ id: "tpl_b", title: "Relatório", weekdays: [5] });
  const plan = planSubscriptionReconcile({
    previousTemplates: [tpl({ weekdays: [1] }), other],
    templates: [tpl({ weekdays: [1], title: "Novo título" }), other],
    // série do tpl_b em dia "errado" (drift): não é corrigida porque o modelo não mudou
    existing: [series({ seriesId: "s_mon", weekday: 1 }), series({ seriesId: "s_b", templateId: "tpl_b", title: "Relatório", weekday: 2 })],
    today: TODAY,
  });
  assert.deepEqual(plan.touchedTemplateIds, []);
  assert.equal(plan.create.length + plan.end.length, 0);
});

test("reconcile: modelo novo na rotina não cria séries em inscrições existentes (comportamento anterior)", () => {
  const plan = planSubscriptionReconcile({
    previousTemplates: [tpl()],
    templates: [tpl(), tpl({ id: "tpl_new", title: "Novo" })],
    existing: [],
    today: TODAY,
  });
  assert.equal(plan.create.length, 0);
});

test("reconcile: série encerrada manualmente ocupa a vaga (não é recriada)", () => {
  const plan = planSubscriptionReconcile({
    previousTemplates: [tpl({ weekdays: [1] })],
    templates: [tpl({ weekdays: [1, 3] })],
    existing: [series({ seriesId: "s_mon", weekday: 1, ended: true })],
    today: TODAY,
  });
  assert.deepEqual(plan.create.map((c) => c.slot.weekday), [3]);
  assert.equal(plan.end.length, 0);
});

test("reconcile: duas séries ativas na mesma vaga → mantém uma, encerra a sobra", () => {
  const plan = planSubscriptionReconcile({
    previousTemplates: [tpl({ weekdays: [1] })],
    templates: [tpl({ weekdays: [1, 3] })],
    existing: [series({ seriesId: "s1", weekday: 1, position: 0 }), series({ seriesId: "s2", weekday: 1, position: 1 })],
    today: TODAY,
  });
  assert.deepEqual(plan.end.map((s) => s.seriesId), ["s2"]);
  assert.deepEqual(plan.create.map((c) => c.slot.weekday), [3]);
});

test("reconcile: mudar a frequência (semanal → mensal) troca a série", () => {
  const plan = planSubscriptionReconcile({
    previousTemplates: [tpl({ weekdays: [1] })],
    templates: [tpl({ frequency: "MONTHLY", weekdays: undefined, dayOfMonth: 10 })],
    existing: [series({ seriesId: "s_mon", weekday: 1 })],
    today: TODAY,
  });
  assert.deepEqual(plan.end.map((s) => s.seriesId), ["s_mon"]);
  assert.deepEqual(plan.create.map((c) => [c.slot.dayOfMonth, c.dueDate]), [[10, "2026-12-10"]]);
});

test("reconcile: quinzenal — dia novo segue a semana do ciclo da série mantida", () => {
  const plan = planSubscriptionReconcile({
    previousTemplates: [tpl({ frequency: "BIWEEKLY", weekdays: [1] })],
    templates: [tpl({ frequency: "BIWEEKLY", weekdays: [1, 3] })],
    existing: [series({ seriesId: "s_mon", frequency: "BIWEEKLY", weekday: 1, anchorDate: "2026-11-02" })],
    today: TODAY,
  });
  assert.deepEqual(plan.create.map((c) => c.dueDate), ["2026-12-02"]);
});

test("override por cliente: mudar só o ajuste reconcilia só aquele modelo", () => {
  const t = tpl();
  const existing = [
    series({ seriesId: "s_mon", weekday: 1, position: 0 }),
    series({ seriesId: "s_wed", weekday: 3, position: 1 }),
    series({ seriesId: "s_fri", weekday: 5, position: 2 }),
  ];
  const plan = planSubscriptionReconcile({
    previousTemplates: [t],
    templates: [t],
    previousOverrides: null,
    overrides: { tpl_a: { weekdays: [2, 4] } },
    existing,
    today: TODAY,
  });
  assert.equal(plan.end.length, 3);
  assert.deepEqual(plan.create.map((c) => c.slot.weekday), [2, 4]);

  // Voltar ao padrão (override → null) recria os dias do modelo
  const back = planSubscriptionReconcile({
    previousTemplates: [t],
    templates: [t],
    previousOverrides: { tpl_a: { weekdays: [2, 4] } },
    overrides: null,
    existing: [series({ seriesId: "s_tue", weekday: 2 }), series({ seriesId: "s_thu", weekday: 4, position: 1 })],
    today: TODAY,
  });
  assert.deepEqual(back.create.map((c) => c.slot.weekday), [1, 3, 5]);
  assert.equal(back.end.length, 2);
});

test("override por cliente: mudar o padrão do modelo não afeta cliente com ajuste próprio", () => {
  const plan = planSubscriptionReconcile({
    previousTemplates: [tpl({ weekdays: [1] })],
    templates: [tpl({ weekdays: [1, 3, 5] })],
    previousOverrides: { tpl_a: { weekdays: [2] } },
    overrides: { tpl_a: { weekdays: [2] } },
    existing: [series({ seriesId: "s_tue", weekday: 2 })],
    today: TODAY,
  });
  assert.deepEqual(plan.touchedTemplateIds, []);
  assert.equal(plan.create.length + plan.end.length, 0);
});

test("legado: série sem templateId é identificada pelo título (ou posição) e reconciliada", () => {
  const before = tpl({ weekdays: undefined, weekday: 1 });
  const after = tpl({ weekdays: [1, 4] });
  const legacy = series({ seriesId: "s_old", templateId: null, weekday: 1 });
  const plan = planSubscriptionReconcile({ previousTemplates: [before], templates: [after], existing: [legacy], today: TODAY });
  assert.deepEqual(plan.create.map((c) => c.slot.weekday), [4]);
  assert.equal(plan.end.length, 0);
  assert.deepEqual(plan.identified, [{ seriesId: "s_old", templateId: "tpl_a" }]);

  // título repetido em dois modelos: desempata pela posição em seriesIds
  const twins = [tpl({ id: "x" }), tpl({ id: "y" })];
  assert.equal(resolveSeriesTemplate(series({ seriesId: "s", templateId: null, position: 1 }), twins, twins), "y");
  // título que não bate com nenhum modelo: não identificada → não mexe
  assert.equal(resolveSeriesTemplate(series({ seriesId: "s", templateId: null, title: "Outra" }), twins, twins), null);
  // título renomeado na mesma edição: casa pelo título antigo
  assert.equal(
    resolveSeriesTemplate(series({ seriesId: "s", templateId: null }), [tpl({ title: "Novo" })], [tpl()]),
    "tpl_a"
  );
});

test("legado: série não identificada nunca é encerrada", () => {
  const plan = planSubscriptionReconcile({
    previousTemplates: [tpl({ weekdays: [1] })],
    templates: [tpl({ weekdays: [3] })],
    existing: [series({ seriesId: "s_x", templateId: null, title: "Renomeada à mão", weekday: 1 })],
    today: TODAY,
  });
  assert.equal(plan.end.length, 0);
  assert.deepEqual(plan.create.map((c) => c.slot.weekday), [3]);
});
