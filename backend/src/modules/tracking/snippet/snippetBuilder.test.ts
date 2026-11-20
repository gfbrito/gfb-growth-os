/**
 * Snippet do site (D-6): o JS gerado é válido e, num "navegador" falso, manda text/plain com
 * UTMs/gclid, regrava o _fbc com fbclid novo e não manda Purchase ao servidor.
 *   cd backend && node --import tsx --test src/modules/tracking/snippet/snippetBuilder.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateSnippet } from "./snippetBuilder.js";

function fakeBrowser(search: string, cookies: Record<string, string>) {
  const jar: Record<string, string> = { ...cookies };
  const beacons: Array<{ url: string; type: string; body: any }> = [];
  const fbqCalls: unknown[][] = [];
  const store = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)) };
  };
  const document = {
    get cookie() {
      return Object.entries(jar).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; ");
    },
    set cookie(v: string) {
      const [kv] = v.split(";");
      const i = kv.indexOf("=");
      jar[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1));
    },
    referrer: "",
    readyState: "complete",
    querySelectorAll: () => [],
    addEventListener: () => undefined,
    getElementsByTagName: () => [],
    createElement: () => ({}),
  };
  const window: any = {
    location: { search, href: `https://site.com/${search}` },
    fbq: (...args: unknown[]) => void fbqCalls.push(args),
  };
  const navigator = {
    sendBeacon: (url: string, blob: Blob) => {
      beacons.push({ url, type: blob.type, body: blob });
      return true;
    },
  };
  return { window, document, navigator, sessionStorage: store(), localStorage: store(), jar, beacons, fbqCalls };
}

async function run(search: string, cookies: Record<string, string>, opts: { firePageView?: boolean } = {}) {
  const js = generateSnippet("px_test", "123456789", "https://painel.exemplo.com", opts);
  const b = fakeBrowser(search, cookies);
  // eslint-disable-next-line no-new-func
  const fn = new Function("window", "document", "navigator", "sessionStorage", "localStorage", js);
  fn(b.window, b.document, b.navigator, b.sessionStorage, b.localStorage);
  const bodies = await Promise.all(b.beacons.map(async (x) => ({ ...x, body: JSON.parse(await (x.body as Blob).text()) })));
  return { ...b, bodies };
}

test("PageView sai na hora (fbp presente), em text/plain, com UTMs e gclid", async () => {
  const r = await run("?utm_source=fb&utm_campaign=bf&gclid=G1", { _fbp: "fb.1.1732100000000.123" });
  assert.equal(r.bodies.length, 1);
  const p = r.bodies[0];
  assert.equal(p.url, "https://painel.exemplo.com/api/events");
  assert.equal(p.type, "text/plain");
  assert.equal(p.body.eventName, "PageView");
  assert.equal(p.body.fbp, "fb.1.1732100000000.123");
  assert.deepEqual(p.body.utms, { utm_source: "fb", utm_campaign: "bf", gclid: "G1" });
  assert.equal(typeof p.body.eventTime, "number");
});

test("fbclid novo regrava o _fbc antigo", async () => {
  const r = await run("?fbclid=NOVO", { _fbp: "fb.1.1732100000000.1", _fbc: "fb.1.1700000000000.ANTIGO" });
  assert.match(r.jar._fbc, /^fb\.1\.\d+\.NOVO$/);
  assert.match(r.bodies[0].body.fbc, /\.NOVO$/);
});

test("Purchase manual vai só ao pixel do navegador, não ao servidor", async () => {
  const r = await run("", { _fbp: "fb.1.1732100000000.1" });
  const before = r.beacons.length;
  r.window.gfbSendConversion("Purchase", { value: 10 });
  assert.equal(r.beacons.length, before);
  assert.ok(r.fbqCalls.some((c) => c[0] === "track" && c[1] === "Purchase"));
});

test("padrão: chama fbq('init') e dispara PageView", async () => {
  const r = await run("", { _fbp: "fb.1.1732100000000.1" });
  assert.ok(r.fbqCalls.some((c) => c[0] === "init" && c[1] === "123456789"));
  assert.ok(r.fbqCalls.some((c) => c[0] === "track" && c[1] === "PageView"));
});

test("firePageView=false (TRK-10): sem init e sem PageView; os outros eventos seguem", async () => {
  const r = await run("", { _fbp: "fb.1.1732100000000.1" }, { firePageView: false });
  assert.ok(!r.fbqCalls.some((c) => c[0] === "init"));
  assert.ok(!r.fbqCalls.some((c) => c[1] === "PageView"));
  assert.equal(r.beacons.length, 0);
  r.window.gfbSendConversion("Lead");
  assert.equal(r.beacons.length, 1);
  assert.ok(r.fbqCalls.some((c) => c[0] === "track" && c[1] === "Lead"));
});
