import React from 'react';
import { Users, ShoppingBag, AlertCircle, Zap, Clock, Gift } from 'lucide-react';

/** Formatação da prévia do WhatsApp e metadados de gatilho das automações (funções puras). */
export const formatWhatsAppText = (text: string) => {
  if (!text) return null;
  const sample = text
    .replace(/{primeiro_nome}/gi, 'Camila')
    .replace(/{nome}/gi, 'Camila')
    .replace(/{produto}/gi, 'Programa Primeira Página (PPP)')
    .replace(/{valor}/gi, 'R$ 997,00')
    .replace(/{link}/gi, 'https://pay.kiwify.com.br/h89yK2?cupom=VIP10');

  const lines = sample.split('\n');

  const parseLine = (line: string): React.ReactNode[] => {
    const regex = /(\*[^*]+\*|_[^_]+_|~[^~]+~|https?:\/\/[^\s]+)/g;
    const parts: React.ReactNode[] = [];
    let lastIndex = 0;
    let match;

    while ((match = regex.exec(line)) !== null) {
      if (match.index > lastIndex) {
        parts.push(line.substring(lastIndex, match.index));
      }
      const raw = match[0];
      if (raw.startsWith('*') && raw.endsWith('*')) {
        parts.push(<strong key={match.index} style={{ fontWeight: 700, color: 'var(--white)' }}>{raw.slice(1, -1)}</strong>);
      } else if (raw.startsWith('_') && raw.endsWith('_')) {
        parts.push(<em key={match.index} style={{ fontStyle: 'italic', color: '#e9edef' }}>{raw.slice(1, -1)}</em>);
      } else if (raw.startsWith('~') && raw.endsWith('~')) {
        parts.push(<del key={match.index} style={{ textDecoration: 'line-through', opacity: 0.75 }}>{raw.slice(1, -1)}</del>);
      } else if (raw.startsWith('http')) {
        parts.push(
          <a key={match.index} href={raw} target="_blank" rel="noreferrer" style={{ color: '#53bdeb', textDecoration: 'underline', wordBreak: 'break-all' }}>
            {raw}
          </a>
        );
      }
      lastIndex = regex.lastIndex;
    }

    if (lastIndex < line.length) {
      parts.push(line.substring(lastIndex));
    }

    return parts.length > 0 ? parts : [line];
  };

  return lines.map((l, idx) => (
    <React.Fragment key={idx}>
      {parseLine(l)}
      {idx < lines.length - 1 && <br />}
    </React.Fragment>
  ));
};

export const getTriggerMeta = (type: string) => {
  switch (type) {
    case 'ABANDONED_CART':
      return {
        label: 'Carrinho Abandonado',
        desc: 'Disparado quando o checkout é iniciado mas o pagamento não é finalizado',
        badgeColor: '#F59E0B',
        bg: 'rgba(245, 158, 11, 0.15)',
        border: 'rgba(245, 158, 11, 0.3)',
        icon: ShoppingBag,
      };
    case 'PENDING_PIX_BOLETO':
      return {
        label: 'Pix / Boleto Pendente',
        desc: 'Disparado para lembrar o cliente antes do vencimento do código Pix ou boleto',
        badgeColor: 'var(--cyan-500)',
        bg: 'rgba(6, 182, 212, 0.15)',
        border: 'rgba(6, 182, 212, 0.3)',
        icon: Clock,
      };
    case 'PAYMENT_REFUSED':
      return {
        label: 'Cartão Recusado',
        desc: 'Disparado quando o banco emissor recusa a cobrança no cartão de crédito',
        badgeColor: '#EF4444',
        bg: 'rgba(239, 68, 68, 0.15)',
        border: 'rgba(239, 68, 68, 0.3)',
        icon: AlertCircle,
      };
    case 'NEW_LEAD':
      return {
        label: 'Novo Lead Cadastrado',
        desc: 'Disparado na entrada de novo lead por formulário ou página de captura',
        badgeColor: '#8B5CF6',
        bg: 'rgba(139, 92, 246, 0.15)',
        border: 'rgba(139, 92, 246, 0.3)',
        icon: Users,
      };
    case 'BIRTHDAY':
      return {
        label: 'Aniversário do Lead',
        desc: 'Disparado às 09:00 no dia do aniversário do cliente com cupom especial',
        badgeColor: '#EC4899',
        bg: 'rgba(236, 72, 153, 0.15)',
        border: 'rgba(236, 72, 153, 0.3)',
        icon: Gift,
      };
    default:
      return {
        label: type,
        desc: 'Gatilho operacional configurado no CRM',
        badgeColor: 'var(--accent-green)',
        bg: 'rgba(16, 185, 129, 0.15)',
        border: 'rgba(16, 185, 129, 0.3)',
        icon: Zap,
      };
  }
};

export const formatAutomationDate = (dateStr?: string) => {
  if (!dateStr) return '15/03/2026';
  try {
    const d = new Date(dateStr);
    return isNaN(d.getTime()) ? dateStr : d.toLocaleDateString('pt-BR');
  } catch {
    return dateStr;
  }
};
