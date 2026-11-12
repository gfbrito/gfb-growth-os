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
  // 10:00 BRT, daily already done after 01:30 BRT, leads 10 min ago → nothing
  assert.equal(sched.dueJobs({ ...base, lastInsightsSyncAt: at("2026-11-12T05:00:00Z"), lastLeadsSyncAt: at("2026-11-12T12:50:00Z") }, at("2026-11-12T13:00:00Z")), null);
  // leads 40 min ago, daytime → leads/conta/estrutura
  assert.deepEqual(sched.dueJobs({ ...base, lastInsightsSyncAt: at("2026-11-12T05:00:00Z"), lastLeadsSyncAt: at("2026-11-12T12:20:00Z") }, at("2026-11-12T13:00:00Z"))?.jobs, ["conta", "estrutura", "leads"]);
  // insights last ran yesterday, now 02:00 BRT → daily full
  assert.deepEqual(sched.dueJobs({ ...base, lastInsightsSyncAt: at("2026-11-11T05:00:00Z"), lastLeadsSyncAt: at("2026-11-12T04:55:00Z") }, at("2026-11-12T05:00:00Z"))?.jobs, ["conta", "estrutura", "insights", "criativos", "leads"]);
  // 01:00 BRT (before cutoff), leads 1 h ago at night (2 h cadence) → nothing
  assert.equal(sched.dueJobs({ ...base, lastInsightsSyncAt: at("2026-11-11T05:00:00Z"), lastLeadsSyncAt: at("2026-11-12T03:00:00Z") }, at("2026-11-12T04:00:00Z")), null);
});

test("failure backoff: 10 min doubling, capped at 6 h; scheduler helpers", () => {
  const now = Date.parse("2026-11-12T12:00:00Z");
  const mins = (n: number) => (Date.parse(sync.nextBackoff(n, now)) - now) / 60_000;
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 20].map(mins), [10, 20, 40, 80, 160, 320, 360, 360]);
  assert.equal(sched.normAct("123"), "act_123");
  assert.equal(sched.normAct("act_123"), "act_123");
  assert.ok(sched.inBackoff({ nextAttemptAt: new Date(now + 60_000).toISOString() }, now));
  assert.ok(!sched.inBackoff({ nextAttemptAt: new Date(now - 60_000).toISOString() }, now));
  assert.ok(!sched.inBackoff({}, now));
});
