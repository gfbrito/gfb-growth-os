import { AlertOctagon, AlertTriangle, Info } from 'lucide-react';
import type { ConexaoAutomacoesDTO, TokenNivel, TokenStatusDTO } from '../organic.types';
import { fraseAutomacoesPausadas } from '../igConexao';
import { useOrganic, useOrganicApi } from '../ui/api';
import { DASH, fmtDateTimeBRT } from '../ui/format';

const NIVEL_STYLE: Record<'aviso' | 'alerta' | 'critico', { border: string; bg: string; color: string; titulo: string }> = {
  aviso: { border: 'var(--accent-amber-border)', bg: 'var(--o-warn-bg)', color: 'var(--o-warn)', titulo: 'Atenção à conexão com o Instagram' },
  alerta: { border: 'rgba(230,159,0,.5)', bg: 'rgba(230,159,0,.14)', color: '#F5B841', titulo: 'Conexão com o Instagram vence em breve' },
  critico: { border: 'var(--accent-rose-border)', bg: 'var(--o-neg-bg)', color: 'var(--o-neg)', titulo: 'Conexão com o Instagram precisa de ação' },
};

function fallbackMensagem(t: TokenStatusDTO): string {
  if (t.valido === false) return 'O token da Meta está inválido ou foi revogado. Reconecte o token no cadastro do cliente.';
  if (t.diasRestantes !== null) {
    const dias = t.diasRestantes;
    if (dias <= 0) return 'O acesso ao Instagram expirou. Reconecte o token no cadastro do cliente.';
    return `O acesso ao Instagram vence em ${dias} ${dias === 1 ? 'dia' : 'dias'}. Reconecte o token no cadastro do cliente.`;
  }
  if (t.escoposFaltando.length > 0) return `Faltam permissões: ${t.escoposFaltando.join(', ')}.`;
  return 'Verifique a conexão com o Instagram no diagnóstico.';
}

/** Só para a agência: automações paradas por conexão caída (não voltam sozinhas). */
function AutomacoesPausadas(): React.JSX.Element | null {
  const ctx = useOrganic();
  const agencia = ctx.userRole === 'MASTER_AGENCY';
  const st = useOrganicApi<ConexaoAutomacoesDTO>(agencia ? 'conexao-automacoes' : null, { withPeriodo: false });
  const frase = st.data ? fraseAutomacoesPausadas(st.data.fluxosPausadosPorConexao) : null;
  if (!agencia || !frase) return null;
  const s = NIVEL_STYLE.critico;
  return (
    <div role="status" className="no-print" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', padding: '10px 14px', borderRadius: 'var(--o-r-card)', border: `1px solid ${s.border}`, background: s.bg }}>
      <AlertTriangle size={20} color={s.color} aria-hidden="true" style={{ flex: '0 0 auto' }} />
      <div style={{ minWidth: 0 }}>
        <div style={{ fontWeight: 700, color: s.color, fontSize: 'var(--fs-md)' }}>{frase.titulo}</div>
        <div className="o-small" style={{ color: 'var(--o-text)' }}>{frase.orientacao}</div>
      </div>
    </div>
  );
}

/** GET token-status; renders only for nivel aviso/alerta/critico. */
export function TokenBanner(): React.JSX.Element {
  return (
    <>
      <TokenAviso />
      <AutomacoesPausadas />
    </>
  );
}

function TokenAviso(): React.JSX.Element | null {
  const ctx = useOrganic();
  const st = useOrganicApi<TokenStatusDTO>('token-status', { withPeriodo: false });
  const t = st.data;
  if (!t) return null;
  const nivel: TokenNivel = t.nivel;
  if (nivel !== 'aviso' && nivel !== 'alerta' && nivel !== 'critico') return null;
  const s = NIVEL_STYLE[nivel];
  // Cliente não executa a reconexão (é a agência): sem jargão, sem diagnóstico técnico
  if (ctx.userRole !== 'MASTER_AGENCY') {
    return (
      <div role="status" className="no-print" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', padding: '10px 14px', borderRadius: 'var(--o-r-card)', border: `1px solid ${s.border}`, background: s.bg }}>
        <Info size={20} color={s.color} aria-hidden="true" style={{ flex: '0 0 auto' }} />
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 700, color: s.color, fontSize: 'var(--fs-md)' }}>Estamos ajustando a conexão com o seu Instagram</div>
          <div className="o-small" style={{ color: 'var(--o-text)' }}>Nossa equipe já foi avisada e cuida disso. Alguns números podem estar desatualizados até lá.</div>
        </div>
      </div>
    );
  }
  const Icon = nivel === 'critico' ? AlertOctagon : nivel === 'alerta' ? AlertTriangle : Info;
  return (
    <div
      role={nivel === 'critico' ? 'alert' : 'status'}
      className="no-print"
      style={{
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-3)',
        padding: '10px 14px', borderRadius: 'var(--o-r-card)',
        border: `1px solid ${s.border}`, background: s.bg,
      }}
    >
      <Icon size={20} color={s.color} aria-hidden="true" style={{ flex: '0 0 auto' }} />
      <div style={{ flex: '1 1 220px', minWidth: 0 }}>
        <div style={{ fontWeight: 700, color: s.color, fontSize: 'var(--fs-md)' }}>{s.titulo}</div>
        <div className="o-small" style={{ color: 'var(--o-text)' }}>{t.mensagem ?? fallbackMensagem(t)}</div>
      </div>
      <button type="button" className="o-btn" onClick={ctx.openDiagnostic}>Ver diagnóstico</button>
    </div>
  );
}

function simNao(v: boolean | null): string {
  return v === null ? DASH : v ? 'Sim' : 'Não';
}

/** Table: validade, tipo, expira em, acesso a dados até, escopos faltando, pode responder. */
export function TokenStatusDetails(p: { token: TokenStatusDTO }) {
  const t = p.token;
  const validade = t.valido === null ? 'Não verificado' : t.valido ? 'Válido' : 'Inválido ou revogado';
  const expira = t.permanente
    ? 'Não expira (token permanente)'
    : t.expiraEm
      ? `${fmtDateTimeBRT(t.expiraEm)}${t.diasRestantes !== null ? ` (${t.diasRestantes <= 0 ? 'expirado' : `${t.diasRestantes} ${t.diasRestantes === 1 ? 'dia' : 'dias'}`})` : ''}`
      : DASH;
  const rows: Array<[string, React.ReactNode]> = [
    ['Validade', validade],
    ['Tipo', t.tipo ?? DASH],
    ['Expira em', expira],
    ['Acesso a dados até', t.acessoDadosExpiraEm ? fmtDateTimeBRT(t.acessoDadosExpiraEm) : DASH],
    ['Permissões faltando', t.escoposFaltando.length > 0 ? t.escoposFaltando.join(', ') : (t.verificadoEm ? 'Nenhuma' : DASH)],
    ['Pode responder comentários pelo painel', simNao(t.verificadoEm ? t.podeResponderComentarios : null)],
    ['Verificado em', t.verificadoEm ? fmtDateTimeBRT(t.verificadoEm) : 'Nunca'],
  ];
  return (
    <div className="o-stack" style={{ gap: 'var(--space-2)' }}>
      {t.mensagem && (
        <p className="o-small" style={{ color: t.nivel === 'critico' ? 'var(--o-neg)' : t.nivel === 'ok' ? 'var(--o-text)' : 'var(--o-warn)' }}>
          {t.mensagem}
        </p>
      )}
      <div className="o-table-wrap" role="region" aria-label="Status do token da Meta" tabIndex={0}>
        <table className="o-table">
          <caption className="o-sr-only">Status do token da Meta</caption>
          <tbody>
            {rows.map(([k, v]) => (
              <tr key={k}>
                <th scope="row" style={{ textTransform: 'none', letterSpacing: 'normal', fontSize: 'var(--fs-sm)', whiteSpace: 'normal' }}>{k}</th>
                <td style={{ overflowWrap: 'anywhere' }}>{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
