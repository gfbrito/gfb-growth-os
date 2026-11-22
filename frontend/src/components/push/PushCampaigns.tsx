import { useEffect, useState } from 'react';
import { BellRing, Megaphone, Zap } from 'lucide-react';
import { SendMessageTab } from './SendMessageTab';
import { RulesTab } from './RulesTab';
import { type Option, fetchClients, fetchUsers } from './pushApi';
import { readStored, writeStored } from '../../storage';
import './push-campaigns.css';

type Tab = 'mensagem' | 'alertas';
const TAB_KEY = 'gfb:push-campaigns-tab';

/**
 * Notificações personalizadas (agência: OWNER/ADMIN/GESTOR).
 * "Enviar mensagem": aviso manual na hora ou agendado. "Alertas automáticos": regras de métrica por cliente.
 */
export function PushCampaigns({ currentUserId }: { currentUserId: string }) {
  const [tab, setTab] = useState<Tab>(() => (readStored(TAB_KEY) === 'alertas' ? 'alertas' : 'mensagem'));
  const [clients, setClients] = useState<Option[]>([]);
  // null = sem permissão para listar usuários (some a opção "Pessoas específicas")
  const [users, setUsers] = useState<Array<Option & { email: string }> | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchClients()
      .then((c) => !cancelled && setClients(c))
      .catch(() => {});
    fetchUsers()
      .then((u) => !cancelled && setUsers(u))
      .catch(() => !cancelled && setUsers(null));
    return () => {
      cancelled = true;
    };
  }, []);

  const pick = (t: Tab) => {
    setTab(t);
    writeStored(TAB_KEY, t);
  };

  const tabs: Array<{ id: Tab; label: string; icon: React.ReactNode }> = [
    { id: 'mensagem', label: 'Enviar mensagem', icon: <Megaphone size={15} aria-hidden="true" /> },
    { id: 'alertas', label: 'Alertas automáticos', icon: <Zap size={15} aria-hidden="true" /> },
  ];

  return (
    <div className="pc-page">
      <header className="pc-header">
        <h2 className="pc-header__title">
          <BellRing size={20} aria-hidden="true" /> Notificações personalizadas
        </h2>
        <p className="pc-muted">Mande avisos para o celular da equipe e dos clientes, ou deixe o app avisar sozinho quando uma métrica sair do esperado.</p>
      </header>

      <div className="pc-tabs" role="tablist" aria-label="Tipo de notificação">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`pc-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`pc-panel-${t.id}`}
            className={`pc-tab${tab === t.id ? ' is-active' : ''}`}
            onClick={() => pick(t.id)}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`pc-panel-${tab}`} aria-labelledby={`pc-tab-${tab}`}>
        {tab === 'mensagem' ? (
          <SendMessageTab clients={clients} users={users} />
        ) : (
          <RulesTab clients={clients} users={users} currentUserId={currentUserId} />
        )}
      </div>
    </div>
  );
}

export default PushCampaigns;
