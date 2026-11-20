import React, { useState, useEffect } from 'react';
import {
  Sparkles,
  Shield,
  ShieldAlert,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Play,
  Clock,
  Layers,
  ArrowRight,
  Plus,
  Trash2,
  Edit2,
  RefreshCw,
  Search,
  Filter,
  Eye,
  Info,
  DollarSign,
  Send,
  Lock,
  MapPin,
  Package,
} from 'lucide-react';
import { confirmDialog } from './ui/ConfirmDialog';
import { toast } from './ui/Toast';
import { Modal } from './organic/ui/Modal';
import { Button } from './ui/Button';
import { Field } from './ui/Field';

interface ConversionRulesViewProps {
  clientId?: string;
  userRole?: 'MASTER_AGENCY' | 'CLIENT_OWNER' | 'CLIENT_ATTENDANT';
}

const ALLOWED_MESSAGING_EVENTS = [
  'Purchase',
  'LeadSubmitted',
  'InitiateCheckout',
  'AddToCart',
  'ViewContent',
  'OrderCreated',
  'OrderShipped',
  'OrderDelivered',
  'OrderCanceled',
  'OrderReturned',
  'CartAbandoned',
  'QualifiedLead',
  'RatingProvided',
  'ReviewProvided',
];

export function ConversionRulesView({
  clientId = '',
  userRole = 'MASTER_AGENCY',
}: ConversionRulesViewProps) {
  const [activeSubTab, setActiveSubTab] = useState<'rules' | 'review' | 'audit' | 'simulator'>('rules');
  const [clientData, setClientData] = useState<any>(null);
  const [rules, setRules] = useState<any[]>([]);
  const [reviewQueue, setReviewQueue] = useState<any[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [railFilter, setRailFilter] = useState<string>('ALL');
  const [isLoading, setIsLoading] = useState(false);

  // Modal de Criação / Edição de Regra
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<any | null>(null);
  const [formName, setFormName] = useState('');
  const [formStage, setFormStage] = useState('Novo Lead');
  const [formMetaEvent, setFormMetaEvent] = useState('QualifiedLead');
  const [formKeywords, setFormKeywords] = useState('');
  const [formAllowedSender, setFormAllowedSender] = useState<'LEAD' | 'ATTENDANT' | 'BOTH'>('BOTH');
  const [formDefaultValue, setFormDefaultValue] = useState('0');
  const [formExtractValue, setFormExtractValue] = useState(false);
  const [formClosesCycle, setFormClosesCycle] = useState(false);
  const [formRequiresConfirmation, setFormRequiresConfirmation] = useState(false);
  const [formIsPrimary, setFormIsPrimary] = useState(true);

  // Simulador
  const [simText, setSimText] = useState('Olá! Gostaria de um orçamento para o procedimento.');
  const [simSender, setSimSender] = useState<'LEAD' | 'ATTENDANT'>('LEAD');
  const [simPhone, setSimPhone] = useState('11999990001');
  const [simHasCtwa, setSimHasCtwa] = useState(true);
  const [simResult, setSimResult] = useState<any | null>(null);
  const [isSimulating, setIsSimulating] = useState(false);

  // Permissões
  const isAgency = userRole === 'MASTER_AGENCY';
  const canEditRules = userRole === 'MASTER_AGENCY' || userRole === 'CLIENT_OWNER';
  const canApprove = userRole === 'MASTER_AGENCY' || userRole === 'CLIENT_OWNER';

  useEffect(() => {
    loadData();
  }, [clientId]);

  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    toast(text, type);
  };

  const loadData = async () => {
    setIsLoading(true);
    try {
      const tokenHeader = { 'X-User-Role': userRole, 'X-Client-Id': clientId };
      const [resRules, resReview, resAudit] = await Promise.all([
        fetch(`/api/crm/conversions/rules?clientId=${clientId}`, { headers: tokenHeader }).then((r) => r.json()),
        fetch(`/api/crm/conversions/review-queue?clientId=${clientId}`, { headers: tokenHeader }).then((r) => r.json()),
        fetch(`/api/crm/conversions/audit-logs?clientId=${clientId}`, { headers: tokenHeader }).then((r) => r.json()),
      ]);

      if (resRules.rules) setRules(resRules.rules);
      if (resRules.client) setClientData(resRules.client);
      if (resReview.items) setReviewQueue(resReview.items);
      if (resAudit.logs) setAuditLogs(resAudit.logs);
    } catch (err) {
      console.error('Erro ao carregar dados de conversão:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleToggleTracking = async () => {
    if (!canEditRules) return;
    const nextVal = !clientData?.conversionTrackingEnabled;
    try {
      const res = await fetch('/api/crm/conversions/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-User-Role': userRole },
        body: JSON.stringify({ clientId, conversionTrackingEnabled: nextVal }),
      });
      const data = await res.json();
      if (data.success) {
        setClientData((prev: any) => ({ ...prev, conversionTrackingEnabled: nextVal }));
        showToast(`Rastreamento ${nextVal ? 'ativado' : 'desativado'} com sucesso!`);
      }
    } catch (e: any) {
      showToast(e.message, 'error');
    }
  };

  const handleToggleSimulation = async () => {
    if (!isAgency) {
      showToast('Apenas a agência (MASTER_AGENCY) pode alterar o Modo Simulação.', 'error');
      return;
    }
    const nextVal = !clientData?.simulationMode;
    try {
      const res = await fetch('/api/crm/conversions/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-User-Role': userRole },
        body: JSON.stringify({ clientId, simulationMode: nextVal }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Não foi possível alterar o modo simulação.');
      if (data.success) {
        setClientData((prev: any) => ({ ...prev, simulationMode: nextVal }));
        showToast(`Modo Simulação ${nextVal ? 'ativado' : 'desativado'}!`);
      }
    } catch (e: any) {
      showToast(e.message, 'error');
    }
  };

  const handleOpenCreateModal = () => {
    setEditingRule(null);
    setFormName('');
    setFormStage('Novo Lead');
    setFormMetaEvent('LeadSubmitted');
    setFormKeywords('');
    setFormAllowedSender('LEAD');
    setFormDefaultValue('0');
    setFormExtractValue(false);
    setFormClosesCycle(false);
    setFormRequiresConfirmation(false);
    setFormIsPrimary(true);
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (rule: any) => {
    setEditingRule(rule);
    setFormName(rule.name);
    setFormStage(rule.stage);
    setFormMetaEvent(rule.metaEvent);
    setFormKeywords((rule.keywords || []).join(', '));
    setFormAllowedSender(rule.allowedSender || 'BOTH');
    setFormDefaultValue(String(Number(rule.defaultValueCents || 0) / 100));
    setFormExtractValue(Boolean(rule.extractValueFromMessage));
    setFormClosesCycle(Boolean(rule.closesCycle));
    setFormRequiresConfirmation(Boolean(rule.requiresConfirmation));
    setFormIsPrimary(Boolean(rule.isPrimaryForStage));
    setIsModalOpen(true);
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditRules) return;

    if (formMetaEvent !== 'NONE' && !ALLOWED_MESSAGING_EVENTS.includes(formMetaEvent)) {
      showToast(`O evento '${formMetaEvent}' não é aceito no formato Meta Business Messaging.`, 'error');
      return;
    }

    // Trava de Purchase único
    if (formMetaEvent === 'Purchase') {
      const existing = rules.find((r) => r.metaEvent === 'Purchase' && r.id !== editingRule?.id);
      if (existing) {
        showToast('Só uma regra por funil pode mapear para Purchase.', 'error');
        return;
      }
    }

    const payload = {
      clientId,
      name: formName,
      stage: formStage,
      metaEvent: formMetaEvent,
      keywords: formKeywords
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean),
      allowedSender: formAllowedSender,
      defaultValueCents: Math.round(parseFloat(formDefaultValue || '0') * 100),
      extractValueFromMessage: formExtractValue,
      closesCycle: formClosesCycle,
      requiresConfirmation: formRequiresConfirmation,
      isPrimaryForStage: formIsPrimary,
    };

    try {
      const url = editingRule ? `/api/crm/conversions/rules/${editingRule.id}` : '/api/crm/conversions/rules';
      const method = editingRule ? 'PATCH' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-User-Role': userRole },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao salvar regra');

      showToast(editingRule ? 'Regra atualizada com sucesso!' : 'Regra criada com sucesso!');
      setIsModalOpen(false);
      loadData();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleDeleteRule = async (ruleId: string) => {
    if (!canEditRules) return;
    if (!(await confirmDialog({ title: 'Excluir regra?', message: 'Tem certeza que deseja excluir esta regra?', confirmLabel: 'Excluir', tone: 'danger' }))) return;
    try {
      const res = await fetch(`/api/crm/conversions/rules/${ruleId}`, {
        method: 'DELETE',
        headers: { 'X-User-Role': userRole },
      });
      if (res.ok) {
        showToast('Regra excluída');
        loadData();
      }
    } catch (e: any) {
      showToast(e.message, 'error');
    }
  };

  const handleApproveReview = async (item: any) => {
    if (!canApprove) return;
    try {
      const res = await fetch(`/api/crm/conversions/review-queue/${item.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-User-Role': userRole },
        body: JSON.stringify({ valueCents: item.proposedValueCents }),
      });
      if (res.ok) {
        showToast('Item aprovado e conversão registrada com sucesso!');
        loadData();
      }
    } catch (e: any) {
      showToast(e.message, 'error');
    }
  };

  const handleRejectReview = async (item: any) => {
    try {
      const res = await fetch(`/api/crm/conversions/review-queue/${item.id}/reject`, {
        method: 'POST',
        headers: { 'X-User-Role': userRole },
      });
      if (res.ok) {
        showToast('Item rejeitado da fila de revisão.');
        loadData();
      }
    } catch (e: any) {
      showToast(e.message, 'error');
    }
  };

  const handleRunSimulator = async () => {
    setIsSimulating(true);
    setSimResult(null);
    try {
      const res = await fetch('/api/whatsapp/inbound-webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-User-Role': userRole },
        body: JSON.stringify({
          clientId,
          phone: simPhone,
          contactName: 'Lead Simulação WhatsApp',
          messageText: simText,
          sender: simSender,
          rawWebhook: simHasCtwa ? { referral: { ctwa_clid: `sim_ctwa_${Date.now()}` } } : undefined,
        }),
      });
      const data = await res.json();
      setSimResult(data);
      showToast('Mensagem simulada com sucesso!');
      loadData(); // Atualiza logs de auditoria
    } catch (e: any) {
      showToast(e.message, 'error');
    } finally {
      setIsSimulating(false);
    }
  };

  const isWabaConfigured = Boolean(clientData?.wabaAccountId && clientData?.wabaDatasetId);

  const filteredLogs = auditLogs.filter((l) => {
    if (railFilter === 'ALL') return true;
    return l.rail === railFilter;
  });

  return (
    <div style={{ padding: 'var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
      {/* HEADER: Tipo de Negócio & Controles Globais */}
      <div
        style={{
          background: 'rgba(30, 41, 59, 0.7)',
          border: '1px solid rgba(255, 255, 255, 0.1)',
          borderRadius: 'var(--radius-xl)',
          padding: 'var(--space-5) var(--space-6)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 'var(--space-4)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
          <div
            style={{
              width: '46px',
              height: '46px',
              borderRadius: 'var(--radius-lg)',
              background: 'linear-gradient(135deg, #06b6d4 0%, #3b82f6 100%)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Sparkles size={24} color="#fff" />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
              <h2 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 700, margin: 0, color: '#f8fafc' }}>
                Rastreamento de Conversões por Conversa de WhatsApp
              </h2>
              <span
                style={{
                  fontSize: 'var(--fs-xs)',
                  padding: '3px 10px',
                  borderRadius: '20px',
                  fontWeight: 700,
                  background: clientData?.businessType === 'NEGOCIO_LOCAL' ? 'rgba(34, 197, 94, 0.2)' : 'rgba(99, 102, 241, 0.2)',
                  color: clientData?.businessType === 'NEGOCIO_LOCAL' ? '#4ade80' : '#818cf8',
                  border: `1px solid ${clientData?.businessType === 'NEGOCIO_LOCAL' ? 'rgba(34, 197, 94, 0.4)' : 'rgba(99, 102, 241, 0.4)'}`,
                }}
              >
                {clientData?.businessType === 'NEGOCIO_LOCAL' ? <><MapPin size={14} aria-hidden="true" style={{ verticalAlign: '-2px' }} /> NEGÓCIO LOCAL</> : <><Package size={14} aria-hidden="true" style={{ verticalAlign: '-2px' }} /> INFOPRODUTOR</>}
              </span>
            </div>
            <p style={{ margin: 'var(--space-1) 0 0 0', fontSize: 'var(--fs-base)', color: '#94a3b8' }}>
              Leitura inteligente de mensagens, detecção de etapas do funil e envio direto à Meta CAPI via Business Messaging & Web.
            </p>
          </div>
        </div>

        {/* CONTROLES: Toggle de Rastreamento & Modo Simulação */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
          {/* Módulo Ativo/Desligado */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
            <span style={{ fontSize: 'var(--fs-md)', color: '#cbd5e1' }}>Módulo de Gatilhos:</span>
            <button
              onClick={handleToggleTracking}
              disabled={!canEditRules}
              style={{
                background: clientData?.conversionTrackingEnabled ? '#10b981' : '#475569',
                border: 'none',
                color: 'var(--white)',
                padding: '6px 14px',
                borderRadius: '20px',
                fontSize: 'var(--fs-sm)',
                fontWeight: 700,
                cursor: canEditRules ? 'pointer' : 'not-allowed',
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-2)',
              }}
            >
              {clientData?.conversionTrackingEnabled ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
              {clientData?.conversionTrackingEnabled ? 'ATIVADO' : 'DESLIGADO'}
            </button>
          </div>

          {/* Modo Simulação (Restrito à Agência) */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--space-2)',
              padding: '6px 14px',
              borderRadius: 'var(--radius-md)',
              background: 'rgba(15, 23, 42, 0.6)',
              border: '1px solid rgba(255, 255, 255, 0.08)',
            }}
          >
            <span style={{ fontSize: 'var(--fs-md)', color: '#cbd5e1' }}>Modo Simulação:</span>
            <button
              onClick={handleToggleSimulation}
              disabled={!isAgency}
              title={!isAgency ? 'Apenas a agência (MASTER_AGENCY) pode desativar o modo simulação.' : ''}
              style={{
                background: clientData?.simulationMode ? '#eab308' : '#3b82f6',
                border: 'none',
                color: '#0f172a',
                padding: '4px 10px',
                borderRadius: 'var(--radius-sm)',
                fontSize: 'var(--fs-xs)',
                fontWeight: 800,
                cursor: isAgency ? 'pointer' : 'not-allowed',
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-1)',
              }}
            >
              {!isAgency && <Lock size={14} />}
              {clientData?.simulationMode ? 'LIGADO (SEGURO)' : 'PRODUÇÃO REAL'}
            </button>
            {clientData?.metaTargets && (
              <span style={{ fontSize: 'var(--fs-xs)', color: '#94a3b8' }} title="Alvo da Meta resolvido para este cliente (o token nunca aparece)">
                Web: {clientData.metaTargets.web?.ok ? `pixel ${clientData.metaTargets.web.datasetId}` : clientData.metaTargets.web?.reason}
                {' · '}
                WhatsApp: {clientData.metaTargets.waba?.ok ? `dataset ${clientData.metaTargets.waba.datasetId}` : clientData.metaTargets.waba?.reason}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* ALERTA DE CONFIGURAÇÃO PENDENTE DE TRILHO WABA */}
      {!isWabaConfigured && clientData?.conversionTrackingEnabled && (
        <div
          style={{
            background: 'rgba(234, 179, 8, 0.1)',
            border: '1px solid rgba(234, 179, 8, 0.3)',
            borderRadius: 'var(--radius-lg)',
            padding: '14px 20px',
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-3)',
            color: '#fef08a',
            fontSize: 'var(--fs-base)',
          }}
        >
          <AlertTriangle size={20} color="#eab308" />
          <div>
            <strong>Trilho WhatsApp Business não configurado:</strong> Conta WABA ou Dataset não cadastrados nas configurações do cliente. Eventos Click-to-WhatsApp (CTWA) serão registrados no log como &quot;trilho não configurado&quot; até que as credenciais sejam preenchidas pela agência.
          </div>
        </div>
      )}

      {/* SUB-ABAS INTERNAS */}
      <div style={{ display: 'flex', borderBottom: '1px solid rgba(255, 255, 255, 0.1)', gap: 'var(--space-2)' }}>
        <button
          onClick={() => setActiveSubTab('rules')}
          style={{
            padding: '10px 18px',
            background: 'none',
            border: 'none',
            borderBottom: activeSubTab === 'rules' ? '2px solid #06b6d4' : '2px solid transparent',
            color: activeSubTab === 'rules' ? '#38bdf8' : '#94a3b8',
            fontWeight: activeSubTab === 'rules' ? 700 : 500,
            fontSize: 'var(--fs-base)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-2)',
          }}
        >
          <Layers size={16} />
          Regras & Gatilhos ({rules.length})
        </button>

        <button
          onClick={() => setActiveSubTab('review')}
          style={{
            padding: '10px 18px',
            background: 'none',
            border: 'none',
            borderBottom: activeSubTab === 'review' ? '2px solid #06b6d4' : '2px solid transparent',
            color: activeSubTab === 'review' ? '#38bdf8' : '#94a3b8',
            fontWeight: activeSubTab === 'review' ? 700 : 500,
            fontSize: 'var(--fs-base)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-2)',
          }}
        >
          <ShieldAlert size={16} />
          Fila de Revisão Humana
          {reviewQueue.length > 0 && (
            <span
              style={{
                background: '#ef4444',
                color: 'var(--white)',
                fontSize: 'var(--fs-xs)',
                padding: '2px 7px',
                borderRadius: 'var(--radius-md)',
                fontWeight: 700,
              }}
            >
              {reviewQueue.length}
            </span>
          )}
        </button>

        <button
          onClick={() => setActiveSubTab('audit')}
          style={{
            padding: '10px 18px',
            background: 'none',
            border: 'none',
            borderBottom: activeSubTab === 'audit' ? '2px solid #06b6d4' : '2px solid transparent',
            color: activeSubTab === 'audit' ? '#38bdf8' : '#94a3b8',
            fontWeight: activeSubTab === 'audit' ? 700 : 500,
            fontSize: 'var(--fs-base)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-2)',
          }}
        >
          <Clock size={16} />
          Log de Auditoria ({auditLogs.length})
        </button>

        <button
          onClick={() => setActiveSubTab('simulator')}
          style={{
            padding: '10px 18px',
            background: 'none',
            border: 'none',
            borderBottom: activeSubTab === 'simulator' ? '2px solid #06b6d4' : '2px solid transparent',
            color: activeSubTab === 'simulator' ? '#38bdf8' : '#94a3b8',
            fontWeight: activeSubTab === 'simulator' ? 700 : 500,
            fontSize: 'var(--fs-base)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-2)',
          }}
        >
          <Play size={16} />
          Simulador Interativo
        </button>
      </div>

      {/* ABA 1: REGRAS & GATILHOS */}
      {activeSubTab === 'rules' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 'var(--fs-base)', color: '#94a3b8' }}>
              Travas Ativas: Máximo de 1 disparo por lead por ciclo • No máximo 1 Purchase por funil • Confirmação de valor obrigatória.
            </span>
            {canEditRules && (
              <Button variant="primary"
                onClick={handleOpenCreateModal}
              >
                <Plus size={16} />
                Nova Regra
              </Button>
            )}
          </div>

          <div
            style={{
              background: 'rgba(15, 23, 42, 0.6)',
              border: '1px solid rgba(255, 255, 255, 0.08)',
              borderRadius: 'var(--radius-lg)',
              overflow: 'hidden',
            }}
          >
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 'var(--fs-base)' }}>
<caption className="sr-only">Regras de conversão</caption>
              <thead>
                <tr style={{ background: 'rgba(30, 41, 59, 0.8)', borderBottom: '1px solid rgba(255, 255, 255, 0.1)', color: '#94a3b8' }}>
                  <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)' }}>Nome da Regra</th>
                  <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)' }}>Etapa Vinculada</th>
                  <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)' }}>Evento Meta</th>
                  <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)' }}>Palavras-Chave (Pré-Filtro)</th>
                  <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)' }}>Emissor</th>
                  <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)' }}>Valor</th>
                  <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)' }}>Confirmação</th>
                  <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'right' }}>Ações</th>
                </tr>
              </thead>
              <tbody>
                {rules.map((rule) => (
                  <tr key={rule.id} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.05)', color: '#f1f5f9' }}>
                    <td style={{ padding: '14px 16px', fontWeight: 600 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                        {rule.name}
                        {rule.isPrimaryForStage && (
                          <span style={{ fontSize: 'var(--fs-xs)', background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8', padding: '2px 6px', borderRadius: '4px' }}>
                            PRINCIPAL
                          </span>
                        )}
                      </div>
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      <span style={{ background: 'rgba(255, 255, 255, 0.08)', padding: 'var(--space-1) var(--space-2)', borderRadius: 'var(--radius-sm)', fontSize: 'var(--fs-sm)' }}>
                        {rule.stage}
                      </span>
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      <span
                        style={{
                          fontWeight: 700,
                          color: rule.metaEvent === 'Purchase' ? '#34d399' : rule.metaEvent === 'NONE' ? '#94a3b8' : '#38bdf8',
                        }}
                      >
                        {rule.metaEvent}
                      </span>
                    </td>
                    <td style={{ padding: '14px 16px', maxWidth: '280px' }}>
                      {rule.keywords?.length === 0 ? (
                        <span style={{ color: '#64748b', fontStyle: 'italic' }}>Primeiro contato (sem palavras)</span>
                      ) : (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-1)' }}>
                          {rule.keywords.slice(0, 3).map((kw: string, i: number) => (
                            <span key={i} style={{ background: 'rgba(255, 255, 255, 0.05)', padding: '2px 6px', borderRadius: '4px', fontSize: 'var(--fs-xs)' }}>
                              {kw}
                            </span>
                          ))}
                          {rule.keywords.length > 3 && (
                            <span style={{ color: '#64748b', fontSize: 'var(--fs-xs)' }}>+{rule.keywords.length - 3}</span>
                          )}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '14px 16px', fontSize: 'var(--fs-sm)', color: '#cbd5e1' }}>
                      {rule.allowedSender === 'LEAD' ? 'Apenas Lead' : rule.allowedSender === 'ATTENDANT' ? 'Apenas Atendente' : 'Ambos'}
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      {rule.extractValueFromMessage ? (
                        <span style={{ color: '#38bdf8', fontSize: 'var(--fs-sm)' }}>Extrai do chat</span>
                      ) : Number(rule.defaultValueCents || 0) > 0 ? (
                        `R$ ${(Number(rule.defaultValueCents) / 100).toFixed(2)}`
                      ) : (
                        '-'
                      )}
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      {rule.requiresConfirmation ? (
                        <span style={{ color: '#f59e0b', fontSize: 'var(--fs-sm)', display: 'flex', alignItems: 'center', gap: 'var(--space-1)' }}>
                          <ShieldAlert size={14} /> Exige Aprovação
                        </span>
                      ) : (
                        <span style={{ color: '#10b981', fontSize: 'var(--fs-sm)' }}>Automático</span>
                      )}
                    </td>
                    <td style={{ padding: '14px 16px', textAlign: 'right' }}>
                      {canEditRules ? (
                        <div style={{ display: 'inline-flex', gap: 'var(--space-2)' }}>
                          <Button variant="ghost" size="sm" iconOnly
                            onClick={() => handleOpenEditModal(rule)}
                            title="Editar"
                          >
                            <Edit2 size={16} />
                          </Button>
                          <Button variant="ghost" size="sm" iconOnly
                            onClick={() => handleDeleteRule(rule.id)}
                            style={{ color: '#ef4444' }}
                            title="Excluir"
                          >
                            <Trash2 size={16} />
                          </Button>
                        </div>
                      ) : (
                        <span style={{ color: '#64748b', fontSize: 'var(--fs-sm)' }}>Visualização</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ABA 2: FILA DE REVISÃO HUMANA */}
      {activeSubTab === 'review' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div style={{ fontSize: 'var(--fs-base)', color: '#94a3b8' }}>
            Itens retidos com indícios de venda ou baixa confiança da IA (&lt; 80%). Revise antes do disparo para garantir qualidade máxima na Meta.
          </div>

          {reviewQueue.length === 0 ? (
            <div
              style={{
                padding: '48px',
                textAlign: 'center',
                background: 'rgba(15, 23, 42, 0.4)',
                borderRadius: 'var(--radius-lg)',
                color: '#94a3b8',
              }}
            >
              <ShieldCheck size={36} color="#10b981" style={{ margin: '0 auto 12px auto' }} />
              <p style={{ fontWeight: 600, fontSize: 'var(--fs-lg)', color: '#f8fafc' }}>Fila limpa!</p>
              <p style={{ fontSize: 'var(--fs-base)', margin: 0 }}>Nenhuma conversa retida aguardando revisão humana no momento.</p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              {reviewQueue.map((item) => (
                <div
                  key={item.id}
                  style={{
                    background: 'rgba(30, 41, 59, 0.7)',
                    border: '1px solid rgba(255, 255, 255, 0.1)',
                    borderRadius: 'var(--radius-lg)',
                    padding: 'var(--space-4) var(--space-5)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 'var(--space-4)',
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                      <span style={{ fontWeight: 700, color: '#f8fafc' }}>{item.leadName}</span>
                      <span style={{ fontSize: 'var(--fs-sm)', background: 'rgba(234, 179, 8, 0.2)', color: '#fde047', padding: '2px 8px', borderRadius: '4px' }}>
                        Confiança IA: {Math.round(item.confidenceScore * 100)}%
                      </span>
                      <span style={{ fontSize: 'var(--fs-sm)', color: '#38bdf8' }}>
                        Evento proposto: <strong>{item.proposedEvent}</strong>
                      </span>
                    </div>
                    <div style={{ fontSize: 'var(--fs-base)', color: '#cbd5e1', fontStyle: 'italic' }}>
                      &ldquo;{item.detectedText}&rdquo;
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                    <div style={{ textAlign: 'right' }}>
                      <span style={{ fontSize: 'var(--fs-xs)', color: '#94a3b8', display: 'block' }}>Valor Detectado:</span>
                      <span style={{ fontWeight: 700, color: '#34d399', fontSize: 'var(--fs-lg)' }}>
                        R$ {(Number(item.proposedValueCents || 0) / 100).toFixed(2)}
                      </span>
                    </div>

                    {canApprove && (
                      <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                        <Button variant="primary"
                          onClick={() => handleApproveReview(item)}
                        >
                          Aprovar Disparo
                        </Button>
                        <Button variant="danger"
                          onClick={() => handleRejectReview(item)}
                        >
                          Rejeitar
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ABA 3: LOG DE AUDITORIA */}
      {activeSubTab === 'audit' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <Filter size={16} color="#94a3b8" />
              <span style={{ fontSize: 'var(--fs-base)', color: '#94a3b8' }}>Filtrar por trilho:</span>
              {(['ALL', 'BUSINESS_MESSAGING', 'WEB_REUSED', 'UNTRACKED'] as const).map((r) => (
                <button
                  key={r}
                  onClick={() => setRailFilter(r)}
                  style={{
                    background: railFilter === r ? '#38bdf8' : 'rgba(255, 255, 255, 0.05)',
                    color: railFilter === r ? '#0f172a' : '#cbd5e1',
                    border: 'none',
                    padding: '4px 10px',
                    borderRadius: 'var(--radius-sm)',
                    fontSize: 'var(--fs-sm)',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {r === 'ALL' ? 'Todos' : r === 'BUSINESS_MESSAGING' ? 'Business Messaging' : r === 'WEB_REUSED' ? 'Web CAPI' : 'Sem Identificador'}
                </button>
              ))}
            </div>
          </div>

          <div
            style={{
              background: 'rgba(15, 23, 42, 0.6)',
              border: '1px solid rgba(255, 255, 255, 0.08)',
              borderRadius: 'var(--radius-lg)',
              overflow: 'hidden',
            }}
          >
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 'var(--fs-md)' }}>
<caption className="sr-only">Eventos enviados à Meta</caption>
              <thead>
                <tr style={{ background: 'rgba(30, 41, 59, 0.8)', borderBottom: '1px solid rgba(255, 255, 255, 0.1)', color: '#94a3b8' }}>
                  <th scope="col" style={{ padding: '12px 14px' }}>Data / Hora</th>
                  <th scope="col" style={{ padding: '12px 14px' }}>Lead</th>
                  <th scope="col" style={{ padding: '12px 14px' }}>Evento</th>
                  <th scope="col" style={{ padding: '12px 14px' }}>Valor</th>
                  <th scope="col" style={{ padding: '12px 14px' }}>Trilho</th>
                  <th scope="col" style={{ padding: '12px 14px' }}>Status</th>
                  <th scope="col" style={{ padding: '12px 14px' }}>Motivo / Detalhes</th>
                </tr>
              </thead>
              <tbody>
                {filteredLogs.length === 0 ? (
                  <tr>
                    <td colSpan={7} style={{ padding: 'var(--space-7)', textAlign: 'center', color: '#64748b' }}>
                      Nenhum evento registrado no log com o filtro selecionado.
                    </td>
                  </tr>
                ) : (
                  filteredLogs.map((log) => (
                    <tr key={log.id} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.05)', color: '#f1f5f9' }}>
                      <td style={{ padding: '12px 14px', color: '#94a3b8' }}>
                        {new Date(log.timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                      </td>
                      <td style={{ padding: '12px 14px', fontWeight: 600 }}>{log.leadName || log.leadId}</td>
                      <td style={{ padding: '12px 14px', fontWeight: 700, color: '#38bdf8' }}>{log.event}</td>
                      <td style={{ padding: '12px 14px' }}>
                        {Number(log.amountCents || 0) > 0 ? `R$ ${(Number(log.amountCents) / 100).toFixed(2)}` : '-'}
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        <span
                          style={{
                            fontSize: 'var(--fs-xs)',
                            padding: '2px 8px',
                            borderRadius: '4px',
                            fontWeight: 700,
                            background:
                              log.rail === 'BUSINESS_MESSAGING'
                                ? 'rgba(34, 197, 94, 0.15)'
                                : log.rail === 'WEB_REUSED'
                                ? 'rgba(56, 189, 248, 0.15)'
                                : 'rgba(239, 68, 68, 0.15)',
                            color:
                              log.rail === 'BUSINESS_MESSAGING'
                                ? '#4ade80'
                                : log.rail === 'WEB_REUSED'
                                ? '#38bdf8'
                                : '#f87171',
                          }}
                        >
                          {log.rail}
                        </span>
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        <span
                          style={{
                            fontSize: 'var(--fs-xs)',
                            fontWeight: 700,
                            color: log.status === 'DELIVERED' ? '#34d399' : log.status === 'ERROR' ? '#ef4444' : log.status === 'SIMULATED' ? '#94a3b8' : '#eab308',
                          }}
                        >
                          {log.status === 'DELIVERED' && 'ENTREGUE À META'}
                          {log.status === 'SIMULATED' && 'SIMULADO (NÃO ENVIADO)'}
                          {log.status === 'PENDING' && 'NA FILA'}
                          {log.status === 'NOT_SENT' && 'NÃO ENVIADO'}
                          {log.status === 'ERROR' && 'ERRO'}
                        </span>
                      </td>
                      <td style={{ padding: '12px 14px', color: '#94a3b8', maxWidth: '320px' }}>
                        {log.reason || log.metaResponse?.message || 'Processado com sucesso'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ABA 4: SIMULADOR INTERATIVO */}
      {activeSubTab === 'simulator' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-5)' }}>
          <div
            style={{
              background: 'rgba(30, 41, 59, 0.7)',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              borderRadius: 'var(--radius-lg)',
              padding: 'var(--space-5)',
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--space-4)',
            }}
          >
            <h3 style={{ fontSize: 'var(--fs-lg)', fontWeight: 700, margin: 0, color: '#f8fafc', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <Play size={20} color="#06b6d4" />
              Simulador de Mensagem de WhatsApp
            </h3>
            <p style={{ margin: 0, fontSize: 'var(--fs-md)', color: '#94a3b8' }}>
              Teste como a detecção em duas camadas e o roteador respondem a diferentes gatilhos e origens em tempo real.
            </p>

            <Field label="Telefone do Lead">
              <input id="conversion-1"
                type="text"
                value={simPhone}
                onChange={(e) => setSimPhone(e.target.value)}
                className="gfb-input"
              />
            </Field>

            <Field label="Quem enviou a mensagem?">
              <select id="conversion-2"
                value={simSender}
                onChange={(e) => setSimSender(e.target.value as any)}
                className="gfb-input"
              >
                <option value="LEAD">Lead (Cliente)</option>
                <option value="ATTENDANT">Atendente do WhatsApp</option>
              </select>
            </Field>

            <div>
              <label style={{ fontSize: 'var(--fs-sm)', color: '#94a3b8', display: 'block', marginBottom: '6px' }}>Origem da Conversa (Anúncio)</label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-md)', color: '#cbd5e1', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={simHasCtwa}
                  onChange={(e) => setSimHasCtwa(e.target.checked)}
                />
                Simular clique em anúncio Click-to-WhatsApp (injeta ctwa_clid)
              </label>
            </div>

            <Field label="Texto da Mensagem">
              <textarea id="conversion-3"
                rows={3}
                value={simText}
                onChange={(e) => setSimText(e.target.value)}
                className="gfb-input" style={{ resize: 'vertical' }}
              />
            </Field>

            <Button variant="primary"
              onClick={handleRunSimulator}
              disabled={isSimulating}
            >
              {isSimulating ? <RefreshCw size={16} className="animate-spin" /> : <Send size={16} />}
              Disparar Mensagem de Teste
            </Button>
          </div>

          <div
            style={{
              background: 'rgba(15, 23, 42, 0.8)',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              borderRadius: 'var(--radius-lg)',
              padding: 'var(--space-5)',
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--space-3)',
            }}
          >
            <h3 style={{ fontSize: 'var(--fs-lg)', fontWeight: 700, margin: 0, color: '#f8fafc' }}>Resultado da Simulação</h3>
            {!simResult ? (
              <div style={{ padding: '36px', textAlign: 'center', color: '#64748b', fontSize: 'var(--fs-base)' }}>
                Clique em &quot;Disparar Mensagem de Teste&quot; para visualizar o processamento e a decisão do roteador aqui.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', fontSize: 'var(--fs-md)' }}>
                <div style={{ padding: '10px', background: 'rgba(255, 255, 255, 0.05)', borderRadius: 'var(--radius-md)' }}>
                  <strong>Origem Detectada:</strong>{' '}
                  <span style={{ color: '#38bdf8' }}>{simResult.origin?.originType}</span>
                </div>
                <div style={{ padding: '10px', background: 'rgba(255, 255, 255, 0.05)', borderRadius: 'var(--radius-md)' }}>
                  <strong>Regras Avaliadas:</strong> {simResult.evaluationResults?.length || 0}
                </div>
                <pre
                  style={{
                    background: '#090d16',
                    padding: 'var(--space-3)',
                    borderRadius: 'var(--radius-md)',
                    color: '#a5f3fc',
                    fontSize: 'var(--fs-sm)',
                    overflowX: 'auto',
                    maxHeight: '260px',
                  }}
                >
                  {JSON.stringify(simResult, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL DE CRIAÇÃO / EDIÇÃO DE REGRA */}
      <Modal open={isModalOpen} onClose={() => setIsModalOpen(false)} title={editingRule ? 'Editar Regra de Conversão' : 'Nova Regra de Conversão WhatsApp'} size="lg">
            <form onSubmit={handleSaveRule} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
              <Field label="Nome da Regra">
                <input id="conversion-4"
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="Ex: Lead Qualificado (Interesse em Procedimento)"
                  className="gfb-input"
                />
              </Field>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-3)' }}>
                <Field label="Etapa do Funil">
                  <select id="conversion-5"
                    value={formStage}
                    onChange={(e) => setFormStage(e.target.value)}
                    className="gfb-input"
                  >
                    {(clientData?.stages || ['Novo Lead', 'Em Atendimento', 'Qualificado', 'Proposta', 'Venda', 'Perdido']).map((st: string) => (
                      <option key={st} value={st}>{st}</option>
                    ))}
                  </select>
                </Field>

                <Field label="Evento Meta CAPI">
                  <select id="conversion-6"
                    value={formMetaEvent}
                    onChange={(e) => setFormMetaEvent(e.target.value)}
                    className="gfb-input"
                  >
                    <option value="NONE">Não envia para a Meta (Apenas CRM)</option>
                    {ALLOWED_MESSAGING_EVENTS.map((ev) => (
                      <option key={ev} value={ev}>{ev}</option>
                    ))}
                  </select>
                </Field>
              </div>

              <Field label="Palavras-Chave de Pré-Filtro (separadas por vírgula)">
                <input id="conversion-7"
                  type="text"
                  value={formKeywords}
                  onChange={(e) => setFormKeywords(e.target.value)}
                  placeholder="orçamento, agendar, horário, preço (deixe vazio para 1ª mensagem)"
                  className="gfb-input"
                />
              </Field>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-3)' }}>
                <Field label="Quem pode disparar?">
                  <select id="conversion-8"
                    value={formAllowedSender}
                    onChange={(e) => setFormAllowedSender(e.target.value as any)}
                    className="gfb-input"
                  >
                    <option value="BOTH">Ambos (Lead ou Atendente)</option>
                    <option value="LEAD">Apenas o Lead</option>
                    <option value="ATTENDANT">Apenas o Atendente</option>
                  </select>
                </Field>

                <Field label="Valor Padrão (R$)">
                  <input id="conversion-9"
                    type="number"
                    step="0.01"
                    value={formDefaultValue}
                    onChange={(e) => setFormDefaultValue(e.target.value)}
                    className="gfb-input"
                  />
                </Field>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', marginTop: '6px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-md)', color: '#cbd5e1', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={formExtractValue}
                    onChange={(e) => setFormExtractValue(e.target.checked)}
                  />
                  Extrair valor monetário automaticamente do texto da mensagem
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-md)', color: '#cbd5e1', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={formRequiresConfirmation}
                    onChange={(e) => setFormRequiresConfirmation(e.target.checked)}
                  />
                  Exigir confirmação humana antes de enviar à Meta (Fila de Revisão)
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-md)', color: '#cbd5e1', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={formClosesCycle}
                    onChange={(e) => setFormClosesCycle(e.target.checked)}
                  />
                  Encerra ciclo de atendimento do lead ao disparar
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-md)', color: '#cbd5e1', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={formIsPrimary}
                    onChange={(e) => setFormIsPrimary(e.target.checked)}
                  />
                  Evento principal desta etapa (disparado ao mover o lead para cá)
                </label>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-3)', marginTop: 'var(--space-4)' }}>
                <Button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                >
                  Cancelar
                </Button>
                <Button variant="primary"
                  type="submit"
                >
                  Salvar Regra
                </Button>
              </div>
            </form>
      </Modal>
    </div>
  );
}
