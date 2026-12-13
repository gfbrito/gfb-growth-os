/**
 * req.ip com o padrão de 2 saltos (Traefik → nginx → backend).
 *   cd backend && node --import tsx --test src/middlewares/trustProxy.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { parseTrustProxy } from "./trustProxy.js";

async function ipFor(trust: number | boolean | string, xff: string): Promise<string> {
  const app = express();
  app.set("trust proxy", trust);
  app.get("/ip", (req, res) => {
    res.json({ ip: req.ip });
  });
  const server = await new Promise<import("node:http").Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const port = (server.address() as AddressInfo).port;
    const r = await fetch(`http://127.0.0.1:${port}/ip`, { headers: { "x-forwarded-for": xff } });
    return ((await r.json()) as { ip: string }).ip;
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

// Forjado pelo cliente, IP real anotado pelo Traefik, IP do Traefik anotado pelo nginx.
const XFF = "9.9.9.9, 203.0.113.7, 10.0.0.2";

test("padrão sem TRUST_PROXY é 2 saltos", () => {
  assert.equal(parseTrustProxy(undefined), 2);
  assert.equal(parseTrustProxy(""), 2);
  assert.equal(parseTrustProxy("1"), 1);
  assert.equal(parseTrustProxy("loopback, 10.0.0.0/8"), "loopback, 10.0.0.0/8");
});

test("X-Forwarded-For com 3 IPs e 2 saltos: req.ip é o IP que o Traefik anotou, não o forjado", async () => {
  assert.equal(await ipFor(parseTrustProxy(undefined), XFF), "203.0.113.7");
  // a conta muda com o número de saltos (o teste distingue a configuração)
  assert.equal(await ipFor(1, XFF), "10.0.0.2");
  assert.equal(await ipFor(3, XFF), "9.9.9.9");
});
