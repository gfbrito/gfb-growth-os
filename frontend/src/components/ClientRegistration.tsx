import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  Building2,
  User,
  FileText,
  Link2,
  Target,
  ChevronRight,
  ChevronLeft,
  Save,
  Plus,
  Phone,
  Mail,
  MapPin,
  Globe,
  Calendar,
  CreditCard,
  TrendingUp,
  Shield,
  CheckCircle2,
  Check,
  AlertCircle,
  Loader2,
  X,
} from 'lucide-react';
import { ClientPixelsPanel } from './ClientPixelsPanel';
import { activateOnKey } from './ui/clickable';
import { Button } from './ui/Button';
import { Field as SharedField } from './ui/Field';
import { EncerrarCliente } from './clients/EncerrarCliente';
import { IgDiagnostico } from './clients/IgDiagnostico';
import { diagnosticoVisivel, igDiagnosticoLigado } from './clients/igDiagnostico';
import { botaoVisivel, encerrarLigado } from './clients/encerrarCliente';

/** id e aria-describedby que o Field compartilhado passa ao controle (label associado). */
type FieldControlProps = { id?: string; 'aria-describedby'?: string; 'aria-label'?: string };

function InstagramIcon({ size = 15, color = 'currentColor' }: { size?: number; color?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
      <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
    </svg>
  );
}

// ===========================
// Types
// ===========================
type MainResultType = 'compras' | 'leads' | 'mensagens' | 'cadastros' | 'cliques' | 'alcance' | 'faturamento' | 'seguidores';

interface GoalProduct {
  id: string;
  name: string;
  /** Trecho procurado no nome da campanha. */
  match: string;
  targetCostCents: number | null;
}

const MAX_GOAL_PRODUCTS = 10;

const MAIN_RESULT_OPTIONS: { value: MainResultType | ''; label: string }[] = [
  { value: '', label: 'Automático (pela campanha com mais investimento)' },
  { value: 'compras', label: 'Compras' },
  { value: 'leads', label: 'Leads' },
  { value: 'mensagens', label: 'Conversas no WhatsApp/Direct' },
  { value: 'cadastros', label: 'Cadastros' },
  { value: 'cliques', label: 'Cliques no link' },
  { value: 'alcance', label: 'Alcance' },
  { value: 'faturamento', label: 'Faturamento (ROAS)' },
  { value: 'seguidores', label: 'Seguidores no Instagram' },
];

const TARGET_COST_LABEL: Record<MainResultType | '', string> = {
  '': 'Custo-meta por resultado',
  compras: 'Custo-meta por compra',
  leads: 'Custo-meta por lead',
  mensagens: 'Custo-meta por conversa',
  cadastros: 'Custo-meta por cadastro',
  cliques: 'Custo-meta por clique',
  alcance: 'Custo-meta por mil alcançadas',
  faturamento: 'Custo-meta por compra',
  seguidores: 'Custo-meta por resultado',
};

function isMainResultType(v: unknown): v is MainResultType {
  return typeof v === 'string' && MAIN_RESULT_OPTIONS.some((o) => o.value !== '' && o.value === v);
}

function newProductId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch { /* contexto sem crypto seguro */ }
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Normaliza o que veio do servidor (aceita lixo sem quebrar o formulário). */
function parseGoalProducts(raw: unknown): GoalProduct[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object')
    .slice(0, MAX_GOAL_PRODUCTS)
    .map((p) => ({
      id: typeof p.id === 'string' && p.id ? p.id : newProductId(),
      name: typeof p.name === 'string' ? p.name : '',
      match: typeof p.match === 'string' ? p.match : '',
      targetCostCents: typeof p.targetCostCents === 'number' && p.targetCostCents > 0 ? Math.round(p.targetCostCents) : null,
    }));
}

interface ClientFormData {
  // Tab 1: Dados cadastrais
  name: string;
  tradeName: string;
  documentType: 'CPF' | 'CNPJ';
  document: string;
  contactName: string;
  contactRole: string;
  whatsapp: string;
  email: string;
  phone: string;
  addressStreet: string;
  addressNumber: string;
  addressComplement: string;
  addressNeighborhood: string;
  addressCity: string;
  addressState: string;
  addressZip: string;
  segment: string;
  website: string;
  instagramHandle: string;
  businessType: string;
  status: string;
  managerId: string;
  origin: string;
  relationshipStartDate: string;

  // Tab 2: Contrato e financeiro
  contractTotalCents: number;
  billingType: string;
  billingDueDay: number;
  paymentMethod: string;
  billingEmail: string;
  billingNotes: string;
  contractStartDate: string;
  contractEndDate: string;
  contractDurationMonths: number | '';
  autoRenew: boolean;
  adjustmentIndex: string;
  adjustmentDate: string;
  contractSignatureStatus: string;
  cancellationReason: string;
  adBudgetCents: number;
  adBudgetPayer: string;

  // Tab 3: Integrations (meta token)
  /** Só guarda um token NOVO digitado; o token salvo nunca vem do servidor. */
  metaToken: string;
  metaTokenValid: boolean;
  hasMetaToken?: boolean;
  metaTokenLast4?: string | null;
  metaBusinessId?: string;
  metaPageId?: string;
  metaPageName?: string;
  metaIgAccountId?: string;
  selectedAdAccountIds: string[];
  selectedAdAccounts: Array<{
    id: string;
    accountId: string;
    name: string;
    currency?: string;
    accountStatus?: number;
  }>;
  selectedInstagramIds: string[];
  selectedInstagramAccounts: Array<{
    id: string;
    username: string;
    name?: string;
    pageName?: string;
    profilePictureUrl?: string;
  }>;

  // Tab 4: Metas
  mainObjective: string;
  monthlyLeadsGoal: number | '';
  /** '' = automático (a campanha com mais investimento decide). */
  mainResultType: MainResultType | '';
  /** Custo-meta do resultado principal (o antigo "CPL alvo"). */
  targetCplCents: number | '';
  /** Produtos do infoprodutor: campanhas com o trecho no nome contam para o produto. */
  goalProducts: GoalProduct[];
  monthlyFollowersGoal: number | '';
  targetRoas: number | '';
  monthlyRevenueGoalCents: number;
  ltvCents: number | '';
  reportFrequency: string;
  reportChannel: string;
  internalNotes: string;
}

const DEFAULT_FORM: ClientFormData = {
  name: '',
  tradeName: '',
  documentType: 'CPF',
  document: '',
  contactName: '',
  contactRole: '',
  whatsapp: '',
  email: '',
  phone: '',
  addressStreet: '',
  addressNumber: '',
  addressComplement: '',
  addressNeighborhood: '',
  addressCity: '',
  addressState: '',
  addressZip: '',
  segment: '',
  website: '',
  instagramHandle: '',
  businessType: 'INFOPRODUTOR',
  status: 'ONBOARDING',
  managerId: '',
  origin: '',
  relationshipStartDate: '',
  contractTotalCents: 0,
  billingType: 'MENSAL',
  billingDueDay: 10,
  paymentMethod: 'PIX',
  billingEmail: '',
  billingNotes: '',
  contractStartDate: '',
  contractEndDate: '',
  contractDurationMonths: '',
  autoRenew: true,
  adjustmentIndex: '',
  adjustmentDate: '',
  contractSignatureStatus: 'RASCUNHO',
  cancellationReason: '',
  adBudgetCents: 0,
  adBudgetPayer: 'CLIENTE',
  metaToken: '',
  metaTokenValid: false,
  metaBusinessId: '',
  metaPageId: '',
  metaPageName: '',
  metaIgAccountId: '',
  selectedAdAccountIds: [],
  selectedAdAccounts: [],
  selectedInstagramIds: [],
  selectedInstagramAccounts: [],
  mainObjective: '',
  monthlyLeadsGoal: '',
  mainResultType: '',
  targetCplCents: '',
  goalProducts: [],
  monthlyFollowersGoal: '',
  targetRoas: '',
  monthlyRevenueGoalCents: 0,
  ltvCents: '',
  reportFrequency: 'MENSAL',
  reportChannel: 'WHATSAPP',
  internalNotes: '',
};

type TabId = 'dados' | 'contrato' | 'integracoes' | 'metas';

interface TabDef {
  id: TabId;
  label: string;
  icon: React.ReactNode;
  description: string;
}

const TABS: TabDef[] = [
  { id: 'dados', label: 'Dados', icon: <User size={16} />, description: 'Informações cadastrais do cliente' },
  { id: 'contrato', label: 'Contrato', icon: <FileText size={16} />, description: 'Financeiro e termos contratuais' },
  { id: 'integracoes', label: 'Integrações', icon: <Link2 size={16} />, description: 'Conexões com Meta e plataformas' },
  { id: 'metas', label: 'Metas', icon: <Target size={16} />, description: 'Objetivos e acompanhamento' },
];

const STATES = ['AC','AL','AM','AP','BA','CE','DF','ES','GO','MA','MG','MS','MT','PA','PB','PE','PI','PR','RJ','RN','RO','RR','RS','SC','SE','SP','TO'];

// ===========================
// Helpers
// ===========================
function parseCurrencyInput(value: string): number {
  const clean = value.replace(/[^\d,]/g, '').replace(',', '.');
  const num = parseFloat(clean);
  return isNaN(num) ? 0 : Math.round(num * 100);
}

function formatCpfCnpj(value: string, type: 'CPF' | 'CNPJ'): string {
  const digits = value.replace(/\D/g, '');
  if (type === 'CPF') {
    return digits
      .replace(/(\d{3})(\d)/, '$1.$2')
      .replace(/(\d{3})(\d)/, '$1.$2')
      .replace(/(\d{3})(\d{1,2})$/, '$1-$2')
      .substring(0, 14);
  }
  return digits
    .replace(/(\d{2})(\d)/, '$1.$2')
    .replace(/(\d{3})(\d)/, '$1.$2')
    .replace(/(\d{3})(\d)/, '$1/$2')
    .replace(/(\d{4})(\d{1,2})$/, '$1-$2')
    .substring(0, 18);
}

function formatPhone(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (digits.length <= 10) {
    return digits
      .replace(/(\d{2})(\d)/, '($1) $2')
      .replace(/(\d{4})(\d)/, '$1-$2')
      .substring(0, 14);
  }
  return digits
    .replace(/(\d{2})(\d)/, '($1) $2')
    .replace(/(\d{5})(\d)/, '$1-$2')
    .substring(0, 15);
}

function formatCep(value: string): string {
  return value
    .replace(/\D/g, '')
    .replace(/(\d{5})(\d)/, '$1-$2')
    .substring(0, 9);
}

// ===========================
// Styled Components
// ===========================
// Campos usam a regra única do index.css (.gfb-input); o select mantém só a seta própria.
const selectArrow: React.CSSProperties = {
  appearance: 'none' as const,
  backgroundImage: `url("data:image/svg+xml,%3csvg xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 20 20'%3e%3cpath stroke='%2364748B' stroke-linecap='round' stroke-linejoin='round' stroke-width='1.5' d='M6 8l4 4 4-4'/%3e%3c/svg%3e")`,
  backgroundPosition: 'right 10px center',
  backgroundRepeat: 'no-repeat',
  backgroundSize: '18px 18px',
  paddingRight: '36px',
  cursor: 'pointer',
};

// ===========================
// Field Components
// ===========================
function Field({
  label,
  required,
  children,
  hint,
  span,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
  hint?: string;
  span?: number;
}) {
  return (
    <SharedField
      label={<>{label}{required && <span style={{ color: '#F43F5E', marginLeft: '3px' }}>*</span>}</>}
      hint={hint}
      style={span ? { gridColumn: `span ${span}` } : undefined}
    >
      {children}
    </SharedField>
  );
}

function TextInput({
  value,
  onChange,
  placeholder,
  type = 'text',
  icon,
  disabled,
  maxLength,
  ...aria
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  icon?: React.ReactNode;
  disabled?: boolean;
  maxLength?: number;
} & FieldControlProps) {
  return (
    <div style={{ position: 'relative' }}>
      {icon && (
        <div
          style={{
            position: 'absolute',
            left: '12px',
            top: '50%',
            transform: 'translateY(-50%)',
            color: '#475569',
            pointerEvents: 'none',
          }}
        >
          {icon}
        </div>
      )}
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        maxLength={maxLength}
        {...aria}
        className="gfb-input"
        style={icon ? { paddingLeft: '38px' } : undefined}
      />
    </div>
  );
}

function SelectInput({
  value,
  onChange,
  options,
  disabled,
  ...aria
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  disabled?: boolean;
} & FieldControlProps) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      {...aria}
      className="gfb-input"
      style={selectArrow}
    >
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  );
}

function TextArea({
  value,
  onChange,
  placeholder,
  rows = 3,
  ...aria
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  rows?: number;
} & FieldControlProps) {
  return (
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      rows={rows}
      {...aria}
      className="gfb-input"
      style={{
        resize: 'vertical' as const,
        minHeight: `${rows * 24 + 20}px`,
      }}
    />
  );
}

function Toggle({
  value,
  onChange,
  label,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!value)}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 'var(--space-3)',
        background: 'transparent',
        border: 'none',
        cursor: 'pointer',
        padding: 'var(--space-2) 0',
        color: '#F8FAFC',
        fontSize: 'var(--fs-base)',
      }}
    >
      <div
        style={{
          width: '40px',
          height: '22px',
          borderRadius: '11px',
          background: value ? 'var(--accent-green)' : '#1E293B',
          border: `1px solid ${value ? 'var(--accent-green)' : 'rgba(255,255,255,0.15)'}`,
          position: 'relative',
          transition: 'all 0.2s ease',
        }}
      >
        <div
          style={{
            width: '16px',
            height: '16px',
            borderRadius: '50%',
            background: 'var(--white)',
            position: 'absolute',
            top: '2px',
            left: value ? '20px' : '2px',
            transition: 'left 0.2s ease',
            boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
          }}
        />
      </div>
      <span style={{ fontWeight: 500 }}>{label}</span>
    </button>
  );
}

function CurrencyInput({
  value,
  onChange,
  placeholder,
  ...aria
}: {
  value: number;
  onChange: (cents: number) => void;
  placeholder?: string;
} & FieldControlProps) {
  const [displayVal, setDisplayVal] = useState(value > 0 ? (value / 100).toFixed(2).replace('.', ',') : '');
  return (
    <div style={{ position: 'relative' }}>
      <div
        style={{
          position: 'absolute',
          left: '12px',
          top: '50%',
          transform: 'translateY(-50%)',
          color: '#475569',
          fontSize: 'var(--fs-base)',
          fontWeight: 600,
          pointerEvents: 'none',
        }}
      >
        R$
      </div>
      <input
        type="text"
        value={displayVal}
        onChange={(e) => {
          const raw = e.target.value.replace(/[^\d,]/g, '');
          setDisplayVal(raw);
          onChange(parseCurrencyInput(raw));
        }}
        placeholder={placeholder || '0,00'}
        onBlur={() => {
          if (value > 0) {
            setDisplayVal((value / 100).toFixed(2).replace('.', ','));
          }
        }}
        {...aria}
        className="gfb-input"
        style={{ paddingLeft: '42px' }}
      />
    </div>
  );
}

// ===========================
// Section Component
// ===========================
function Section({
  title,
  icon,
  children,
  description,
}: {
  title: string;
  icon: React.ReactNode;
  children: React.ReactNode;
  description?: string;
}) {
  return (
    <div style={{ marginBottom: 'var(--space-7)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginBottom: '6px' }}>
        <div
          style={{
            width: '28px',
            height: '28px',
            borderRadius: 'var(--radius-sm)',
            background: 'rgba(16, 185, 129, 0.1)',
            border: '1px solid rgba(16, 185, 129, 0.2)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--accent-green)',
          }}
        >
          {icon}
        </div>
        <h3 style={{ fontSize: 'var(--fs-lg)', fontWeight: 700, color: '#F1F5F9', margin: 0 }}>
          {title}
        </h3>
      </div>
      {description && (
        <p style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', margin: '0 0 16px 38px' }}>
          {description}
        </p>
      )}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 260px), 1fr))',
          gap: 'var(--space-4)',
          marginLeft: '38px',
        }}
      >
        {children}
      </div>
    </div>
  );
}

// ===========================
// Tab Content Components
// ===========================
function TabDados({
  form,
  setForm,
}: {
  form: ClientFormData;
  setForm: React.Dispatch<React.SetStateAction<ClientFormData>>;
}) {
  const updateField = useCallback(
    <K extends keyof ClientFormData>(key: K, value: ClientFormData[K]) => {
      setForm((prev) => ({ ...prev, [key]: value }));
    },
    [setForm]
  );

  return (
    <>
      <Section title="Identificação" icon={<Building2 size={14} />} description="Dados fundamentais para cadastro e emissão de NF">
        <Field label="Nome / Razão Social" required>
          <TextInput
            value={form.name}
            onChange={(v) => updateField('name', v)}
            placeholder="Ex: GFB Digital Marketing Ltda"
            icon={<Building2 size={16} />}
          />
        </Field>
        <Field label="Nome Fantasia">
          <TextInput
            value={form.tradeName}
            onChange={(v) => updateField('tradeName', v)}
            placeholder="Ex: GFB Digital"
          />
        </Field>
        <Field label="Tipo de Documento">
          <SelectInput
            value={form.documentType}
            onChange={(v) => updateField('documentType', v as 'CPF' | 'CNPJ')}
            options={[
              { value: 'CPF', label: 'CPF — Pessoa Física' },
              { value: 'CNPJ', label: 'CNPJ — Pessoa Jurídica' },
            ]}
          />
        </Field>
        <Field label={form.documentType === 'CPF' ? 'CPF' : 'CNPJ'}>
          <TextInput
            value={form.document}
            onChange={(v) => updateField('document', formatCpfCnpj(v, form.documentType))}
            placeholder={form.documentType === 'CPF' ? '000.000.000-00' : '00.000.000/0000-00'}
            maxLength={form.documentType === 'CPF' ? 14 : 18}
          />
        </Field>
      </Section>

      <Section title="Contato" icon={<Phone size={14} />} description="Responsável e canais de comunicação">
        <Field label="Responsável / Contato">
          <TextInput
            value={form.contactName}
            onChange={(v) => updateField('contactName', v)}
            placeholder="Nome do responsável"
            icon={<User size={16} />}
          />
        </Field>
        <Field label="Cargo">
          <TextInput
            value={form.contactRole}
            onChange={(v) => updateField('contactRole', v)}
            placeholder="Ex: Sócio, CEO, Marketing"
          />
        </Field>
        <Field label="WhatsApp" required>
          <TextInput
            value={form.whatsapp}
            onChange={(v) => updateField('whatsapp', formatPhone(v))}
            placeholder="(00) 00000-0000"
            icon={<Phone size={16} />}
          />
        </Field>
        <Field label="E-mail">
          <TextInput
            value={form.email}
            onChange={(v) => updateField('email', v)}
            placeholder="contato@empresa.com"
            type="email"
            icon={<Mail size={16} />}
          />
        </Field>
        <Field label="Telefone fixo">
          <TextInput
            value={form.phone}
            onChange={(v) => updateField('phone', formatPhone(v))}
            placeholder="(00) 0000-0000"
          />
        </Field>
      </Section>

      <Section title="Endereço" icon={<MapPin size={14} />} description="Usado para NF e contrato">
        <Field label="CEP">
          <TextInput
            value={form.addressZip}
            onChange={(v) => updateField('addressZip', formatCep(v))}
            placeholder="00000-000"
          />
        </Field>
        <Field label="Rua / Logradouro" span={2}>
          <TextInput
            value={form.addressStreet}
            onChange={(v) => updateField('addressStreet', v)}
            placeholder="Av. Paulista"
          />
        </Field>
        <Field label="Número">
          <TextInput
            value={form.addressNumber}
            onChange={(v) => updateField('addressNumber', v)}
            placeholder="1000"
          />
        </Field>
        <Field label="Complemento">
          <TextInput
            value={form.addressComplement}
            onChange={(v) => updateField('addressComplement', v)}
            placeholder="Sala 301"
          />
        </Field>
        <Field label="Bairro">
          <TextInput
            value={form.addressNeighborhood}
            onChange={(v) => updateField('addressNeighborhood', v)}
            placeholder="Bela Vista"
          />
        </Field>
        <Field label="Cidade">
          <TextInput
            value={form.addressCity}
            onChange={(v) => updateField('addressCity', v)}
            placeholder="São Paulo"
          />
        </Field>
        <Field label="Estado">
          <SelectInput
            value={form.addressState}
            onChange={(v) => updateField('addressState', v)}
            options={[
              { value: '', label: 'Selecione...' },
              ...STATES.map((s) => ({ value: s, label: s })),
            ]}
          />
        </Field>
      </Section>

      <Section title="Perfil do cliente" icon={<Globe size={14} />} description="Segmento, presença online e classificação">
        <Field label="Segmento / Nicho">
          <TextInput
            value={form.segment}
            onChange={(v) => updateField('segment', v)}
            placeholder="Ex: Saúde, Educação, Varejo"
          />
        </Field>
        <Field label="Tipo de negócio">
          <SelectInput
            value={form.businessType}
            onChange={(v) => updateField('businessType', v)}
            options={[
              { value: 'INFOPRODUTOR', label: 'Infoprodutor' },
              { value: 'NEGOCIO_LOCAL', label: 'Negócio Local' },
              { value: 'ECOMMERCE', label: 'E-commerce' },
              { value: 'SAAS', label: 'SaaS' },
              { value: 'SERVICOS', label: 'Serviços' },
              { value: 'OUTRO', label: 'Outro' },
            ]}
          />
        </Field>
        <Field label="Site">
          <TextInput
            value={form.website}
            onChange={(v) => updateField('website', v)}
            placeholder="https://seusite.com.br"
            icon={<Globe size={16} />}
          />
        </Field>
        <Field label="Instagram">
          <TextInput
            value={form.instagramHandle}
            onChange={(v) => updateField('instagramHandle', v)}
            placeholder="@perfil"
            icon={<InstagramIcon size={16} />}
          />
        </Field>
        <Field label="Status">
          <SelectInput
            value={form.status}
            onChange={(v) => updateField('status', v)}
            options={[
              { value: 'ONBOARDING', label: 'Em onboarding' },
              { value: 'ATIVO', label: 'Ativo' },
              { value: 'PAUSADO', label: 'Pausado' },
              { value: 'CANCELADO', label: 'Cancelado' },
            ]}
          />
        </Field>
        <Field label="Origem do cliente">
          <SelectInput
            value={form.origin}
            onChange={(v) => updateField('origin', v)}
            options={[
              { value: '', label: 'Selecione...' },
              { value: 'INDICACAO', label: 'Indicação' },
              { value: 'TRAFEGO', label: 'Tráfego pago' },
              { value: 'ORGANICO', label: 'Orgânico' },
              { value: 'PROSPECCAO', label: 'Prospecção ativa' },
              { value: 'PARCEIRO', label: 'Parceiro' },
              { value: 'OUTRO', label: 'Outro' },
            ]}
          />
        </Field>
        <Field label="Data de início do relacionamento">
          <TextInput
            value={form.relationshipStartDate}
            onChange={(v) => updateField('relationshipStartDate', v)}
            type="date"
            icon={<Calendar size={16} />}
          />
        </Field>
      </Section>
    </>
  );
}

function TabContrato({
  form,
  setForm,
  encerrar,
}: {
  form: ClientFormData;
  setForm: React.Dispatch<React.SetStateAction<ClientFormData>>;
  encerrar?: React.ReactNode;
}) {
  const updateField = useCallback(
    <K extends keyof ClientFormData>(key: K, value: ClientFormData[K]) => {
      setForm((prev) => ({ ...prev, [key]: value }));
    },
    [setForm]
  );

  return (
    <>
      <Section title="Valores e cobrança" icon={<CreditCard size={14} />} description="Configurações financeiras do contrato">
        <Field label="Valor total do contrato">
          <CurrencyInput
            value={form.contractTotalCents}
            onChange={(v) => updateField('contractTotalCents', v)}
            placeholder="0,00"
          />
        </Field>
        <Field label="Tipo de cobrança">
          <SelectInput
            value={form.billingType}
            onChange={(v) => updateField('billingType', v)}
            options={[
              { value: 'MENSAL', label: 'Mensal fixo' },
              { value: 'UNICO', label: 'Pagamento único' },
              { value: 'RECORRENTE_VARIAVEL', label: 'Recorrente + variável' },
            ]}
          />
        </Field>
        <Field label="Dia de vencimento" hint="Dia do mês para emissão de cobrança">
          <TextInput
            value={String(form.billingDueDay)}
            onChange={(v) => {
              const n = parseInt(v, 10);
              if (!isNaN(n) && n >= 1 && n <= 31) updateField('billingDueDay', n);
              else if (v === '') updateField('billingDueDay', 1);
            }}
            type="number"
          />
        </Field>
        <Field label="Forma de pagamento">
          <SelectInput
            value={form.paymentMethod}
            onChange={(v) => updateField('paymentMethod', v)}
            options={[
              { value: 'PIX', label: 'PIX' },
              { value: 'BOLETO', label: 'Boleto bancário' },
              { value: 'CARTAO', label: 'Cartão de crédito' },
              { value: 'TRANSFERENCIA', label: 'Transferência bancária' },
            ]}
          />
        </Field>
        <Field label="E-mail de faturamento">
          <TextInput
            value={form.billingEmail}
            onChange={(v) => updateField('billingEmail', v)}
            placeholder="financeiro@empresa.com"
            icon={<Mail size={16} />}
            type="email"
          />
        </Field>
        <Field label="Observações de faturamento" span={2}>
          <TextArea
            value={form.billingNotes}
            onChange={(v) => updateField('billingNotes', v)}
            placeholder="Dados bancários, chave PIX, observações..."
            rows={2}
          />
        </Field>
      </Section>

      <Section title="Prazo e renovação" icon={<Calendar size={14} />} description="Datas do contrato e política de reajuste">
        <Field label="Início do contrato">
          <TextInput
            value={form.contractStartDate}
            onChange={(v) => updateField('contractStartDate', v)}
            type="date"
            icon={<Calendar size={16} />}
          />
        </Field>
        <Field label="Fim do contrato">
          <TextInput
            value={form.contractEndDate}
            onChange={(v) => updateField('contractEndDate', v)}
            type="date"
            icon={<Calendar size={16} />}
          />
        </Field>
        <Field label="Duração (meses)">
          <TextInput
            value={form.contractDurationMonths === '' ? '' : String(form.contractDurationMonths)}
            onChange={(v) => {
              if (v === '') updateField('contractDurationMonths', '');
              else {
                const n = parseInt(v, 10);
                if (!isNaN(n)) updateField('contractDurationMonths', n);
              }
            }}
            type="number"
            placeholder="12"
          />
        </Field>
        <Field label="Renovação automática">
          <Toggle
            value={form.autoRenew}
            onChange={(v) => updateField('autoRenew', v)}
            label={form.autoRenew ? 'Sim, renovar automaticamente' : 'Não renova automaticamente'}
          />
        </Field>
        <Field label="Índice de reajuste">
          <SelectInput
            value={form.adjustmentIndex}
            onChange={(v) => updateField('adjustmentIndex', v)}
            options={[
              { value: '', label: 'Sem reajuste' },
              { value: 'IGPM', label: 'IGP-M' },
              { value: 'IPCA', label: 'IPCA' },
              { value: 'INPC', label: 'INPC' },
              { value: 'FIXO', label: 'Percentual fixo' },
            ]}
          />
        </Field>
        <Field label="Data de reajuste">
          <TextInput
            value={form.adjustmentDate}
            onChange={(v) => updateField('adjustmentDate', v)}
            type="date"
          />
        </Field>
        <Field label="Status da assinatura">
          <SelectInput
            value={form.contractSignatureStatus}
            onChange={(v) => updateField('contractSignatureStatus', v)}
            options={[
              { value: 'RASCUNHO', label: 'Rascunho' },
              { value: 'ENVIADO', label: 'Enviado para assinatura' },
              { value: 'ASSINADO', label: 'Assinado' },
              { value: 'CANCELADO', label: 'Cancelado' },
            ]}
          />
        </Field>
      </Section>

      <Section title="Verba de anúncio" icon={<TrendingUp size={14} />} description="Investimento mensal em mídia paga">
        <Field label="Verba mensal de anúncios">
          <CurrencyInput
            value={form.adBudgetCents}
            onChange={(v) => updateField('adBudgetCents', v)}
            placeholder="0,00"
          />
        </Field>
        <Field label="Quem paga os anúncios?">
          <SelectInput
            value={form.adBudgetPayer}
            onChange={(v) => updateField('adBudgetPayer', v)}
            options={[
              { value: 'CLIENTE', label: 'Cliente paga diretamente' },
              { value: 'AGENCIA', label: 'Agência repassa' },
            ]}
          />
        </Field>
      </Section>
      {encerrar}
    </>
  );
}

/** Estado da validação do token, mantido no ClientRegistration para sobreviver à troca de aba. */
interface MetaValidationState {
  validating: boolean;
  setValidating: React.Dispatch<React.SetStateAction<boolean>>;
  validationResult: any;
  setValidationResult: React.Dispatch<React.SetStateAction<any>>;
  usedStoredToken: boolean;
  setUsedStoredToken: React.Dispatch<React.SetStateAction<boolean>>;
  /** true depois da carga automática com o token salvo (uma vez por cliente aberto). */
  autoLoaded: React.MutableRefObject<boolean>;
}

function TabIntegracoes({
  form,
  setForm,
  clientId,
  meta,
}: {
  form: ClientFormData;
  setForm: React.Dispatch<React.SetStateAction<ClientFormData>>;
  clientId?: string | null;
  meta: MetaValidationState;
}) {
  const {
    validating,
    setValidating,
    validationResult,
    setValidationResult,
    usedStoredToken,
    setUsedStoredToken,
    autoLoaded,
  } = meta;
  const typedToken = form.metaToken.trim();
  // Edição com token salvo: valida pelo servidor sem expor o token
  const canUseStoredToken = Boolean(clientId && form.hasMetaToken);
  const canValidate = Boolean(typedToken) || canUseStoredToken;

  const handleValidateToken = async () => {
    if (!canValidate) return;
    const useStored = !typedToken;
    setUsedStoredToken(useStored);
    setValidating(true);
    setValidationResult(null);

    try {
      const res = useStored
        ? await fetch(`/api/clients/${encodeURIComponent(String(clientId))}/validate-meta-token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: '' }),
          })
        : await fetch('/api/clients/validate-meta-token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: typedToken }),
          });
      const data = await res.json().catch(() => null);
      if (!data || typeof data !== 'object') {
        setValidationResult({ valid: false, error: `Erro ao validar o token (HTTP ${res.status})` });
        return;
      }
      setValidationResult(res.ok ? data : { ...data, valid: false });
      if (res.ok && data.valid) {
        setForm((prev) => ({
          ...prev,
          metaTokenValid: true,
          metaBusinessId: data.businesses?.[0]?.id || prev.metaBusinessId,
        }));
      }
    } catch {
      setValidationResult({ valid: false, error: 'Erro de conexão com o servidor' });
    } finally {
      setValidating(false);
    }
  };

  // Edição de cliente com token salvo: carrega as contas uma vez, usando o token do servidor.
  // Token vazio digitado nunca é validado automaticamente. Voltar à aba não consulta a Meta de novo.
  useEffect(() => {
    if (autoLoaded.current || !canUseStoredToken || typedToken) return;
    autoLoaded.current = true;
    handleValidateToken();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canUseStoredToken]);

  // Falha ao consultar a Meta com o token salvo: mostra as contas já vinculadas como selecionadas
  const showSavedAccounts =
    validationResult && !validationResult.valid && usedStoredToken && form.selectedInstagramAccounts.length > 0;

  // Contas de anúncios disponíveis
  const adAccounts = validationResult?.adAccounts || [];

  // Contas de Instagram disponíveis (diretas ou via páginas)
  const instagramAccounts: Array<{
    id: string;
    username: string;
    name?: string;
    pageName?: string;
  }> =
    validationResult?.instagramAccounts?.length
      ? validationResult.instagramAccounts
      : (validationResult?.pages || [])
          .filter((p: any) => p.instagram_business_account?.id)
          .map((p: any) => ({
            id: p.instagram_business_account.id,
            username: p.instagram_business_account.username || p.name,
            name: p.instagram_business_account.name || p.name,
            pageName: p.name,
          }));

  const toggleAdAccount = (acc: any) => {
    const isSelected = form.selectedAdAccountIds.includes(acc.id);
    const nextIds = isSelected
      ? form.selectedAdAccountIds.filter((id) => id !== acc.id)
      : [...form.selectedAdAccountIds, acc.id];
    const nextAccounts = isSelected
      ? form.selectedAdAccounts.filter((a) => a.id !== acc.id)
      : [
          ...form.selectedAdAccounts,
          {
            id: acc.id,
            accountId: acc.accountId || acc.account_id || acc.id,
            name: acc.name,
            currency: acc.currency,
            accountStatus: acc.accountStatus || acc.account_status,
          },
        ];
    setForm((prev) => ({
      ...prev,
      selectedAdAccountIds: nextIds,
      selectedAdAccounts: nextAccounts,
    }));
  };

  const selectAllAdAccounts = () => {
    const allIds = adAccounts.map((a: any) => a.id);
    const allAccs = adAccounts.map((acc: any) => ({
      id: acc.id,
      accountId: acc.accountId || acc.account_id || acc.id,
      name: acc.name,
      currency: acc.currency,
      accountStatus: acc.accountStatus || acc.account_status,
    }));
    setForm((prev) => ({
      ...prev,
      selectedAdAccountIds: allIds,
      selectedAdAccounts: allAccs,
    }));
  };

  const deselectAllAdAccounts = () => {
    setForm((prev) => ({
      ...prev,
      selectedAdAccountIds: [],
      selectedAdAccounts: [],
    }));
  };

  const toggleInstagram = (ig: any) => {
    const isSelected = form.selectedInstagramIds.includes(ig.id);
    const nextIds = isSelected
      ? form.selectedInstagramIds.filter((id) => id !== ig.id)
      : [...form.selectedInstagramIds, ig.id];
    const nextAccounts = isSelected
      ? form.selectedInstagramAccounts.filter((a) => a.id !== ig.id)
      : [
          ...form.selectedInstagramAccounts,
          {
            id: ig.id,
            username: ig.username,
            name: ig.name,
            pageName: ig.pageName,
          },
        ];
    setForm((prev) => ({
      ...prev,
      selectedInstagramIds: nextIds,
      selectedInstagramAccounts: nextAccounts,
    }));
  };

  const selectAllInstagrams = () => {
    const allIds = instagramAccounts.map((ig: any) => ig.id);
    setForm((prev) => ({
      ...prev,
      selectedInstagramIds: allIds,
      selectedInstagramAccounts: instagramAccounts,
    }));
  };

  const deselectAllInstagrams = () => {
    setForm((prev) => ({
      ...prev,
      selectedInstagramIds: [],
      selectedInstagramAccounts: [],
    }));
  };

  return (
    <>
      <Section
        title="Token de acesso Meta"
        icon={<Shield size={14} />}
        description="Cole o token de longa duração ou do usuário do sistema da Meta para carregar contas de anúncios e perfis"
      >
        <Field
          label="Access Token"
          span={3}
          hint="O token é verificado em tempo real diretamente na Graph API da Meta"
        >
          <div style={{ display: 'flex', gap: 'var(--space-3)' }}>
            <div style={{ flex: 1 }}>
              <TextInput
                value={form.metaToken}
                onChange={(v) => {
                  setForm((prev) => ({ ...prev, metaToken: v }));
                  setValidationResult(null);
                }}
                placeholder={
                  form.hasMetaToken
                    ? form.metaTokenLast4
                      ? `Token salvo (final ${form.metaTokenLast4}). Deixe em branco para manter.`
                      : 'Token salvo. Deixe em branco para manter.'
                    : 'EAAxxxxxxxxxxxxxxx...'
                }
                icon={<Shield size={16} />}
              />
            </div>
            <Button variant="primary"
              type="button"
              onClick={handleValidateToken}
              disabled={validating || !canValidate}
              style={{ whiteSpace: 'nowrap' }}
            >
              {validating ? (
                <>
                  <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} />
                  Consultando Meta...
                </>
              ) : (
                <>
                  <CheckCircle2 size={14} />
                  {validationResult?.valid ? 'Atualizar Ativos' : 'Validar Token'}
                </>
              )}
            </Button>
          </div>
        </Field>
      </Section>

      {/* Validation results / Asset selector */}
      {validationResult && (
        <div style={{ marginLeft: '38px', marginBottom: 'var(--space-6)' }}>
          {validationResult.valid ? (
            <div
              style={{
                background: 'rgba(16, 185, 129, 0.04)',
                border: '1px solid rgba(16, 185, 129, 0.2)',
                borderRadius: 'var(--radius-lg)',
                padding: 'var(--space-6)',
              }}
            >
              {/* Header Status */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  paddingBottom: 'var(--space-4)',
                  borderBottom: '1px solid rgba(255,255,255,0.06)',
                  marginBottom: 'var(--space-5)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                  <div
                    style={{
                      width: '32px',
                      height: '32px',
                      borderRadius: 'var(--radius-md)',
                      background: 'rgba(16, 185, 129, 0.15)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <CheckCircle2 size={20} color="#10B981" />
                  </div>
                  <div>
                    <div style={{ fontWeight: 700, color: 'var(--accent-green)', fontSize: 'var(--fs-lg)' }}>
                      Token Meta Conectado com Sucesso
                    </div>
                    <div style={{ fontSize: 'var(--fs-sm)', color: '#94A3B8' }}>
                      {validationResult.user?.name ? `Usuário: ${validationResult.user.name} · ` : ''}
                      Marque abaixo as contas e perfis que devem ser atribuídos a este cliente.
                    </div>
                  </div>
                </div>

                {validationResult.businesses?.length > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 'var(--space-2)',
                      padding: '4px 10px',
                      background: 'rgba(14, 165, 233, 0.1)',
                      border: '1px solid rgba(14, 165, 233, 0.2)',
                      borderRadius: 'var(--radius-sm)',
                      fontSize: 'var(--fs-sm)',
                      color: '#0EA5E9',
                    }}
                  >
                    <Building2 size={14} />
                    <span>BM: {validationResult.businesses[0].name}</span>
                  </div>
                )}
              </div>

              {/* 1. SELEÇÃO DE CONTAS DE ANÚNCIO */}
              <div style={{ marginBottom: '28px' }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 'var(--space-3)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                    <TrendingUp size={16} color="#10B981" />
                    <span style={{ fontWeight: 700, color: '#F1F5F9', fontSize: 'var(--fs-lg)' }}>
                      1. Contas de Anúncios do Cliente
                    </span>
                    <span
                      style={{
                        fontSize: 'var(--fs-xs)',
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: 'var(--radius-lg)',
                        background:
                          form.selectedAdAccountIds.length > 0
                            ? 'rgba(16, 185, 129, 0.2)'
                            : 'rgba(255, 255, 255, 0.08)',
                        color: form.selectedAdAccountIds.length > 0 ? 'var(--accent-green)' : '#94A3B8',
                      }}
                    >
                      {form.selectedAdAccountIds.length} selecionada
                      {form.selectedAdAccountIds.length === 1 ? '' : 's'}
                    </span>
                  </div>

                  {adAccounts.length > 1 && (
                    <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                      <Button variant="ghost" size="sm"
                        type="button"
                        onClick={selectAllAdAccounts}
                        style={{ color: '#0EA5E9' }}
                      >
                        Marcar todas
                      </Button>
                      <span style={{ color: '#475569', fontSize: 'var(--fs-sm)' }}>·</span>
                      <Button variant="ghost" size="sm"
                        type="button"
                        onClick={deselectAllAdAccounts}
                        style={{ color: '#94A3B8' }}
                      >
                        Desmarcar todas
                      </Button>
                    </div>
                  )}
                </div>

                {adAccounts.length === 0 ? (
                  <div
                    style={{
                      padding: 'var(--space-4)',
                      background: 'rgba(255, 255, 255, 0.02)',
                      borderRadius: 'var(--radius-md)',
                      border: '1px dashed rgba(255, 255, 255, 0.1)',
                      color: '#94A3B8',
                      fontSize: 'var(--fs-md)',
                    }}
                  >
                    Nenhuma conta de anúncios encontrada vinculada a este token.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                    {adAccounts.map((acc: any) => {
                      const isSelected = form.selectedAdAccountIds.includes(acc.id);
                      return (
                        <div tabIndex={0} onKeyDown={activateOnKey} role="button"
                          key={acc.id}
                          onClick={() => toggleAdAccount(acc)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: 'var(--space-3) var(--space-4)',
                            borderRadius: 'var(--radius-md)',
                            background: isSelected
                              ? 'rgba(16, 185, 129, 0.12)'
                              : 'rgba(255, 255, 255, 0.03)',
                            border: isSelected
                              ? '1px solid rgba(16, 185, 129, 0.45)'
                              : '1px solid rgba(255, 255, 255, 0.08)',
                            cursor: 'pointer',
                            transition: 'all 0.15s ease',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                            <div
                              style={{
                                width: '20px',
                                height: '20px',
                                borderRadius: 'var(--radius-sm)',
                                border: isSelected ? '2px solid #10B981' : '2px solid #475569',
                                background: isSelected ? 'var(--accent-green)' : 'transparent',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                transition: 'all 0.15s',
                                flexShrink: 0,
                              }}
                            >
                              {isSelected && <Check size={14} color="#fff" strokeWidth={3} />}
                            </div>
                            <div>
                              <div
                                style={{
                                  fontWeight: 600,
                                  color: isSelected ? '#FFFFFF' : '#E2E8F0',
                                  fontSize: 'var(--fs-base)',
                                }}
                              >
                                {acc.name}
                              </div>
                              <div
                                style={{
                                  fontSize: 'var(--fs-sm)',
                                  color: '#94A3B8',
                                  marginTop: '2px',
                                  display: 'flex',
                                  gap: 'var(--space-2)',
                                }}
                              >
                                <span>ID: {acc.accountId || acc.account_id || acc.id}</span>
                                <span>·</span>
                                <span>Moeda: {acc.currency || 'BRL'}</span>
                                {acc.accountStatus === 1 && (
                                  <>
                                    <span>·</span>
                                    <span style={{ color: 'var(--accent-green)' }}>Ativa</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          <span
                            style={{
                              fontSize: 'var(--fs-xs)',
                              fontWeight: 600,
                              padding: '4px 10px',
                              borderRadius: 'var(--radius-lg)',
                              background: isSelected
                                ? 'rgba(16, 185, 129, 0.25)'
                                : 'rgba(255, 255, 255, 0.05)',
                              color: isSelected ? 'var(--accent-green)' : 'var(--text-dim)',
                              transition: 'all 0.15s',
                            }}
                          >
                            {isSelected ? <><Check size={14} aria-hidden="true" style={{ verticalAlign: '-2px' }} /> Marcada</> : 'Marcar'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 2. SELEÇÃO DE CONTAS DE INSTAGRAM */}
              <div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 'var(--space-3)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                    <InstagramIcon size={16} color="#E879F9" />
                    <span style={{ fontWeight: 700, color: '#F1F5F9', fontSize: 'var(--fs-lg)' }}>
                      2. Perfis do Instagram do Cliente
                    </span>
                    <span
                      style={{
                        fontSize: 'var(--fs-xs)',
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: 'var(--radius-lg)',
                        background:
                          form.selectedInstagramIds.length > 0
                            ? 'rgba(232, 121, 249, 0.2)'
                            : 'rgba(255, 255, 255, 0.08)',
                        color: form.selectedInstagramIds.length > 0 ? '#E879F9' : '#94A3B8',
                      }}
                    >
                      {form.selectedInstagramIds.length} selecionado
                      {form.selectedInstagramIds.length === 1 ? '' : 's'}
                    </span>
                  </div>

                  {instagramAccounts.length > 1 && (
                    <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                      <Button variant="ghost" size="sm"
                        type="button"
                        onClick={selectAllInstagrams}
                        style={{ color: '#E879F9' }}
                      >
                        Marcar todos
                      </Button>
                      <span style={{ color: '#475569', fontSize: 'var(--fs-sm)' }}>·</span>
                      <Button variant="ghost" size="sm"
                        type="button"
                        onClick={deselectAllInstagrams}
                        style={{ color: '#94A3B8' }}
                      >
                        Desmarcar todos
                      </Button>
                    </div>
                  )}
                </div>

                {instagramAccounts.length === 0 ? (
                  <div
                    style={{
                      padding: 'var(--space-4)',
                      background: 'rgba(255, 255, 255, 0.02)',
                      borderRadius: 'var(--radius-md)',
                      border: '1px dashed rgba(255, 255, 255, 0.1)',
                      color: '#94A3B8',
                      fontSize: 'var(--fs-md)',
                    }}
                  >
                    Nenhum perfil de Instagram comercial encontrado vinculado a este token ou às Páginas do Facebook.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                    {instagramAccounts.map((ig: any) => {
                      const isSelected = form.selectedInstagramIds.includes(ig.id);
                      return (
                        <div tabIndex={0} onKeyDown={activateOnKey} role="button"
                          key={ig.id}
                          onClick={() => toggleInstagram(ig)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: 'var(--space-3) var(--space-4)',
                            borderRadius: 'var(--radius-md)',
                            background: isSelected
                              ? 'rgba(232, 121, 249, 0.12)'
                              : 'rgba(255, 255, 255, 0.03)',
                            border: isSelected
                              ? '1px solid rgba(232, 121, 249, 0.45)'
                              : '1px solid rgba(255, 255, 255, 0.08)',
                            cursor: 'pointer',
                            transition: 'all 0.15s ease',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                            <div
                              style={{
                                width: '20px',
                                height: '20px',
                                borderRadius: 'var(--radius-sm)',
                                border: isSelected ? '2px solid #E879F9' : '2px solid #475569',
                                background: isSelected ? '#E879F9' : 'transparent',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                transition: 'all 0.15s',
                                flexShrink: 0,
                              }}
                            >
                              {isSelected && <Check size={14} color="#fff" strokeWidth={3} />}
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                              <div
                                style={{
                                  width: '32px',
                                  height: '32px',
                                  borderRadius: 'var(--radius-md)',
                                  background: 'rgba(232, 121, 249, 0.15)',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                }}
                              >
                                <InstagramIcon size={20} color="#E879F9" />
                              </div>
                              <div>
                                <div
                                  style={{
                                    fontWeight: 700,
                                    color: isSelected ? '#FFFFFF' : '#E2E8F0',
                                    fontSize: 'var(--fs-base)',
                                  }}
                                >
                                  @{ig.username}
                                </div>
                                <div
                                  style={{
                                    fontSize: 'var(--fs-sm)',
                                    color: '#94A3B8',
                                    marginTop: '2px',
                                    display: 'flex',
                                    gap: 'var(--space-2)',
                                  }}
                                >
                                  {ig.pageName && <span>Página: {ig.pageName}</span>}
                                  <span>·</span>
                                  <span>ID: {ig.id}</span>
                                </div>
                              </div>
                            </div>
                          </div>

                          <span
                            style={{
                              fontSize: 'var(--fs-xs)',
                              fontWeight: 600,
                              padding: '4px 10px',
                              borderRadius: 'var(--radius-lg)',
                              background: isSelected
                                ? 'rgba(232, 121, 249, 0.25)'
                                : 'rgba(255, 255, 255, 0.05)',
                              color: isSelected ? '#E879F9' : 'var(--text-dim)',
                              transition: 'all 0.15s',
                            }}
                          >
                            {isSelected ? <><Check size={14} aria-hidden="true" style={{ verticalAlign: '-2px' }} /> Marcado</> : 'Marcar'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div
              style={{
                background: 'rgba(244, 63, 94, 0.08)',
                border: '1px solid rgba(244, 63, 94, 0.25)',
                borderRadius: 'var(--radius-md)',
                padding: 'var(--space-4) var(--space-5)',
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-3)',
              }}
            >
              <AlertCircle size={20} color="#F43F5E" />
              <div>
                <div style={{ fontWeight: 600, color: '#F43F5E', fontSize: 'var(--fs-base)' }}>
                  {usedStoredToken ? 'Não foi possível consultar a Meta com o token salvo' : 'Token inválido'}
                </div>
                <div style={{ fontSize: 'var(--fs-sm)', color: '#94A3B8', marginTop: '2px' }}>
                  {validationResult.error || 'Verifique o token e tente novamente'}
                </div>
              </div>
            </div>
          )}
          {showSavedAccounts && (
            <div
              style={{
                marginTop: 'var(--space-3)',
                background: 'rgba(255, 255, 255, 0.02)',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                borderRadius: 'var(--radius-md)',
                padding: '14px 16px',
              }}
            >
              <div style={{ fontSize: 'var(--fs-md)', color: '#94A3B8', marginBottom: 'var(--space-2)' }}>
                Perfis do Instagram vinculados (mantidos ao salvar):
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                {form.selectedInstagramAccounts.map((ig) => (
                  <div
                    key={ig.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 'var(--space-3)',
                      padding: 'var(--space-2) var(--space-3)',
                      borderRadius: 'var(--radius-md)',
                      background: 'rgba(232, 121, 249, 0.12)',
                      border: '1px solid rgba(232, 121, 249, 0.45)',
                      minWidth: 0,
                    }}
                  >
                    <Check size={14} color="#E879F9" strokeWidth={3} />
                    <span style={{ color: '#E2E8F0', fontSize: 'var(--fs-base)', overflowWrap: 'anywhere' }}>
                      @{ig.username}
                      {ig.pageName ? ` · ${ig.pageName}` : ''}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div
        style={{
          marginLeft: '38px',
          background: 'rgba(14, 165, 233, 0.06)',
          border: '1px solid rgba(14, 165, 233, 0.15)',
          borderRadius: 'var(--radius-md)',
          padding: 'var(--space-4) var(--space-5)',
          fontSize: 'var(--fs-md)',
          color: '#94A3B8',
          lineHeight: 1.6,
        }}
      >
        <div
          style={{
            fontWeight: 600,
            color: '#0EA5E9',
            marginBottom: '6px',
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-2)',
          }}
        >
          <Shield size={14} />
          Como funciona a segurança e o vínculo dos ativos
        </div>
        <ul style={{ paddingLeft: '18px', margin: 0 }}>
          <li>As contas de anúncio marcadas serão monitoradas pelo CAPI Gateway e pelo Dashboard de Tráfego</li>
          <li>Os perfis de Instagram selecionados alimentarão o Painel de Conteúdos Orgânicos</li>
          <li>O token é armazenado criptografado no servidor com renovação automática</li>
        </ul>
      </div>

      {clientId ? (
        <ClientPixelsPanel clientId={clientId} />
      ) : (
        <p style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', margin: '0 0 24px 38px' }}>
          Salve o cliente para cadastrar o pixel do site e copiar o snippet.
        </p>
      )}
    </>
  );
}

function GoalProductsSection({
  form,
  setForm,
}: {
  form: ClientFormData;
  setForm: React.Dispatch<React.SetStateAction<ClientFormData>>;
}) {
  const products = form.goalProducts;
  const full = products.length >= MAX_GOAL_PRODUCTS;
  const costWord = TARGET_COST_LABEL[form.mainResultType].replace('Custo-meta ', '');

  const updateProduct = (id: string, patch: Partial<GoalProduct>) =>
    setForm((prev) => ({
      ...prev,
      goalProducts: prev.goalProducts.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    }));
  const removeProduct = (id: string) =>
    setForm((prev) => ({ ...prev, goalProducts: prev.goalProducts.filter((p) => p.id !== id) }));
  const addProduct = () =>
    setForm((prev) =>
      prev.goalProducts.length >= MAX_GOAL_PRODUCTS
        ? prev
        : { ...prev, goalProducts: [...prev.goalProducts, { id: newProductId(), name: '', match: '', targetCostCents: null }] },
    );

  const colLabel: React.CSSProperties = {
    fontSize: 'var(--fs-xs)',
    fontWeight: 600,
    color: 'var(--text-dim)',
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
  };
  const rowGrid: React.CSSProperties = {
    display: 'grid',
    gridTemplateColumns: 'minmax(140px, 1.2fr) minmax(140px, 1fr) minmax(120px, 0.8fr) 36px',
    gap: 'var(--space-3)',
    alignItems: 'center',
  };

  return (
    <Section
      title="Produtos (infoprodutor)"
      icon={<Target size={14} />}
      description="Para clientes com mais de um produto. Cada campanha que tiver o trecho no nome conta para o produto (maiúsculas e acentos não importam)."
    >
      <div style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', overflowX: 'auto' }}>
        {products.length > 0 && (
          <div style={{ ...rowGrid, minWidth: '520px' }} aria-hidden="true">
            <div style={colLabel}>Nome do produto</div>
            <div style={colLabel}>Trecho no nome da campanha</div>
            <div style={colLabel}>Custo-meta {costWord}</div>
            <div />
          </div>
        )}
        {products.map((p, i) => (
          <div key={p.id} style={{ ...rowGrid, minWidth: '520px' }}>
            <TextInput
              value={p.name}
              onChange={(v) => updateProduct(p.id, { name: v })}
              placeholder="Ex: Imersão"
              maxLength={60}
              aria-label={`Nome do produto ${i + 1}`}
            />
            <TextInput
              value={p.match}
              onChange={(v) => updateProduct(p.id, { match: v })}
              placeholder="[DEP]"
              maxLength={60}
              aria-label={`Trecho no nome da campanha do produto ${i + 1}`}
            />
            <CurrencyInput
              value={p.targetCostCents ?? 0}
              onChange={(v) => updateProduct(p.id, { targetCostCents: v > 0 ? v : null })}
              aria-label={`Custo-meta do produto ${i + 1}`}
            />
            <Button
              type="button"
              variant="ghost"
              iconOnly
              onClick={() => removeProduct(p.id)}
              aria-label={`Remover produto ${p.name || i + 1}`}
              title="Remover produto"
            >
              <X size={16} />
            </Button>
          </div>
        ))}
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
          <Button type="button" onClick={addProduct} disabled={full}>
            <Plus size={16} />
            Adicionar produto
          </Button>
          <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)' }}>
            {full
              ? `Limite de ${MAX_GOAL_PRODUCTS} produtos.`
              : products.length === 0
                ? 'Sem produtos, a lista mostra o total da conta.'
                : `Até ${MAX_GOAL_PRODUCTS} produtos.`}
          </span>
        </div>
      </div>
    </Section>
  );
}

function TabMetas({
  form,
  setForm,
}: {
  form: ClientFormData;
  setForm: React.Dispatch<React.SetStateAction<ClientFormData>>;
}) {
  const updateField = useCallback(
    <K extends keyof ClientFormData>(key: K, value: ClientFormData[K]) => {
      setForm((prev) => ({ ...prev, [key]: value }));
    },
    [setForm]
  );

  const isFollowers = form.mainResultType === 'seguidores';
  const isRevenue = form.mainResultType === 'faturamento';
  const roasField = (label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <TextInput
        value={form.targetRoas === '' ? '' : String(form.targetRoas)}
        onChange={(v) => {
          if (v === '') updateField('targetRoas', '');
          else {
            const n = parseFloat(v);
            if (!isNaN(n)) updateField('targetRoas', n);
          }
        }}
        type="number"
        placeholder="4.5"
      />
    </Field>
  );

  return (
    <>
      <Section title="Objetivo principal" icon={<Target size={14} />} description="O que o cliente espera alcançar com a parceria">
        <Field label="Objetivo principal" span={3}>
          <TextArea
            value={form.mainObjective}
            onChange={(v) => updateField('mainObjective', v)}
            placeholder="Ex: Aumentar vendas do e-commerce em 40% no Q1, gerar 300 leads qualificados/mês..."
            rows={3}
          />
        </Field>
      </Section>

      <Section title="Metas mensais" icon={<TrendingUp size={14} />} description="Indicadores que a equipe vai acompanhar mês a mês">
        <Field label="Métrica principal" hint="O resultado que aparece na lista de clientes.">
          <SelectInput
            value={form.mainResultType}
            onChange={(v) => updateField('mainResultType', isMainResultType(v) ? v : '')}
            options={MAIN_RESULT_OPTIONS}
          />
        </Field>
        {isFollowers ? (
          <Field label="Meta de novos seguidores/mês" hint="A lista compara os novos seguidores do período com esta meta.">
            <TextInput
              value={form.monthlyFollowersGoal === '' ? '' : String(form.monthlyFollowersGoal)}
              onChange={(v) => {
                if (v === '') updateField('monthlyFollowersGoal', '');
                else {
                  const n = parseInt(v, 10);
                  if (!isNaN(n) && n >= 0) updateField('monthlyFollowersGoal', n);
                }
              }}
              type="number"
              placeholder="1000"
            />
          </Field>
        ) : isRevenue ? (
          roasField('ROAS alvo (meta)', 'Faturamento ÷ investimento. É com este número que o cliente é avaliado.')
        ) : (
          <Field label={TARGET_COST_LABEL[form.mainResultType]} hint="Até a meta = bom; até 20% acima = atenção; acima disso = ruim.">
            <CurrencyInput
              value={typeof form.targetCplCents === 'number' ? form.targetCplCents : 0}
              onChange={(v) => updateField('targetCplCents', v)}
              placeholder="0,00"
            />
          </Field>
        )}
        <Field label="Meta de leads/mês">
          <TextInput
            value={form.monthlyLeadsGoal === '' ? '' : String(form.monthlyLeadsGoal)}
            onChange={(v) => {
              if (v === '') updateField('monthlyLeadsGoal', '');
              else {
                const n = parseInt(v, 10);
                if (!isNaN(n)) updateField('monthlyLeadsGoal', n);
              }
            }}
            type="number"
            placeholder="200"
          />
        </Field>
        {!isRevenue && roasField('ROAS alvo')}
        <Field label="Meta de receita/mês">
          <CurrencyInput
            value={form.monthlyRevenueGoalCents}
            onChange={(v) => updateField('monthlyRevenueGoalCents', v)}
            placeholder="0,00"
          />
        </Field>
        <Field label="LTV estimado">
          <CurrencyInput
            value={typeof form.ltvCents === 'number' ? form.ltvCents : 0}
            onChange={(v) => updateField('ltvCents', v)}
            placeholder="0,00"
          />
        </Field>
      </Section>

      {!isFollowers && <GoalProductsSection form={form} setForm={setForm} />}

      <Section title="Reportes" icon={<FileText size={14} />} description="Frequência e canal de envio dos relatórios">
        <Field label="Frequência de relatório">
          <SelectInput
            value={form.reportFrequency}
            onChange={(v) => updateField('reportFrequency', v)}
            options={[
              { value: 'SEMANAL', label: 'Semanal' },
              { value: 'QUINZENAL', label: 'Quinzenal' },
              { value: 'MENSAL', label: 'Mensal' },
            ]}
          />
        </Field>
        <Field label="Canal de envio">
          <SelectInput
            value={form.reportChannel}
            onChange={(v) => updateField('reportChannel', v)}
            options={[
              { value: 'EMAIL', label: 'E-mail' },
              { value: 'WHATSAPP', label: 'WhatsApp' },
              { value: 'DASHBOARD', label: 'Dashboard' },
              { value: 'REUNIAO', label: 'Reunião presencial/online' },
            ]}
          />
        </Field>
      </Section>

      <Section title="Notas internas" icon={<FileText size={14} />} description="Anotações visíveis apenas para a equipe da agência">
        <Field label="Notas internas" span={3}>
          <TextArea
            value={form.internalNotes}
            onChange={(v) => updateField('internalNotes', v)}
            placeholder="Observações sobre o cliente, preferências, pontos de atenção..."
            rows={4}
          />
        </Field>
      </Section>
    </>
  );
}

// ===========================
// Main Component
// ===========================
interface ClientRegistrationProps {
  clientId?: string | null;
  onClientCreated?: (client: any) => void;
  onCancel?: () => void;
  /** OWNER do backend; libera a área "Encerrar cliente" (com VITE_CLIENT_CLOSE_ENABLED=1). */
  podeEncerrar?: boolean;
}

export function ClientRegistration({ clientId, onClientCreated, onCancel, podeEncerrar }: ClientRegistrationProps) {
  const isEditing = Boolean(clientId);
  const [activeTab, setActiveTab] = useState<TabId>('dados');
  const [form, setForm] = useState<ClientFormData>(DEFAULT_FORM);
  const [saving, setSaving] = useState(false);
  const [loadingClient, setLoadingClient] = useState(Boolean(clientId));
  const [saveResult, setSaveResult] = useState<{ success: boolean; message: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  // Validação do token Meta (fica aqui para não refazer a consulta a cada visita à aba Integrações)
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState<any>(null);
  const [usedStoredToken, setUsedStoredToken] = useState(false);
  const autoLoaded = useRef(false);
  const meta: MetaValidationState = {
    validating,
    setValidating,
    validationResult,
    setValidationResult,
    usedStoredToken,
    setUsedStoredToken,
    autoLoaded,
  };

  useEffect(() => {
    autoLoaded.current = false;
    setValidationResult(null);
    setUsedStoredToken(false);
    setLoadError(null);
    if (!clientId) {
      setForm(DEFAULT_FORM);
      setLoadingClient(false);
      return;
    }

    let cancelled = false;
    setLoadingClient(true);
    fetch(`/api/clients/${encodeURIComponent(clientId)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.client) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        return data;
      })
      .then((data) => {
        if (cancelled) return;
        {
          setForm((prev) => ({
            ...prev,
            ...data.client,
            // O servidor não devolve o token; o campo fica vazio = manter o salvo
            metaToken: '',
            hasMetaToken: Boolean(data.client.hasMetaToken),
            metaTokenLast4: data.client.metaTokenLast4 ?? null,
            selectedAdAccountIds: data.client.selectedAdAccountIds || [],
            selectedAdAccounts: data.client.selectedAdAccounts || [],
            selectedInstagramIds: data.client.selectedInstagramIds || [],
            selectedInstagramAccounts: data.client.selectedInstagramAccounts || [],
            mainResultType: isMainResultType(data.client.mainResultType) ? data.client.mainResultType : '',
            goalProducts: parseGoalProducts(data.client.goalProducts),
            monthlyFollowersGoal:
              typeof data.client.monthlyFollowersGoal === 'number' ? data.client.monthlyFollowersGoal : '',
          }));
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'Erro de conexão com o servidor');
      })
      .finally(() => {
        if (!cancelled) setLoadingClient(false);
      });
    return () => {
      cancelled = true;
    };
  }, [clientId, reloadKey]);

  // Edição sem os dados do cliente carregados: salvar sobrescreveria o cadastro com o formulário vazio
  const saveBlocked = loadingClient || (isEditing && loadError !== null);

  const currentTabIndex = TABS.findIndex((t) => t.id === activeTab);

  const goToTab = (tab: TabId) => {
    setActiveTab(tab);
    setSaveResult(null);
  };

  const goNext = () => {
    if (currentTabIndex < TABS.length - 1) {
      goToTab(TABS[currentTabIndex + 1].id);
    }
  };

  const goPrev = () => {
    if (currentTabIndex > 0) {
      goToTab(TABS[currentTabIndex - 1].id);
    }
  };

  const handleSave = async () => {
    // Evita PUT com o formulário padrão antes de o cliente carregar (ou se a carga falhou)
    if (saveBlocked) return;
    if (!form.name.trim()) {
      setSaveResult({ success: false, message: 'Nome do cliente é obrigatório' });
      setActiveTab('dados');
      return;
    }
    // Produtos: linha totalmente vazia é descartada; meio preenchida pede correção
    const products = form.goalProducts.map((p) => ({ ...p, name: p.name.trim(), match: p.match.trim() }));
    const halfFilled = products.find((p) => (p.name === '') !== (p.match === ''));
    if (halfFilled) {
      setSaveResult({ success: false, message: 'Em "Produtos", preencha o nome e o trecho da campanha (ou remova a linha).' });
      setActiveTab('metas');
      return;
    }

    setSaving(true);
    setSaveResult(null);

    try {
      const url = isEditing ? `/api/clients/${clientId}` : '/api/clients';
      const method = isEditing ? 'PUT' : 'POST';

      // Campos só de leitura não vão no body; token vazio = manter o salvo (não enviado)
      const { metaToken, hasMetaToken: _hasMetaToken, metaTokenLast4: _metaTokenLast4, ...rest } = form;
      const payload: Record<string, unknown> = {
        ...rest,
        mainResultType: rest.mainResultType === '' ? null : rest.mainResultType,
        monthlyFollowersGoal:
          typeof rest.monthlyFollowersGoal === 'number' && rest.monthlyFollowersGoal > 0 ? rest.monthlyFollowersGoal : null,
        goalProducts: products
          .filter((p) => p.name && p.match)
          .slice(0, MAX_GOAL_PRODUCTS)
          .map((p) => ({
            id: p.id,
            name: p.name.slice(0, 60),
            match: p.match.slice(0, 60),
            targetCostCents: p.targetCostCents && p.targetCostCents > 0 ? p.targetCostCents : null,
          })),
      };
      if (metaToken.trim()) payload.metaToken = metaToken.trim();

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();

      if (res.ok) {
        setSaveResult({
          success: true,
          message: data.message || (isEditing ? 'Cliente atualizado com sucesso!' : 'Cliente cadastrado com sucesso!'),
        });
        if (data.client && typeof data.client.hasMetaToken === 'boolean') {
          setForm((prev) => ({
            ...prev,
            metaToken: '',
            hasMetaToken: data.client.hasMetaToken,
            metaTokenLast4: data.client.metaTokenLast4 ?? null,
          }));
        }
        if (onClientCreated) {
          onClientCreated(data.client);
        }
      } else {
        setSaveResult({ success: false, message: data.error || 'Erro ao salvar cliente' });
      }
    } catch (err) {
      setSaveResult({ success: false, message: 'Erro de conexão com o servidor' });
    } finally {
      setSaving(false);
    }
  };

  // Tab completion hints
  const getTabProgress = (tabId: TabId): 'empty' | 'partial' | 'complete' => {
    switch (tabId) {
      case 'dados':
        if (!form.name) return 'empty';
        if (form.name && form.whatsapp && form.document) return 'complete';
        return 'partial';
      case 'contrato':
        if (!form.contractTotalCents && !form.contractStartDate) return 'empty';
        if (form.contractTotalCents && form.contractStartDate) return 'complete';
        return 'partial';
      case 'integracoes':
        if (!form.metaToken.trim() && !form.hasMetaToken) return 'empty';
        return 'partial';
      case 'metas':
        if (!form.mainObjective && !form.monthlyLeadsGoal) return 'empty';
        if (form.mainObjective && form.monthlyLeadsGoal) return 'complete';
        return 'partial';
      default:
        return 'empty';
    }
  };

  return (
    <div style={{ maxWidth: '960px', margin: '0 auto' }}>
      {/* Header */}
      <div style={{ marginBottom: '28px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
            <div
              style={{
                width: '44px',
                height: '44px',
                borderRadius: 'var(--radius-md)',
                background: isEditing ? 'rgba(14, 165, 233, 0.1)' : 'rgba(16, 185, 129, 0.1)',
                border: isEditing ? '1px solid rgba(14, 165, 233, 0.25)' : '1px solid rgba(16, 185, 129, 0.25)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: isEditing ? '#0EA5E9' : 'var(--accent-green)',
              }}
            >
              {isEditing ? <Building2 size={20} /> : <Plus size={20} />}
            </div>
            <div>
              <h1 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: '#F8FAFC', margin: 0, letterSpacing: '-0.02em' }}>
                {isEditing ? `Editar Cliente: ${form.name || '...'}` : 'Novo Cliente'}
              </h1>
              <p style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)', margin: '2px 0 0' }}>
                {isEditing
                  ? 'Atualize dados, contratos e selecione as contas de anúncio e Instagram vinculadas'
                  : 'Preencha os dados abaixo para cadastrar um novo cliente na agência'}
              </p>
            </div>
          </div>
          {onCancel && (
            <Button
              onClick={onCancel}
            >
              <X size={14} />
              Cancelar
            </Button>
          )}
        </div>
      </div>

      {/* Tab Navigation */}
      <div
        style={{
          display: 'flex',
          gap: 'var(--space-1)',
          background: '#0B0F19',
          borderRadius: 'var(--radius-md)',
          padding: 'var(--space-1)',
          marginBottom: '28px',
          border: '1px solid rgba(255,255,255,0.08)',
        }}
      >
        {TABS.map((tab, idx) => {
          const isActive = tab.id === activeTab;
          const progress = getTabProgress(tab.id);

          return (
            <button
              key={tab.id}
              onClick={() => goToTab(tab.id)}
              style={{
                flex: 1,
                padding: '10px 16px',
                borderRadius: 'var(--radius-md)',
                border: 'none',
                cursor: 'pointer',
                background: isActive ? '#141B2C' : 'transparent',
                color: isActive ? '#F8FAFC' : 'var(--text-dim)',
                fontSize: 'var(--fs-md)',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 'var(--space-2)',
                transition: 'all 0.15s',
                boxShadow: isActive ? '0 1px 3px rgba(0,0,0,0.3)' : 'none',
                position: 'relative',
              }}
            >
              {tab.icon}
              {tab.label}
              {progress === 'complete' && (
                <div
                  style={{
                    width: '6px',
                    height: '6px',
                    borderRadius: '50%',
                    background: 'var(--accent-green)',
                    position: 'absolute',
                    top: '8px',
                    right: '10px',
                  }}
                />
              )}
              {progress === 'partial' && (
                <div
                  style={{
                    width: '6px',
                    height: '6px',
                    borderRadius: '50%',
                    background: '#F59E0B',
                    position: 'absolute',
                    top: '8px',
                    right: '10px',
                  }}
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div
        style={{
          background: '#0E131F',
          border: '1px solid rgba(255,255,255,0.08)',
          borderRadius: 'var(--radius-lg)',
          padding: '28px',
          minHeight: '480px',
        }}
      >
        {/* Tab Description */}
        <div style={{ marginBottom: 'var(--space-6)', paddingBottom: 'var(--space-4)', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-sm)', color: '#475569' }}>
            <span style={{ color: 'var(--accent-green)', fontWeight: 700 }}>
              {String(currentTabIndex + 1).padStart(2, '0')}
            </span>
            <span>/</span>
            <span>{String(TABS.length).padStart(2, '0')}</span>
            <span style={{ margin: '0 6px' }}>·</span>
            <span>{TABS[currentTabIndex].description}</span>
          </div>
        </div>

        {isEditing && loadError && (
          <div
            role="alert"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--space-3)',
              flexWrap: 'wrap',
              marginBottom: 'var(--space-5)',
              padding: '14px 16px',
              borderRadius: 'var(--radius-md)',
              background: 'rgba(244, 63, 94, 0.08)',
              border: '1px solid rgba(244, 63, 94, 0.25)',
            }}
          >
            <AlertCircle size={20} color="#F43F5E" />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, color: '#F43F5E', fontSize: 'var(--fs-base)' }}>
                Não foi possível carregar o cliente
              </div>
              <div style={{ fontSize: 'var(--fs-sm)', color: '#94A3B8', marginTop: '2px', overflowWrap: 'anywhere' }}>
                {loadError}. Salvar fica desativado até os dados carregarem.
              </div>
            </div>
            <Button variant="danger"
              type="button"
              onClick={() => setReloadKey((k) => k + 1)}
              disabled={loadingClient}
            >
              {loadingClient ? 'Carregando...' : 'Tentar de novo'}
            </Button>
          </div>
        )}

        {activeTab === 'dados' && <TabDados form={form} setForm={setForm} />}
        {activeTab === 'contrato' && <TabContrato
          form={form}
          setForm={setForm}
          encerrar={
            clientId && botaoVisivel(podeEncerrar ? 'OWNER' : null, encerrarLigado(), isEditing && !loadingClient) ? (
              <EncerrarCliente clientId={clientId} nome={form.name} onEncerrado={onCancel} />
            ) : null
          }
        />}
        {activeTab === 'integracoes' && <TabIntegracoes form={form} setForm={setForm} clientId={clientId} meta={meta} />}
        {activeTab === 'integracoes' && clientId && diagnosticoVisivel(igDiagnosticoLigado(), isEditing && !loadingClient) && (
          <IgDiagnostico clientId={clientId} />
        )}
        {activeTab === 'metas' && <TabMetas form={form} setForm={setForm} />}
      </div>

      {/* Save Result */}
      {saveResult && (
        <div
          style={{
            marginTop: 'var(--space-4)',
            padding: 'var(--space-3) var(--space-5)',
            borderRadius: 'var(--radius-md)',
            background: saveResult.success
              ? 'rgba(16, 185, 129, 0.08)'
              : 'rgba(244, 63, 94, 0.08)',
            border: `1px solid ${
              saveResult.success
                ? 'rgba(16, 185, 129, 0.25)'
                : 'rgba(244, 63, 94, 0.25)'
            }`,
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-3)',
            fontSize: 'var(--fs-base)',
          }}
        >
          {saveResult.success ? (
            <CheckCircle2 size={20} color="#10B981" />
          ) : (
            <AlertCircle size={20} color="#F43F5E" />
          )}
          <span style={{ color: saveResult.success ? 'var(--accent-green)' : '#F43F5E', fontWeight: 600 }}>
            {saveResult.message}
          </span>
        </div>
      )}

      {/* Bottom Actions */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginTop: 'var(--space-5)',
          paddingTop: 'var(--space-4)',
          borderTop: '1px solid rgba(255,255,255,0.06)',
        }}
      >
        <Button
          onClick={goPrev}
          disabled={currentTabIndex === 0}
        >
          <ChevronLeft size={16} />
          Anterior
        </Button>

        <div style={{ display: 'flex', gap: 'var(--space-3)' }}>
          {currentTabIndex < TABS.length - 1 ? (
            <Button variant="primary"
              onClick={goNext}
            >
              Próximo
              <ChevronRight size={16} />
            </Button>
          ) : (
            <Button variant="primary"
              onClick={handleSave}
              disabled={saving || saveBlocked}
            >
              {saving ? (
                <>
                  <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} />
                  Salvando...
                </>
              ) : (
                <>
                  <Save size={16} />
                  {isEditing ? 'Salvar Alterações' : 'Cadastrar Cliente'}
                </>
              )}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
