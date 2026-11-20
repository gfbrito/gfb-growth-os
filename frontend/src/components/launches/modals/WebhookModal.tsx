import React, { useState } from 'react';
import { Modal } from '../../organic/ui/Modal';
import type { Launch, LaunchWebhook } from '../launchTypes';
import { createWebhook } from '../launchApi';
import { Plus } from 'lucide-react';
import { toast } from '../../ui/Toast';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Field';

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
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <Field label="Identificação do Webhook">
            <input id="webhookmod-1"
              type="text"
              className="gfb-input"
              placeholder="Ex: n8n Lead Receiver / CRM Make"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </Field>

          <Field label="URL de Destino (Endpoint HTTPS)">
            <input id="webhookmod-2"
              type="url"
              className="gfb-input"
              placeholder="https://webhook.site/..."
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              required
            />
          </Field>

          <Field label={<>Segredo de assinatura (opcional, 24+ caracteres; vazio = gerado). Cada envio leva X-Growth-Signature = sha256=HMAC(segredo, "timestamp.corpo") e X-Growth-Timestamp</>}>
            <input id="webhookmod-3"
              type="password"
              className="gfb-input"
              placeholder="deixe em branco para gerar"
              value={secretToken}
              onChange={(e) => setSecretToken(e.target.value)}
            />
          </Field>

          <div>
            <label style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)', marginBottom: 'var(--space-2)', display: 'block' }}>
              Eventos Assinados
            </label>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', background: 'rgba(0,0,0,0.25)', padding: 'var(--space-3)', borderRadius: 'var(--radius-md)' }}>
              {allEvents.map((ev) => (
                <label key={ev.id} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-sm)', color: 'var(--white)', cursor: 'pointer' }}>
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

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-3)', marginTop: '6px' }}>
            <Button type="button" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={submitting} variant="primary" style={{ display: 'flex' }}>
              <Plus size={15} /> {submitting ? 'Salvando...' : 'Criar Webhook'}
            </Button>
          </div>
        </form>
    </Modal>
  );
}
