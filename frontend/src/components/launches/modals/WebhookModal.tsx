import React, { useState } from 'react';
import { Modal } from '../../organic/ui/Modal';
import type { Launch, LaunchWebhook } from '../launchTypes';
import { createWebhook } from '../launchApi';
import { Plus } from 'lucide-react';
import { toast } from '../../ui/Toast';

interface WebhookModalProps {
  launch: Launch;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export function WebhookModal({ launch, isOpen, onClose, onSuccess }: WebhookModalProps) {
  const [name, setName] = useState<string>('Webhook Principal');
  const [url, setUrl] = useState<string>('');
  const [secretToken, setSecretToken] = useState<string>('');
  const [events, setEvents] = useState<string[]>(['lead.joined', 'lead.left']);
  const [submitting, setSubmitting] = useState<boolean>(false);

  if (!isOpen) return null;

  const allEvents = [
    { id: 'lead.joined', label: 'lead.joined — Novo lead entrou no grupo' },
    { id: 'lead.left', label: 'lead.left — Lead saiu do grupo' },
  ];

  const toggleEvent = (eventId: string) => {
    setEvents((prev) =>
      prev.includes(eventId) ? prev.filter((e) => e !== eventId) : [...prev, eventId]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.startsWith('https://')) {
      toast('URL inválida. Use um endereço https://');
      return;
    }
    if (events.length === 0) {
      toast('Escolha pelo menos um evento');
      return;
    }

    try {
      setSubmitting(true);
      const { secret } = await createWebhook(launch.id, {
        name,
        url,
        secretToken: secretToken || undefined,
        events,
      });
      // Única vez em que o segredo aparece inteiro
      window.prompt('Webhook criado. Copie o segredo de assinatura agora (ele não será mostrado de novo):', secret);
      onSuccess();
      onClose();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao criar webhook');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={isOpen} onClose={onClose} title="Novo Webhook de Saída" size="md">
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div>
            <label htmlFor="webhookmod-1" style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginBottom: '4px', display: 'block' }}>
              Identificação do Webhook
            </label>
            <input id="webhookmod-1"
              type="text"
              className="input-field"
              placeholder="Ex: n8n Lead Receiver / CRM Make"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>

          <div>
            <label htmlFor="webhookmod-2" style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginBottom: '4px', display: 'block' }}>
              URL de Destino (Endpoint HTTPS)
            </label>
            <input id="webhookmod-2"
              type="url"
              className="input-field"
              placeholder="https://webhook.site/..."
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              required
            />
          </div>

          <div>
            <label htmlFor="webhookmod-3" style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginBottom: '4px', display: 'block' }}>
              Segredo de assinatura (opcional, 24+ caracteres; vazio = gerado). Cada envio leva X-Growth-Signature = sha256=HMAC(segredo, "timestamp.corpo") e X-Growth-Timestamp
            </label>
            <input id="webhookmod-3"
              type="password"
              className="input-field"
              placeholder="deixe em branco para gerar"
              value={secretToken}
              onChange={(e) => setSecretToken(e.target.value)}
            />
          </div>

          <div>
            <label style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginBottom: '8px', display: 'block' }}>
              Eventos Assinados
            </label>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', background: 'rgba(0,0,0,0.25)', padding: '12px', borderRadius: '8px' }}>
              {allEvents.map((ev) => (
                <label key={ev.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.78rem', color: 'var(--white)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={events.includes(ev.id)}
                    onChange={() => toggleEvent(ev.id)}
                  />
                  <span>{ev.label}</span>
                </label>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '6px' }}>
            <button type="button" onClick={onClose} className="btn btn-secondary">
              Cancelar
            </button>
            <button type="submit" disabled={submitting} className="btn btn-primary" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Plus size={15} /> {submitting ? 'Salvando...' : 'Criar Webhook'}
            </button>
          </div>
        </form>
    </Modal>
  );
}
