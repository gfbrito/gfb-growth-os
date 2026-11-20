import React, { useEffect, useRef, useState } from 'react';
import { Check, DollarSign } from 'lucide-react';
import { Modal } from './organic/ui/Modal';
import { Button } from './ui/Button';
import { Field } from './ui/Field';

interface SaleModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (saleData: any) => Promise<void>;
  clientId?: string;
}

export function SaleModal({ isOpen, onClose, onSave, clientId = '' }: SaleModalProps) {
  const [leadName, setLeadName] = useState('');
  const [leadEmail, setLeadEmail] = useState('');
  const [leadPhone, setLeadPhone] = useState('');
  const [productName, setProductName] = useState('Produto Principal');
  const [amount, setAmount] = useState('997,00');
  const [platform, setPlatform] = useState<'KIWIFY' | 'HOTMART' | 'EDUZZ' | 'GENERIC'>('GENERIC');
  const [status, setStatus] = useState<'CONFIRMED' | 'PENDING'>('CONFIRMED');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [error]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!leadName || !leadEmail || !productName || !amount) {
      setError('Por favor preencha todos os campos obrigatórios.');
      return;
    }

    const cleanAmount = parseFloat(amount.replace(/\./g, '').replace(',', '.'));
    if (isNaN(cleanAmount) || cleanAmount <= 0) {
      setError('Informe um valor válido em reais.');
      return;
    }

    setIsSaving(true);
    setError(null);

    try {
      await onSave({
        clientId,
        leadName: leadName.trim(),
        leadEmail: leadEmail.trim(),
        leadPhone: leadPhone.trim(),
        productName: productName.trim(),
        amount: cleanAmount,
        platform,
        status,
        isAttributedToAds: false,
        adCampaignName: 'Venda Manual / Balcão',
      });
      onClose();
    } catch (err: any) {
      setError(err.message || 'Erro ao registrar venda.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Modal open={isOpen} onClose={onClose} title="Registrar Venda Manual / Balcão" description="Cadastre vendas fechadas via WhatsApp, Pix direto ou balcão" size="md">
        <form onSubmit={handleSubmit} style={{ padding: '22px', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          {error && (
            <div role="alert" ref={errorRef} style={{ background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.3)', color: '#f87171', padding: '10px 14px', borderRadius: 'var(--radius-md)', fontSize: 'var(--fs-md)' }}>
              {error}
            </div>
          )}

          <Field label="Nome do Cliente *">
            <input id="salemodal-1"
              type="text"
              required
              value={leadName}
              onChange={(e) => setLeadName(e.target.value)}
              placeholder="Ex: Dra. Mariana Costa"
              className="gfb-input"
            />
          </Field>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-3)' }}>
            <Field label="E-mail *">
              <input id="salemodal-2"
                type="email"
                required
                value={leadEmail}
                onChange={(e) => setLeadEmail(e.target.value)}
                placeholder="mariana@exemplo.com"
                className="gfb-input"
              />
            </Field>
            <Field label="Telefone / WhatsApp">
              <input id="salemodal-3"
                type="text"
                value={leadPhone}
                onChange={(e) => setLeadPhone(e.target.value)}
                placeholder="+55 11 98888-7777"
                className="gfb-input"
              />
            </Field>
          </div>

          <Field label="Produto / Serviço *">
            <input id="salemodal-4"
              type="text"
              required
              value={productName}
              onChange={(e) => setProductName(e.target.value)}
              placeholder="Ex: Programa Primeira Página (PPP)"
              className="gfb-input"
            />
          </Field>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-3)' }}>
            <Field label="Valor Total (R$) *">
              <input id="salemodal-5"
                type="text"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="997,00"
                className="gfb-input"
              />
            </Field>
            <Field label="Canal / Plataforma">
              <select id="salemodal-6"
                value={platform}
                onChange={(e) => setPlatform(e.target.value as any)}
                className="gfb-input"
              >
                <option value="GENERIC">Balcão / PIX Direto</option>
                <option value="KIWIFY">Kiwify</option>
                <option value="HOTMART">Hotmart</option>
                <option value="EDUZZ">Eduzz</option>
              </select>
            </Field>
          </div>

          <Field label="Status do Pagamento">
            <select id="salemodal-7"
              value={status}
              onChange={(e) => setStatus(e.target.value as any)}
              className="gfb-input"
            >
              <option value="CONFIRMED">🟢 Aprovado / Pago</option>
              <option value="PENDING">🟡 Pendente (Aguardando PIX)</option>
            </select>
          </Field>

          <div style={{ paddingTop: '14px', borderTop: '1px solid var(--border-subtle)', display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-3)' }}>
            <Button type="button" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={isSaving} variant="primary" style={{ display: 'flex' }}>
              <Check size={16} />
              {isSaving ? 'Registrando...' : 'Confirmar Venda'}
            </Button>
          </div>
        </form>
    </Modal>
  );
}
