import { useEffect, useState } from 'react';
import { Modal } from '../../organic/ui/Modal';
import { toast } from '../../ui/Toast';
import { isApiFailure, trafficRequest, useTraffic } from '../ui/api';
import type { AlterarStatusBody, AlterarStatusResponse } from '../traffic.types';

type Nivel = 'campanha' | 'conjunto' | 'anuncio';

const NOME: Record<Nivel, { artigo: string; nome: string; Nome: string; ele: string; dele: string }> = {
  campanha: { artigo: 'a', nome: 'campanha', Nome: 'Campanha', ele: 'Ela', dele: 'dela' },
  conjunto: { artigo: 'o', nome: 'conjunto', Nome: 'Conjunto', ele: 'Ele', dele: 'dele' },
  anuncio: { artigo: 'o', nome: 'anúncio', Nome: 'Anúncio', ele: 'Ele', dele: 'dele' },
};

const up = (s: string | null | undefined) => String(s ?? '').toUpperCase();

/** Mesma regra do backend (traffic.write.ts motivoBloqueio): quando o botão não se aplica. */
export function motivoBloqueio(statusConfig: string | null, statusMeta: string | null): string | null {
  const s = up(statusConfig);
  const e = up(statusMeta);
  if (s === 'ARCHIVED' || s === 'DELETED' || e === 'ARCHIVED' || e === 'DELETED') return 'Arquivado ou excluído: não dá para ligar ou desligar pelo painel.';
  if (e === 'DISAPPROVED') return 'Reprovado pela Meta: corrija no Gerenciador de Anúncios.';
  if (e === 'PENDING_REVIEW' || e === 'IN_PROCESS') return 'Em análise na Meta: aguarde a análise terminar.';
  if (s !== 'ACTIVE' && s !== 'PAUSED') return 'Status desconhecido: atualize os dados.';
  return null;
}

/** Aviso quando o item está ligado, mas o pai (campanha/conjunto) está pausado. */
export function avisoPai(statusMeta: string | null): string | null {
  const e = up(statusMeta);
  if (e === 'CAMPAIGN_PAUSED') return 'A campanha está pausada';
  if (e === 'ADSET_PAUSED') return 'O conjunto está pausado';
  return null;
}

/** "ela … ativada" / "ele … ativado" para o pai citado no aviso. */
function paiPron(aviso: string): { ela: string; o: string } {
  return aviso.startsWith('A ') ? { ela: 'ela', o: 'a' } : { ela: 'ele', o: 'o' };
}

/**
 * Botão liga/desliga (como no Gerenciador de Anúncios da Meta). Mostra o status configurado
 * (ACTIVE/PAUSED); pede confirmação, muda na hora (otimista) e desfaz se a Meta recusar.
 * Só fica clicável para quem pode editar (pode_editar).
 */
export function StatusToggle(p: { nivel: Nivel; id: string; nome: string; statusConfig: string | null; statusMeta: string | null; compact?: boolean }) {
  const { clientId, conta, podeEditar, requestRefresh } = useTraffic();
  const serverOn = up(p.statusConfig) === 'ACTIVE';
  const [on, setOn] = useState(serverOn);
  const [pending, setPending] = useState(false);
  const [confirm, setConfirm] = useState<'ACTIVE' | 'PAUSED' | null>(null);

  // o servidor manda a verdade quando a lista recarrega
  useEffect(() => { setOn(serverOn); }, [serverOn]);

  const n = NOME[p.nivel];
  const bloqueio = motivoBloqueio(p.statusConfig, p.statusMeta);
  const pai = avisoPai(p.statusMeta);
  const disabled = !podeEditar || !!bloqueio || pending;
  const tip = bloqueio
    ?? (!podeEditar ? `Seu perfil não pode ligar ou desligar. ${on ? 'Ligado' : 'Desligado'} na Meta.` : null)
    ?? (pai && on ? `${pai}: ${n.artigo === 'a' ? 'esta' : 'este'} ${n.nome} está ligad${n.artigo}, mas só roda quando ${paiPron(pai).ela} for ativad${paiPron(pai).o}.` : null)
    ?? (on ? `Ligad${n.artigo}. Clique para pausar.` : `Pausad${n.artigo}. Clique para ativar.`);

  async function aplicar(alvo: 'ACTIVE' | 'PAUSED') {
    setConfirm(null);
    const antes = on;
    setOn(alvo === 'ACTIVE');
    setPending(true);
    try {
      const body: AlterarStatusBody = { nivel: p.nivel, id: p.id, status: alvo };
      const r = await trafficRequest<AlterarStatusResponse>(clientId, 'campanhas/status', { method: 'POST', conta, body });
      setOn(r.status_config === 'ACTIVE');
      const aviso = avisoPai(r.status_meta);
      if (alvo === 'ACTIVE' && aviso) toast.info(`${n.Nome} ativad${n.artigo}, mas ${aviso.toLowerCase()}: só roda quando ${paiPron(aviso).ela} for ativad${paiPron(aviso).o}.`);
      else toast.success(`${n.Nome} ${alvo === 'ACTIVE' ? 'ativad' : 'pausad'}${n.artigo} na Meta.`);
      requestRefresh();
    } catch (e) {
      setOn(antes);
      toast.error(isApiFailure(e) && e.message ? e.message : `Não foi possível ${alvo === 'ACTIVE' ? 'ativar' : 'pausar'} ${n.artigo} ${n.nome}. Tente de novo.`);
    } finally {
      setPending(false);
    }
  }

  const label = `${on ? 'Pausar' : 'Ativar'} ${n.artigo} ${n.nome} ${p.nome}`;
  return (
    // title no invólucro: botão desabilitado não mostra tooltip em todo navegador
    <span className={`tf-toggle-wrap${p.compact ? ' tf-toggle-wrap--compact' : ''}`} title={tip}>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={disabled ? `${n.Nome} ${p.nome}: ${on ? 'ligad' : 'desligad'}${n.artigo}` : label}
        aria-busy={pending || undefined}
        className={`tf-toggle${on ? ' is-on' : ''}${pending ? ' is-pending' : ''}`}
        disabled={disabled}
        onClick={() => setConfirm(on ? 'PAUSED' : 'ACTIVE')}
      >
        <span className="tf-toggle-knob" aria-hidden="true" />
      </button>
      {(bloqueio || (pai && on)) && <span className="o-sr-only">{bloqueio ?? pai}</span>}
      {pai && on && !p.compact && <span className="tf-toggle-hint" aria-hidden="true">{pai}</span>}
      {confirm && (
        <Modal
          open
          size="md"
          onClose={() => setConfirm(null)}
          title={`${confirm === 'PAUSED' ? 'Pausar' : 'Ativar'} ${n.artigo} ${n.nome} “${p.nome}”?`}
          description={confirm === 'PAUSED'
            ? (p.nivel === 'anuncio' ? 'Ele para de rodar na Meta agora.' : `Os anúncios ${n.dele} param de rodar na Meta agora.`)
            : `${n.ele} volta a gastar verba.`}
          footer={
            <>
              <button type="button" className="o-btn o-btn--ghost" onClick={() => setConfirm(null)}>Cancelar</button>
              <button type="button" className="o-btn o-btn--primary" onClick={() => aplicar(confirm)}>
                {confirm === 'PAUSED' ? 'Pausar' : 'Ativar'}
              </button>
            </>
          }
        >
          <p className="o-small" style={{ margin: 0 }}>
            A mudança vale na hora, direto na conta de anúncios da Meta.
            {confirm === 'ACTIVE' && pai ? ` Atenção: ${pai.toLowerCase()}, então ${n.ele.toLowerCase()} só roda quando ${paiPron(pai).ela} também for ativad${paiPron(pai).o}.` : ''}
          </p>
        </Modal>
      )}
    </span>
  );
}
