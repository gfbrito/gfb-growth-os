import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiFetch } from '../../api';
import { Button } from '../ui/Button';
import { confirmDialog, promptDialog } from '../ui/ConfirmDialog';
import { toast } from '../ui/Toast';
import {
  CONFIRMA_PAUSAR, CONFIRMA_RETOMAR, mensagemErroEnvios, pausadoPorEmergencia, podePausarEnvios, podeRetomarPelaTela, resumoEstado, ROTULO_ESTADO, rotuloCamada,
  textoCamada, textoFluxo, validarMotivo, type EstadoEnvio, type EstadoEnvios,
} from './envios';

const COR: Record<EstadoEnvio, string> = { ligado: 'var(--accent-green)', pausado: 'var(--danger, #dc2626)', segurado_teto: 'var(--warning, #d97706)' };
const cartao = { padding: 'var(--space-4)', border: '1px solid var(--border, #334155)', borderRadius: 'var(--radius-md, 8px)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' } as const;
const mudo = { margin: 0, color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', lineHeight: 1.5 } as const;

const erroDe = (e: unknown): string => (e instanceof ApiError ? mensagemErroEnvios(e.status, e.code) : mensagemErroEnvios(0));

/**
 * Controle de envios (IG.9d): mostra se os envios automáticos do cliente estão ligados, pausados ou segurados
 * pelo limite do dia, com o motivo, e deixa OWNER e ADMIN pausar (com motivo) e retomar (com confirmação).
 * Quem monta já checou a chave VITE_IG_SENDS_CONTROL_UI_ENABLED.
 */
export function SendsControl({ clientId, clientName, role }: { clientId: string; clientName: string; role: string | null | undefined }) {
  const [estado, setEstado] = useState<EstadoEnvios | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const pode = podePausarEnvios(role);

  const carregar = useCallback(async () => {
    setErro(null);
    try {
      setEstado(await apiFetch<EstadoEnvios>(`/api/automations/sends?clientId=${encodeURIComponent(clientId)}`));
    } catch (e) {
      setEstado(null);
      setErro(erroDe(e));
    }
  }, [clientId]);

  useEffect(() => { setEstado(null); void carregar(); }, [carregar]);

  const mudar = async (pausar: boolean) => {
    let motivo = '';
    if (pausar) {
      const digitado = await promptDialog({ title: CONFIRMA_PAUSAR.title, label: 'Motivo da pausa', message: CONFIRMA_PAUSAR.message(clientName), confirmLabel: 'Continuar', required: true });
      if (digitado === null) return;
      const invalido = validarMotivo(digitado);
      if (invalido) { toast(invalido, 'error'); return; }
      motivo = digitado.trim();
    }
    const c = pausar ? CONFIRMA_PAUSAR : CONFIRMA_RETOMAR;
    const ok = await confirmDialog({ title: c.title, message: pausar ? `Motivo: ${motivo}` : c.message(clientName), confirmLabel: c.label, tone: pausar ? 'danger' : 'default' });
    if (!ok) return;
    setOcupado(true);
    try {
      await apiFetch('/api/automations/sends/pause', { method: 'PUT', body: { clientId, paused: pausar, ...(pausar ? { motivo } : {}) } });
      toast(pausar ? 'Envios pausados.' : 'Envios retomados.', 'success');
      await carregar();
    } catch (e) {
      toast(erroDe(e), 'error');
    } finally {
      setOcupado(false);
    }
  };

  return (
    <section aria-labelledby="ig-env-titulo" style={cartao}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3 id="ig-env-titulo" style={{ margin: 0, fontSize: 'var(--fs-md, 1rem)' }}>Controle de envios</h3>
        {estado && <strong style={{ color: COR[estado.estado] }}>{ROTULO_ESTADO[estado.estado]}</strong>}
      </div>
      {erro && (
        <div role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <p style={{ margin: 0 }}>{erro}</p>
          <div><Button type="button" size="sm" onClick={() => void carregar()}>Tentar de novo</Button></div>
        </div>
      )}
      {!erro && !estado && <p role="status" aria-live="polite" style={mudo}>Carregando o estado dos envios.</p>}
      {estado && (
        <>
          <p role="status" aria-live="polite" style={{ margin: 0 }}>{resumoEstado(estado)}</p>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-1, 4px)' }}>
            {estado.camadas.map((c) => (
              <li key={c.camada} style={mudo}><strong>{rotuloCamada(c.camada)}:</strong> {textoCamada(c)}</li>
            ))}
          </ul>
          {estado.fluxos.length > 0 && (
            <ul aria-label="Automações no ar" style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-1, 4px)' }}>
              {estado.fluxos.map((f) => (
                <li key={f.id} style={mudo}><strong>{f.nome}:</strong> {textoFluxo(f, estado.tetosLigados)}</li>
              ))}
            </ul>
          )}
          {pode ? (
            <div>
              {pausadoPorEmergencia(estado) ? (
                <p style={mudo}>Pausado pelo freio de emergência. Esta tela não solta essa pausa.</p>
              ) : podeRetomarPelaTela(estado) ? (
                <Button type="button" variant="primary" loading={ocupado} onClick={() => void mudar(false)}>Retomar envios</Button>
              ) : (
                <Button type="button" variant="danger" loading={ocupado} onClick={() => void mudar(true)}>Pausar envios</Button>
              )}
            </div>
          ) : (
            <p style={mudo}>Só o dono ou um administrador pausa ou retoma os envios.</p>
          )}
        </>
      )}
    </section>
  );
}
