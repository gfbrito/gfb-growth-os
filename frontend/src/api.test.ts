// @ts-nocheck — teste node:test (rodar: node --test src/api.test.ts); o tsconfig do app não carrega os tipos do Node
import test from 'node:test';
import assert from 'node:assert/strict';
import { apiFetch, ApiError } from './api.ts';

const json = (status, body) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });

function fakeFetch(impl) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return impl(url, init);
  };
  return calls;
}

test('sucesso devolve o JSON', async () => {
  fakeFetch(() => json(200, { ok: true, n: 3 }));
  assert.deepEqual(await apiFetch('/api/x'), { ok: true, n: 3 });
});

test('corpo objeto vai como JSON com content-type', async () => {
  const calls = fakeFetch(() => json(200, {}));
  await apiFetch('/api/x', { method: 'POST', body: { a: 1 } });
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, '{"a":1}');
  assert.equal(new Headers(calls[0].init.headers).get('content-type'), 'application/json');
});

test('resposta 204 devolve undefined', async () => {
  fakeFetch(() => json(204));
  assert.equal(await apiFetch('/api/x'), undefined);
});

test('4xx com error no corpo vira ApiError com status e code', async () => {
  fakeFetch(() => json(422, { error: 'E-mail já existe', code: 'EMAIL_TAKEN' }));
  await assert.rejects(apiFetch('/api/x'), (e) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.status, 422);
    assert.equal(e.code, 'EMAIL_TAKEN');
    assert.equal(e.message, 'E-mail já existe');
    return true;
  });
});

test('5xx sem corpo usa mensagem genérica em português', async () => {
  fakeFetch(() => json(500));
  await assert.rejects(apiFetch('/api/x'), (e) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.status, 500);
    assert.equal(e.code, 'HTTP_500');
    assert.equal(e.message, 'O servidor falhou. Tente de novo em instantes.');
    return true;
  });
});

test('4xx sem corpo usa mensagem genérica de pedido', async () => {
  fakeFetch(() => json(404));
  await assert.rejects(apiFetch('/api/x'), (e) => e.status === 404 && e.message === 'Não foi possível concluir o pedido.');
});

test('tempo limite lança TIMEOUT', async () => {
  fakeFetch(
    (_u, init) =>
      new Promise((_res, rej) => {
        init.signal.addEventListener('abort', () => rej(new DOMException('abortado', 'AbortError')));
      }),
  );
  await assert.rejects(apiFetch('/api/x', { timeoutMs: 20 }), (e) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.code, 'TIMEOUT');
    assert.equal(e.status, 0);
    assert.equal(e.message, 'A resposta demorou demais. Tente de novo.');
    return true;
  });
});

test('falha de rede lança NETWORK', async () => {
  fakeFetch(() => {
    throw new TypeError('Failed to fetch');
  });
  await assert.rejects(apiFetch('/api/x'), (e) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.code, 'NETWORK');
    assert.equal(e.message, 'Sem conexão com o servidor. Confira a internet e tente de novo.');
    return true;
  });
});

test('cancelamento do chamador não vira TIMEOUT', async () => {
  const ctl = new AbortController();
  fakeFetch(
    (_u, init) =>
      new Promise((_res, rej) => {
        init.signal.addEventListener('abort', () => rej(new DOMException('abortado', 'AbortError')));
      }),
  );
  const p = apiFetch('/api/x', { signal: ctl.signal, timeoutMs: 5000 });
  ctl.abort();
  await assert.rejects(p, (e) => e.name === 'AbortError');
});

test('tempo limite durante a leitura do corpo lança TIMEOUT', async () => {
  fakeFetch((_u, init) => {
    const body = new ReadableStream({
      start(c) {
        init.signal.addEventListener('abort', () => c.error(new DOMException('abortado', 'AbortError')));
      },
    });
    return new Response(body, { status: 200 });
  });
  await assert.rejects(apiFetch('/api/x', { timeoutMs: 20 }), (e) => e instanceof ApiError && e.code === 'TIMEOUT');
});

test('cancelamento do chamador na leitura do corpo propaga AbortError', async () => {
  const ctl = new AbortController();
  fakeFetch((_u, init) => {
    const body = new ReadableStream({
      start(c) {
        init.signal.addEventListener('abort', () => c.error(new DOMException('abortado', 'AbortError')));
      },
    });
    return new Response(body, { status: 200 });
  });
  const p = apiFetch('/api/x', { signal: ctl.signal, timeoutMs: 5000 });
  setTimeout(() => ctl.abort(), 10);
  await assert.rejects(p, (e) => e.name === 'AbortError');
});

test('200 com corpo que não é JSON lança BAD_RESPONSE', async () => {
  fakeFetch(() => new Response('<!doctype html><html></html>', { status: 200, headers: { 'content-type': 'text/html' } }));
  await assert.rejects(apiFetch('/api/x'), (e) => e instanceof ApiError && e.code === 'BAD_RESPONSE' && e.status === 200);
});

test('502 com corpo HTML usa a mensagem de servidor', async () => {
  fakeFetch(() => new Response('<html>bad gateway</html>', { status: 502 }));
  await assert.rejects(apiFetch('/api/x'), (e) => e.status === 502 && e.code === 'HTTP_502' && e.message === 'O servidor falhou. Tente de novo em instantes.');
});

test('200 com corpo vazio devolve undefined', async () => {
  fakeFetch(() => new Response('', { status: 200 }));
  assert.equal(await apiFetch('/api/x'), undefined);
});
