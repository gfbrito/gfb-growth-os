import { useId, useState } from 'react';
import type { Audience, Option } from './pushApi';

/** Lista de marcar com busca (clientes ou pessoas). */
export function CheckList({
  items,
  selected,
  onChange,
  label,
  emptyText,
}: {
  items: Array<Option & { email?: string }>;
  selected: string[];
  onChange: (ids: string[]) => void;
  label: string;
  emptyText: string;
}) {
  const [q, setQ] = useState('');
  const term = q.trim().toLowerCase();
  const shown = term ? items.filter((i) => i.name.toLowerCase().includes(term) || (i.email ?? '').toLowerCase().includes(term)) : items;
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  if (items.length === 0) return <p className="pc-muted">{emptyText}</p>;
  return (
    <div className="pc-checklist" role="group" aria-label={label}>
      {items.length > 6 && (
        <input
          type="search"
          className="gfb-input"
          placeholder="Buscar…"
          aria-label={`Buscar em ${label.toLowerCase()}`}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      )}
      <div className="pc-checklist__items">
        {shown.map((i) => (
          <label key={i.id} className="pc-check">
            <input type="checkbox" checked={selected.includes(i.id)} onChange={() => toggle(i.id)} />
            <span className="pc-check__text">
              <span>{i.name}</span>
              {i.email && <span className="pc-muted pc-small">{i.email}</span>}
            </span>
          </label>
        ))}
        {shown.length === 0 && <p className="pc-muted pc-small">Nada encontrado.</p>}
      </div>
      <span className="pc-muted pc-small">{selected.length} selecionado(s)</span>
    </div>
  );
}

type Mode = 'eu' | Audience['tipo'];

function modeOf(a: Audience, currentUserId: string | null): Mode {
  if (currentUserId && a.tipo === 'usuarios' && a.userIds?.length === 1 && a.userIds[0] === currentUserId) return 'eu';
  return a.tipo;
}

/**
 * Para quem vai: equipe da agência, usuários dos clientes (todos ou alguns), todos,
 * pessoas específicas e, nos alertas, "Só eu".
 * `users` null = sem permissão para listar usuários (a opção "Pessoas específicas" some).
 */
export function AudiencePicker({
  value,
  onChange,
  clients,
  users,
  currentUserId,
}: {
  value: Audience;
  onChange: (a: Audience) => void;
  clients: Option[];
  users: Array<Option & { email: string }> | null;
  /** Mostra a opção "Só eu" (alertas automáticos). */
  currentUserId?: string;
}) {
  const name = useId();
  const [mode, setMode] = useState<Mode>(() => modeOf(value, currentUserId ?? null));

  const pick = (m: Mode) => {
    setMode(m);
    if (m === 'eu' && currentUserId) onChange({ tipo: 'usuarios', userIds: [currentUserId] });
    else if (m === 'equipe' || m === 'todos') onChange({ tipo: m });
    else if (m === 'clientes') onChange({ tipo: 'clientes', clientIds: null });
    else if (m === 'usuarios') onChange({ tipo: 'usuarios', userIds: value.tipo === 'usuarios' ? value.userIds ?? [] : [] });
  };

  const options: Array<{ m: Mode; label: string; hint: string; show: boolean }> = [
    { m: 'eu', label: 'Só eu', hint: 'Avisa apenas você.', show: Boolean(currentUserId) },
    { m: 'equipe', label: 'Equipe da agência', hint: 'Todo mundo da agência que ativou as notificações.', show: true },
    { m: 'clientes', label: 'Usuários dos clientes', hint: 'As pessoas dos clientes que têm acesso ao app.', show: true },
    { m: 'todos', label: 'Todos', hint: 'Equipe da agência e usuários dos clientes.', show: true },
    { m: 'usuarios', label: 'Pessoas específicas', hint: 'Você escolhe quem recebe.', show: users !== null },
  ];

  const clientIds = value.tipo === 'clientes' ? value.clientIds ?? null : null;

  return (
    <div className="pc-audience">
      <div className="pc-radios" role="radiogroup" aria-label="Para quem vai">
        {options
          .filter((o) => o.show)
          .map((o) => (
            <label key={o.m} className={`pc-radio${mode === o.m ? ' is-on' : ''}`}>
              <input type="radio" name={name} checked={mode === o.m} onChange={() => pick(o.m)} />
              <span className="pc-radio__text">
                <strong>{o.label}</strong>
                <span className="pc-muted pc-small">{o.hint}</span>
              </span>
            </label>
          ))}
      </div>

      {mode === 'clientes' && (
        <div className="pc-sub">
          <div className="pc-seg" role="radiogroup" aria-label="Quais clientes">
            <label className={`pc-seg__opt${clientIds === null ? ' is-on' : ''}`}>
              <input type="radio" name={`${name}-c`} checked={clientIds === null} onChange={() => onChange({ tipo: 'clientes', clientIds: null })} />
              Todos os clientes
            </label>
            <label className={`pc-seg__opt${clientIds !== null ? ' is-on' : ''}`}>
              <input type="radio" name={`${name}-c`} checked={clientIds !== null} onChange={() => onChange({ tipo: 'clientes', clientIds: [] })} />
              Escolher clientes
            </label>
          </div>
          {clientIds !== null && (
            <CheckList
              items={clients}
              selected={clientIds}
              onChange={(ids) => onChange({ tipo: 'clientes', clientIds: ids })}
              label="Clientes"
              emptyText="Nenhum cliente encontrado."
            />
          )}
        </div>
      )}

      {mode === 'usuarios' && users && (
        <div className="pc-sub">
          <CheckList
            items={users}
            selected={value.tipo === 'usuarios' ? value.userIds ?? [] : []}
            onChange={(ids) => onChange({ tipo: 'usuarios', userIds: ids })}
            label="Pessoas"
            emptyText="Nenhum usuário ativo encontrado."
          />
        </div>
      )}
    </div>
  );
}

/** A escolha está completa? (texto do problema, ou null) */
export function audienceProblem(a: Audience): string | null {
  if (a.tipo === 'clientes' && Array.isArray(a.clientIds) && a.clientIds.length === 0) return 'Escolha pelo menos um cliente.';
  if (a.tipo === 'usuarios' && !(a.userIds && a.userIds.length > 0)) return 'Escolha pelo menos uma pessoa.';
  return null;
}

export function describeAudience(a: Audience | null, clients: Option[], currentUserId?: string): string {
  if (!a) return '—';
  if (a.tipo === 'equipe') return 'Equipe da agência';
  if (a.tipo === 'todos') return 'Todos';
  if (a.tipo === 'clientes') {
    if (!a.clientIds) return 'Usuários de todos os clientes';
    const names = a.clientIds.map((id) => clients.find((c) => c.id === id)?.name).filter(Boolean) as string[];
    return names.length ? `Usuários de ${names.slice(0, 2).join(', ')}${names.length > 2 ? ` e mais ${names.length - 2}` : ''}` : `Usuários de ${a.clientIds.length} cliente(s)`;
  }
  const ids = a.userIds ?? [];
  if (currentUserId && ids.length === 1 && ids[0] === currentUserId) return 'Só eu';
  return `${ids.length} pessoa(s)`;
}
