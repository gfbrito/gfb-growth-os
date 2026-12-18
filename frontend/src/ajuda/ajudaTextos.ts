/**
 * 3.8/1: textos do "?" de ajuda, num lugar só para revisão. Só texto, sem lógica (a lógica está em ajudaPapel.ts).
 * Regras da 9.3: frase curta, português simples, sem emoji, sem travessão, sem jargão
 * (instância, gateway, token, webhook, pareado) e sem prometer segurança, rapidez ou facilidade.
 * Cada tela tem três textos: "O que é isso", "O que fazer se não funciona" e "No seu papel".
 */

import { TEXTOS_TELAS } from './ajudaTextosTelas.ts';

export type Papel = 'OWNER' | 'ADMIN' | 'GESTOR' | 'CLIENT' | 'COLLABORATOR';
export type TelaAjuda =
  | 'lista' | 'conversa' | 'lead'
  // 3.8/2: abas do menu do cliente
  | 'dashboard' | 'organic' | 'traffic' | 'tasks' | 'reports' | 'crm' | 'automacoes' | 'whatsapp' | 'media'
  // 6.6/2: base de conhecimento da IA (só agência)
  | 'conhecimento';

export interface TextosTela {
  titulo: string;
  oQueE: string;
  /** Padrão para todos os papéis; `seNaoFuncionaPorPapel` troca por papel. */
  seNaoFunciona: string;
  seNaoFuncionaPorPapel: Partial<Record<Papel, string>>;
  noSeuPapel: Record<Papel, string>;
}

const AVISO_AGENCIA = 'Se uma mensagem não chega, confira a conexão do número na aba WhatsApp. Se o número estiver desconectado, conecte de novo.';
const AVISO_CLIENTE = 'Se uma mensagem não chega, fale com a agência para conferir a conexão do número.';

export const TEXTOS: Record<TelaAjuda, TextosTela> = {
  ...TEXTOS_TELAS,
  lista: {
    titulo: 'Ajuda: lista de conversas',
    oQueE:
      'Aqui ficam as conversas de WhatsApp deste cliente. Cada linha mostra o contato, a última mensagem, a hora e quem está com a conversa. Use a busca e os filtros para achar uma conversa.',
    seNaoFunciona:
      'Se a lista estiver vazia, ainda não chegou mensagem em nenhum número conectado. Se uma conversa não aparece, tire o filtro ativo e busque pelo telefone.',
    seNaoFuncionaPorPapel: {
      OWNER: `Se a lista estiver vazia, ainda não chegou mensagem. Se uma conversa não aparece, tire o filtro ativo e busque pelo telefone. ${AVISO_AGENCIA}`,
      ADMIN: `Se a lista estiver vazia, ainda não chegou mensagem. Se uma conversa não aparece, tire o filtro ativo e busque pelo telefone. ${AVISO_AGENCIA}`,
      GESTOR: `Se a lista estiver vazia, ainda não chegou mensagem. Se uma conversa não aparece, tire o filtro ativo e busque pelo telefone. ${AVISO_AGENCIA}`,
      CLIENT: `Se a lista estiver vazia, ainda não chegou mensagem. Se uma conversa não aparece, tire o filtro ativo e busque pelo telefone. ${AVISO_CLIENTE}`,
      COLLABORATOR:
        'Se uma conversa não aparece, tire o filtro ativo e busque pelo telefone. Se continuar sem aparecer, fale com o dono da conta ou com a agência.',
    },
    noSeuPapel: {
      OWNER: 'Você vê as conversas de qualquer cliente. Se a atribuição de responsável estiver ligada, pode assumir, soltar e passar qualquer conversa para outra pessoa.',
      ADMIN: 'Você vê as conversas de qualquer cliente. Se a atribuição de responsável estiver ligada, pode assumir, soltar e passar qualquer conversa para outra pessoa.',
      GESTOR: 'Você vê só as conversas dos clientes liberados para você. Se a atribuição de responsável estiver ligada, pode assumir uma conversa sem responsável.',
      CLIENT: 'Você vê as conversas do seu negócio. Se a atribuição de responsável estiver ligada, o filtro Minhas mostra só as que estão com você.',
      COLLABORATOR: 'Você vê só as conversas que a agência ou o dono da conta liberou. Se a atribuição de responsável estiver ligada, pode assumir uma conversa sem responsável.',
    },
  },
  conversa: {
    titulo: 'Ajuda: conversa aberta',
    oQueE:
      'Aqui você lê as mensagens do contato e responde. No topo ficam o telefone, o canal, o número de envio e quem é o responsável. As notas internas ficam só para a equipe e o contato não as vê.',
    seNaoFunciona:
      'Se uma mensagem não sai, ela fica marcada com o aviso de erro. Tente enviar de novo. Se já passaram 24 horas desde a última mensagem do cliente no número oficial, você só pode responder com um modelo aprovado. Escolha um modelo na conversa.',
    seNaoFuncionaPorPapel: {
      OWNER: 'Se uma mensagem não sai, ela fica marcada com o aviso de erro. Tente enviar de novo. Se já passaram 24 horas desde a última mensagem do cliente no número oficial, você só pode responder com um modelo aprovado. Escolha um modelo na conversa. Se repetir, confira o número na aba WhatsApp.',
      ADMIN: 'Se uma mensagem não sai, ela fica marcada com o aviso de erro. Tente enviar de novo. Se já passaram 24 horas desde a última mensagem do cliente no número oficial, você só pode responder com um modelo aprovado. Escolha um modelo na conversa. Se repetir, confira o número na aba WhatsApp.',
      CLIENT: 'Se uma mensagem não sai, ela fica marcada com o aviso de erro. Tente enviar de novo. Se já passaram 24 horas desde a última mensagem do cliente no número oficial, você só pode responder com um modelo aprovado. Escolha um modelo na conversa. Se repetir, fale com a agência.',
      COLLABORATOR: 'Se uma mensagem não sai, ela fica marcada com o aviso de erro. Tente enviar de novo. Se já passaram 24 horas desde a última mensagem do cliente no número oficial, você só pode responder com um modelo aprovado. Escolha um modelo na conversa. Se repetir, fale com o dono da conta ou com a agência.',
    },
    noSeuPapel: {
      OWNER: 'Se a atribuição de responsável estiver ligada, você pode assumir, soltar e transferir qualquer conversa e mudar a situação dela.',
      ADMIN: 'Se a atribuição de responsável estiver ligada, você pode assumir, soltar e transferir qualquer conversa e mudar a situação dela.',
      GESTOR: 'Se a atribuição de responsável estiver ligada, você pode assumir uma conversa sem responsável. Soltar e transferir só vale nas conversas que estão com você. Mudar a situação vale nas conversas sem responsável ou nas suas.',
      CLIENT: 'Se a atribuição de responsável estiver ligada, você pode assumir uma conversa sem responsável. Soltar e transferir só vale nas conversas que estão com você. Mudar a situação vale nas conversas sem responsável ou nas suas.',
      COLLABORATOR: 'Como atendente, se a atribuição de responsável estiver ligada, você pode assumir uma conversa sem responsável. Soltar e transferir só vale nas conversas que estão com você. Mudar a situação vale nas conversas sem responsável ou nas suas. Nas outras, peça a quem está com a conversa ou ao dono da conta.',
    },
  },
  lead: {
    titulo: 'Ajuda: dados do lead',
    oQueE:
      'Esta gaveta mostra o lead ligado à conversa: nome, e-mail, telefone, se o contato está quente, morno ou frio, em que fase do funil ele está, pontos e total gasto. Use para saber quem é o contato sem sair da conversa.',
    seNaoFunciona:
      'Se aparecer "Contato sem lead vinculado no CRM", toque em Vincular a um lead e escolha o lead na lista. Se o lead não estiver na lista, cadastre no CRM e volte.',
    seNaoFuncionaPorPapel: {
      COLLABORATOR:
        'Se aparecer "Contato sem lead vinculado no CRM", toque em Vincular a um lead e escolha o lead na lista. Se o lead não estiver na lista, fale com o dono da conta ou com a agência.',
    },
    noSeuPapel: {
      OWNER: 'O botão Ver no CRM abre este lead no CRM, de qualquer cliente que você abrir.',
      ADMIN: 'O botão Ver no CRM abre este lead no CRM, de qualquer cliente que você abrir.',
      GESTOR: 'O botão Ver no CRM leva ao lead no CRM. Se o CRM não abrir, a área não está liberada para você neste cliente: peça à agência.',
      CLIENT: 'O botão Ver no CRM leva ao lead no CRM. Se o CRM não abrir, a área não está liberada para o seu acesso: peça à agência.',
      COLLABORATOR: 'Você vê os dados do lead. Excluir, exportar e configurar ficam com o dono da conta ou com a agência.',
    },
  },
};

const CAIXA: readonly TelaAjuda[] = ['lista', 'conversa', 'lead'];
const ABAS_COMUNS: readonly TelaAjuda[] = ['dashboard', 'organic', 'traffic', 'reports', 'crm', 'automacoes', 'whatsapp', 'media'];

/**
 * Telas de ajuda que cada papel pode abrir. Atendente não abre Tarefas (o backend nega a lista e o detalhe).
 * A liberação por cliente continua valendo: a aba só aparece se o usuário a tem, então o "?" nunca aparece sem a tela.
 */
export const TELAS_POR_PAPEL: Record<Papel, readonly TelaAjuda[]> = {
  OWNER: [...CAIXA, ...ABAS_COMUNS, 'tasks', 'conhecimento'],
  ADMIN: [...CAIXA, ...ABAS_COMUNS, 'tasks', 'conhecimento'],
  GESTOR: [...CAIXA, ...ABAS_COMUNS, 'tasks', 'conhecimento'],
  CLIENT: [...CAIXA, ...ABAS_COMUNS, 'tasks'],
  COLLABORATOR: [...CAIXA, ...ABAS_COMUNS],
};

export const ROTULO_BLOCO = {
  oQueE: 'O que é isso',
  seNaoFunciona: 'O que fazer se não funciona',
  noSeuPapel: 'No seu papel',
} as const;
