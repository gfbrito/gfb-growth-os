import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import type { ApiFailure } from '../organic/ui/api';
import { Card } from '../organic/ui/Card';
import { InfoTip } from '../organic/ui/InfoTip';
import { DataGate } from '../organic/ui/StateViews';
import { DASH, fmtDateBR, fmtDateTimeBRT, fmtInt, fmtPct, fmtRelative } from '../organic/ui/format';
import type { StatusResponse, SyncResponse } from './traffic.types';
import { LeadsMetaCard } from './status/LeadsMetaCard';
import { useCapabilities } from '../../auth';
import { fmtMoney, trafficRequest, useTraffic, useTrafficApi } from './ui/api';

type JobStatus = StatusResponse['sync']['rotinas'][number]['status'];

const POLL_MS = 5000;
/** with the API failing, poll more slowly and give up after this long (the cached "rodando" may be stale) */
const POLL_ERROR_MS = 20_000;
const POLL_GIVE_UP_MS = 2 * 60_000;

function StatusPill({ s }: { s: JobStatus }) {
  if (s === null) return <span className="o-muted">{DASH}</span>;
  const map: Record<NonNullable<JobStatus>, { cls: string; txt: string }> = {
    ok: { cls: 'o-badge o-badge--pos', txt: 'OK' },
    erro: { cls: 'o-badge o-badge--neg', txt: 'Erro' },
    rodando: { cls: 'o-badge o-badge--info', txt: 'Rodando' },
    parcial: { cls: 'o-badge o-badge--warn', txt: 'Parcial' },
  };
  const m = map[s];
  return <span className={m.cls}>{m.txt}</span>;
}

function fmtDuracao(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return DASH;
  if (ms < 1000) return `${fmtInt(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0).replace('.', ',')} s`;
  const m = Math.floor(s / 60);
  const rs = Math.round(s % 60);
  return rs ? `${m} min ${rs} s` : `${m} min`;
}

function Progress(p: { pct: number | null; label: string; tone?: 'ok' | 'warn' | 'bad' }) {
  const v = p.pct === null ? 0 : Math.max(0, Math.min(100, p.pct));
  const color = p.tone === 'bad' ? 'var(--o-neg)' : p.tone === 'warn' ? 'var(--o-warn)' : 'var(--o-info)';
  return (
    <div
      role="progressbar"
      aria-label={p.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={p.pct === null ? undefined : Math.round(v)}
      aria-valuetext={p.pct === null ? 'sem dado' : fmtPct(v)}
      className="o-bar-track"
    >
      <div style={{ width: `${v}%`, height: '100%', background: color }} />
    </div>
  );
}

function Dado(p: { label: string; tip?: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <dt className="o-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)' }}>
        {p.label}
        {p.tip && <InfoTip text={p.tip} label={`O que é ${p.label}?`} />}
      </dt>
      <dd style={{ margin: 0, color: 'var(--o-text)', overflowWrap: 'anywhere' }}>{p.children}</dd>
    </div>
  );
}

const DL: React.CSSProperties = { margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))', gap: 'var(--o-s3)' };

function ContaCard({ d }: { d: StatusResponse }) {
  const ctx = useTraffic();
  const c = d.conta;
  const ativa = c.status === 1;
  const moeda = c.moeda ?? ctx.moeda;
  const gastoPct = c.restante_pct === null ? null : 100 - c.restante_pct;
  const tone = c.restante_pct === null ? 'ok' : c.restante_pct < 3 ? 'bad' : c.restante_pct < 10 ? 'warn' : 'ok';
  return (
    <Card title="Conta de anúncios" subtitle={`${c.nome ?? ctx.contaNome} · ${c.id}`}>
      <dl style={DL}>
        <Dado label="Situação" tip="Situação da conta na Meta. Se não estiver ativa, nenhum anúncio é veiculado.">
          <span className={`o-badge ${ativa ? 'o-badge--pos' : 'o-badge--neg'}`}>
            {ativa ? <CheckCircle2 size={12} aria-hidden="true" /> : <AlertTriangle size={12} aria-hidden="true" />}
            {c.status_label}
          </span>
          {c.motivo_bloqueio && <div className="o-small o-muted" style={{ marginTop: 'var(--space-1)' }}>Motivo: {c.motivo_bloqueio}</div>}
        </Dado>
        <Dado label="Moeda">{c.moeda ?? DASH}</Dado>
        <Dado label="Gasto total" tip="Quanto a conta já gastou desde a criação ou desde o último reinício do limite de gasto, segundo a Meta.">
          <span className="o-num">{fmtMoney(c.gasto_total, moeda)}</span>
        </Dado>
        <Dado label="Limite de gasto" tip="Limite total de gasto definido na conta (spend cap). Quando o gasto chega nele, a Meta para todos os anúncios.">
          <span className="o-num">{c.limite_gasto === null ? 'Sem limite definido' : fmtMoney(c.limite_gasto, moeda)}</span>
        </Dado>
      </dl>
      {c.limite_gasto !== null && (
        <div className="o-stack" style={{ gap: 'var(--space-2)' }}>
          <div className="o-row" style={{ justifyContent: 'space-between' }}>
            <span className="o-small">Uso do limite de gasto</span>
            <span className="o-small o-num">
              {c.restante_pct === null ? DASH : `restam ${fmtPct(c.restante_pct)}`}
              <InfoTip label="Como é calculado o restante?" text="Restante = (limite de gasto − gasto total) ÷ limite de gasto. Abaixo de 10% o painel avisa; abaixo de 3% é crítico." />
            </span>
          </div>
          <Progress pct={gastoPct} label="Parte do limite de gasto já usada" tone={tone} />
          {tone !== 'ok' && (
            <p className={tone === 'bad' ? 'o-small' : 'o-small o-muted'} style={{ margin: 0, color: tone === 'bad' ? 'var(--o-neg)' : undefined }}>
              <AlertTriangle size={12} aria-hidden="true" /> O limite de gasto está quase no fim. Aumente o limite no Gerenciador de Anúncios para os anúncios não pararem.
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

function TokenCard({ d }: { d: StatusResponse }) {
  const t = d.token;
  const { isClientUser } = useCapabilities();
  if (isClientUser) {
    // Cliente não reconecta nada (é a agência): sem jargão de token
    return (
      <Card title="Conexão com a Meta">
        <div className="o-row">
          <span className={`o-badge ${t.valido ? 'o-badge--pos' : 'o-badge--neg'}`}>
            {t.valido ? <CheckCircle2 size={12} aria-hidden="true" /> : <AlertTriangle size={12} aria-hidden="true" />}
            {t.valido ? 'Conexão ativa' : 'Em ajuste'}
          </span>
        </div>
        {!t.valido && <p className="o-small" style={{ margin: 0 }}>Estamos ajustando a conexão com a Meta; a agência já foi avisada.</p>}
      </Card>
    );
  }
  return (
    <Card title={<>Conexão com a Meta <InfoTip label="O que é a conexão?" text="O painel lê os dados da Meta com o token cadastrado no cliente. Se ele expirar ou perder permissão, as atualizações param até ser renovado no cadastro do cliente." /></>}>
      <div className="o-row">
        <span className={`o-badge ${t.valido ? 'o-badge--pos' : 'o-badge--neg'}`}>
          {t.valido ? <CheckCircle2 size={12} aria-hidden="true" /> : <AlertTriangle size={12} aria-hidden="true" />}
          {t.valido ? 'Token válido' : 'Token inválido'}
        </span>
      </div>
      {t.mensagem && <p className="o-small o-muted" style={{ margin: 0 }}>{t.mensagem}</p>}
      {!t.valido && <p className="o-small" style={{ margin: 0 }}>Gere um novo token e atualize no cadastro do cliente.</p>}
      {d.uso_api && (
        <div className="o-stack" style={{ gap: 'var(--space-2)' }}>
          <span className="o-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)' }}>
            Uso da API
            <InfoTip label="O que é o uso da API?" text="Quanto da cota de chamadas da Meta já foi usada, segundo os cabeçalhos da última resposta. Acima de 85% o painel pausa e tenta de novo mais tarde." />
          </span>
          <div className="o-row" style={{ justifyContent: 'space-between' }}><span className="o-small">Conta de anúncios</span><span className="o-small o-num">{fmtPct(d.uso_api.conta_pct, 0)}</span></div>
          {d.uso_api.conta_pct !== null && <Progress pct={d.uso_api.conta_pct} label="Uso da cota da conta de anúncios" tone={(d.uso_api.conta_pct ?? 0) > 85 ? 'bad' : (d.uso_api.conta_pct ?? 0) > 60 ? 'warn' : 'ok'} />}
          <div className="o-row" style={{ justifyContent: 'space-between' }}><span className="o-small">Aplicativo</span><span className="o-small o-num">{fmtPct(d.uso_api.app_pct, 0)}</span></div>
          {d.uso_api.app_pct !== null && <Progress pct={d.uso_api.app_pct} label="Uso da cota do aplicativo" tone={(d.uso_api.app_pct ?? 0) > 85 ? 'bad' : (d.uso_api.app_pct ?? 0) > 60 ? 'warn' : 'ok'} />}
          <span className="o-xs o-muted">Medido em {fmtDateTimeBRT(d.uso_api.em)}</span>
        </div>
      )}
    </Card>
  );
}

function SyncCard(p: { d: StatusResponse; onSync: () => void; enviando: boolean; aviso: { tone: 'info' | 'erro'; texto: string } | null }) {
  const { d } = p;
  const ctx = useTraffic();
  const s = d.sync;
  return (
    <Card
      title={<>Rotinas de atualização <InfoTip label="O que são as rotinas?" text="Uma vez por dia, a partir de 01:30: números dos últimos 28 dias (a Meta ainda ajusta conversões atrasadas nesse prazo), campanhas/conjuntos/anúncios, situação da conta, criativos e uma passada completa nos leads. O dia só conta como concluído quando os números foram gravados; se a Meta falhar, tenta de novo em até 30 min. Dias que ficarem sem dado são preenchidos sozinhos. Leads: a cada 5 min no horário comercial (seg–sáb, 7h–20h) e a cada 15 min fora dele. Os números de hoje vêm ao vivo da Meta ao abrir a tela e ficam guardados por 15 min; “Atualizar agora” busca de novo (no máximo 1 vez por minuto)." /></>}
      subtitle={s.rodando ? 'Atualização em andamento… esta tela se atualiza sozinha.' : `Última atualização completa: ${s.ultima_ok ? `${fmtDateTimeBRT(s.ultima_ok)} (${fmtRelative(s.ultima_ok)})` : DASH}`}
      actions={
        <button
          type="button"
          className="o-btn o-btn--primary"
          onClick={p.onSync}
          disabled={!ctx.podeEditar || s.rodando || p.enviando}
          aria-describedby={!ctx.podeEditar ? 'sync-perm' : undefined}
        >
          <RefreshCw size={14} aria-hidden="true" />
          {s.rodando ? 'Atualizando…' : p.enviando ? 'Atualizando…' : 'Atualizar agora'}
        </button>
      }
    >
      {!ctx.podeEditar && <p id="sync-perm" className="o-xs o-muted" style={{ margin: 0 }}>Só a equipe da agência pode iniciar uma atualização manual.</p>}
      {p.aviso && (
        <p role={p.aviso.tone === 'erro' ? 'alert' : 'status'} className="o-small" style={{ margin: 0, color: p.aviso.tone === 'erro' ? 'var(--o-neg)' : 'var(--o-text-2)' }}>
          {p.aviso.texto}
        </p>
      )}
      {s.ultimo_erro && (
        <div className="o-state o-state--error" style={{ alignItems: 'flex-start', textAlign: 'left' }}>
          <div className="o-state-title">Último erro: {s.ultimo_erro.job} em {fmtDateTimeBRT(s.ultimo_erro.em)}</div>
          <div className="o-small">{s.ultimo_erro.mensagem}</div>
        </div>
      )}
      {s.rotinas.length === 0 ? (
        <p className="o-muted" style={{ margin: 0 }}>Nenhuma rotina executada ainda para esta conta.</p>
      ) : (
        <><p className="t-scroll-hint o-xs o-muted" aria-hidden="true">Deslize a tabela para o lado para ver todas as colunas →</p>
        <div className="o-table-wrap t-scroll-x" role="region" aria-label="Rotinas de atualização" tabIndex={0}>
          <table className="o-table">
            <thead>
              <tr>
                <th scope="col">Rotina</th>
                <th scope="col">Última execução</th>
                <th scope="col">Status</th>
                <th scope="col" className="o-r">Duração</th>
                <th scope="col" className="o-r">Linhas</th>
                <th scope="col">Mensagem</th>
                <th scope="col">Próxima</th>
              </tr>
            </thead>
            <tbody>
              {s.rotinas.map((r) => (
                <tr key={r.job}>
                  <th scope="row" style={{ textTransform: 'none', letterSpacing: 0, fontSize: 'var(--fs-sm)', color: 'var(--o-text)' }}>{r.label}</th>
                  <td className="o-num" style={{ whiteSpace: 'nowrap' }}>{fmtDateTimeBRT(r.ultima_execucao)}</td>
                  <td><StatusPill s={r.status} /></td>
                  <td className="o-r o-num">{fmtDuracao(r.duracao_ms)}</td>
                  <td className="o-r o-num">{fmtInt(r.linhas)}</td>
                  <td style={{ minWidth: 180, overflowWrap: 'anywhere' }}>{r.mensagem ?? DASH}</td>
                  <td className="o-num" style={{ whiteSpace: 'nowrap' }}>{fmtDateTimeBRT(r.proxima)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div></>
      )}
    </Card>
  );
}

function CoberturaCard({ d }: { d: StatusResponse }) {
  const c = d.cobertura;
  return (
    <Card title={<>Cobertura dos dados <InfoTip label="O que é cobertura?" text="Dias com números diários guardados no painel. Lacunas são dias sem dado dentro desse intervalo: os totais desses dias ficam de fora até a próxima atualização preencher." /></>}>
      <dl style={DL}>
        <Dado label="Primeiro dia"><span className="o-num">{fmtDateBR(c.primeiro_dia)}</span></Dado>
        <Dado label="Último dia"><span className="o-num">{fmtDateBR(c.ultimo_dia)}</span></Dado>
        <Dado label="Dias com dado"><span className="o-num">{fmtInt(c.dias)}</span></Dado>
      </dl>
      {c.lacunas.length === 0 ? (
        c.primeiro_dia ? <p className="o-small o-muted" style={{ margin: 0 }}><CheckCircle2 size={12} aria-hidden="true" /> Nenhuma lacuna no intervalo.</p> : null
      ) : (
        <div>
          <p className="o-small" style={{ margin: '0 0 6px', color: 'var(--o-warn)' }}>
            <AlertTriangle size={12} aria-hidden="true" /> {c.lacunas.length === 1 ? '1 lacuna' : `${c.lacunas.length} lacunas`} sem dados:
          </p>
          <ul className="o-small" style={{ margin: 0, paddingLeft: 18 }}>
            {c.lacunas.map((l) => (
              <li key={l.inicio} className="o-num">
                {l.inicio === l.fim ? fmtDateBR(l.inicio) : `${fmtDateBR(l.inicio)} a ${fmtDateBR(l.fim)}`} ({l.dias === 1 ? '1 dia' : `${fmtInt(l.dias)} dias`})
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

function PaginasCard({ d }: { d: StatusResponse }) {
  const algumDiferente = d.paginas.some((p) => p.leads_meta !== null && p.leads_baixados < p.leads_meta);
  return (
    <Card
      title={<>Páginas e formulários <InfoTip label="Leads Meta vs baixados" text="'Leads na Meta' é o total que a Meta informa nos formulários da Página (desde a criação de cada formulário). 'Baixados' são os leads que o painel já guardou. A Meta só entrega leads dos últimos 90 dias, então diferença em formulários antigos é normal." /></>}
      subtitle="Páginas usadas pelos anúncios desta conta"
    >
      {d.paginas.length === 0 ? (
        <p className="o-muted" style={{ margin: 0 }}>Nenhuma Página com formulário encontrada nos anúncios desta conta.</p>
      ) : (
        <>
          <p className="t-scroll-hint o-xs o-muted" aria-hidden="true">Deslize a tabela para o lado para ver todas as colunas →</p>
        <div className="o-table-wrap t-scroll-x" role="region" aria-label="Páginas e formulários" tabIndex={0}>
            <table className="o-table">
              <thead>
                <tr>
                  <th scope="col">Página</th>
                  <th scope="col" className="o-r">Formulários</th>
                  <th scope="col" className="o-r">Leads na Meta</th>
                  <th scope="col" className="o-r">Baixados</th>
                </tr>
              </thead>
              <tbody>
                {d.paginas.map((p) => {
                  const dif = p.leads_meta !== null && p.leads_baixados < p.leads_meta;
                  return (
                    <tr key={p.id}>
                      <th scope="row" style={{ textTransform: 'none', letterSpacing: 0, fontSize: 'var(--fs-sm)', color: 'var(--o-text)', whiteSpace: 'normal' }}>
                        {p.nome ?? `Página ${p.id}`}
                      </th>
                      <td className="o-r o-num">{fmtInt(p.formularios)}</td>
                      <td className="o-r o-num">{fmtInt(p.leads_meta)}</td>
                      <td className="o-r o-num">
                        {fmtInt(p.leads_baixados)}
                        {dif && (
                          <span className="o-badge o-badge--warn" style={{ marginLeft: 6 }}>
                            <AlertTriangle size={11} aria-hidden="true" />−{fmtInt((p.leads_meta ?? 0) - p.leads_baixados)}
                            <span className="o-sr-only"> leads a menos que a Meta</span>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {algumDiferente && (
            <p className="o-small o-muted" style={{ margin: 0 }}>
              Algumas Páginas têm menos leads baixados do que a Meta informa. Normalmente são leads com mais de 90 dias (a Meta não os entrega mais).
              Se a diferença for em formulários recentes, confira se o token tem acesso a essas Páginas.
            </p>
          )}
        </>
      )}
    </Card>
  );
}

export function TrafficStatus() {
  const ctx = useTraffic();
  const state = useTrafficApi<StatusResponse>('status', undefined, { withPeriod: false });
  const [enviando, setEnviando] = useState(false);
  const [aviso, setAviso] = useState<{ tone: 'info' | 'erro'; texto: string } | null>(null);
  const [aguardando, setAguardando] = useState(false); // after POST, poll until the run shows up and ends
  const rodando = !!state.data?.sync.rodando;
  const prevRodando = useRef(rodando);
  const reloadRef = useRef(state.reload);
  reloadRef.current = state.reload;

  // API failing: the last data is kept, so `rodando` may stay true forever. Track since when it fails.
  const [pollPerdido, setPollPerdido] = useState(false);
  const errRef = useRef(state.error);
  errRef.current = state.error;
  const errSince = useRef<number | null>(null);
  useEffect(() => {
    if (state.error) {
      if (errSince.current === null) errSince.current = Date.now();
    } else {
      errSince.current = null;
      setPollPerdido(false);
    }
  }, [state.error]);
  useEffect(() => {
    if (pollPerdido) setAviso({ tone: 'erro', texto: 'Sem resposta do servidor há alguns minutos. O status abaixo pode estar desatualizado; recarregue a página para conferir.' });
  }, [pollPerdido]);

  // Auto-refresh while a sync runs (or right after we started one): paused while the tab is hidden,
  // slower while the API fails, and stopped after POLL_GIVE_UP_MS of failures.
  const polling = (rodando || aguardando) && !pollPerdido;
  useEffect(() => {
    if (!polling) return;
    let stopped = false;
    let t: number | undefined;
    const schedule = () => {
      t = window.setTimeout(step, errRef.current ? POLL_ERROR_MS : POLL_MS);
    };
    function step() {
      if (stopped) return;
      if (errSince.current !== null && Date.now() - errSince.current > POLL_GIVE_UP_MS) {
        setPollPerdido(true);
        return;
      }
      if (document.hidden) return; // resumes on visibilitychange
      reloadRef.current();
      schedule();
    }
    const onVisible = () => {
      if (stopped || document.hidden) return;
      window.clearTimeout(t);
      step();
    };
    document.addEventListener('visibilitychange', onVisible);
    schedule();
    return () => {
      stopped = true;
      window.clearTimeout(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [polling]);

  // Stop waiting after 1 min if the run never appeared.
  useEffect(() => {
    if (!aguardando) return;
    const t = window.setTimeout(() => setAguardando(false), 60_000);
    return () => window.clearTimeout(t);
  }, [aguardando]);

  // Run finished → refresh every tab.
  useEffect(() => {
    if (rodando) setAguardando(false);
    if (prevRodando.current && !rodando) {
      setAviso({ tone: 'info', texto: 'Atualização concluída. Os números das outras abas foram recarregados.' });
      ctx.requestRefresh();
    }
    prevRodando.current = rodando;
  }, [rodando, ctx]);

  useEffect(() => { setAviso(null); setAguardando(false); }, [ctx.conta]);

  const sync = async () => {
    if (!ctx.podeEditar) return;
    setEnviando(true);
    setAviso(null);
    try {
      const r = await trafficRequest<SyncResponse>(ctx.clientId, 'sync', { method: 'POST', conta: ctx.conta });
      if (r && r.iniciado === false) setAviso({ tone: 'info', texto: r.motivo ?? 'A atualização não foi iniciada.' });
      else setAviso({ tone: 'info', texto: 'Números de hoje atualizados agora. O histórico é gravado pelas rotinas automáticas.' });
      state.reload();
    } catch (e) {
      const f = e as ApiFailure;
      if (f && f.status === 409) {
        setAviso({ tone: 'info', texto: 'Já existe uma atualização em andamento para esta conta.' });
        setAguardando(true);
        state.reload();
      } else {
        setAviso({ tone: 'erro', texto: f?.message ?? 'Não foi possível iniciar a atualização.' });
      }
    } finally {
      setEnviando(false);
    }
  };

  return (
    <DataGate<StatusResponse> state={state} loadingVariant="list">
      {(d) => (
        <div className="o-stack" style={{ gap: 'var(--o-s4)' }}>
          <div className="o-grid-2">
            <ContaCard d={d} />
            <TokenCard d={d} />
          </div>
          <LeadsMetaCard />
          <SyncCard d={d} onSync={sync} enviando={enviando} aviso={aviso} />
          <div className="o-grid-2">
            <CoberturaCard d={d} />
            <PaginasCard d={d} />
          </div>
        </div>
      )}
    </DataGate>
  );
}

export default TrafficStatus;
