import React, { useState, useEffect } from 'react';
import { Modal } from '../../organic/ui/Modal';
import type { Launch } from '../launchTypes';
import { createLaunch, fetchConnectedInstances } from '../launchApi';
import { Sparkles, Plus } from 'lucide-react';
import { toast } from '../../ui/Toast';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Field';

interface LaunchCreateModalProps {
  clientId: string;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (newLaunch: Launch) => void;
}

export function LaunchCreateModal({
  clientId,
  isOpen,
  onClose,
  onSuccess,
}: LaunchCreateModalProps) {
  const [name, setName] = useState<string>('');
  const [slug, setSlug] = useState<string>('');
  const [description, setDescription] = useState<string>('');
  const [instanceKey, setInstanceKey] = useState<string>('');
  const [instances, setInstances] = useState<any[]>([]);
  const [memberLimit, setMemberLimit] = useState<number>(1000);
  const [fillOrder, setFillOrder] = useState<'PROPORTIONAL' | 'SEQUENTIAL'>('PROPORTIONAL');
  const [autoCreateEnabled, setAutoCreateEnabled] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);

  useEffect(() => {
    if (isOpen) {
      fetchConnectedInstances().then((instList) => {
        setInstances(instList);
        if (instList.length > 0 && !instanceKey) {
          setInstanceKey(instList[0].instanceKey);
        }
      });
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleNameChange = (val: string) => {
    setName(val);
    const generated = val
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    setSlug(generated);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    try {
      setSubmitting(true);
      const created = await createLaunch({
        name,
        slug: slug || undefined,
        description: description || undefined,
        clientId,
        instanceKey: instanceKey || undefined,
        memberLimitPerGroup: memberLimit,
        fillOrder,
        autoCreateEnabled,
        status: 'ACTIVE',
      });
      onSuccess(created);
      onClose();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao criar lançamento');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={isOpen} onClose={onClose} title="Criar Novo Lançamento" size="md">
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <Field label="Nome do Lançamento">
            <input id="launchcrea-1"
              type="text"
              className="gfb-input"
              placeholder="Ex: Turma Novembro - Mestres do Tráfego"
              value={name}
              onChange={(e) => handleNameChange(e.target.value)}
              required
            />
          </Field>

          <div>
            <label htmlFor="launchcrea-2" className="gfb-field__label">
              Slug do Link Inteligente (/l/:slug)
            </label>
            <input id="launchcrea-2"
              type="text"
              className="gfb-input"
              placeholder="turma-novembro"
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
              required
            />
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent-cyan)', marginTop: '2px', display: 'block' }}>
              Link de entrada: http://localhost:3000/l/{slug || 'slug-do-link'}
            </span>
          </div>

          <Field label="Instância do WhatsApp Responsável">
            <select id="launchcrea-3"
              className="gfb-input"
              value={instanceKey}
              onChange={(e) => setInstanceKey(e.target.value)}
            >
              {instances.map((i) => (
                <option key={i.instanceKey} value={i.instanceKey}>
                  {i.name} ({i.phone || i.instanceKey})
                </option>
              ))}
            </select>
          </Field>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-4)' }}>
            <Field label="Limite por Grupo">
              <input id="launchcrea-4"
                type="number"
                min={50}
                max={1024}
                className="gfb-input"
                value={memberLimit}
                onChange={(e) => setMemberLimit(Number(e.target.value))}
              />
            </Field>

            <Field label="Preenchimento">
              <select id="launchcrea-5"
                className="gfb-input"
                value={fillOrder}
                onChange={(e) => setFillOrder(e.target.value as any)}
              >
                <option value="PROPORTIONAL">Proporcional</option>
                <option value="SEQUENTIAL">Sequencial</option>
              </select>
            </Field>
          </div>

          <Field label="Descrição / Objetivos (Opcional)">
            <textarea id="launchcrea-6"
              className="gfb-input"
              rows={2}
              placeholder="Descreva o propósito da captação deste lançamento..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-3)', marginTop: '6px' }}>
            <Button type="button" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={submitting} variant="primary" style={{ display: 'flex' }}>
              <Plus size={16} /> {submitting ? 'Criando...' : 'Criar Lançamento'}
            </Button>
          </div>
        </form>
    </Modal>
  );
}
