import { useCallback, useEffect, useId, useState } from 'react';
import { BellPlus, FlaskConical, Pencil, Plus, Send, Trash2, Zap } from 'lucide-react';
import { Button } from '../ui/Button';
import { toast } from '../ui/Toast';
import { confirmDialog } from '../ui/ConfirmDialog';
import { Modal } from '../organic/ui/Modal';
import { AudiencePicker, audienceProblem, describeAudience } from './AudiencePicker';
import {
  type Option,
  type Rule,
  type RuleInput,
  type RuleMetric,
  type RuleWindow,
  brl,
  deleteRule,
  fetchRules,
  fmtDateTime,
  friendly,
  saveRule,
  testRule,
} from './pushApi';

interface MetricInfo {
  label: string;
  /** Frase com X no lugar do limite */
  sentence: string;
  hint: string;
  operator: '>' | '<';
  unit: 'brl' | 'horas' | 'num';
  hasWindow: boolean;
}

export const METRIC_INFO: Record<RuleMetric, MetricInfo> = {
  custo_resultado: {
    label: 'Custo por resultado',
    sentence: 'Custo por resultado acima de',
    hint: 'Quanto cada resultado (lead, compra, conversa) está custando nos anúncios.',
    operator: '>',
    unit: 'brl',
    hasWindow: true,
  },
  gasto_dia: {
    label: 'Gasto de ontem',
    sentence: 'Gasto de ontem acima de',
    hint: 'Quanto foi gasto em anúncios ontem. Conferido de manhã, com o dia fechado.',
    operator: '>',
    unit: 'brl',
    hasWindow: false,
  },
  sem_leads_horas: {
    label: 'Tempo sem lead',
    sentence: 'Nenhum lead há mais de',
    hint: 'Avisa quando os leads param de chegar.',
    operator: '>',
    unit: 'horas',
    hasWindow: false,
  },
  roas: {
    label: 'ROAS (7 dias)',
    sentence: 'ROAS dos últimos 7 dias abaixo de',
    hint: 'Quanto volta de venda para cada R$ 1 investido. Ex.: 2 = R$ 2 de venda por R$ 1 de anúncio.',
    operator: '<',
    unit: 'num',
    hasWindow: false,
  },
  resultados_dia: {
    label: 'Resultados de ontem',
    sentence: 'Resultados de ontem abaixo de',
    hint: 'Conferido todo dia às 9h, com os números de ontem.',
    operator: '<',
    unit: 'num',
    hasWindow: false,
  },
  seguidores_semana: {
    label: 'Novos seguidores (semana)',
    sentence: 'Novos seguidores na semana abaixo de',
    hint: 'Seguidores ganhos no Instagram nos últimos 7 dias.',
    operator: '<',
    unit: 'num',
    hasWindow: false,
  },
};

const METRIC_KEYS = Object.keys(METRIC_INFO) as RuleMetric[];
const COOLDOWNS = [1, 3, 6, 12, 24, 48, 72];

function fmtValue(metric: RuleMetric, v: number): string {
  const u = METRIC_INFO[metric].unit;
  if (u === 'brl') return brl(v);
  if (u === 'horas') return `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ${v === 1 ? 'hora' : 'horas'}`;
  return v.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
}

export function describeRule(r: Pick<Rule, 'metric' | 'threshold' | 'window'>): string {
  const info = METRIC_INFO[r.metric];
  const win = info.hasWindow ? (r.window === 'ontem' ? ' (ontem)' : ' (últimos 7 dias)') : '';
  return `${info.sentence} ${fmtValue(r.metric, r.threshold)}${win}`;
}

function emptyRule(currentUserId: string, clientId = ''): RuleInput {
  return {
    name: '',
    clientId,
    metric: 'custo_resultado',
    operator: '>',
    threshold: 0,
    window: '7d',
    recipients: { tipo: 'usuarios', userIds: [currentUserId] },
    cooldownHours: 24,
    enabled: true,
  };
}

function RuleForm({
  initial,
  editingId,
  clients,
  users,
  currentUserId,
  onClose,
  onSaved,
}: {
  initial: RuleInput;
  editingId: string | null;
  clients: Option[];
  users: Array<Option & { email: string }> | null;
  currentUserId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const ids = { name: useId(), client: useId(), metric: useId(), threshold: useId(), window: useId(), cooldown: useId() };
  const [r, setR] = useState<RuleInput>(initial);
  const [thresholdText, setThresholdText] = useState(initial.threshold ? String(initial.threshold).replace('.', ',') : '');
  const [saving, setSaving] = useState(false);
  const [tried, setTried] = useState(false);
  const info = METRIC_INFO[r.metric];
  const threshold = Number(thresholdText.replace(/\./g, '').replace(',', '.'));
  const clientName = clients.find((c) => c.id === r.clientId)?.name ?? '';

  const problems: string[] = [];
  if (!r.clientId) problems.push('Escolha o cliente.');
  if (!thresholdText.trim() || !Number.isFinite(threshold) || threshold < 0) problems.push('Digite o limite (um número).');
  const aud = audienceProblem(r.recipients);
  if (aud) problems.push(aud);

  const setMetric = (m: RuleMetric) =>
    setR((p) => ({ ...p, metric: m, operator: METRIC_INFO[m].operator, window: METRIC_INFO[m].hasWindow ? p.window ?? '7d' : null }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (problems.length) return;
    const input: RuleInput = {
      ...r,
      name: r.name.trim() || `${info.label} — ${clientName}`.slice(0, 80),
      operator: info.operator,
      threshold,
      window: info.hasWindow ? r.window ?? '7d' : null,
    };
    setSaving(true);
    try {
      await saveRule(editingId, input);
      toast.success(editingId ? 'Alerta atualizado.' : 'Alerta criado. Ele passa a ser conferido automaticamente.');
      onSaved();
    } catch (err) {
      toast.error(friendly(err, 'Não foi possível salvar o alerta.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={editingId ? 'Editar alerta' : 'Novo alerta automático'}
      description="O app confere a métrica sozinho e avisa quando ela passar do limite."
      size="lg"
      footer={
        <>
          <Button type="button" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="pc-rule-form" variant="primary" loading={saving}>
            {editingId ? 'Salvar' : 'Criar alerta'}
          </Button>
        </>
      }
    >
      <form id="pc-rule-form" className="pc-form" onSubmit={submit} noValidate>
        <div className="pc-row">
          <div className="gfb-field">
            <label className="gfb-field__label" htmlFor={ids.client}>
              Cliente
            </label>
            <select id={ids.client} className="gfb-input" value={r.clientId} onChange={(e) => setR({ ...r, clientId: e.target.value })}>
              <option value="">Escolha…</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="gfb-field">
            <label className="gfb-field__label" htmlFor={ids.name}>
              Nome do alerta <span className="pc-muted">(opcional)</span>
            </label>
            <input
              id={ids.name}
              className="gfb-input"
              value={r.name}
              maxLength={80}
              onChange={(e) => setR({ ...r, name: e.target.value })}
              placeholder={clientName ? `${info.label} — ${clientName}` : 'Ex.: CPA alto do Theodoro'}
            />
          </div>
        </div>

        <div className="gfb-field">
          <label className="gfb-field__label" htmlFor={ids.metric}>
            O que conferir
          </label>
          <select id={ids.metric} className="gfb-input" value={r.metric} onChange={(e) => setMetric(e.target.value as RuleMetric)}>
            {METRIC_KEYS.map((m) => (
              <option key={m} value={m}>
                {METRIC_INFO[m].sentence} X
              </option>
            ))}
          </select>
          <span className="gfb-field__hint">{info.hint}</span>
        </div>

        <div className="pc-row">
          <div className="gfb-field">
            <label className="gfb-field__label" htmlFor={ids.threshold}>
              Avisar quando ficar {info.operator === '>' ? 'acima de' : 'abaixo de'}
            </label>
            <div className="pc-unit">
              {info.unit === 'brl' && <span className="pc-unit__pre">R$</span>}
              <input
                id={ids.threshold}
                className="gfb-input"
                inputMode="decimal"
                value={thresholdText}
                onChange={(e) => setThresholdText(e.target.value.replace(/[^\d.,]/g, ''))}
                placeholder={info.unit === 'brl' ? '400' : info.unit === 'horas' ? '12' : info.unit === 'num' && r.metric === 'roas' ? '2' : '10'}
              />
              {info.unit === 'horas' && <span className="pc-unit__post">horas</span>}
            </div>
          </div>
          {info.hasWindow && (
            <div className="gfb-field">
              <label className="gfb-field__label" htmlFor={ids.window}>
                Período
              </label>
              <select id={ids.window} className="gfb-input" value={r.window ?? '7d'} onChange={(e) => setR({ ...r, window: e.target.value as RuleWindow })}>
                <option value="ontem">Ontem</option>
                <option value="7d">Últimos 7 dias</option>
              </select>
            </div>
          )}
        </div>

        {thresholdText && Number.isFinite(threshold) && (
          <p className="pc-sentence">
            <Zap size={14} aria-hidden="true" /> Vai avisar quando: <strong>{describeRule({ metric: r.metric, threshold, window: r.window })}</strong>
            {clientName ? ` em ${clientName}` : ''}.
          </p>
        )}

        <fieldset className="pc-fieldset">
          <legend className="gfb-field__label">Quem recebe</legend>
          <AudiencePicker value={r.recipients} onChange={(a) => setR({ ...r, recipients: a })} clients={clients} users={users} currentUserId={currentUserId} />
        </fieldset>

        <div className="pc-row">
          <div className="gfb-field">
            <label className="gfb-field__label" htmlFor={ids.cooldown}>
              Repetir o aviso no máximo a cada
            </label>
            <select id={ids.cooldown} className="gfb-input" value={r.cooldownHours} onChange={(e) => setR({ ...r, cooldownHours: Number(e.target.value) })}>
              {(COOLDOWNS.includes(r.cooldownHours) ? COOLDOWNS : [...COOLDOWNS, r.cooldownHours].sort((a, b) => a - b)).map((h) => (
                <option key={h} value={h}>
                  {h === 1 ? '1 hora' : h === 24 ? '24 horas (1 vez por dia)' : `${h} horas`}
                </option>
              ))}
            </select>
            <span className="gfb-field__hint">Evita receber o mesmo aviso várias vezes seguidas.</span>
          </div>
          <label className="pc-check pc-check--inline">
            <input type="checkbox" checked={r.enabled} onChange={(e) => setR({ ...r, enabled: e.target.checked })} />
            <span>Alerta ligado</span>
          </label>
        </div>

        {tried && problems.length > 0 && (
          <ul className="pc-problems" role="alert">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
      </form>
    </Modal>
  );
}

type TestResult = { loading: boolean; text?: string; tone?: 'fire' | 'calm' | 'error' };

export function RulesTab({
  clients,
  users,
  currentUserId,
}: {
  clients: Option[];
  users: Array<Option & { email: string }> | null;
  currentUserId: string;
}) {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<{ id: string | null; initial: RuleInput } | null>(null);
  const [tests, setTests] = useState<Record<string, TestResult>>({});
  const [busyToggle, setBusyToggle] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setRules(await fetchRules());
    } catch (e) {
      setError(friendly(e, 'Não foi possível carregar os alertas.'));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const clientName = (id: string) => clients.find((c) => c.id === id)?.name ?? 'Cliente';

  const toggle = async (rule: Rule) => {
    setBusyToggle(rule.id);
    const next = !rule.enabled;
    setRules((list) => list?.map((x) => (x.id === rule.id ? { ...x, enabled: next } : x)) ?? null);
    try {
      const { id, lastFiredAt, ...input } = rule;
      void lastFiredAt;
      await saveRule(id, { ...input, enabled: next });
      toast.success(next ? 'Alerta ligado.' : 'Alerta desligado.');
    } catch (e) {
      setRules((list) => list?.map((x) => (x.id === rule.id ? { ...x, enabled: !next } : x)) ?? null);
      toast.error(friendly(e, 'Não foi possível mudar o alerta.'));
    } finally {
      setBusyToggle(null);
    }
  };

  const runTest = async (rule: Rule, send: boolean) => {
    setTests((t) => ({ ...t, [rule.id]: { loading: true } }));
    try {
      const r = await testRule(rule.id, send);
      const now = r.formatted
        ? `Agora: ${r.formatted}`
        : r.value === null
          ? 'Agora: sem dados suficientes'
          : `Agora: ${fmtValue(rule.metric, r.value)}`;
      const verdict = r.wouldFire ? 'dispararia ✅' : 'não dispararia';
      const sent = send ? (r.wouldFire || r.sent ? ' · aviso enviado para você' : ' · nada enviado (não passou do limite)') : '';
      setTests((t) => ({ ...t, [rule.id]: { loading: false, text: `${now} — ${verdict}${sent}`, tone: r.wouldFire ? 'fire' : 'calm' } }));
    } catch (e) {
      setTests((t) => ({ ...t, [rule.id]: { loading: false, text: friendly(e, 'Não foi possível testar agora.'), tone: 'error' } }));
    }
  };

  const remove = async (rule: Rule) => {
    const ok = await confirmDialog({
      title: 'Excluir este alerta?',
      message: `“${rule.name || describeRule(rule)}” deixa de ser conferido. Não dá para desfazer.`,
      confirmLabel: 'Excluir',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await deleteRule(rule.id);
      toast.success('Alerta excluído.');
      load();
    } catch (e) {
      toast.error(friendly(e, 'Não foi possível excluir o alerta.'));
    }
  };

  const firstClient = clients[0];
  const suggestions: Array<{ text: string; rule: Partial<RuleInput> }> = [
    {
      text: `Avisar se o custo por resultado${firstClient ? ` do ${firstClient.name}` : ''} passar de R$ 400`,
      rule: { metric: 'custo_resultado', operator: '>', threshold: 400, window: '7d', clientId: firstClient?.id ?? '' },
    },
    {
      text: 'Avisar se ficar mais de 12 horas sem chegar lead',
      rule: { metric: 'sem_leads_horas', operator: '>', threshold: 12, window: null, clientId: firstClient?.id ?? '' },
    },
    {
      text: 'Avisar se o ROAS da semana cair abaixo de 2',
      rule: { metric: 'roas', operator: '<', threshold: 2, window: null, clientId: firstClient?.id ?? '' },
    },
  ];

  const openNew = (preset?: Partial<RuleInput>) => setForm({ id: null, initial: { ...emptyRule(currentUserId), ...preset } });

  return (
    <div className="pc-stack">
      <div className="pc-toolbar">
        <p className="pc-muted">O app confere as métricas dos clientes sozinho e avisa no celular quando algo sair do esperado.</p>
        <Button type="button" variant="primary" onClick={() => openNew()}>
          <Plus size={14} aria-hidden="true" /> Novo alerta
        </Button>
      </div>

      {error ? (
        <div className="glass-panel pc-card pc-state pc-state--error">
          <p>{error}</p>
          <Button type="button" size="sm" onClick={load}>
            Tentar de novo
          </Button>
        </div>
      ) : rules === null ? (
        <p className="pc-muted">Carregando…</p>
      ) : rules.length === 0 ? (
        <section className="glass-panel pc-card pc-empty">
          <BellPlus size={28} aria-hidden="true" className="pc-empty__icon" />
          <h3 className="pc-card__title">Nenhum alerta ainda</h3>
          <p className="pc-muted">Comece por um destes exemplos (dá para mudar tudo antes de salvar):</p>
          <div className="pc-suggestions">
            {suggestions.map((s) => (
              <button key={s.text} type="button" className="pc-suggestion" onClick={() => openNew(s.rule)}>
                <Zap size={14} aria-hidden="true" />
                <span>{s.text}</span>
              </button>
            ))}
          </div>
        </section>
      ) : (
        <ul className="pc-list pc-list--cards">
          {rules.map((rule) => {
            const t = tests[rule.id];
            return (
              <li key={rule.id} className={`glass-panel pc-rule${rule.enabled ? '' : ' is-off'}`}>
                <div className="pc-rule__head">
                  <div className="pc-rule__info">
                    <strong className="pc-item__title">{rule.name || describeRule(rule)}</strong>
                    <span className="pc-muted pc-small">{clientName(rule.clientId)}</span>
                  </div>
                  <label className="pc-switch">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={rule.enabled}
                      disabled={busyToggle === rule.id}
                      onChange={() => toggle(rule)}
                      aria-label={`${rule.enabled ? 'Desligar' : 'Ligar'} o alerta ${rule.name || describeRule(rule)}`}
                    />
                    <span className="pc-switch__track" aria-hidden="true" />
                    <span className="pc-switch__label">{rule.enabled ? 'Ligado' : 'Desligado'}</span>
                  </label>
                </div>
                <p className="pc-rule__desc">
                  <Zap size={14} aria-hidden="true" /> {describeRule(rule)}
                </p>
                <p className="pc-muted pc-small">
                  Avisa: {describeAudience(rule.recipients, clients, currentUserId)} · no máximo a cada {rule.cooldownHours}h
                  {rule.lastFiredAt ? ` · último aviso ${fmtDateTime(rule.lastFiredAt)}` : ''}
                </p>
                {t && (
                  <p className={`pc-test pc-test--${t.loading ? 'loading' : t.tone}`} aria-live="polite">
                    {t.loading ? 'Conferindo agora…' : t.text}
                  </p>
                )}
                <div className="pc-rule__actions">
                  <Button type="button" size="sm" onClick={() => runTest(rule, false)} disabled={t?.loading}>
                    <FlaskConical size={14} aria-hidden="true" /> Testar agora
                  </Button>
                  <Button type="button" size="sm" onClick={() => runTest(rule, true)} disabled={t?.loading}>
                    <Send size={14} aria-hidden="true" /> Testar e me enviar
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      const { id, lastFiredAt, ...input } = rule;
                      void lastFiredAt;
                      setForm({ id, initial: input });
                    }}
                  >
                    <Pencil size={14} aria-hidden="true" /> Editar
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => remove(rule)} aria-label={`Excluir o alerta ${rule.name || describeRule(rule)}`}>
                    <Trash2 size={14} aria-hidden="true" /> Excluir
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {form && (
        <RuleForm
          key={form.id ?? 'new'}
          initial={form.initial}
          editingId={form.id}
          clients={clients}
          users={users}
          currentUserId={currentUserId}
          onClose={() => setForm(null)}
          onSaved={() => {
            setForm(null);
            load();
          }}
        />
      )}
    </div>
  );
}
