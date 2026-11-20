import { Bell } from 'lucide-react';
import type { CrmNotificationsData } from './useCrmNotifications';

/** Sub-aba Notificações & Pendências. */
export function CrmNotificationsTab({ notifications }: { notifications: CrmNotificationsData }) {
  const { notificationsList, notifFilter, setNotifFilter, handleMarkNotificationRead } = notifications;
  const visible = notificationsList.filter((n) =>
    notifFilter === 'UNREAD' ? !n.isRead : notifFilter === 'CRITICAL' ? n.severity === 'CRITICAL' : true
  );
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', gap: '8px' }}>
          {[
            { id: 'ALL', label: 'Todas as Notificações' },
            { id: 'UNREAD', label: 'Não Lidas' },
            { id: 'CRITICAL', label: 'Críticas' },
          ].map((f) => (
            <button
              key={f.id}
              onClick={() => setNotifFilter(f.id as any)}
              className={notifFilter === f.id ? 'btn btn-primary' : 'btn btn-secondary'}
              style={{ padding: '6px 12px', fontSize: '0.75rem' }}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {visible
          .map((n) => (
            <div
              key={n.id}
              className="glass-panel"
              style={{
                padding: '16px 20px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                borderLeft: `3px solid ${n.severity === 'CRITICAL' ? 'var(--accent-rose)' : n.severity === 'WARNING' ? 'var(--accent-amber)' : 'var(--accent-cyan)'}`,
                background: n.isRead ? 'rgba(255,255,255,0.02)' : 'rgba(255,255,255,0.05)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <Bell size={18} color={n.severity === 'WARNING' ? 'var(--accent-amber)' : 'var(--accent-cyan)'} />
                <div>
                  <div style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--white)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    {n.title}
                    {!n.isRead && <span className="badge badge-rose" style={{ fontSize: '0.62rem' }}>Nova</span>}
                  </div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)', marginTop: '2px' }}>{n.message}</div>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>
                  {new Date(n.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                </span>
                {!n.isRead && (
                  <button
                    onClick={() => handleMarkNotificationRead(n.id)}
                    className="btn btn-secondary"
                    style={{ padding: '4px 10px', fontSize: '0.72rem' }}
                  >
                    Marcar como Lida
                  </button>
                )}
              </div>
            </div>
          ))}
        {visible.length === 0 && (
          <div className="glass-panel" style={{ padding: '36px', textAlign: 'center', color: 'var(--text-dim)' }}>
            {notifFilter === 'ALL' ? 'Nenhuma notificação operacional pendente.' : 'Nenhuma notificação neste filtro.'}
          </div>
        )}
      </div>
    </div>
  );
}
