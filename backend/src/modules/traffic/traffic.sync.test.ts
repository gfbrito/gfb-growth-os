/**
 * Unit tests of the Meta Ads sync helpers (pure functions, no DB, no network).
 *   cd backend && node --import tsx --test src/modules/traffic/traffic.sync.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

// services/prisma.ts → config/env.ts validates env at import time; the client never connects here.
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const sync = await import("./traffic.sync.js");
const { LeadRouter } = await import("./leadRouting.js");
const graph = await import("./traffic.graph.js");
const media = await import("./traffic.media.js");
const sched = await import("./traffic.scheduler.js");

// ---------------------------------------------------------------------------
// Action extraction
// ---------------------------------------------------------------------------
test("extractActions maps each action_type to its column", () => {
  const r = {
    actions: [
      { action_type: "lead", value: "7" },
      { action_type: "onsite_conversion.lead_grouped", value: "5" },
      { action_type: "offsite_conversion.fb_pixel_lead", value: "2" },
      { action_type: "onsite_conversion.messaging_conversation_started_7d", value: "3" },
      { action_type: "omni_purchase", value: "4" },
      { action_type: "purchase", value: "9" },
      { action_type: "omni_complete_registration", value: "6" },
      { action_type: "landing_page_view", value: "11" },
      { action_type: "video_view", value: "120" },
      { action_type: "link_click", value: "999" },
    ],
    action_values: [
      { action_type: "omni_purchase", value: "350.5" },
      { action_type: "purchase", value: "999.99" },
    ],
    video_thruplay_watched_actions: [{ action_type: "video_view", value: "30" }],
    video_p25_watched_actions: [{ action_type: "video_view", value: "40" }],
    video_p50_watched_actions: [{ action_type: "video_view", value: "20" }],
    video_p75_watched_actions: [{ action_type: "video_view", value: "10" }],
    video_p100_watched_actions: [{ action_type: "video_view", value: "5" }],
    video_play_actions: [{ action_type: "video_view", value: "100" }],
  };
  const x = sync.extractActions(r);
  assert.equal(x.leads, 7);
  assert.equal(x.leadsForm, 5);
  assert.equal(x.leadsSite, 2);
  assert.equal(x.messages, 3);
  assert.equal(x.purchases, 4, "omni_purchase wins over purchase");
  assert.equal(x.purchaseValue, "350.50");
  assert.equal(x.registrations, 6);
  assert.equal(x.landingPageViews, 11);
  assert.equal(x.video3s, 120);
  assert.equal(x.thruplays, 30);
  assert.deepEqual([x.videoP25, x.videoP50, x.videoP75, x.videoP100, x.videoPlays], [40, 20, 10, 5, 100]);
});

test("extractActions fallbacks", () => {
  const x = sync.extractActions({
    actions: [
      { action_type: "leadgen_grouped", value: "3" },
      { action_type: "offsite_conversion.fb_pixel_lead", value: "1" },
      { action_type: "purchase", value: "2" },
      { action_type: "complete_registration", value: "8" },
    ],
    action_values: [{ action_type: "purchase", value: "10" }],
  });
  assert.equal(x.leadsForm, 3, "leadgen_grouped when onsite_conversion.lead_grouped is absent");
  assert.equal(x.leads, 4, "no 'lead' action → form + site");
  assert.equal(x.purchases, 2, "purchase when omni_purchase is absent");
  assert.equal(x.purchaseValue, "10.00");
  assert.equal(x.registrations, 8, "complete_registration fallback");
  const pixelOnly = sync.extractActions({ actions: [{ action_type: "offsite_conversion.fb_pixel_purchase", value: "5" }] });
  assert.equal(pixelOnly.purchases, 5);
});

test("extractActions with no actions → zeros (Meta omits empty arrays)", () => {
  const x = sync.extractActions({ spend: "1.00" });
  for (const [k, v] of Object.entries(x)) assert.ok(v === 0 || v === "0.00", `${k}=${v}`);
});

test("'lead' present but 0 is not replaced by the parts", () => {
  const x = sync.extractActions({ actions: [{ action_type: "lead", value: "0" }, { action_type: "onsite_conversion.lead_grouped", value: "2" }] });
  assert.equal(x.leads, 0);
  assert.equal(x.leadsForm, 2);
});

// ---------------------------------------------------------------------------
// Unique creative key
// ---------------------------------------------------------------------------
test("resolveCreativeKey: single video wins over the cover image_hash", () => {
  const r = sync.resolveCreativeKey({ id: "c1", video_id: "v9", image_hash: "coverhash", object_type: "VIDEO" });
  assert.equal(r.key, "video:v9");
  assert.equal(r.kind, "video");
  assert.equal(r.mediaId, "v9");
  assert.equal(r.isDynamic, false);
});

test("resolveCreativeKey: video in object_story_spec.video_data", () => {
  const r = sync.resolveCreativeKey({ id: "c1", object_story_spec: { page_id: "p", video_data: { video_id: 123, image_hash: "h" } } });
  assert.equal(r.key, "video:123");
});

test("resolveCreativeKey: single image (direct, link_data, photo_data)", () => {
  assert.equal(sync.resolveCreativeKey({ id: "c", image_hash: "abc" }).key, "image:abc");
  assert.equal(sync.resolveCreativeKey({ id: "c", object_story_spec: { link_data: { image_hash: "def" } } }).key, "image:def");
  const p = sync.resolveCreativeKey({ id: "c", object_story_spec: { photo_data: { image_hash: "ghi" } } });
  assert.equal(p.key, "image:ghi");
  assert.equal(p.kind, "imagem");
});

test("resolveCreativeKey: carousel → creative:<id>", () => {
  const r = sync.resolveCreativeKey({ id: "c7", object_story_spec: { link_data: { child_attachments: [{ image_hash: "a" }, { image_hash: "b" }, { video_id: "v1" }] } } });
  assert.equal(r.key, "creative:c7");
  assert.equal(r.kind, "carrossel");
  assert.equal(r.assetCount, 3);
});

test("resolveCreativeKey: dynamic asset feed", () => {
  const one = sync.resolveCreativeKey({ id: "c1", asset_feed_spec: { videos: [{ video_id: "v1" }], bodies: [{ text: "x" }] } });
  assert.equal(one.key, "video:v1");
  assert.equal(one.isDynamic, true);
  assert.equal(one.assetCount, 1);
  const many = sync.resolveCreativeKey({ id: "c2", asset_feed_spec: { videos: [{ video_id: "v1" }, { video_id: "v2" }, { video_id: "v2" }], images: [] } });
  assert.equal(many.key, "creative:c2");
  assert.equal(many.kind, "video");
  assert.equal(many.assetCount, 2, "duplicates counted once");
  assert.equal(many.mediaId, null);
  const mixed = sync.resolveCreativeKey({ id: "c3", asset_feed_spec: { videos: [{ video_id: "v1" }], images: [{ hash: "h1" }] } });
  assert.equal(mixed.kind, "outro");
  assert.equal(mixed.assetCount, 2);
});

test("resolveCreativeKey: boosted post without media → creative:<id>", () => {
  const r = sync.resolveCreativeKey({ id: "c9", effective_object_story_id: "111_222", object_type: "SHARE" });
  assert.equal(r.key, "creative:c9");
  assert.equal(r.kind, "outro");
  assert.equal(sync.creativeTexts({ effective_object_story_id: "111_222" }).pageId, "111");
});

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------
test("minorToMoney converts Meta minor units by currency offset", () => {
  assert.equal(sync.minorToMoney("8230237", "BRL"), "82302.37");
  assert.equal(sync.minorToMoney("5000", "USD"), "50.00");
  assert.equal(sync.minorToMoney("5000", "JPY"), "5000.00", "offset-1 currency");
  assert.equal(sync.minorToMoney("0", "BRL", true), null, "spend_cap 0 = no cap");
  assert.equal(sync.minorToMoney("0", "BRL"), "0.00");
  assert.equal(sync.minorToMoney(undefined, "BRL"), null);
  assert.equal(sync.minorToMoney("", "BRL"), null);
  assert.equal(sync.minorToMoney("12.5", "BRL"), null, "not an integer string");
});

test("insightMoney keeps decimals exactly", () => {
  assert.equal(sync.insightMoney("12.34"), "12.34");
  assert.equal(sync.insightMoney("0.1"), "0.10");
  assert.equal(sync.insightMoney(undefined), "0.00");
  assert.equal(sync.insightMoney("abc"), "0.00");
});

// ---------------------------------------------------------------------------
// Rate-limit headers / errors / redaction
// ---------------------------------------------------------------------------
test("parseUsageHeaders reads app, ad-account and BUC usage", () => {
  const u = graph.parseUsageHeaders({
    app: JSON.stringify({ call_count: 12, total_cputime: 3, total_time: 40 }),
    account: JSON.stringify({ acc_id_util_pct: 9.5, reset_time_duration: 0, ads_api_access_tier: "development_access" }),
    buc: JSON.stringify({ "123": [{ type: "ads_insights", call_count: 88, total_cputime: 10, total_time: 20, estimated_time_to_regain_access: 0 }] }),
  });
  assert.equal(u.appPct, 40);
  assert.equal(u.accountPct, 88);
  assert.equal(u.maxPct, 88);
  assert.equal(u.regainS, 0);
});

test("parseUsageHeaders: regain time (minutes → seconds) and throttled account", () => {
  const u = graph.parseUsageHeaders({ buc: JSON.stringify({ "1": [{ call_count: 100, estimated_time_to_regain_access: 4 }] }) });
  assert.equal(u.regainS, 240);
  const a = graph.parseUsageHeaders({ account: JSON.stringify({ acc_id_util_pct: 100, reset_time_duration: 90 }) });
  assert.equal(a.regainS, 90);
  const notThrottled = graph.parseUsageHeaders({ account: JSON.stringify({ acc_id_util_pct: 10, reset_time_duration: 90 }) });
  assert.equal(notThrottled.regainS, 0);
});

test("parseUsageHeaders ignores malformed/missing headers", () => {
  const u = graph.parseUsageHeaders({ app: "{oops", account: null, buc: undefined });
  assert.equal(u.maxPct, null);
  assert.equal(u.regainS, 0);
});

test("rate-limit codes and token errors", () => {
  for (const c of [4, 17, 32, 613, 80000, 80004, 80014]) assert.ok(graph.isRateLimitCode(c), String(c));
  for (const c of [1, 2, 10, 100, 190, 80015, null]) assert.ok(!graph.isRateLimitCode(c), String(c));
  const e = new graph.AdsGraphError("Invalid OAuth access token", { code: 190, status: 400 });
  assert.ok(e.isTokenError && !e.isRateLimit);
  assert.ok(new graph.AdsGraphError("x", { status: 429 }).isRateLimit);
});

test("tokens never survive in error messages", () => {
  const e = new graph.AdsGraphError("GET https://graph.facebook.com/v21.0/act_1?access_token=EAABsecretsecretsecretsecret123&fields=x failed");
  assert.ok(!e.message.includes("secret"));
  assert.match(e.message, /access_token=\[redacted\]/);
  assert.ok(!graph.redactToken('{"access_token":"abc123"}').includes("abc123"));
});

// ---------------------------------------------------------------------------
// Misc helpers
// ---------------------------------------------------------------------------
test("splitRange chunks newest first; mergeRanges merges adjacent days", () => {
  assert.deepEqual(sync.splitRange("2026-01-01", "2026-01-31", 15), [["2026-01-17", "2026-01-31"], ["2026-01-02", "2026-01-16"], ["2026-01-01", "2026-01-01"]]);
  assert.deepEqual(sync.mergeRanges([["2026-01-10", "2026-01-12"], ["2026-01-01", "2026-01-09"], ["2026-01-20", "2026-01-21"]]), [["2026-01-01", "2026-01-12"], ["2026-01-20", "2026-01-21"]]);
});

test("extractLeadContact best effort", () => {
  const c = sync.extractLeadContact([
    { name: "first_name", values: ["Ana"] },
    { name: "last_name", values: ["Silva"] },
    { name: "qual_seu_contato", values: ["ana@ex.com"] },
    { name: "phone_number", values: ["+5511999990000"] },
  ]);
  assert.deepEqual(c, { name: "Ana Silva", email: "ana@ex.com", phone: "+5511999990000" });
  assert.deepEqual(sync.extractLeadContact([]), { name: null, email: null, phone: null });
});

test("thumbAbsolutePath rejects traversal; media hosts are restricted", () => {
  assert.throws(() => media.thumbAbsolutePath("../etc/passwd"));
  assert.throws(() => media.thumbAbsolutePath("/etc/passwd"));
  assert.ok(media.thumbAbsolutePath("ads/c/x.jpg").endsWith("/ads/c/x.jpg"));
  assert.ok(media.isAllowedMediaUrl("https://scontent.xx.fbcdn.net/v/t45/x.jpg"));
  assert.ok(!media.isAllowedMediaUrl("http://scontent.xx.fbcdn.net/x.jpg"));
  assert.ok(!media.isAllowedMediaUrl("https://169.254.169.254/latest"));
  assert.ok(!media.isAllowedMediaUrl("https://fbcdn.net.evil.com/x.jpg"));
});

test("scheduler dueJobs", () => {
  const at = (iso: string) => new Date(iso);
  assert.equal(sched.dueJobs(null)?.reason, "primeira");
  const base = { lastFullSyncAt: at("2026-11-12T05:00:00Z"), backfilledFrom: at("2026-08-14T00:00:00Z") };
  const done = { ...base, lastInsightsSyncAt: at("2026-11-12T05:00:00Z") };
  // Thu 10:00 BRT, daily done, leads 3 min ago → nothing
  assert.equal(sched.dueJobs({ ...done, lastLeadsSyncAt: at("2026-11-12T12:57:00Z") }, at("2026-11-12T13:00:00Z")), null);
  // business hours: leads 5 min ago → leads only
  assert.deepEqual(sched.dueJobs({ ...done, lastLeadsSyncAt: at("2026-11-12T12:55:00Z") }, at("2026-11-12T13:00:00Z"))?.jobs, ["leads"]);
  // 22:00 BRT: leads 10 min ago → nothing (15-min cadence); 15 min ago → leads
  assert.equal(sched.dueJobs({ ...done, lastLeadsSyncAt: at("2026-11-13T00:50:00Z") }, at("2026-11-13T01:00:00Z")), null);
  assert.deepEqual(sched.dueJobs({ ...done, lastLeadsSyncAt: at("2026-11-13T00:45:00Z") }, at("2026-11-13T01:00:00Z"))?.jobs, ["leads"]);
  // padrão: seg a sáb 07:00–19:59 BRT → 5 min; domingo e fora do horário → 15 min
  const bh = sched.DEFAULT_BUSINESS_HOURS;
  assert.equal(sched.isBusinessHours(at("2026-11-15T13:00:00Z"), bh), false); // domingo 10:00
  assert.equal(sched.isBusinessHours(at("2026-11-14T13:00:00Z"), bh), true); // sábado 10:00
  assert.equal(sched.isBusinessHours(at("2026-11-14T22:59:00Z"), bh), true); // sábado 19:59
  assert.equal(sched.isBusinessHours(at("2026-11-14T23:00:00Z"), bh), false); // sábado 20:00
  assert.equal(sched.isBusinessHours(at("2026-11-13T13:00:00Z"), bh), true); // sexta 10:00
  assert.equal(sched.isBusinessHours(at("2026-11-13T10:00:00Z"), bh), true); // sexta 07:00
  assert.equal(sched.isBusinessHours(at("2026-11-13T09:59:00Z"), bh), false); // sexta 06:59
  assert.equal(sched.isBusinessHours(at("2026-11-13T21:00:00Z"), bh), true); // sexta 18:00
  assert.equal(sched.leadsEveryMs(at("2026-11-14T13:00:00Z"), bh), 5 * 60_000); // sábado 10:00
  assert.equal(sched.leadsEveryMs(at("2026-11-15T13:00:00Z"), bh), 15 * 60_000); // domingo 10:00
  // 02:00 BRT, insights last ran yesterday → daily, insights first, full leads pass
  const daily = sched.dueJobs({ ...base, lastInsightsSyncAt: at("2026-11-11T05:00:00Z"), lastLeadsSyncAt: at("2026-11-12T04:55:00Z") }, at("2026-11-12T05:00:00Z"));
  assert.deepEqual(daily?.jobs, ["insights", "estrutura", "conta", "criativos", "leads"]);
  assert.equal(daily?.opts?.fullLeads, true);
  // 01:00 BRT (before cutoff), leads 10 min ago → nothing
  assert.equal(sched.dueJobs({ ...base, lastInsightsSyncAt: at("2026-11-11T05:00:00Z"), lastLeadsSyncAt: at("2026-11-12T03:50:00Z") }, at("2026-11-12T04:00:00Z")), null);
  // missing days: filled after 00:20 BRT, not again within 30 min
  const g = { ...done, lastLeadsSyncAt: at("2026-11-12T12:59:00Z") };
  assert.deepEqual(sched.dueJobs(g, at("2026-11-12T13:00:00Z"), { has: true, lastTryAt: null })?.opts, { gapsOnly: true });
  assert.equal(sched.dueJobs(g, at("2026-11-12T13:00:00Z"), { has: true, lastTryAt: at("2026-11-12T12:45:00Z") }), null);
  assert.deepEqual(sched.dueJobs(g, at("2026-11-12T13:00:00Z"), { has: true, lastTryAt: at("2026-11-12T12:30:00Z") })?.jobs, ["insights"]);
  assert.equal(sched.dueJobs({ ...done, lastLeadsSyncAt: at("2026-11-13T03:09:00Z") }, at("2026-11-13T03:10:00Z"), { has: true, lastTryAt: null }), null); // 00:10 BRT
});

test("business hours from env: valid ranges, invalid → default", () => {
  assert.deepEqual(sched.businessHoursFromEnv({}), { days: [1, 6], hours: [7, 20] });
  assert.deepEqual(sched.businessHoursFromEnv({ TRAFFIC_LEADS_BUSINESS_DAYS: "1-5", TRAFFIC_LEADS_BUSINESS_HOURS: "8-18" }), { days: [1, 5], hours: [8, 18] });
  assert.deepEqual(sched.businessHoursFromEnv({ TRAFFIC_LEADS_BUSINESS_DAYS: "0-6", TRAFFIC_LEADS_BUSINESS_HOURS: "0-24" }), { days: [0, 6], hours: [0, 24] });
  assert.deepEqual(sched.businessHoursFromEnv({ TRAFFIC_LEADS_BUSINESS_DAYS: "6-1", TRAFFIC_LEADS_BUSINESS_HOURS: "x" }), { days: [1, 6], hours: [7, 20] });
  assert.deepEqual(sched.businessHoursFromEnv({ TRAFFIC_LEADS_BUSINESS_DAYS: "1-7", TRAFFIC_LEADS_BUSINESS_HOURS: "7-25" }), { days: [1, 6], hours: [7, 20] });
  const weekdays = { days: [1, 5] as [number, number], hours: [8, 18] as [number, number] };
  assert.equal(sched.isBusinessHours(new Date("2026-11-14T13:00:00Z"), weekdays), false); // sábado 10:00
  assert.equal(sched.isBusinessHours(new Date("2026-11-13T21:00:00Z"), weekdays), false); // sexta 18:00
});

test("leads job: leads-only runs do not hold the global gate", () => {
  assert.equal(sync.isLeadsOnlyRun(["leads"]), true);
  assert.equal(sync.isLeadsOnlyRun(["insights", "leads"]), false);
  assert.equal(sync.isLeadsOnlyRun([]), false);
  assert.equal(sync.isLeadsOnlyRun(undefined), false); // default = full run
  assert.equal(sync.isAnyAdsSyncRunning(), false);
});

test("leads job: form shortcut only after a successful download, never in the full pass", () => {
  const ok = { leadsCount: 10, lastFetchedAt: new Date("2026-11-20T10:00:00Z") };
  // unchanged counter since the last successful fetch → skip
  assert.equal(sync.canSkipLeadForm(ok, 10, false), true);
  // counter changed → download
  assert.equal(sync.canSkipLeadForm(ok, 11, false), false);
  // previous download failed: the stored counter is still the old one (10) while Meta says 11,
  // so the next round downloads again instead of hiding the new lead (P0-2)
  assert.equal(sync.canSkipLeadForm({ leadsCount: 10, lastFetchedAt: ok.lastFetchedAt }, 11, false), false);
  // never fetched / unknown counter → download
  assert.equal(sync.canSkipLeadForm({ leadsCount: null, lastFetchedAt: null }, 11, false), false);
  assert.equal(sync.canSkipLeadForm(undefined, 11, false), false);
  assert.equal(sync.canSkipLeadForm(ok, null, false), false);
  // daily full pass always downloads
  assert.equal(sync.canSkipLeadForm(ok, 10, true), false);
});

test("gapsIn: missing day ranges inside a window", () => {
  assert.deepEqual(sync.gapsIn([], "2026-11-01", "2026-11-05"), [["2026-11-01", "2026-11-05"]]);
  assert.deepEqual(sync.gapsIn([["2026-11-01", "2026-11-05"]], "2026-11-01", "2026-11-05"), []);
  assert.deepEqual(sync.gapsIn([["2026-10-01", "2026-11-02"], ["2026-11-04", "2026-11-04"]], "2026-11-01", "2026-11-06"), [["2026-11-03", "2026-11-03"], ["2026-11-05", "2026-11-06"]]);
  assert.deepEqual(sync.gapsIn([["2026-11-03", "2026-11-10"]], "2026-11-01", "2026-11-05"), [["2026-11-01", "2026-11-02"]]);
  assert.deepEqual(sync.gapsIn([["2026-11-01", "2026-11-01"]], "2026-11-05", "2026-11-04"), []);
});

test("failure backoff: 10 min doubling, capped at 30 min; scheduler helpers", () => {
  const now = Date.parse("2026-11-12T12:00:00Z");
  const mins = (n: number) => (Date.parse(sync.nextBackoff(n, now)) - now) / 60_000;
  assert.deepEqual([1, 2, 3, 4, 20].map(mins), [10, 20, 30, 30, 30]);
  assert.equal(sched.normAct("123"), "act_123");
  assert.equal(sched.normAct("act_123"), "act_123");
  assert.ok(sched.inBackoff({ nextAttemptAt: new Date(now + 60_000).toISOString() }, now));
  assert.ok(!sched.inBackoff({ nextAttemptAt: new Date(now - 60_000).toISOString() }, now));
  assert.ok(!sched.inBackoff({}, now));
});

// ---------------------------------------------------------------------------
// Graph client: token in the Authorization header; interactive calls fail fast (P1-13)
// ---------------------------------------------------------------------------
test("graph: token goes in the Authorization header, never in the URL", async () => {
  const realFetch = globalThis.fetch;
  const calls: Array<{ url: string; auth: string | null }> = [];
  globalThis.fetch = (async (url: URL | string, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    calls.push({ url: String(url), auth: h.get("authorization") });
    return new Response(JSON.stringify({ id: "1", name: "x" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const tok = "EAA" + "b".repeat(40);
    const r = await graph.graphGetWithToken(tok, "me", { fields: "id,name" });
    assert.equal(r.id, "1");
    assert.equal(calls.length, 1);
    assert.ok(!calls[0].url.includes("access_token"), calls[0].url);
    assert.ok(!calls[0].url.includes(tok));
    assert.equal(calls[0].auth, `Bearer ${tok}`);
    // a paging URL that carries a token: the token is removed from the URL
    await graph.graphGetWithToken(tok, `https://graph.facebook.com/v21.0/me/adaccounts?after=x&access_token=${tok}`);
    assert.ok(!calls[1].url.includes("access_token"));
    await assert.rejects(graph.graphGetWithToken("  ", "me"));
    await assert.rejects(graph.graphGetWithToken(tok, "https://evil.example.com/me"));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("graph: interactive call does not retry a rate limit and then fails fast while paused", async () => {
  const realFetch = globalThis.fetch;
  let n = 0;
  globalThis.fetch = (async () => {
    n++;
    return new Response(JSON.stringify({ error: { message: "User request limit reached", code: 17 } }), { status: 400 });
  }) as typeof fetch;
  try {
    const tok = "EAA" + "c".repeat(40);
    const t0 = Date.now();
    await assert.rejects(graph.graphGetWithToken(tok, "act_987654/insights"), (e: any) => e.isRateLimit === true);
    assert.equal(n, 1); // no retry
    // the account is now paused: the next interactive call throws without calling Meta
    await assert.rejects(graph.graphGetWithToken(tok, "act_987654/insights"), (e: any) => e.isRateLimit === true);
    assert.equal(n, 1);
    assert.ok(Date.now() - t0 < 5_000);
    assert.ok(graph.pauseRemainingMs("act_987654") > 3_000);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---------------------------------------------------------------------------
// ads_leads: synced_at guarda a primeira chegada (bulkUpsert real, SQL capturado)
// ---------------------------------------------------------------------------
const { prisma } = await import("../../services/prisma.js");

async function sqlDoUpsert(table: string): Promise<string> {
  let captured = "";
  const orig = (prisma as any).$executeRaw;
  (prisma as any).$executeRaw = async (strings: TemplateStringsArray, ...vals: any[]) => {
    captured = strings.reduce((acc, s, i) => acc + s + (i < vals.length ? (vals[i]?.strings ? vals[i].strings.join("?") : "?") : ""), "");
    return 1;
  };
  try {
    const cols = ["client_id", "id", "name", "email", "phone", "field_data", "campaign_id", "synced_at"].map((name) => ({ name }));
    await sync.bulkUpsert(table, cols, [["c", "1", "n", "e", "p", "{}", "k", new Date()]], ["client_id", "id"]);
  } finally {
    (prisma as any).$executeRaw = orig;
  }
  return captured;
}

test("ads_leads: o conflito não reescreve synced_at e atualiza o resto", async () => {
  const sql = await sqlDoUpsert("ads_leads");
  assert.ok(sql.includes("ON CONFLICT"), sql);
  assert.ok(!sql.includes(`"synced_at" = EXCLUDED."synced_at"`), sql);
  for (const c of ["name", "email", "phone", "field_data", "campaign_id"]) {
    assert.ok(sql.includes(`"${c}" = EXCLUDED."${c}"`), c);
  }
});

test("outras tabelas continuam atualizando synced_at no conflito", async () => {
  assert.ok((await sqlDoUpsert("ads_ads")).includes(`"synced_at" = EXCLUDED."synced_at"`));
});

// Exclusão LGPD: a passada diária não regrava o lead anonimizado (0.1c).
test("ads_leads: o conflito pula a linha anonimizada pela exclusão LGPD", async () => {
  const sql = await sqlDoUpsert("ads_leads");
  const upd = sql.indexOf("UPDATE SET");
  assert.ok(upd > 0, sql);
  assert.ok(sql.trimEnd().endsWith(`WHERE "ads_leads"."name" IS DISTINCT FROM '[removido]'`), sql);
  assert.ok(sql.indexOf("WHERE", upd) > upd, sql);
});

test("a marca do WHERE é o mesmo nome que a exclusão LGPD grava", async () => {
  const { ERASED_NAME } = await import("../crm/privacy.service.js");
  assert.equal(ERASED_NAME, "[removido]");
  assert.ok((await sqlDoUpsert("ads_leads")).includes(`IS DISTINCT FROM '${ERASED_NAME}'`));
});

test("outras tabelas seguem sem WHERE no conflito", async () => {
  for (const t of ["ads_ads", "ads_campaigns", "ads_creatives"]) {
    const sql = await sqlDoUpsert(t);
    assert.ok(!sql.slice(sql.indexOf("ON CONFLICT")).includes("WHERE"), `${t}: ${sql}`);
  }
});

// ---------------------------------------------------------------------------
// upsertLeadRows + kick do aviso depois da busca (V2a/a)
// ---------------------------------------------------------------------------
const { Prisma } = await import("@prisma/client");

async function captureSql(run: () => Promise<unknown>): Promise<Array<{ sql: string; values: unknown[] }>> {
  const out: Array<{ sql: string; values: unknown[] }> = [];
  const orig = (prisma as any).$executeRaw;
  (prisma as any).$executeRaw = async (strings: TemplateStringsArray, ...vals: any[]) => {
    const q = Prisma.sql(strings, ...vals);
    out.push({ sql: q.sql, values: q.values });
    return 1;
  };
  try {
    await run();
  } finally {
    (prisma as any).$executeRaw = orig;
  }
  return out;
}

test("upsertLeadRows gera o mesmo SQL da chamada antiga de bulkUpsert", async () => {
  const cols = [{ name: "client_id" }, { name: "id" }, { name: "created_time", cast: "timestamptz" }, { name: "field_data", cast: "jsonb" }, { name: "synced_at", cast: "timestamptz" }];
  const now = new Date("2026-12-13T12:00:00Z");
  const rows = [["c1", "L1", now, "[]", now], ["c1", "L2", now, "[]", now]];
  const antes = await captureSql(() => sync.bulkUpsert("ads_leads", cols, rows, ["client_id", "id"]));
  const depois = await captureSql(() => sync.upsertLeadRows("c1", cols, rows));
  assert.equal(antes.length, 1);
  assert.deepEqual(depois, antes);
  assert.ok(!depois[0].sql.includes(`"synced_at" = EXCLUDED`), "noUpdate da V1a continua");
});

/** Banco falso só com os métodos de modelo que jobLeads usa (nada de SQL cru). */
function leadsJobFake(formsPerPage: number, leadsPerForm: number) {
  const kicks: Array<{ clientId?: string; rows?: number }> = [];
  const upserts: number[] = [];
  const db = {
    adsAd: { findMany: async () => [] },
    adsLeadForm: { findMany: async () => [], upsert: async () => ({}), update: async () => ({}) },
    adsLead: { findFirst: async () => null, findMany: async () => [] },
    adsAccount: { update: async () => ({}) },
  };
  const deps = {
    db: db as never,
    pageIds: async () => ["111"],
    managedPages: async () => [{ id: "111", name: "Página" }],
    pageGetAll: async (_c: string, _p: string, path: string) => {
      if (path.endsWith("/leadgen_forms")) return Array.from({ length: formsPerPage }, (_, i) => ({ id: `F${i}`, name: `Form ${i}`, status: "ACTIVE", leads_count: 5 }));
      const formId = path.split("/")[0];
      return Array.from({ length: leadsPerForm }, (_, i) => ({ id: `${formId}-L${i}`, created_time: "2026-12-13T11:59:00+0000", form_id: formId, field_data: [] }));
    },
    upsertRows: async (_c: string, _cols: unknown[], rows: unknown[][]) => (upserts.push(rows.length), rows.length),
    kick: (ctx?: { clientId?: string; rows?: number }) => void kicks.push(ctx ?? {}),
    // página só de c1, nenhum anúncio na base: todo lead é de c1
    router: () => new LeadRouter({ owners: async () => new Map(), pageClients: async () => ["c1"] }),
  };
  return { deps, kicks, upserts };
}

/** Roda fn com LEAD_NOTIFY_KICK no valor dado (undefined = sem a variável) e devolve o valor antigo. */
async function withKickEnv<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const antes = process.env.LEAD_NOTIFY_KICK;
  if (value === undefined) delete process.env.LEAD_NOTIFY_KICK;
  else process.env.LEAD_NOTIFY_KICK = value;
  try {
    return await fn();
  } finally {
    if (antes === undefined) delete process.env.LEAD_NOTIFY_KICK;
    else process.env.LEAD_NOTIFY_KICK = antes;
  }
}

test("jobLeads com 3 formulários e LEAD_NOTIFY_KICK=1 grava por formulário e chama o kick uma vez, depois do laço", async () => {
  const f = leadsJobFake(3, 2);
  const r = await withKickEnv("1", () => sync.jobLeads("c1", "act_1", false, f.deps));
  assert.equal(r.rows, 6);
  assert.deepEqual(f.upserts, [2, 2, 2]);
  assert.deepEqual(f.kicks, [{ clientId: "c1", rows: 6 }]);
});

test("jobLeads sem LEAD_NOTIFY_KICK=1 grava as linhas e não chama o kick", async () => {
  for (const v of [undefined, "0", "true", ""]) {
    const f = leadsJobFake(3, 2);
    const r = await withKickEnv(v, () => sync.jobLeads("c1", "act_1", false, f.deps));
    assert.equal(r.rows, 6);
    assert.deepEqual(f.upserts, [2, 2, 2]);
    assert.deepEqual(f.kicks, [], `LEAD_NOTIFY_KICK=${v}`);
  }
});

test("jobLeads sem linha gravada não chama o kick, mesmo com LEAD_NOTIFY_KICK=1", async () => {
  const f = leadsJobFake(3, 0);
  const r = await withKickEnv("1", () => sync.jobLeads("c1", "act_1", false, f.deps));
  assert.equal(r.rows, 0);
  assert.deepEqual(f.kicks, []);
});
