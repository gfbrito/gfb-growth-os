import React, { useState, useEffect, useRef } from 'react';
import { User, Mail, Phone, Calendar, MapPin, Tag, Plus, Check, Flame, Settings } from 'lucide-react';
import { Modal } from './organic/ui/Modal';
import type { Lead } from '../types/crm';
import { Button } from './ui/Button';
import { Field } from './ui/Field';

interface LeadFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (leadData: Partial<Lead>) => Promise<void>;
  lead?: Lead | null;
  clientId?: string;
}

export function LeadFormModal({ isOpen, onClose, onSave, lead, clientId = '' }: LeadFormModalProps) {
  const isEditing = Boolean(lead);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [secondaryEmails, setSecondaryEmails] = useState<string[]>([]);
  const [secEmailInput, setSecEmailInput] = useState('');
  const [phone, setPhone] = useState('');
  const [cpf, setCpf] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [temperature, setTemperature] = useState<'HOT' | 'WARM' | 'COLD' | 'INACTIVE'>('WARM');
  const [stage, setStage] = useState<'LEAD' | 'BUYER' | 'RECURRING' | 'VIP'>('LEAD');
  const [origin, setOrigin] = useState<'ORGANIC' | 'ADS' | 'INDICATION' | 'IMPORT' | 'MANUAL'>('MANUAL');
  const [whatsappOptOut, setWhatsappOptOut] = useState(false);

  // Address
  const [street, setStreet] = useState('');
  const [number, setNumber] = useState('');
  const [complement, setComplement] = useState('');
  const [neighborhood, setNeighborhood] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [zipCode, setZipCode] = useState('');

  // Tags
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');

  // Custom Fields
  const [instagram, setInstagram] = useState('');
  const [nicho, setNicho] = useState('');
  const [faturamento, setFaturamento] = useState('');

  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  // O erro (ex.: 409 de lead duplicado) fica no topo do formulário: rola até ele para não ficar fora da área visível
  useEffect(() => {
    if (errorMessage) errorRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [errorMessage]);

  useEffect(() => {
    if (lead) {
      setName(lead.name || '');
      setEmail(lead.email || '');
      setSecondaryEmails(lead.secondaryEmails || []);
      setPhone(lead.phone || '');
      setCpf(lead.cpf || '');
      setBirthDate(lead.birthDate || '');
      setTemperature(lead.temperature || 'WARM');
      setStage(lead.stage || 'LEAD');
      setOrigin(lead.origin || 'MANUAL');
      setWhatsappOptOut(Boolean(lead.whatsappOptOut));

      setStreet(lead.address?.street || '');
      setNumber(lead.address?.number || '');
      setComplement(lead.address?.complement || '');
      setNeighborhood(lead.address?.neighborhood || '');
      setCity(lead.address?.city || '');
      setState(lead.address?.state || '');
      setZipCode(lead.address?.zipCode || '');

      setTags(lead.tags || []);
      setInstagram(String(lead.customFields?.instagram || ''));
      setNicho(String(lead.customFields?.nicho || ''));
      setFaturamento(String(lead.customFields?.faturamento || ''));
    } else {
      setName('');
      setEmail('');
      setSecondaryEmails([]);
      setPhone('');
      setCpf('');
      setBirthDate('');
      setTemperature('WARM');
      setStage('LEAD');
      setOrigin('MANUAL');
      setWhatsappOptOut(false);

      setStreet('');
      setNumber('');
      setComplement('');
      setNeighborhood('');
      setCity('');
      setState('');
      setZipCode('');

      setTags([]);
      setInstagram('');
      setNicho('');
      setFaturamento('');
    }
    setErrorMessage(null);
  }, [lead, isOpen]);

  if (!isOpen) return null;

  const handleAddTag = () => {
    if (!tagInput.trim()) return;
    if (!tags.includes(tagInput.trim())) {
      setTags([...tags, tagInput.trim()]);
    }
    setTagInput('');
  };

  const handleRemoveTag = (t: string) => {
    setTags(tags.filter((item) => item !== t));
  };

  const handleAddSecondaryEmail = () => {
    if (!secEmailInput.trim()) return;
    if (!secondaryEmails.includes(secEmailInput.trim())) {
      setSecondaryEmails([...secondaryEmails, secEmailInput.trim()]);
    }
    setSecEmailInput('');
  };

  const handleRemoveSecondaryEmail = (em: string) => {
    setSecondaryEmails(secondaryEmails.filter((item) => item !== em));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !email.trim() || !phone.trim()) {
      setErrorMessage('Por favor, preencha os campos obrigatórios (Nome, E-mail e Telefone).');
      return;
    }

    setIsSaving(true);
    setErrorMessage(null);

    const payload: Partial<Lead> = {
      clientId,
      name: name.trim(),
      email: email.trim(),
      secondaryEmails,
      phone: phone.trim(),
      cpf: cpf.trim() || undefined,
      birthDate: birthDate.trim() || undefined,
      temperature,
      stage,
      origin,
      whatsappOptOut,
      tags,
      address: {
        street: street.trim() || undefined,
        number: number.trim() || undefined,
        complement: complement.trim() || undefined,
        neighborhood: neighborhood.trim() || undefined,
        city: city.trim() || undefined,
        state: state.trim().toUpperCase() || undefined,
        zipCode: zipCode.trim() || undefined,
      },
      customFields: {
        instagram: instagram.trim(),
        nicho: nicho.trim(),
        faturamento: faturamento.trim(),
      },
    };

    try {
      await onSave(payload);
      onClose();
    } catch (err: any) {
      setErrorMessage(err.message || 'Erro ao salvar lead.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Modal open={isOpen} onClose={onClose} title={isEditing ? 'Editar Lead' : 'Novo Lead do CRM'} description={isEditing ? `Atualizando informações de ${lead?.name}` : 'Cadastre um novo contato na esteira de qualificação e vendas'} size="xl">
        <form onSubmit={handleSubmit} style={{ overflowY: 'auto', padding: 'var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
          {errorMessage && (
            <div
              role="alert"
              ref={errorRef}
              style={{
                background: 'rgba(239, 68, 68, 0.1)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                color: '#f87171',
                padding: '10px 14px',
                borderRadius: 'var(--radius-md)',
                fontSize: 'var(--fs-md)',
              }}
            >
              {errorMessage}
            </div>
          )}

          {/* Section 1: Dados Principais */}
          <div>
            <h4 style={{ fontSize: 'var(--fs-base)', fontWeight: 700, color: 'var(--accent-cyan)', marginBottom: 'var(--space-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <User size={16} /> Dados Principais
            </h4>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 'var(--space-4)' }}>
              <Field label="Nome Completo *">
                <input id="leadformmo-1"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ex: Dra. Camila Ribeiro"
                  className="gfb-input"
                />
              </Field>

              <Field label="E-mail Principal *">
                <input id="leadformmo-2"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="camila@exemplo.com"
                  className="gfb-input"
                />
              </Field>

              <Field label="WhatsApp E.164 *">
                <input id="leadformmo-3"
                  type="text"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+55 11 98765-4321"
                  className="gfb-input"
                />
              </Field>

              <Field label="CPF">
                <input id="leadformmo-4"
                  type="text"
                  value={cpf}
                  onChange={(e) => setCpf(e.target.value)}
                  placeholder="000.000.000-00"
                  className="gfb-input"
                />
              </Field>

              <Field label="Data de Nascimento (YYYY-MM-DD)">
                <input id="leadformmo-5"
                  type="date"
                  value={birthDate}
                  onChange={(e) => setBirthDate(e.target.value)}
                  className="gfb-input"
                />
              </Field>

              <Field label="Origem do Contato">
                <select id="leadformmo-6"
                  value={origin}
                  onChange={(e) => setOrigin(e.target.value as any)}
                  className="gfb-input"
                >
                  <option value="MANUAL">Manual / Balcão</option>
                  <option value="ADS">Anúncios (Meta / Google)</option>
                  <option value="ORGANIC">Orgânico (Instagram / YouTube)</option>
                  <option value="INDICATION">Indicação</option>
                  <option value="IMPORT">Importação CSV</option>
                </select>
              </Field>
            </div>

            {/* E-mails Secundários */}
            <div style={{ marginTop: 'var(--space-3)' }}>
              <label style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', display: 'block', marginBottom: 'var(--space-1)' }}>
                E-mails Secundários
              </label>
              <div style={{ display: 'flex', gap: 'var(--space-2)', marginBottom: 'var(--space-2)' }}>
                <input
                  type="email"
                  value={secEmailInput}
                  onChange={(e) => setSecEmailInput(e.target.value)}
                  placeholder="Adicionar e-mail alternativo..."
                  style={{ flex: 1 }}
                />
                <Button
                  type="button"
                  onClick={handleAddSecondaryEmail}
                  size="sm"
                >
                  <Plus size={14} /> Adicionar
                </Button>
              </div>
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                {secondaryEmails.map((em) => (
                  <span
                    key={em}
                    className="badge badge-cyan"
                    style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)', fontSize: 'var(--fs-xs)' }}
                  >
                    {em}
                    <button
                      type="button"
                      onClick={() => handleRemoveSecondaryEmail(em)}
                      style={{ background: 'none', border: 'none', color: 'var(--white)', cursor: 'pointer', padding: 0 }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>
          </div>

          {/* Section 2: Temperatura & Qualificação */}
          <div style={{ paddingTop: '14px', borderTop: '1px solid var(--border-subtle)' }}>
            <h4 style={{ fontSize: 'var(--fs-base)', fontWeight: 700, color: 'var(--accent-green)', marginBottom: 'var(--space-3)' }}>
              <Flame size={16} aria-hidden="true" style={{ verticalAlign: '-2px' }} /> Temperatura & Estágio no Funil
            </h4>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 'var(--space-4)' }}>
              <Field label="Temperatura">
                <select id="leadformmo-7"
                  value={temperature}
                  onChange={(e) => setTemperature(e.target.value as any)}
                  className="gfb-input"
                >
                  <option value="HOT">🔥 Quente</option>
                  <option value="WARM">⚡ Morno</option>
                  <option value="COLD">❄️ Frio</option>
                  <option value="INACTIVE">Inativo</option>
                </select>
              </Field>

              <Field label="Estágio">
                <select id="leadformmo-8"
                  value={stage}
                  onChange={(e) => setStage(e.target.value as any)}
                  className="gfb-input"
                >
                  <option value="LEAD">Lead</option>
                  <option value="BUYER">Comprador</option>
                  <option value="RECURRING">Recorrente</option>
                  <option value="VIP">VIP</option>
                </select>
              </Field>

              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginTop: 'var(--space-5)' }}>
                <input
                  type="checkbox"
                  id="optout"
                  checked={whatsappOptOut}
                  onChange={(e) => setWhatsappOptOut(e.target.checked)}
                  style={{ width: '16px', height: '16px', accentColor: 'var(--accent-rose)' }}
                />
                <label htmlFor="optout" style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', cursor: 'pointer' }}>
                  Solicitou Opt-out do WhatsApp (Não enviar disparos)
                </label>
              </div>
            </div>

            {/* Tags */}
            <div style={{ marginTop: '14px' }}>
              <label style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', display: 'block', marginBottom: 'var(--space-1)' }}>
                Tags de Segmentação
              </label>
              <div style={{ display: 'flex', gap: 'var(--space-2)', marginBottom: 'var(--space-2)' }}>
                <input
                  type="text"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddTag();
                    }
                  }}
                  placeholder="Digite uma tag e pressione Adicionar..."
                  style={{ flex: 1 }}
                />
                <Button
                  type="button"
                  onClick={handleAddTag}
                  size="sm"
                >
                  <Plus size={14} /> Tag
                </Button>
              </div>
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                {tags.map((t) => (
                  <span
                    key={t}
                    className="badge badge-green"
                    style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)', fontSize: 'var(--fs-xs)' }}
                  >
                    #{t}
                    <button
                      type="button"
                      onClick={() => handleRemoveTag(t)}
                      style={{ background: 'none', border: 'none', color: 'var(--white)', cursor: 'pointer', padding: 0 }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>
          </div>

          {/* Section 3: Endereço */}
          <div style={{ paddingTop: '14px', borderTop: '1px solid var(--border-subtle)' }}>
            <h4 style={{ fontSize: 'var(--fs-base)', fontWeight: 700, color: 'var(--accent-purple)', marginBottom: 'var(--space-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <MapPin size={16} /> Endereço Completo
            </h4>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 'var(--space-3)' }}>
              <Field label="CEP">
                <input id="leadformmo-9"
                  type="text"
                  value={zipCode}
                  onChange={(e) => setZipCode(e.target.value)}
                  placeholder="00000-000"
                  className="gfb-input"
                />
              </Field>

              <div style={{ gridColumn: 'span 2' }}>
                <label htmlFor="leadformmo-10" className="gfb-field__label">
                  Logradouro / Rua
                </label>
                <input id="leadformmo-10"
                  type="text"
                  value={street}
                  onChange={(e) => setStreet(e.target.value)}
                  placeholder="Av. Paulista"
                  className="gfb-input"
                />
              </div>

              <Field label="Número">
                <input id="leadformmo-11"
                  type="text"
                  value={number}
                  onChange={(e) => setNumber(e.target.value)}
                  placeholder="1000"
                  className="gfb-input"
                />
              </Field>

              <Field label="Complemento">
                <input id="leadformmo-12"
                  type="text"
                  value={complement}
                  onChange={(e) => setComplement(e.target.value)}
                  placeholder="Apto 42"
                  className="gfb-input"
                />
              </Field>

              <Field label="Bairro">
                <input id="leadformmo-13"
                  type="text"
                  value={neighborhood}
                  onChange={(e) => setNeighborhood(e.target.value)}
                  placeholder="Bela Vista"
                  className="gfb-input"
                />
              </Field>

              <Field label="Cidade">
                <input id="leadformmo-14"
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="São Paulo"
                  className="gfb-input"
                />
              </Field>

              <Field label="UF (Estado 2 Letras)">
                <input id="leadformmo-15"
                  type="text"
                  maxLength={2}
                  value={state}
                  onChange={(e) => setState(e.target.value.toUpperCase())}
                  placeholder="SP"
                  className="gfb-input"
                />
              </Field>
            </div>
          </div>

          {/* Section 4: Campos Customizados */}
          <div style={{ paddingTop: '14px', borderTop: '1px solid var(--border-subtle)' }}>
            <h4 style={{ fontSize: 'var(--fs-base)', fontWeight: 700, color: 'var(--accent-amber)', marginBottom: 'var(--space-3)' }}>
              <Settings size={16} aria-hidden="true" style={{ verticalAlign: '-2px' }} /> Campos Customizados
            </h4>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 'var(--space-3)' }}>
              <Field label="Instagram (@)">
                <input id="leadformmo-16"
                  type="text"
                  value={instagram}
                  onChange={(e) => setInstagram(e.target.value)}
                  placeholder="@perfil"
                  className="gfb-input"
                />
              </Field>

              <Field label="Especialidade / Nicho">
                <input id="leadformmo-17"
                  type="text"
                  value={nicho}
                  onChange={(e) => setNicho(e.target.value)}
                  placeholder="Ex: Acupuntura Estética"
                  className="gfb-input"
                />
              </Field>

              <Field label="Faturamento Estimado">
                <input id="leadformmo-18"
                  type="text"
                  value={faturamento}
                  onChange={(e) => setFaturamento(e.target.value)}
                  placeholder="Ex: R$ 10k - 20k/mês"
                  className="gfb-input"
                />
              </Field>
            </div>
          </div>

          {/* Action buttons */}
          <div
            style={{
              paddingTop: 'var(--space-4)',
              borderTop: '1px solid var(--border-subtle)',
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 'var(--space-3)',
            }}
          >
            <Button type="button" onClick={onClose}>
              Cancelar
            </Button>
            <Button
              type="submit"
              disabled={isSaving}
              variant="primary"
              style={{ display: 'flex' }}
            >
              <Check size={16} />
              {isSaving ? 'Salvando...' : isEditing ? 'Atualizar Lead' : 'Cadastrar Lead'}
            </Button>
          </div>
        </form>
    </Modal>
  );
}
