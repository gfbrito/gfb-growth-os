import { useState, useEffect } from 'react';
import type { Lead } from '../../types/crm';
import { toast } from '../ui/Toast';
import { confirmDialog } from '../ui/ConfirmDialog';
import { getJson } from './api';
import type { CrmDataScope } from './types';
import type { LeadProfileData } from './useLeadProfile';

/**
 * Base de leads (sub-aba leads): filtros, busca com debounce e paginação no servidor, cadastro/edição
 * (LeadFormModal), exclusão e export CSV do filtro atual.
 */
export function useLeads({ clientId, currentTab, reloadKey, setLoadError, onLoadError }: CrmDataScope, reloadCrmData: () => void, profile: LeadProfileData) {
  const { selectedLead, handleCloseLeadProfile } = profile;
  const [leads, setLeads] = useState<Lead[]>([]);
  const [searchLead, setSearchLead] = useState('');
  const [filterTemp, setFilterTemp] = useState<string>('ALL');
  const [filterStage, setFilterStage] = useState<string>('ALL');
  const [filterOrigin, setFilterOrigin] = useState<string>('ALL');
  const [leadPage, setLeadPage] = useState(1);
  const leadsPerPage = 25;
  const [leadsTotal, setLeadsTotal] = useState(0);
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [isLeadModalOpen, setIsLeadModalOpen] = useState(false);
  const [editingLead, setEditingLead] = useState<Lead | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchLead.trim()), 300);
    return () => clearTimeout(t);
  }, [searchLead]);

  useEffect(() => {
    // A sub-aba de massa monta a audiência no servidor (CrmBroadcasts); aqui só a base de leads
    if (!clientId || currentTab !== 'leads') return;
    const ctrl = new AbortController();
    const params = new URLSearchParams({ clientId });
    if (filterTemp !== 'ALL') params.set('temperature', filterTemp);
    if (filterStage !== 'ALL') params.set('stage', filterStage);
    if (filterOrigin !== 'ALL') params.set('origin', filterOrigin);
    if (debouncedSearch) params.set('search', debouncedSearch);
    params.set('limit', String(leadsPerPage));
    params.set('offset', String((leadPage - 1) * leadsPerPage));
    setLoadError(null);
    getJson(`/api/crm/leads?${params.toString()}`, ctrl.signal)
      .then((data) => {
        setLeads(data.leads || []);
        setLeadsTotal(Number(data.total) || 0);
      })
      .catch(onLoadError);
    return () => ctrl.abort();
  }, [clientId, currentTab, filterTemp, filterStage, filterOrigin, debouncedSearch, leadPage, reloadKey]);

  const handleSaveLead = async (leadData: Partial<Lead>) => {
    if (editingLead) {
      const res = await fetch(`/api/crm/leads/${editingLead.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(leadData),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Erro ao atualizar lead');
      }
    } else {
      const res = await fetch(`/api/crm/leads`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(leadData),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Erro ao cadastrar lead');
      }
    }
    reloadCrmData();
  };

  const handleDeleteLead = async (id: string) => {
    const lead = leads.find((l) => l.id === id);
    const label = lead ? `${lead.name} (${lead.email || lead.phone})` : 'este lead';
    if (!(await confirmDialog({ title: `Excluir ${label}?`, message: 'Isso apaga o contato, conversas, recuperação e anonimiza os pedidos dele. Não dá para desfazer.', confirmLabel: 'Excluir lead', tone: 'danger' }))) return;
    try {
      const res = await fetch(`/api/crm/leads/${id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Não foi possível excluir o lead.');
      if (selectedLead?.id === id) handleCloseLeadProfile();
      reloadCrmData();
    } catch (err: any) {
      toast.error(err.message || 'Não foi possível excluir o lead.');
    }
  };

  /** Exporta todos os leads do filtro atual (busca as páginas no servidor). Célula com fórmula vira texto. */
  const handleExportLeadsCsv = async () => {
    const cell = (v: unknown) => {
      let t = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
      return `"${t.replace(/"/g, '""')}"`;
    };
    try {
      const all: Lead[] = [];
      const params = new URLSearchParams({ clientId, limit: '200' });
      if (filterTemp !== 'ALL') params.set('temperature', filterTemp);
      if (filterStage !== 'ALL') params.set('stage', filterStage);
      if (filterOrigin !== 'ALL') params.set('origin', filterOrigin);
      if (debouncedSearch) params.set('search', debouncedSearch);
      for (let offset = 0; offset < 50000; offset += 200) {
        params.set('offset', String(offset));
        const d = await getJson(`/api/crm/leads?${params.toString()}`);
        all.push(...(d.leads || []));
        if (!d.leads || d.leads.length < 200) break;
      }
      const headers = ['ID', 'Nome', 'Email', 'Telefone', 'CPF', 'Nascimento', 'Temperatura', 'Estágio', 'Pontos de engajamento', 'Gasto Total (R$)', 'Origem', 'Tags'];
      const rows = all.map((l) => [
        l.id,
        l.name,
        l.email,
        l.phone,
        l.cpf || '',
        l.birthDate || '',
        l.temperature,
        l.stage,
        l.rfmPoints,
        (Number(l.totalSpentCents) / 100).toFixed(2),
        l.origin || 'MANUAL',
        (l.tags || []).join(', '),
      ].map(cell).join(','));
      const blob = new Blob(['\ufeff' + [headers.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `leads_export_${clientId}_${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast.error(err.message || 'Não foi possível exportar os leads.');
    }
  };

  // Filtros, busca e paginação no servidor (DB-2, PERF-3)
  const filteredLeads = leads;
  const totalPages = Math.ceil(leadsTotal / leadsPerPage) || 1;
  const paginatedLeads = leads;

  return {
    leads, setLeads, searchLead, setSearchLead, filterTemp, setFilterTemp, filterStage, setFilterStage, filterOrigin, setFilterOrigin, leadPage, setLeadPage, leadsTotal, setLeadsTotal, debouncedSearch, setDebouncedSearch, isLeadModalOpen, setIsLeadModalOpen, editingLead, setEditingLead, leadsPerPage,
    handleSaveLead, handleDeleteLead, handleExportLeadsCsv,
    filteredLeads, totalPages, paginatedLeads,
  };
}

export type LeadsData = ReturnType<typeof useLeads>;
