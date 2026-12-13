/**
 * Contador de janela fixa usado pelo rateLimit e pelo guarda dos webhooks da Meta.
 *   cd backend && node --import tsx --test src/middlewares/rateLimit.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixedWindowCounter, rateLimit } from "./rateLimit.js";

test("conta por chave e libera quando a janela vira", () => {
  const c = fixedWindowCounter({ windowMs: 1000, max: 2 });
  assert.equal(c.hit("a", 0).limited, false);
  assert.equal(c.hit("a", 10).limited, false);
  const third = c.hit("a", 20);
  assert.equal(third.limited, true);
  assert.equal(third.retryAfterS, 1);
  assert.equal(c.hit("b", 20).limited, false);
  assert.equal(c.hit("a", 1000).limited, false);
});

test("windowMs e max precisam ser positivos", () => {
  assert.throws(() => fixedWindowCounter({ windowMs: 0, max: 1 }));
  assert.throws(() => rateLimit({ windowMs: 1000, max: 0, key: () => "k" }));
});
