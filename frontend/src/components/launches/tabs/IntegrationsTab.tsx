import React, { useState, useEffect } from 'react';
import type { Launch, LaunchWebhook, LaunchWebhookDelivery } from '../launchTypes';
import {
  updateLaunch,
  fetchWebhooks,
  testWebhook,
  fetchWebhookDeliveries,
} from '../launchApi';
import { WebhookModal } from '../modals/WebhookModal';
import { useCapabilities, ATTENDANT_HINT } from '../../../auth';
import {
  Share2,
  Plus,
  Play,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  Save,
  Globe,
  Radio,
  Clock,
} from 'lucide-react';
import { toast } from '../../ui/Toast';
import { Button } from '../../ui/Button';

interface IntegrationsTabProps {
  launch: Launch;
  onLaunchUpdated: (launch: Launch) => void;
}

export function IntegrationsTab({ launch, onLaunchUpdated }: IntegrationsTabProps) {
  const { canManage } = useCapabilities();
  const [pixelId, setPixelId] = useState<string>(launch.metaPixelId || '');
  const [gtmId, setGtmId] = useState<string>(launch.gtmContainerId || '');
  const [savingTracking, setSavingTracking] = useState<boolean>(false);
  const [trackingSuccess, setTrackingSuccess] = useState<boolean>(false);

  const [webhooks, setWebhooks] = useState<LaunchWebhook[]>([]);
  const [loadingWebhooks, setLoadingWebhooks] = useState<boolean>(true);
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [recentDeliveries, setRecentDeliveries] = useState<LaunchWebhookDelivery[]>([]);

  const loadWebhooks = async () => {
    try {
      setLoadingWebhooks(true);
      const data = await fetchWebhooks(launch.id);
      setWebhooks(data);
      if (data.length > 0) {
        const deliveries = await fetchWebhookDeliveries(launch.id, data[0].id);
        setRecentDeliveries(deliveries);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoadingWebhooks(false);
    }
  };

  useEffect(() => {
    loadWebhooks();
  }, [launch.id]);

  const handleSaveTracking = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSavingTracking(true);
      const updated = await updateLaunch(launch.id, {
        metaPixelId: pixelId || null,
        gtmContainerId: gtmId || null,
      });
      onLaunchUpdated(updated);
      setTrackingSuccess(true);
      setTimeout(() => setTrackingSuccess(false), 2500);
    } catch (err: any) {
      toast.error(err.message || 'Erro ao salvar tags');
    } finally {
      setSavingTracking(false);
    }
  };

  const handleTestWebhook = async (webhookId: string) => {
    try {
      setTestingId(webhookId);
      const delivery = await testWebhook(launch.id, webhookId);
      setRecentDeliveries((prev) => [delivery, ...prev]);
      toast(delivery.ok ? 'Entregue: o destino confirmou o recebimento.' : 'Não entregue. Confira a URL e se o destino responde com sucesso (2xx).');
    } catch (err: any) {
      toast.error(err.message || 'Erro ao testar webhook');
    } finally {
      setTestingId(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
      {/* Tracking Tags Card (Meta Pixel & GTM) */}
      <div className="glass-panel" style={{ padding: 'var(--space-6)' }}>
        <div style={{ marginBottom: '18px' }}>
          <h3 style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, color: 'var(--white)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <Globe size={20} color="var(--accent-cyan)" />
            Rastreamento de Tráfego no Link Público (/l/{launch.slug})
          </h3>
          <p style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)', marginTop: 'var(--space-1)' }}>
            Os scripts configurados aqui são injetados automaticamente na tela intermediária antes do redirecionamento ao WhatsApp, disparando eventos nativos de PageView e Lead.
          </p>
        </div>

        <form onSubmit={handleSaveTracking} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 'var(--space-4)', alignItems: 'flex-end' }}>
          <div>
            <label htmlFor="integratio-1" className="gfb-field__label">
              Meta Pixel ID
            </label>
            <input id="integratio-1"
              type="text"
              className="gfb-input"
              placeholder="Ex: 123456789012345"
              value={pixelId}
              onChange={(e) => setPixelId(e.target.value)}
            />
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', marginTop: '2px', display: 'block' }}>
              Dispara <code>fbq(&apos;track&apos;, &apos;PageView&apos;)</code> e <code>fbq(&apos;track&apos;, &apos;Lead&apos;)</code>
            </span>
          </div>

          <div>
            <label htmlFor="integratio-2" className="gfb-field__label">
              Google Tag Manager Container ID
            </label>
            <input id="integratio-2"
              type="text"
              className="gfb-input"
              placeholder="Ex: GTM-XXXXXX"
              value={gtmId}
              onChange={(e) => setGtmId(e.target.value)}
            />
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', marginTop: '2px', display: 'block' }}>
              Injeta contêiner global do GTM para GA4 / Ads
            </span>
          </div>

          <div>
            <Button
              type="submit"
              disabled={savingTracking}
              variant="primary"
              style={{ display: 'flex', height: '38px' }}
            >
              {trackingSuccess ? <CheckCircle2 size={16} /> : <Save size={16} />}
              {savingTracking ? 'Salvando...' : trackingSuccess ? 'Salvo!' : 'Salvar Rastreamento'}
            </Button>
          </div>
        </form>
      </div>

      {/* Outgoing Webhooks Section */}
      <div className="glass-panel" style={{ padding: 'var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
          <div>
            <h3 style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, color: 'var(--white)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <Radio size={20} color="var(--accent-green)" />
              Webhooks de Saída (Notificações em Tempo Real)
            </h3>
            <p style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)', marginTop: 'var(--space-1)' }}>
              Notifique ferramentas externas (n8n, Make, Zapier, Webhooks personalizados) a cada novo lead ou saída de grupo.
            </p>
          </div>

          <Button
            onClick={() => setIsModalOpen(true)}
            disabled={!canManage}
            title={canManage ? undefined : `Criar webhooks de saída: ${ATTENDANT_HINT}`}
            variant="primary"
            style={{ display: 'flex' }}
          >
            <Plus size={14} /> Novo Webhook
          </Button>
        </div>

        {/* Webhooks List */}
        {loadingWebhooks ? (
          <div style={{ padding: 'var(--space-5) 0', textAlign: 'center', color: 'var(--text-dim)' }}>Carregando webhooks...</div>
        ) : webhooks.length === 0 ? (
          <div style={{ padding: 'var(--space-6)', background: 'rgba(255,255,255,0.02)', borderRadius: 'var(--radius-md)', textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--fs-md)' }}>
            Nenhum webhook configurado para este lançamento.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
            {webhooks.map((wh) => (
              <div
                key={wh.id}
                style={{
                  background: 'rgba(0,0,0,0.25)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                  padding: '14px 18px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 'var(--space-3)',
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                    <span style={{ fontWeight: 700, fontSize: 'var(--fs-lg)', color: 'var(--white)' }}>{wh.name}</span>
                    <span className={wh.isActive ? 'badge badge-green' : 'badge badge-gray'} style={{ fontSize: 'var(--fs-xs)' }}>{wh.isActive ? 'Ativo' : 'Inativo'}</span>
                    {wh.secretLast4 && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>segredo …{wh.secretLast4}</span>}
                  </div>
                  <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--accent-cyan)', marginTop: '2px' }}>
                    <code>{wh.url}</code>
                  </div>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', marginTop: 'var(--space-1)' }}>
                    Eventos: {(wh.events || []).join(', ')}
                  </div>
                </div>

                <div>
                  <Button
                    onClick={() => handleTestWebhook(wh.id)}
                    disabled={testingId === wh.id || !canManage}
                    title={canManage ? undefined : `Testar webhooks: ${ATTENDANT_HINT}`}
                    style={{ display: 'flex' }}
                  >
                    <Play size={14} />
                    {testingId === wh.id ? 'Disparando...' : 'Testar Envio'}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Deliveries History */}
        {recentDeliveries.length > 0 && (
          <div style={{ marginTop: 'var(--space-3)' }}>
            <h4 style={{ fontSize: 'var(--fs-base)', fontWeight: 700, color: 'var(--white)', marginBottom: 'var(--space-2)' }}>
              Histórico de Entregas Recentes
            </h4>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', fontSize: 'var(--fs-sm)', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-dim)', textAlign: 'left' }}>
                    <th scope="col" style={{ padding: '6px 8px' }}>Evento</th>
                    <th scope="col" style={{ padding: '6px 8px' }}>Status HTTP</th>
                    <th scope="col" style={{ padding: '6px 8px' }}>Data / Hora</th>
                    <th scope="col" style={{ padding: '6px 8px' }}>Payload</th>
                  </tr>
                </thead>
                <tbody>
                  {recentDeliveries.slice(0, 5).map((del) => (
                    <tr key={del.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.03)' }}>
                      <td style={{ padding: 'var(--space-2)', color: 'var(--accent-cyan)', fontWeight: 600 }}>{del.event}</td>
                      <td style={{ padding: 'var(--space-2)' }}>
                        <span className={del.ok ? 'badge badge-green' : 'badge badge-rose'} style={{ fontSize: 'var(--fs-xs)' }}>
                          {del.ok ? 'entregue' : 'falhou'}
                        </span>
                      </td>
                      <td style={{ padding: 'var(--space-2)', color: 'var(--text-dim)' }}>
                        {new Date(del.occurredAt).toLocaleTimeString('pt-BR')}
                      </td>
                      <td style={{ padding: 'var(--space-2)', color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                        {JSON.stringify(del.payload)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Modal */}
      <WebhookModal
        launch={launch}
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={loadWebhooks}
      />
    </div>
  );
}
