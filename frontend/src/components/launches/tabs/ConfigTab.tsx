import React, { useState, useEffect } from 'react';
import type { Launch } from '../launchTypes';
import { updateLaunch, deleteLaunch, fetchConnectedInstances } from '../launchApi';
import { useCapabilities, ATTENDANT_HINT } from '../../../auth';
import {
  Settings,
  Save,
  CheckCircle2,
  Trash2,
  AlertTriangle,
  Smartphone,
  Layers,
  Bot,
  ShieldAlert,
} from 'lucide-react';
import { toast } from '../../ui/Toast';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Field';

interface ConfigTabProps {
  launch: Launch;
  onLaunchUpdated: (launch: Launch) => void;
  onDeleted: () => void;
}

export function ConfigTab({ launch, onLaunchUpdated, onDeleted }: ConfigTabProps) {
  const { canManage } = useCapabilities();
  // Form state
  const [name, setName] = useState<string>(launch.name);
  const [slug, setSlug] = useState<string>(launch.slug);
  const [description, setDescription] = useState<string>(launch.description || '');
  const [logoUrl, setLogoUrl] = useState<string>(launch.logoUrl || '');
  const [instanceKey, setInstanceKey] = useState<string>(launch.instanceKey);

  const [memberLimit, setMemberLimit] = useState<number>(launch.memberLimitPerGroup);
  const [autoCreateEnabled, setAutoCreateEnabled] = useState<boolean>(launch.autoCreateEnabled);
  const [autoCreateThreshold, setAutoCreateThreshold] = useState<number>(launch.autoCreateThresholdPercent);
  const [fillOrder, setFillOrder] = useState<Launch['fillOrder']>(launch.fillOrder);
  const [groupNamePattern, setGroupNamePattern] = useState<string>(launch.groupNamePattern);
  const [groupDescription, setGroupDescription] = useState<string>(launch.groupDescription);

  const [aiEnabled, setAiEnabled] = useState<boolean>(launch.aiEnabled);
  const [aiSystemPrompt, setAiSystemPrompt] = useState<string>(launch.aiSystemPrompt || '');

  const [instances, setInstances] = useState<any[]>([]);
  const [saving, setSaving] = useState<boolean>(false);
  const [savedSuccess, setSavedSuccess] = useState<boolean>(false);

  // Danger Zone delete state
  const [deleteConfirmationText, setDeleteConfirmationText] = useState<string>('');
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  useEffect(() => {
    fetchConnectedInstances().then((inst) => setInstances(inst));
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSaving(true);
      const updated = await updateLaunch(launch.id, {
        name,
        slug,
        description,
        logoUrl: logoUrl || null,
        instanceKey,
        memberLimitPerGroup: memberLimit,
        autoCreateEnabled,
        autoCreateThresholdPercent: autoCreateThreshold,
        fillOrder,
        groupNamePattern,
        groupDescription,
        aiEnabled,
        aiSystemPrompt,
      });
      onLaunchUpdated(updated);
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 2500);
    } catch (err: any) {
      toast.error(err.message || 'Erro ao salvar configurações');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (deleteConfirmationText !== launch.name) {
      toast('Você deve digitar o nome exato do lançamento para confirmar');
      return;
    }

    try {
      setIsDeleting(true);
      await deleteLaunch(launch.id, deleteConfirmationText);
      onDeleted();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao excluir lançamento');
      setIsDeleting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
      <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
        {/* Card 1: Informações Gerais */}
        <div className="glass-panel" style={{ padding: 'var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', borderBottom: '1px solid var(--border-subtle)', paddingBottom: 'var(--space-3)' }}>
            <Settings size={18} color="var(--accent-cyan)" />
            <h3 style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, color: 'var(--white)' }}>Dados Básicos do Lançamento</h3>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 'var(--space-4)' }}>
            <Field label="Nome do Lançamento">
              <input id="configtab-1"
                type="text"
                className="gfb-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </Field>

            <div>
              <label htmlFor="configtab-2" className="gfb-field__label">
                Slug Público (URL /l/:slug)
              </label>
              <input id="configtab-2"
                type="text"
                className="gfb-input"
                value={slug}
                onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                required
              />
              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent-cyan)', marginTop: '2px', display: 'block' }}>
                http://localhost:3000/l/{slug}
              </span>
            </div>

            <Field label="Instância do WhatsApp Responsável">
              <select id="configtab-3"
                className="gfb-input"
                value={instanceKey}
                onChange={(e) => setInstanceKey(e.target.value)}
              >
                {instances.map((i) => (
                  <option key={i.instanceKey} value={i.instanceKey}>
                    {i.name} ({i.phone || i.instanceKey}) — {i.status}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="URL do Logo (Opcional)">
              <input id="configtab-4"
                type="url"
                className="gfb-input"
                placeholder="https://..."
                value={logoUrl}
                onChange={(e) => setLogoUrl(e.target.value)}
              />
            </Field>
          </div>

          <Field label="Descrição Pública / Objetivos">
            <textarea id="configtab-5"
              className="gfb-input"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
        </div>

        {/* Card 2: Regras dos Grupos & Auto-Criação */}
        <div className="glass-panel" style={{ padding: 'var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', borderBottom: '1px solid var(--border-subtle)', paddingBottom: 'var(--space-3)' }}>
            <Layers size={18} color="var(--accent-green)" />
            <h3 style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, color: 'var(--white)' }}>Regras de Distribuição & Grupos</h3>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 'var(--space-4)' }}>
            <Field label="Capacidade Máxima por Grupo">
              <input id="configtab-6"
                type="number"
                min={50}
                max={1024}
                className="gfb-input"
                value={memberLimit}
                onChange={(e) => setMemberLimit(Number(e.target.value))}
              />
            </Field>

            <Field label="Ordem de Preenchimento">
              <select id="configtab-7"
                className="gfb-input"
                value={fillOrder}
                onChange={(e) => setFillOrder(e.target.value as any)}
              >
                <option value="PROPORTIONAL">Proporcional (Equilibra membros igualmente)</option>
                <option value="SEQUENTIAL">Sequencial (Enche grupo 1 até o limite, depois 2...)</option>
              </select>
            </Field>

            <div>
              <label htmlFor="configtab-8" className="gfb-field__label">
                Padrão de Nome do Grupo
              </label>
              <input id="configtab-8"
                type="text"
                className="gfb-input"
                value={groupNamePattern}
                onChange={(e) => setGroupNamePattern(e.target.value)}
              />
              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', marginTop: '2px', display: 'block' }}>
                Use <code>{'{nome}'}</code> e <code>{'{n}'}</code>
              </span>
            </div>
          </div>

          <div style={{ background: 'rgba(255,255,255,0.02)', padding: '14px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-base)', color: 'var(--white)', cursor: 'pointer', fontWeight: 600 }}>
              <input
                type="checkbox"
                checked={autoCreateEnabled}
                onChange={(e) => setAutoCreateEnabled(e.target.checked)}
              />
              Ativar auto-criação de grupos pelo WhatsApp quando atingir ocupação crítica
            </label>

            {autoCreateEnabled && (
              <div style={{ paddingLeft: 'var(--space-6)', display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)' }}>
                  Gera novo grupo automaticamente ao atingir:
                </span>
                <input
                  type="number"
                  min={50}
                  max={99}
                  className="gfb-input"
                  style={{ width: '80px' }}
                  value={autoCreateThreshold}
                  onChange={(e) => setAutoCreateThreshold(Number(e.target.value))}
                />
                <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--accent-cyan)', fontWeight: 700 }}>% das vagas</span>
              </div>
            )}
          </div>

          <Field label="Descrição Padrão dos Grupos">
            <textarea id="configtab-9"
              className="gfb-input"
              rows={3}
              value={groupDescription}
              onChange={(e) => setGroupDescription(e.target.value)}
            />
          </Field>
        </div>

        {/* Card 3: IA do Lançamento */}
        <div className="glass-panel" style={{ padding: 'var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', borderBottom: '1px solid var(--border-subtle)', paddingBottom: 'var(--space-3)' }}>
            <Bot size={18} color="var(--accent-cyan)" />
            <h3 style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, color: 'var(--white)' }}>Assistente de IA do Lançamento</h3>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-base)', color: 'var(--white)', cursor: 'pointer', fontWeight: 600 }}>
            <input
              type="checkbox"
              checked={aiEnabled}
              onChange={(e) => setAiEnabled(e.target.checked)}
            />
            Ativar sugestões automáticas de IA na caixa de entrada
          </label>

          {aiEnabled && (
            <Field label="System Prompt / Persona da IA">
              <textarea id="configtab-10"
                className="gfb-input"
                rows={3}
                placeholder="Ex: Você é a assistente oficial da Bruna Ortiz. Responda dúvidas sobre inscrições com cordialidade..."
                value={aiSystemPrompt}
                onChange={(e) => setAiSystemPrompt(e.target.value)}
              />
            </Field>
          )}
        </div>

        {/* Submit Button */}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          {!canManage && (
            <span style={{ alignSelf: 'center', marginRight: 'var(--space-3)', fontSize: 'var(--fs-md)', color: 'var(--text-muted)' }}>
              Alterar a configuração do lançamento: {ATTENDANT_HINT}
            </span>
          )}
          <Button
            type="submit"
            disabled={saving || !canManage}
            variant="primary"
            style={{ display: 'flex' }}
          >
            {savedSuccess ? <CheckCircle2 size={16} /> : <Save size={16} />}
            {saving ? 'Salvando...' : savedSuccess ? 'Configurações Salvas!' : 'Salvar Alterações'}
          </Button>
        </div>
      </form>

      {/* Danger Zone: Exclusão com confirmação de digitação do nome exato (B6.5). O atendente não exclui (denyAttendant). */}
      {canManage && (
      <div
        className="glass-panel"
        style={{
          padding: 'var(--space-6)',
          border: '1px solid rgba(244, 63, 94, 0.4)',
          background: 'rgba(244, 63, 94, 0.04)',
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--space-4)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          <AlertTriangle size={20} color="var(--accent-rose)" />
          <h3 style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, color: 'var(--accent-rose)' }}>Zona de Perigo — Excluir Lançamento</h3>
        </div>

        <p style={{ fontSize: 'var(--fs-md)', color: 'var(--text-muted)', lineHeight: 1.5 }}>
          Esta ação removerá permanentemente o lançamento e desvinculará todos os grupos. Os grupos reais no WhatsApp <strong>não</strong> serão apagados. Para confirmar a exclusão, digite o nome exato do lançamento abaixo:
        </p>

        <div style={{ background: 'rgba(0,0,0,0.3)', padding: '10px 14px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)' }}>
          <code style={{ color: 'var(--white)', fontSize: 'var(--fs-base)', fontWeight: 700 }}>{launch.name}</code>
        </div>

        <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            type="text"
            className="gfb-input"
            placeholder="Digite o nome exato aqui..."
            value={deleteConfirmationText}
            onChange={(e) => setDeleteConfirmationText(e.target.value)}
            style={{ maxWidth: '380px' }}
          />

          <Button
            type="button"
            onClick={handleDelete}
            disabled={deleteConfirmationText !== launch.name || isDeleting}
            style={{ display: 'flex', background: deleteConfirmationText === launch.name ? 'rgba(244, 63, 94, 0.2)' : 'rgba(255,255,255,0.02)', border: deleteConfirmationText === launch.name ? '1px solid var(--accent-rose)' : '1px solid var(--border-subtle)', color: deleteConfirmationText === launch.name ? 'var(--accent-rose)' : 'var(--text-dim)', cursor: deleteConfirmationText === launch.name ? 'pointer' : 'not-allowed' }}
          >
            <Trash2 size={16} />
            {isDeleting ? 'Excluindo...' : 'Excluir Definitivamente'}
          </Button>
        </div>
      </div>
      )}
    </div>
  );
}
