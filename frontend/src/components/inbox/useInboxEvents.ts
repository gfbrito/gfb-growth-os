/**
 * 3.2e: um único EventSource por aba para /api/inbox/events, compartilhado entre a caixa e a presença (3.2d).
 * - Autenticação pelo cookie (withCredentials); nada de token na URL, e o cliente não vai por parâmetro.
 * - Falha com o navegador desistindo (HTTP 404, 429, 503): reabre com espera crescente (proximaEspera).
 * - Aba oculta: fecha o canal. Ao voltar, reabre e avisa os ouvintes com "resync" (releitura para não perder evento).
 * - Todo onopen (primeiro, reconexão, volta à aba) avisa "resync": o servidor não guarda o intervalo perdido.
 * - Fechou de vez: sonda o status por fetch. 404, 401 e 403 desistem na página; o resto reabre com espera crescente
 *   e desiste após MAX_FALHAS_SEM_ABRIR falhas sem abrir. Fora do ar, a caixa volta ao polling de 15 s.
 * Sem a chave VITE_INBOX_32E_ENABLED=1 nada abre.
 */
import { useEffect, useRef, useState } from 'react';
import {
  acaoAposFalha, caixa32eLigada, deveManterCanal, lerEventoCaixa, proximaEspera, TIPOS_EVENTO_CAIXA, type EventoCaixa,
} from './inboxEventos';

type Ouvinte = (ev: EventoCaixa) => void;
type OuvinteEstado = (vivo: boolean) => void;

const URL_CANAL = '/api/inbox/events';
const ouvintes = new Set<Ouvinte>();
const ouvintesEstado = new Set<OuvinteEstado>();
let es: EventSource | null = null;
let vivo = false;
/** Desistiu nesta página (404, 401, 403 ou falhas demais sem abrir): o polling de 15 s cobre até recarregar. */
let desistiu = false;
let sondando = false;
let tentativa = 0;
let timerReabrir: ReturnType<typeof setTimeout> | null = null;
let visibilidadeLigada = false;

const abaVisivel = () => typeof document === 'undefined' || document.visibilityState === 'visible';
const emitir = (ev: EventoCaixa) => ouvintes.forEach((f) => f(ev));
const resync = () => emitir({ tipo: 'resync', dados: {} });

function definirVivo(v: boolean) {
  if (vivo === v) return;
  vivo = v;
  ouvintesEstado.forEach((f) => f(v));
}

function fechar() {
  if (timerReabrir) clearTimeout(timerReabrir);
  timerReabrir = null;
  if (es) {
    es.close();
    es = null;
  }
  definirVivo(false);
}

function abrir() {
  if (es || typeof EventSource === 'undefined') return;
  const fonte = new EventSource(URL_CANAL, { withCredentials: true });
  es = fonte;
  fonte.onopen = () => {
    if (es !== fonte) return;
    tentativa = 0;
    definirVivo(true);
    // Toda abertura (primeira, reconexão ou volta à aba) relê: o servidor não guarda o intervalo perdido
    resync();
  };
  for (const tipo of TIPOS_EVENTO_CAIXA) {
    fonte.addEventListener(tipo, (e) => {
      const ev = lerEventoCaixa(tipo, (e as MessageEvent).data);
      if (ev) emitir(ev);
    });
  }
  // O servidor pede reconexão espalhada ao desligar: o navegador fecha o fluxo e reconecta sozinho (CONNECTING)
  fonte.onerror = () => {
    if (es !== fonte) return;
    definirVivo(false);
    if (fonte.readyState === EventSource.CLOSED) {
      // Resposta HTTP de erro: o navegador não tenta de novo. O status só se lê por uma sondagem.
      es = null;
      falhou();
    }
  };
}

/** Lê o status do canal sem manter o fluxo (aborta após os cabeçalhos) e decide entre desistir e reabrir. */
function falhou() {
  if (sondando) return;
  sondando = true;
  const ctl = new AbortController();
  const fim = (status: number | null) => {
    ctl.abort();
    sondando = false;
    if (desistiu || es || ouvintes.size === 0 || !abaVisivel()) return;
    tentativa++;
    if (acaoAposFalha(status, tentativa) === 'desistir') {
      desistiu = true;
      fechar();
      return;
    }
    timerReabrir = setTimeout(() => {
      timerReabrir = null;
      reavaliar();
    }, proximaEspera(tentativa - 1));
  };
  fetch(URL_CANAL, { credentials: 'include', signal: ctl.signal, headers: { Accept: 'text/event-stream' } })
    .then((r) => fim(r.status))
    .catch(() => fim(null));
}

function reavaliar() {
  if (deveManterCanal(caixa32eLigada() && !desistiu, ouvintes.size, abaVisivel())) {
    if (!timerReabrir) abrir();
  } else {
    fechar();
  }
}

function aoMudarVisibilidade() {
  if (abaVisivel()) {
    tentativa = 0;
    reavaliar();
  } else {
    fechar();
  }
}

function inscrever(f: Ouvinte): () => void {
  ouvintes.add(f);
  if (!visibilidadeLigada && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', aoMudarVisibilidade);
    visibilidadeLigada = true;
  }
  reavaliar();
  return () => {
    ouvintes.delete(f);
    if (ouvintes.size === 0) {
      fechar();
      tentativa = 0;
      if (visibilidadeLigada) {
        document.removeEventListener('visibilitychange', aoMudarVisibilidade);
        visibilidadeLigada = false;
      }
    }
  };
}

/**
 * Escuta o canal enquanto o componente estiver montado e `ativo`. Devolve se o canal está vivo agora
 * (quem usa polling de reserva liga ou desliga o intervalo por isso).
 */
export function useInboxEvents(onEvento: Ouvinte, ativo = true): boolean {
  const [canalVivo, setCanalVivo] = useState(vivo);
  const ref = useRef(onEvento);
  ref.current = onEvento;
  const ligado = ativo && caixa32eLigada();
  useEffect(() => {
    if (!ligado) {
      setCanalVivo(false);
      return;
    }
    const f: OuvinteEstado = (v) => setCanalVivo(v);
    ouvintesEstado.add(f);
    setCanalVivo(vivo);
    const sair = inscrever((ev) => ref.current(ev));
    return () => {
      ouvintesEstado.delete(f);
      sair();
    };
  }, [ligado]);
  return ligado && canalVivo;
}
