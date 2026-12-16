import { useId, useState } from 'react';
import { Download } from 'lucide-react';
import { ApiError, apiFetch } from '../../api';
import { Modal } from '../organic/ui/Modal';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { MOTIVO_MAX, PRAZO_APAGAR_DIAS, mensagemDoErro, podeConfirmar } from './encerrarCliente';

const dataBr = (d: Date) => d.toLocaleDateString('pt-BR');

/** Área separada no fim da aba do contrato: abre a janela de confirmação. Quem chama já checou botaoVisivel. */
export function EncerrarCliente({ clientId, nome, onEncerrado }: { clientId: string; nome: string; onEncerrado?: () => void }) {
  const [aberto, setAberto] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [digitado, setDigitado] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [apagarAte, setApagarAte] = useState<string | null>(null);
  const hintId = useId();
  const base = `/api/clients/${encodeURIComponent(clientId)}`;

  const fechar = () => {
    if (enviando) return;
    const ok = apagarAte !== null;
    setAberto(false); setMotivo(''); setDigitado(''); setErro(null); setApagarAte(null);
    if (ok) onEncerrado?.();
  };

  async function encerrar() {
    if (!podeConfirmar(digitado, nome, motivo) || enviando) return;
    setEnviando(true); setErro(null);
    try {
      const corpo = await apiFetch<{ apagarAte?: string }>(`${base}/encerrar`, {
        method: 'POST',
        body: { confirm: digitado, motivo: motivo.trim() },
      });
      setApagarAte(corpo?.apagarAte ?? new Date(Date.now() + PRAZO_APAGAR_DIAS * 864e5).toISOString());
    } catch (e) {
      setErro(e instanceof ApiError ? mensagemDoErro(e.status, e.code) : mensagemDoErro(0));
    } finally {
      setEnviando(false);
    }
  }

  const previsto = dataBr(new Date(Date.now() + PRAZO_APAGAR_DIAS * 864e5));
  const pronto = podeConfirmar(digitado, nome, motivo);

  return (
    <section style={{ marginTop: 'var(--space-6)', padding: 'var(--space-4)', border: '1px solid var(--danger, #dc2626)', borderRadius: 'var(--radius-md, 8px)' }} aria-labelledby={`${hintId}-t`}>
      <h3 id={`${hintId}-t`} style={{ margin: 0, fontSize: 'var(--fs-base)' }}>Encerrar cliente</h3>
      <p style={{ margin: 'var(--space-2) 0 var(--space-3)', color: 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>
        Use quando o contrato acabou. Só o dono da agência faz isso.
      </p>
      <Button type="button" variant="danger" onClick={() => setAberto(true)}>Encerrar cliente</Button>

      <Modal open={aberto} onClose={fechar} title="Encerrar cliente" size="md">
        {apagarAte ? (
          <div role="status">
            <p style={{ margin: '0 0 var(--space-4)' }}>Cliente encerrado. Os dados ficam guardados até {dataBr(new Date(apagarAte))}.</p>
            <Button type="button" variant="primary" onClick={fechar}>Fechar</Button>
          </div>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void encerrar(); }} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
            <ul style={{ margin: 0, paddingLeft: 'var(--space-5)', color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', lineHeight: 1.5 }}>
              <li>Os envios de WhatsApp e Instagram param.</li>
              <li>As automações ficam pausadas.</li>
              <li>O token da Meta é apagado.</li>
              <li>Os dados ficam guardados até {previsto}; depois a agência apaga.</li>
            </ul>
            <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
              <a className="o-btn" href={`${base}/export/contatos.csv`} download><Download size={14} /> Baixar contatos.csv</a>
              <a className="o-btn" href={`${base}/export/fluxos.csv`} download><Download size={14} /> Baixar fluxos.csv</a>
            </div>
            <Field label="Motivo" hint={`${motivo.length} de ${MOTIVO_MAX}`}>
              <textarea className="gfb-input" rows={3} maxLength={MOTIVO_MAX} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
            </Field>
            <Field label="Digite o nome do cliente" hint={nome}>
              <input className="gfb-input" autoComplete="off" value={digitado} onChange={(e) => setDigitado(e.target.value)} />
            </Field>
            {erro && <p role="alert" style={{ margin: 0, color: 'var(--danger, #f87171)', fontSize: 'var(--fs-sm)' }}>{erro}</p>}
            <div style={{ display: 'flex', gap: 'var(--space-3)', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <Button type="button" onClick={fechar}>Cancelar</Button>
              <Button type="submit" variant="danger" loading={enviando} disabled={!pronto}>Encerrar cliente</Button>
            </div>
          </form>
        )}
      </Modal>
    </section>
  );
}
