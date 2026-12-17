import { useCallback, useEffect, useId, useState } from 'react';
import { ApiError, apiFetch } from '../../api';
import { Button } from '../ui/Button';
import { ROTULO_ESTADO, ROTULO_ETAPA, ROTULO_PRE, mensagemDoErro, textoDias, type StatusPre } from './igDiagnostico';

interface Dto {
  estadoGeral: string;
  etapaParou: { id: string; titulo: string } | null;
  contas: Array<{ id: string; username: string | null; pageName: string | null }>;
  prerequisitos: Array<{ id: string; titulo: string; status: StatusPre; detalhe: string; proximoPasso: string | null }>;
  etapas: Array<{ id: string; titulo: string; status: string; detalhe: string }>;
  erroTraduzido: { resumo: string; causa: string; proximoPasso: string } | null;
  ultimoEvento: { tipo: string; origem: string; estado: string; recebidoEm: string } | null;
  metricaConexao: { diasAtePrimeiraAutomacao: number | null; diasDesdeConexao: number | null };
  suporte: { configurado: boolean; email: string | null; prazo: string | null; aviso: string };
  tempoEstimadoConexao: string;
}

const COR: Record<StatusPre, string> = { ok: 'var(--accent-green)', atencao: 'var(--warning, #d97706)', falta: 'var(--danger, #dc2626)' };
const ORIGEM: Record<string, string> = { aviso_meta: 'aviso da Meta', consulta: 'consulta', sincronizacao: 'sincronização' };
const quando = (iso: string) => new Date(iso).toLocaleString('pt-BR');

/** Diagnóstico da conexão do Instagram do cliente (D96: a agência conecta; aqui vê o estado e o que falta). Quem chama já checou a chave. */
export function IgDiagnostico({ clientId }: { clientId: string }) {
  const [dto, setDto] = useState<Dto | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);
  const tid = useId();

  const carregar = useCallback(async () => {
    setCarregando(true); setErro(null);
    try {
      setDto(await apiFetch<Dto>(`/api/clients/${encodeURIComponent(clientId)}/instagram-diagnostic`));
    } catch (e) {
      setErro(mensagemDoErro(e instanceof ApiError ? e.status : 0));
    } finally {
      setCarregando(false);
    }
  }, [clientId]);

  useEffect(() => { void carregar(); }, [carregar]);

  const secao = { marginTop: 'var(--space-5)', padding: 'var(--space-4)', border: '1px solid var(--border, #334155)', borderRadius: 'var(--radius-md, 8px)' } as const;
  const sub = { margin: 0, color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', lineHeight: 1.5 } as const;

  return (
    <section style={secao} aria-labelledby={`${tid}-t`}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'center' }}>
        <h3 id={`${tid}-t`} style={{ margin: 0, fontSize: 'var(--fs-base)' }}>Conexão do Instagram</h3>
        <Button type="button" size="sm" onClick={() => void carregar()} loading={carregando}>Atualizar</Button>
      </div>
      <div aria-live="polite">
        {carregando && !dto && <p style={sub}>Carregando o diagnóstico...</p>}
        {erro && <p role="alert" style={{ ...sub, color: 'var(--danger, #dc2626)' }}>{erro}</p>}
      </div>
      {dto && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', marginTop: 'var(--space-3)' }}>
          <p style={{ margin: 0, fontWeight: 600 }}>
            {ROTULO_ESTADO[dto.estadoGeral] ?? dto.estadoGeral}
            {dto.etapaParou ? `. Parou em: ${dto.etapaParou.titulo}.` : ''}
          </p>
          <p style={sub}>{dto.tempoEstimadoConexao}. {textoDias(dto.metricaConexao)}</p>

          {dto.erroTraduzido && (
            <div role="alert" style={{ padding: 'var(--space-3)', border: '1px solid var(--danger, #dc2626)', borderRadius: 'var(--radius-md, 8px)' }}>
              <strong>{dto.erroTraduzido.resumo}</strong>
              <p style={sub}>{dto.erroTraduzido.causa}</p>
              <p style={{ ...sub, color: 'inherit' }}>Próximo passo: {dto.erroTraduzido.proximoPasso}</p>
            </div>
          )}

          <div>
            <h4 style={{ margin: '0 0 var(--space-2)', fontSize: 'var(--fs-sm)' }}>Contas vinculadas</h4>
            {dto.contas.length === 0 ? <p style={sub}>Nenhuma conta do Instagram vinculada.</p> : (
              <ul style={{ margin: 0, paddingLeft: 'var(--space-5)', fontSize: 'var(--fs-sm)' }}>
                {dto.contas.map((c) => <li key={c.id}>{c.username ? `@${c.username}` : c.id}{c.pageName ? `, página ${c.pageName}` : ''}</li>)}
              </ul>
            )}
          </div>

          <div>
            <h4 style={{ margin: '0 0 var(--space-2)', fontSize: 'var(--fs-sm)' }}>Pré-requisitos</h4>
            <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
              {dto.prerequisitos.map((p) => (
                <li key={p.id} style={{ fontSize: 'var(--fs-sm)' }}>
                  <span style={{ color: COR[p.status], fontWeight: 700 }}>{ROTULO_PRE[p.status]}</span>{' '}{p.titulo}
                  <div style={sub}>{p.detalhe}</div>
                  {p.proximoPasso && <div style={sub}>Próximo passo: {p.proximoPasso}</div>}
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h4 style={{ margin: '0 0 var(--space-2)', fontSize: 'var(--fs-sm)' }}>Etapas da conexão</h4>
            <ol style={{ margin: 0, paddingLeft: 'var(--space-5)', fontSize: 'var(--fs-sm)' }}>
              {dto.etapas.map((e) => (
                <li key={e.id}>{e.titulo}: <strong>{ROTULO_ETAPA[e.status] ?? e.status}</strong><div style={sub}>{e.detalhe}</div></li>
              ))}
            </ol>
          </div>

          <p style={sub}>
            Último evento: {dto.ultimoEvento
              ? `${dto.ultimoEvento.tipo} (${ORIGEM[dto.ultimoEvento.origem] ?? dto.ultimoEvento.origem}), ${dto.ultimoEvento.estado}, em ${quando(dto.ultimoEvento.recebidoEm)}.`
              : 'nenhum evento recebido ainda.'}
          </p>
          <p style={sub}>
            Suporte da agência: {dto.suporte.configurado
              ? [dto.suporte.email, dto.suporte.prazo ? `resposta em ${dto.suporte.prazo}` : null].filter(Boolean).join(' | ')
              : 'ainda não definido.'}
          </p>
        </div>
      )}
    </section>
  );
}
