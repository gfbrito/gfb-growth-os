import type { CrmSubTab } from '../../types/crm';

export const subTabTitles: Record<CrmSubTab, { title: string; desc: string; tag: string }> = {
  leads: {
    title: 'Base de Leads',
    desc: 'Gestão de contatos, temperatura da base, pontos de engajamento e histórico 360°.',
    tag: 'Base de Contatos',
  },
  products: {
    title: 'Produtos & Catálogo',
    desc: 'Infoprodutos cadastrados, planos de assinatura, preços e esteiras ativas.',
    tag: 'Catálogo',
  },
  sales: {
    title: 'Gestão de Vendas & Pedidos',
    desc: 'Monitoramento de pedidos aprovados, pendentes, ticket médio e canais de aquisição.',
    tag: 'Vendas',
  },
  recovery: {
    title: 'Recuperação de Vendas',
    desc: 'Carrinhos abandonados, PIX pendentes e recusas de cartão em tempo real.',
    tag: 'Anti-Abandono',
  },
  automations: {
    title: 'Automações & Réguas de Disparo',
    desc: 'Sequências automáticas por gatilho de checkout, carrinho abandonado e aniversário.',
    tag: 'Automações',
  },
  conversionRules: {
    title: 'Eventos & Gatilhos de WhatsApp',
    desc: 'Motor de conversões por conversa para negócios locais, classificação de etapas e CAPI Gateway.',
    tag: 'Gatilhos CAPI',
  },
  chat: {
    title: 'Inbox WhatsApp',
    desc: 'Atendimento e chat em tempo real conectado à esteira anti-ban.',
    tag: 'WhatsApp',
  },
  broadcasts: {
    title: 'Mensagens em Massa',
    desc: 'Campanhas segmentadas de disparo em lote com motor anti-ban SendGate.',
    tag: 'Disparos',
  },
  import: {
    title: 'Importador de CSV',
    desc: 'Importação assistida de contatos e histórico em 4 etapas guiadas.',
    tag: 'Importação',
  },
  subscriptions: {
    title: 'Assinaturas & Recorrência',
    desc: 'Gestão de assinantes, prazos de renovação e métricas de retenção.',
    tag: 'Recorrência',
  },
  notifications: {
    title: 'Notificações & Pendências',
    desc: 'Alertas operacionais do sistema, novos produtos detectados e webhooks.',
    tag: 'Alertas',
  },
  settings: {
    title: 'Configurações do CRM',
    desc: 'Webhooks de venda (Kiwify, Hotmart, Eduzz) e campos customizados.',
    tag: 'Configurações',
  },
};
