import React, { useEffect, useRef, useState } from 'react';
import { Check, DollarSign } from 'lucide-react';
import { Modal } from './organic/ui/Modal';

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
        <form onSubmit={handleSubmit} style={{ padding: '22px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {error && (
            <div role="alert" ref={errorRef} style={{ background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.3)', color: '#f87171', padding: '10px 14px', borderRadius: '8px', fontSize: '0.8rem' }}>
              {error}
            </div>
          )}

          <div>
            <label htmlFor="salemodal-1" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', display: 'block', marginBottom: '4px' }}>
              Nome do Cliente *
            </label>
            <input id="salemodal-1"
              type="text"
              required
              value={leadName}
              onChange={(e) => setLeadName(e.target.value)}
              placeholder="Ex: Dra. Mariana Costa"
              style={{ width: '100%', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid var(--border-subtle)', borderRadius: '8px', padding: '8px 12px', color: 'var(--white)', fontSize: '0.85rem' }}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label htmlFor="salemodal-2" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', display: 'block', marginBottom: '4px' }}>
                E-mail *
              </label>
              <input id="salemodal-2"
                type="email"
                required
                value={leadEmail}
                onChange={(e) => setLeadEmail(e.target.value)}
                placeholder="mariana@exemplo.com"
                style={{ width: '100%', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid var(--border-subtle)', borderRadius: '8px', padding: '8px 12px', color: 'var(--white)', fontSize: '0.85rem' }}
              />
            </div>
            <div>
              <label htmlFor="salemodal-3" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', display: 'block', marginBottom: '4px' }}>
                Telefone / WhatsApp
              </label>
              <input id="salemodal-3"
                type="text"
                value={leadPhone}
                onChange={(e) => setLeadPhone(e.target.value)}
                placeholder="+55 11 98888-7777"
                style={{ width: '100%', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid var(--border-subtle)', borderRadius: '8px', padding: '8px 12px', color: 'var(--white)', fontSize: '0.85rem' }}
              />
            </div>
          </div>

          <div>
            <label htmlFor="salemodal-4" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', display: 'block', marginBottom: '4px' }}>
              Produto / Serviço *
            </label>
            <input id="salemodal-4"
              type="text"
              required
              value={productName}
              onChange={(e) => setProductName(e.target.value)}
              placeholder="Ex: Programa Primeira Página (PPP)"
              style={{ width: '100%', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid var(--border-subtle)', borderRadius: '8px', padding: '8px 12px', color: 'var(--white)', fontSize: '0.85rem' }}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label htmlFor="salemodal-5" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', display: 'block', marginBottom: '4px' }}>
                Valor Total (R$) *
              </label>
              <input id="salemodal-5"
                type="text"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="997,00"
                style={{ width: '100%', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid var(--border-subtle)', borderRadius: '8px', padding: '8px 12px', color: 'var(--white)', fontSize: '0.85rem' }}
              />
            </div>
            <div>
              <label htmlFor="salemodal-6" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', display: 'block', marginBottom: '4px' }}>
                Canal / Plataforma
              </label>
              <select id="salemodal-6"
                value={platform}
                onChange={(e) => setPlatform(e.target.value as any)}
                style={{ width: '100%', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid var(--border-subtle)', borderRadius: '8px', padding: '8px 12px', color: 'var(--white)', fontSize: '0.85rem' }}
              >
                <option value="GENERIC">Balcão / PIX Direto</option>
                <option value="KIWIFY">Kiwify</option>
                <option value="HOTMART">Hotmart</option>
                <option value="EDUZZ">Eduzz</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="salemodal-7" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', display: 'block', marginBottom: '4px' }}>
              Status do Pagamento
            </label>
            <select id="salemodal-7"
              value={status}
              onChange={(e) => setStatus(e.target.value as any)}
              style={{ width: '100%', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid var(--border-subtle)', borderRadius: '8px', padding: '8px 12px', color: 'var(--white)', fontSize: '0.85rem' }}
            >
              <option value="CONFIRMED">🟢 Aprovado / Pago</option>
              <option value="PENDING">🟡 Pendente (Aguardando PIX)</option>
            </select>
          </div>

          <div style={{ paddingTop: '14px', borderTop: '1px solid var(--border-subtle)', display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
            <button type="button" onClick={onClose} className="btn btn-secondary" style={{ padding: '8px 16px', fontSize: '0.82rem' }}>
              Cancelar
            </button>
            <button type="submit" disabled={isSaving} className="btn btn-primary" style={{ padding: '8px 20px', fontSize: '0.82rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Check size={16} />
              {isSaving ? 'Registrando...' : 'Confirmar Venda'}
            </button>
          </div>
        </form>
    </Modal>
  );
}
