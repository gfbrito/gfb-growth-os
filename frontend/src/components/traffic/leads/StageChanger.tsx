import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, X } from 'lucide-react';
import { Modal } from '../../organic/ui/Modal';
import type { DisqualifyReason, LeadDTO, LeadStage } from '../traffic.types';
import { trafficRequest, useTraffic } from '../ui/api';
import { asFailure } from './leadsApi';
import { DISQUALIFY_REASONS, LEAD_STAGES, REASON_LABEL, STAGE_LABEL } from './stages';
import { StageBadge } from './StageBadge';

export interface StageExtras { motivo?: DisqualifyReason; nota?: string; valor?: number | null }

/** Interpreta "1.234,56", "1234,5", "1234.56" ou "" (vazio = sem valor). undefined = inválido. */
export function parseValorBRL(raw: string): number | null | undefined {
  const s = raw.replace(/[^\d.,]/g, '');
  if (!s) return null;
  let norm: string;
  if (s.includes(',')) norm = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d+\.\d{1,2}$/.test(s)) norm = s;
  else norm = s.replace(/\./g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(norm)) return undefined;
  const n = Number(norm);
  return Number.isFinite(n) && n >= 0 && n < 1e12 ? n : undefined;
}

const NOTA_MAX = 300;

/* ---------- diálogos ---------- */

function MotivoDialog(p: { lote: number | null; onSubmit: (x: StageExtras) => void; onCancel: () => void }) {
  const [motivo, setMotivo] = useState<DisqualifyReason | null>(null);
  const [nota, setNota] = useState('');
  const [tentou, setTentou] = useState(false);
  const notaId = useId();
  const erroId = useId();
  const notaObrig = motivo === 'OUTRO';
  const faltaMotivo = !motivo;
  const faltaNota = notaObrig && !nota.trim();

  const enviar = () => {
    setTentou(true);
    if (faltaMotivo || faltaNota || !motivo) return;
    p.onSubmit({ motivo, nota: nota.trim() ? nota.trim().slice(0, NOTA_MAX) : undefined });
  };

  return (
    <Modal
      open
      onClose={p.onCancel}
      size="md"
      title={p.lote ? `Desqualificar ${p.lote} ${p.lote === 1 ? 'lead' : 'leads'}` : 'Desqualificar lead'}
      description="Escolha o motivo. Ele fica no histórico e é enviado para a Meta."
      footer={
        <>
          <button type="button" className="o-btn o-btn--ghost" onClick={p.onCancel}>Cancelar</button>
          <button type="button" className="o-btn o-btn--primary" onClick={enviar}>Desqualificar</button>
        </>
      }
    >
      <form onSubmit={(e) => { e.preventDefault(); enviar(); }} className="o-stack" style={{ gap: 'var(--o-s3)' }}>
        <fieldset className="t-stage-fieldset" aria-describedby={tentou && faltaMotivo ? erroId : undefined}>
          <legend className="o-label">Motivo</legend>
          {DISQUALIFY_REASONS.map((r) => (
            <label key={r} className="t-stage-radio">
              <input type="radio" name="t-stage-motivo" value={r} checked={motivo === r} onChange={() => setMotivo(r)} />
              <span>{REASON_LABEL[r]}</span>
            </label>
          ))}
          {tentou && faltaMotivo && <p id={erroId} role="alert" className="t-stage-err">Escolha um motivo.</p>}
        </fieldset>
        <div>
          <label htmlFor={notaId} className="o-label">{notaObrig ? 'Explique o motivo (obrigatório)' : 'Observação (opcional)'}</label>
          <textarea
            id={notaId}
            className="t-stage-input"
            rows={3}
            maxLength={NOTA_MAX}
            value={nota}
            onChange={(e) => setNota(e.target.value)}
            aria-required={notaObrig || undefined}
            aria-invalid={tentou && faltaNota ? true : undefined}
          />
          <div className="o-xs o-muted" style={{ textAlign: 'right' }}>{nota.length}/{NOTA_MAX}</div>
          {tentou && faltaNota && <p role="alert" className="t-stage-err">Descreva o motivo em "Outro".</p>}
        </div>
      </form>
    </Modal>
  );
}

function VendaDialog(p: { lote: number | null; moeda: string; onSubmit: (x: StageExtras) => void; onCancel: () => void }) {
  const [txt, setTxt] = useState('');
  const id = useId();
  const erroId = useId();
  const valor = parseValorBRL(txt);
  const invalido = valor === undefined;
  const [tentou, setTentou] = useState(false);

  const enviar = () => {
    setTentou(true);
    if (invalido) return;
    p.onSubmit(p.lote ? {} : { valor: valor ?? null });
  };

  return (
    <Modal
      open
      onClose={p.onCancel}
      size="md"
      title={p.lote ? `Marcar ${p.lote} ${p.lote === 1 ? 'lead' : 'leads'} como venda` : 'Registrar venda'}
      description={p.lote ? 'Em lote, a venda é registrada sem valor.' : 'O valor é opcional. Quando informado, vai para a Meta junto com a venda.'}
      footer={
        <>
          <button type="button" className="o-btn o-btn--ghost" onClick={p.onCancel}>Cancelar</button>
          <button type="button" className="o-btn o-btn--primary" onClick={enviar}>Confirmar venda</button>
        </>
      }
    >
      {!p.lote && (
        <form onSubmit={(e) => { e.preventDefault(); enviar(); }}>
          <label htmlFor={id} className="o-label">Valor da venda (opcional)</label>
          <div className="t-stage-money">
            <span className="t-stage-money-cur" aria-hidden="true">{p.moeda}</span>
            <input
              id={id}
              className="t-stage-input"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0,00"
              value={txt}
              onChange={(e) => setTxt(e.target.value)}
              aria-describedby={tentou && invalido ? erroId : undefined}
              aria-invalid={tentou && invalido ? true : undefined}
            />
          </div>
          <p className="o-xs o-muted" style={{ margin: 'var(--space-1) 0 0' }}>Moeda da conta de anúncios: {p.moeda}. Exemplo: 1.250,00</p>
          {tentou && invalido && <p id={erroId} role="alert" className="t-stage-err">Use um número com até 2 casas decimais, como 1.250,00.</p>}
        </form>
      )}
    </Modal>
  );
}

/* ---------- hook ---------- */

type Pergunta = { etapa: LeadStage; lote: number | null; resolve: (x: StageExtras | null) => void };

export interface UseStageChange {
  mudar: (lead: LeadDTO, etapa: LeadStage) => Promise<LeadDTO | null>;
  dialogs: React.JSX.Element;
  /** Abre o diálogo da etapa (motivo/valor) sem gravar nada; resolve null se cancelar. Usado pelo lote. */
  perguntar: (etapa: LeadStage, lote?: number) => Promise<StageExtras | null>;
  /** leadId → etapa mostrada enquanto o servidor responde (atualização otimista). */
  pendentes: Record<string, LeadStage>;
}

export function useStageChange(moeda?: string | null): UseStageChange {
  const ctx = useTraffic();
  const { clientId, conta } = ctx;
  const moedaUsada = (moeda || ctx.moeda || 'BRL').toUpperCase();
  const [pergunta, setPergunta] = useState<Pergunta | null>(null);
  const [pendentes, setPendentes] = useState<Record<string, LeadStage>>({});
  const [erro, setErro] = useState<string | null>(null);
  const perguntaRef = useRef<Pergunta | null>(null);
  perguntaRef.current = pergunta;
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; perguntaRef.current?.resolve(null); }, []);

  const perguntar = useCallback((etapa: LeadStage, lote?: number) => {
    if (etapa !== 'DESQUALIFICADO' && etapa !== 'VENDA') return Promise.resolve<StageExtras | null>({});
    return new Promise<StageExtras | null>((resolve) => {
      perguntaRef.current?.resolve(null);
      setPergunta({ etapa, lote: lote ?? null, resolve });
    });
  }, []);

  const fechar = (x: StageExtras | null) => {
    const q = perguntaRef.current;
    setPergunta(null);
    q?.resolve(x);
  };

  const mudar = useCallback(async (lead: LeadDTO, etapa: LeadStage): Promise<LeadDTO | null> => {
    if (lead.etapa === etapa) return lead;
    const extras = await perguntar(etapa);
    if (!extras || !alive.current) return null;
    setErro(null);
    setPendentes((m) => ({ ...m, [lead.id]: etapa }));
    try {
      const body: Record<string, unknown> = { etapa };
      if (extras.motivo) body.motivo = extras.motivo;
      if (extras.nota) body.nota = extras.nota;
      if (etapa === 'VENDA' && extras.valor !== undefined) body.valor = extras.valor;
      const r = await trafficRequest<{ lead: LeadDTO }>(clientId, `leads/${encodeURIComponent(lead.id)}/etapa`, { method: 'PATCH', body, conta });
      return r.lead;
    } catch (e) {
      if (alive.current) setErro(`Não foi possível mover para "${STAGE_LABEL[etapa]}". ${asFailure(e).message}`);
      return null;
    } finally {
      if (alive.current) setPendentes((m) => { const { [lead.id]: _x, ...rest } = m; return rest; });
    }
  }, [clientId, conta, perguntar]);

  const dialogs = (
    <>
      {pergunta?.etapa === 'DESQUALIFICADO' && <MotivoDialog lote={pergunta.lote} onSubmit={fechar} onCancel={() => fechar(null)} />}
      {pergunta?.etapa === 'VENDA' && <VendaDialog lote={pergunta.lote} moeda={moedaUsada} onSubmit={fechar} onCancel={() => fechar(null)} />}
      {erro && createPortal(
        <div className="organic">
          <div className="t-stage-toast" role="alert">
            <span>{erro}</span>
            <button type="button" className="o-btn o-btn--ghost o-btn--icon" aria-label="Fechar aviso" onClick={() => setErro(null)}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>,
        document.body,
      )}
    </>
  );

  return { mudar, dialogs, perguntar, pendentes };
}

/* ---------- menu ---------- */

/** Menu de etapas (botão + lista com setas/Esc). Usa portal para não ser cortado por tabelas com rolagem. */
export function StageMenu(p: {
  etapa: LeadStage; label: string; onPick: (e: LeadStage) => void; disabled?: boolean; children: React.ReactNode; buttonClassName?: string;
}): React.JSX.Element {
  const [aberto, setAberto] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; minWidth: number } | null>(null);
  const [sheet, setSheet] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const fechar = useCallback((devolveFoco: boolean) => {
    setAberto(false);
    if (devolveFoco) btnRef.current?.focus();
  }, []);

  const abrir = () => {
    const r = btnRef.current?.getBoundingClientRect();
    const mobile = window.matchMedia('(max-width: 719px)').matches;
    setSheet(mobile);
    if (r && !mobile) {
      const h = 5 * 40 + 12;
      const abaixo = r.bottom + 4 + h <= window.innerHeight || r.top < h;
      setPos({ top: abaixo ? r.bottom + 4 : Math.max(8, r.top - 4 - h), left: Math.max(8, Math.min(r.left, window.innerWidth - 220)), minWidth: Math.max(r.width, 190) });
    }
    setAberto(true);
  };

  useLayoutEffect(() => {
    if (!aberto) return;
    const itens = listRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
    const atual = Array.from(itens ?? []).find((el) => el.getAttribute('aria-checked') === 'true') ?? itens?.[0];
    atual?.focus();
  }, [aberto]);

  useEffect(() => {
    if (!aberto) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (listRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      setAberto(false);
    };
    const onScroll = (e: Event) => { if (!listRef.current?.contains(e.target as Node)) setAberto(false); };
    const onResize = () => setAberto(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [aberto]);

  const onKeyList = (e: React.KeyboardEvent) => {
    const itens = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []);
    const i = itens.indexOf(document.activeElement as HTMLElement);
    const foco = (n: number) => { e.preventDefault(); itens[(n + itens.length) % itens.length]?.focus(); };
    if (e.key === 'ArrowDown') foco(i + 1);
    else if (e.key === 'ArrowUp') foco(i - 1);
    else if (e.key === 'Home') foco(0);
    else if (e.key === 'End') foco(itens.length - 1);
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fechar(true); }
    else if (e.key === 'Tab') setAberto(false);
  };

  const onKeyBtn = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!aberto) abrir(); }
  };

  const escolher = (et: LeadStage) => {
    fechar(true);
    p.onPick(et);
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={p.buttonClassName ?? 't-stage-btn'}
        aria-haspopup="menu"
        aria-expanded={aberto}
        aria-controls={aberto ? menuId : undefined}
        aria-label={p.label}
        disabled={p.disabled}
        onClick={() => (aberto ? fechar(false) : abrir())}
        onKeyDown={onKeyBtn}
      >
        {p.children}
        <ChevronDown size={14} aria-hidden="true" className="t-stage-chev" />
      </button>
      {aberto && createPortal(
        <div className="organic">
          {sheet && <div className="t-stage-backdrop" onMouseDown={() => fechar(true)} />}
          <div
            ref={listRef}
            id={menuId}
            role="menu"
            data-esc-owner="true"
            aria-label="Mover para a etapa"
            className={sheet ? 't-stage-menu t-stage-menu--sheet' : 't-stage-menu'}
            style={sheet || !pos ? undefined : { top: pos.top, left: pos.left, minWidth: pos.minWidth }}
            onKeyDown={onKeyList}
          >
            {sheet && <div className="t-stage-menu-title">Mover para…</div>}
            {LEAD_STAGES.map((et) => (
              <button
                key={et}
                type="button"
                role="menuitemradio"
                aria-checked={et === p.etapa}
                tabIndex={-1}
                className="t-stage-item"
                onClick={() => escolher(et)}
              >
                <StageBadge etapa={et} size="sm" />
                {et === p.etapa && <Check size={14} aria-hidden="true" className="t-stage-check" />}
              </button>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

/** Etiqueta clicável que abre o menu de etapas e faz o PATCH (com atualização otimista). */
export function StageChanger(props: { lead: LeadDTO; disabled?: boolean; onChanged: (lead: LeadDTO) => void; moeda?: string | null }): React.JSX.Element {
  const { lead, onChanged } = props;
  const { mudar, dialogs, pendentes } = useStageChange(props.moeda);
  const mostrada = pendentes[lead.id] ?? lead.etapa;

  const escolher = async (et: LeadStage) => {
    const r = await mudar(lead, et);
    if (r && r.etapa !== lead.etapa) onChanged(r);
  };

  if (props.disabled) return <StageBadge etapa={lead.etapa} />;
  return (
    <>
      <StageMenu etapa={mostrada} label={`Etapa: ${STAGE_LABEL[mostrada]}. Mudar etapa`} onPick={escolher}>
        <StageBadge etapa={mostrada} />
      </StageMenu>
      {pendentes[lead.id] && <span className="o-sr-only" role="status">Salvando…</span>}
      {dialogs}
    </>
  );
}
