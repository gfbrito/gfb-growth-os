/**
 * 3.2d: bate "estou vendo" a cada 10 s com a conversa aberta e a aba visível, e escuta o evento
 * `presence` do canal SSE. 403 ou 404 na batida param as batidas e fecham o canal (máquina em presenca.ts).
 * O canal só abre depois que o servidor aceitou uma batida, com conversa aberta e aba visível; fechado de vez, não reabre.
 * Com VITE_INBOX_32E_ENABLED=1 ouve o canal único da aba (useInboxEvents); sem a chave, abre o próprio EventSource como antes.
 */
import { useContext, useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError } from '../../api';
import { AuthUserContext } from '../../auth';
import { caixa32eLigada } from '../inbox/inboxEventos';
import { useInboxEvents } from '../inbox/useInboxEvents';
import {
  aplicarPresenca, deveAbrirCanal, deveBater, lerEventoPresenca, presentes, reduzirCiclo, textoPresenca,
  CICLO_INICIAL, PRESENCA_BATIDA_MS, type AcaoPresenca, type CicloPresenca, type EstadoPresenca,
} from './presenca';

const visivel = () => typeof document === 'undefined' || document.visibilityState === 'visible';

/** O canal fechou de vez nesta página (ex.: SSE desligado): nenhuma montagem reabre até recarregar. */
let canalDesarmadoNaPagina = false;

export function usePresenca(clientId: string, conversationId: string | undefined): string {
  return usePresencaConversa(clientId, conversationId).texto;
}

export interface PresencaConversa {
  texto: string;
  /** quem está vendo a conversa agora (sem o próprio usuário) */
  ids: string[];
  /** o servidor aceitou a batida e o canal está vivo: a presença é real e a ausência de alguém quer dizer que não está na conversa */
  ativa: boolean;
}

export function usePresencaConversa(clientId: string, conversationId: string | undefined): PresencaConversa {
  const user = useContext(AuthUserContext);
  const meuId = user?.id;
  const [ciclo, setCiclo] = useState<CicloPresenca>(() => ({ ...CICLO_INICIAL, canalDesarmado: canalDesarmadoNaPagina }));
  const [abaVisivel, setAbaVisivel] = useState(visivel);
  const [estado, setEstado] = useState<EstadoPresenca>(() => new Map());
  const [agora, setAgora] = useState(() => Date.now());
  const [nomes, setNomes] = useState<Record<string, string>>({});
  const nomesPedidos = useRef(false);
  const aberta = useRef<{ clientId: string; conversationId: string } | null>(null);
  aberta.current = clientId && conversationId ? { clientId, conversationId } : null;
  const despachar = (a: AcaoPresenca) => setCiclo((s) => reduzirCiclo(s, a));

  const ctx = { clientId, conversationId, abaVisivel };
  const bate = deveBater(ciclo, ctx);
  const abreCanal = deveAbrirCanal(ciclo, ctx);

  useEffect(() => {
    const onVis = () => setAbaVisivel(visivel());
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // Trocou de conversa: some quem estava na anterior
  useEffect(() => {
    setEstado(new Map());
  }, [clientId, conversationId]);

  // Batida: 403 ou 404 desligam o ciclo; bate vira false e a limpeza para o intervalo e fecha o canal
  useEffect(() => {
    if (!bate || !conversationId) return;
    let parado = false;
    const bater = () => {
      if (parado || !visivel()) return;
      apiFetch('/api/whatsapp/presence', { method: 'POST', body: { clientId, conversationId, tipo: 'vendo' }, timeoutMs: 5_000 })
        .then(() => {
          if (!parado) despachar({ tipo: 'batida-ok' });
        })
        .catch((e) => {
          // 429 e rede: tenta na próxima
          if (!parado && e instanceof ApiError) despachar({ tipo: 'batida-erro', status: e.status });
        });
    };
    bater();
    const t = setInterval(bater, PRESENCA_BATIDA_MS);
    return () => {
      parado = true;
      clearInterval(t);
    };
  }, [bate, clientId, conversationId]);

  // Canal: só com batida aceita, conversa aberta e aba visível; fechou de vez, desarma
  const canalUnico = caixa32eLigada();
  const canalVivo = useInboxEvents((ev) => {
    if (ev.tipo !== 'presence') return;
    const p = lerEventoPresenca(JSON.stringify(ev.dados));
    if (p) setEstado((s) => aplicarPresenca(s, p, aberta.current, meuId, Date.now()));
  }, abreCanal && canalUnico);
  useEffect(() => {
    if (!abreCanal || canalUnico || typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/inbox/events', { withCredentials: true });
    es.addEventListener('presence', (e) => {
      const ev = lerEventoPresenca((e as MessageEvent).data);
      if (ev) setEstado((s) => aplicarPresenca(s, ev, aberta.current, meuId, Date.now()));
    });
    es.onerror = () => {
      const fechado = es.readyState === EventSource.CLOSED;
      if (fechado) canalDesarmadoNaPagina = true;
      despachar({ tipo: 'canal-erro', fechado });
    };
    return () => es.close();
  }, [abreCanal, canalUnico, meuId]);

  // Relógio: enquanto houver alguém, confere a expiração a cada segundo
  const temAlguem = estado.size > 0;
  useEffect(() => {
    if (!temAlguem) return;
    const t = setInterval(() => {
      const n = Date.now();
      setAgora(n);
      setEstado((s) => {
        const vivos = presentes(s, n);
        return vivos.length === s.size ? s : new Map([...s].filter(([, ate]) => ate > n));
      });
    }, 1_000);
    return () => clearInterval(t);
  }, [temAlguem]);

  // Nomes: só a equipe da agência pode ler a lista; os demais veem o texto sem nome
  const podeLerEquipe = user?.growthRole === 'MASTER_AGENCY' || user?.growthRole === 'AGENCY_OPERATOR';
  useEffect(() => {
    if (!temAlguem || !podeLerEquipe || nomesPedidos.current) return;
    nomesPedidos.current = true;
    apiFetch<{ users?: { id: string; name: string }[] }>('/api/users?assignable=true')
      .then((r) => setNomes(Object.fromEntries((r?.users ?? []).map((u) => [u.id, u.name]))))
      .catch(() => {});
  }, [temAlguem, podeLerEquipe]);

  const ids = presentes(estado, agora);
  // Com o canal único caído nenhum evento chega: sem presença real, o aviso volta ao texto de antes
  const ativa = ciclo.aceita && !ciclo.desligada && !ciclo.canalDesarmado && (!canalUnico || canalVivo);
  return { texto: textoPresenca(ids, nomes), ids, ativa };
}
