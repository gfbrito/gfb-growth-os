/**
 * 3.8/2: textos do "?" das demais telas (as abas do menu do cliente). Só texto; a lógica está em ajudaPapel.ts.
 * Mesmas regras da 9.3 da 3.8/1. Cada afirmação "No seu papel" segue as regras reais do backend:
 * - CLIENT tem as mesmas permissões do cliente no módulo, menos as restritas à agência (denyNotFullAccess, mensagens em massa, Tráfego, Relatórios, Automações).
 * - Atendente (COLLABORATOR) opera, mas não exclui, exporta, importa nem configura (denyAttendant); não abre Tarefas.
 * - Tráfego e Relatórios: só OWNER, ADMIN e GESTOR editam; CLIENT e COLLABORATOR consultam.
 * - Automações: OWNER, ADMIN e GESTOR criam, editam, publicam e simulam; só OWNER e ADMIN ativam e desativam.
 * - CRM: mensagens em massa só OWNER, ADMIN e GESTOR; segredos de venda só dono e administrador.
 * - Tarefas: GESTOR e agência criam; CLIENT só vê o que foi liberado para ele e aprova ou pede ajuste.
 * Quando o acesso depende de liberação por cliente, o texto diz "se estiver liberado".
 */
import type { TelaAjuda, TextosTela } from './ajudaTextos.ts';

const AGENCIA = 'Se uma informação não aparece, fale com a agência.';
const DONO = 'Se uma informação não aparece, fale com o dono da conta ou com a agência.';
const SEM_ATUALIZAR = 'Se os números parecerem antigos, volte mais tarde: eles se atualizam sozinhos depois que as contas sincronizam.';

export const TEXTOS_TELAS: Record<Exclude<TelaAjuda, 'lista' | 'conversa' | 'lead'>, TextosTela> = {
  dashboard: {
    titulo: 'Ajuda: visão geral',
    oQueE:
      'Aqui você vê o resumo do cliente: o andamento da meta do mês, a projeção de fechamento e atalhos para as outras áreas liberadas para você. Esta tela é só para consultar.',
    seNaoFunciona: `Se um número estiver zerado, a área que o alimenta pode não ter dados no período. Abra a área e confira. ${SEM_ATUALIZAR}`,
    seNaoFuncionaPorPapel: {
      CLIENT: `Se um número estiver zerado ou antigo, pode ser que ainda não haja dados no período. ${AGENCIA}`,
      COLLABORATOR: `Se um número estiver zerado ou antigo, pode ser que ainda não haja dados no período. ${DONO}`,
    },
    noSeuPapel: {
      OWNER: 'Você vê a visão geral de qualquer cliente que abrir. Para mudar algo, abra a área correspondente pelos atalhos.',
      ADMIN: 'Você vê a visão geral de qualquer cliente que abrir. Para mudar algo, abra a área correspondente pelos atalhos.',
      GESTOR: 'Você vê a visão geral dos clientes liberados para você. Os atalhos só aparecem para as áreas que estão liberadas.',
      CLIENT: 'Você vê a visão geral do seu negócio. Os atalhos só aparecem para as áreas liberadas para o seu acesso.',
      COLLABORATOR: 'Você vê a visão geral do cliente. Os atalhos só aparecem para as áreas liberadas para você.',
    },
  },
  organic: {
    titulo: 'Ajuda: Instagram orgânico',
    oQueE:
      'Aqui ficam os resultados do Instagram do cliente sem anúncio: conteúdos, ranking, reels, stories, público, comentários e desempenho. Use o período no topo para mudar a análise.',
    seNaoFunciona:
      'Se a tela pedir uma conta do Instagram ou mostrar aviso de conexão, a conta ainda não está ligada ou perdeu a permissão. Os dados novos só chegam depois da próxima atualização.',
    seNaoFuncionaPorPapel: {
      OWNER: 'Se a tela pedir uma conta do Instagram ou mostrar aviso de conexão, ligue a conta de novo. Use Atualizar para buscar dados novos, se o botão estiver ativo.',
      ADMIN: 'Se a tela pedir uma conta do Instagram ou mostrar aviso de conexão, ligue a conta de novo. Use Atualizar para buscar dados novos, se o botão estiver ativo.',
      GESTOR: 'Se a tela pedir uma conta do Instagram ou mostrar aviso de conexão, peça ao dono ou a um administrador para ligar a conta de novo. Use Atualizar para buscar dados novos, se o botão estiver ativo.',
      CLIENT: `Se a tela disser que o Instagram está em preparação ou mostrar aviso de conexão, a conta ainda não está ligada. ${AGENCIA}`,
      COLLABORATOR: `Se a tela disser que o Instagram está em preparação ou mostrar aviso de conexão, a conta ainda não está ligada. ${DONO}`,
    },
    noSeuPapel: {
      OWNER: 'Você vê todas as abas do Instagram de qualquer cliente, pede atualização de dados e ajusta os temas dos conteúdos.',
      ADMIN: 'Você vê todas as abas do Instagram de qualquer cliente, pede atualização de dados e ajusta os temas dos conteúdos.',
      GESTOR: 'Você vê as abas liberadas para você nos clientes liberados, pede atualização de dados e ajusta os temas dos conteúdos.',
      CLIENT: 'Você vê as abas do Instagram liberadas para o seu acesso, pede atualização de dados e ajusta os temas dos conteúdos.',
      COLLABORATOR: 'Você vê as abas liberadas para você. Pedir atualização de dados e ajustar temas fica com o dono da conta ou com a agência.',
    },
  },
  traffic: {
    titulo: 'Ajuda: tráfego pago',
    oQueE:
      'Aqui ficam os anúncios do cliente: visão geral, campanhas, criativos, leads, públicos, status e configurações. Use o período e a conta de anúncios no topo para filtrar.',
    seNaoFunciona:
      'Se a tela não mostrar campanhas, a conta de anúncios pode não estar ligada ou o período não tem dados. Confira a aba Status para ver se a conexão está em dia.',
    seNaoFuncionaPorPapel: {
      CLIENT: `Se a tela não mostrar campanhas, a conta de anúncios pode não estar ligada ou o período não tem dados. ${AGENCIA}`,
      COLLABORATOR: `Se a tela não mostrar campanhas, a conta de anúncios pode não estar ligada ou o período não tem dados. ${DONO}`,
    },
    noSeuPapel: {
      OWNER: 'Você pode ligar e desligar campanhas e mexer nas configurações e nos marcos, em qualquer cliente. Confira o cliente aberto antes de mudar algo.',
      ADMIN: 'Você pode ligar e desligar campanhas e mexer nas configurações e nos marcos, em qualquer cliente. Confira o cliente aberto antes de mudar algo.',
      GESTOR: 'Nos clientes liberados para você, pode ligar e desligar campanhas e mexer nas configurações, nas abas que estiverem liberadas.',
      CLIENT: 'Você acompanha os resultados nas abas liberadas para o seu acesso. Ligar e desligar campanhas e mudar configurações é com a agência.',
      COLLABORATOR: 'Você acompanha os resultados nas abas liberadas para você. Ligar e desligar campanhas e mudar configurações fica com a agência.',
    },
  },
  tasks: {
    titulo: 'Ajuda: tarefas',
    oQueE:
      'Aqui ficam as tarefas do trabalho do cliente, com prazo, responsável e situação. Abra uma tarefa para ver os detalhes, os comentários e o que falta para ela terminar.',
    seNaoFunciona:
      'Se uma tarefa não aparece, tire os filtros e a busca. Se uma tarefa nova não salva, confira os campos obrigatórios e tente de novo.',
    seNaoFuncionaPorPapel: {
      CLIENT: `Você só vê as tarefas que a agência liberou para o seu acesso. Se uma tarefa esperada não aparece, ela ainda não foi liberada. ${AGENCIA}`,
    },
    noSeuPapel: {
      OWNER: 'Você cria e edita tarefas de qualquer cliente e cuida das rotinas de repetição. Aprovar ou pedir ajuste de uma entrega é com o cliente.',
      ADMIN: 'Você cria e edita tarefas de qualquer cliente e cuida das rotinas de repetição. Aprovar ou pedir ajuste de uma entrega é com o cliente.',
      GESTOR: 'Você cria e edita tarefas dos clientes liberados para você. As rotinas de repetição ficam com o dono e os administradores.',
      CLIENT: 'Você vê as tarefas liberadas para você, cria tarefas novas para a agência e pode aprovar uma entrega ou pedir ajuste. Quem cuida do andamento é a agência.',
      COLLABORATOR: 'O papel de atendente não abre esta tela. Se precisar de uma tarefa, fale com o dono da conta ou com a agência.',
    },
  },
  reports: {
    titulo: 'Ajuda: relatórios',
    oQueE:
      'Aqui você monta e lê o relatório mensal do cliente, com os resultados de anúncios, Instagram e vendas. Escolha o mês para ver. Dá para imprimir ou salvar o relatório.',
    seNaoFunciona:
      'Se uma seção vier vazia, aquela área não teve dados no mês escolhido. Troque o mês ou confira a área de origem. Mudanças no modelo só valem depois de salvar.',
    seNaoFuncionaPorPapel: {
      CLIENT: `Se uma seção vier vazia, aquela área não teve dados no mês escolhido. Troque o mês. ${AGENCIA}`,
      COLLABORATOR: `Se uma seção vier vazia, aquela área não teve dados no mês escolhido. Troque o mês. ${DONO}`,
    },
    noSeuPapel: {
      OWNER: 'Você edita o modelo, escreve o comentário da agência, gera e revoga links públicos e envia o relatório, para qualquer cliente.',
      ADMIN: 'Você edita o modelo, escreve o comentário da agência, gera e revoga links públicos e envia o relatório, para qualquer cliente.',
      GESTOR: 'Nos clientes liberados para você, edita o modelo, escreve o comentário da agência, gera e revoga links públicos e envia o relatório.',
      CLIENT: 'Você só consulta o relatório do seu negócio. Mudar o modelo, escrever comentário e gerar links é com a agência.',
      COLLABORATOR: 'Você só consulta o relatório. Mudar o modelo, escrever comentário e gerar links fica com a agência.',
    },
  },
  crm: {
    titulo: 'Ajuda: CRM e vendas',
    oQueE:
      'Aqui ficam os leads, os produtos, as vendas, a recuperação de vendas, as automações do CRM, as mensagens em massa, a importação de planilha e as configurações. Escolha a parte nas abas do topo.',
    seNaoFunciona:
      'Se um lead não aparece, tire os filtros e busque pelo telefone ou e-mail. Se uma venda não entrou, confira a conexão de vendas nas configurações do CRM.',
    seNaoFuncionaPorPapel: {
      GESTOR: 'Se um lead não aparece, tire os filtros e busque pelo telefone ou e-mail. Se uma venda não entrou, peça à agência para conferir a conexão de vendas.',
      CLIENT: `Se um lead não aparece, tire os filtros e busque pelo telefone ou e-mail. Se uma venda não entrou, fale com a agência.`,
      COLLABORATOR: `Se um lead não aparece, tire os filtros e busque pelo telefone ou e-mail. Se uma venda não entrou, fale com o dono da conta ou com a agência.`,
    },
    noSeuPapel: {
      OWNER: 'Você faz tudo no CRM de qualquer cliente: excluir e importar leads, mensagens em massa, configurações e os segredos da conexão de vendas.',
      ADMIN: 'Você faz tudo no CRM de qualquer cliente: excluir e importar leads, mensagens em massa, configurações e os segredos da conexão de vendas.',
      GESTOR: 'Nos clientes liberados para você, pode excluir e importar leads, mandar mensagens em massa e mudar configurações. Os segredos da conexão de vendas ficam com o dono e os administradores.',
      CLIENT: 'Você trabalha os leads e as vendas do seu negócio, pode excluir e importar leads e mudar configurações. Mensagens em massa e os segredos da conexão de vendas ficam com a agência.',
      COLLABORATOR: 'Você vê e atualiza leads e vendas. Excluir, importar, exportar, configurar e mandar mensagens em massa ficam com o dono da conta ou com a agência.',
    },
  },
  conhecimento: {
    titulo: 'Ajuda: base da IA',
    oQueE:
      'Aqui a agência escreve o que a IA pode saber sobre o negócio do cliente: serviços, preços, horários, tom de voz e o que nunca prometer. Não coloque dados de clientes finais. Telefone e e-mail escritos aqui são escondidos da IA.',
    seNaoFunciona:
      'Se o salvamento disser que outra pessoa alterou o item, seu texto fica na tela para copiar. Recarregue, veja a versão atual e refaça a alteração. Sem item ativo, os fluxos que exigirem a base recusam sugerir resposta; a nota de qualificação de lead segue sem ela.',
    seNaoFuncionaPorPapel: {},
    noSeuPapel: {
      OWNER: 'Você cria, edita, desativa, reativa e apaga itens da base de qualquer cliente.',
      ADMIN: 'Você cria, edita, desativa, reativa e apaga itens da base de qualquer cliente.',
      GESTOR: 'Nos clientes liberados para você, e se a área de Automações ou de CRM estiver liberada, você cria, edita, desativa, reativa e apaga itens da base.',
      CLIENT: 'Esta tela é só da agência. Você não a vê.',
      COLLABORATOR: 'Esta tela é só da agência. Você não a vê.',
    },
  },
  automacoes: {
    titulo: 'Ajuda: automações',
    oQueE:
      'Aqui ficam os fluxos que respondem sozinhos quando alguém interage com o Instagram do cliente, e as sugestões de resposta que esperam aprovação da agência.',
    seNaoFunciona:
      'Se um fluxo não responde, confira se ele está ativo e se a conta do Instagram está conectada. Use a simulação para ver o que o fluxo faria antes de ativar.',
    seNaoFuncionaPorPapel: {
      CLIENT: `Se um fluxo não responde, ele pode estar desativado ou a conta do Instagram sem conexão. ${AGENCIA}`,
      COLLABORATOR: `Se um fluxo não responde, ele pode estar desativado ou a conta do Instagram sem conexão. ${DONO}`,
    },
    noSeuPapel: {
      OWNER: 'Você cria, edita, publica, simula, ativa e desativa fluxos e decide as sugestões de resposta, em qualquer cliente.',
      ADMIN: 'Você cria, edita, publica, simula, ativa e desativa fluxos e decide as sugestões de resposta, em qualquer cliente.',
      GESTOR: 'Nos clientes liberados para você, cria, edita, publica e simula fluxos e decide as sugestões de resposta. Ativar e desativar fluxos é com o dono e os administradores.',
      CLIENT: 'Você consulta os fluxos do seu negócio. Criar, publicar, ativar e aprovar sugestões é com a agência.',
      COLLABORATOR: 'Você consulta os fluxos. Criar, publicar, simular, ativar e aprovar sugestões fica com a agência.',
    },
  },
  whatsapp: {
    titulo: 'Ajuda: WhatsApp e lançamentos',
    oQueE:
      'Aqui ficam os grupos e lançamentos de WhatsApp, a caixa de conversas e os números de envio. Escolha a parte nas abas do topo. A caixa de conversas tem o seu próprio botão de ajuda.',
    seNaoFunciona:
      'Se uma mensagem não sai ou um número aparece desconectado, abra a aba dos números e confira a conexão. Se o número estiver desconectado, conecte de novo.',
    seNaoFuncionaPorPapel: {
      GESTOR: 'Se uma mensagem não sai ou um número aparece desconectado, abra a aba dos números e confira a conexão. Para conectar de novo, peça ao dono ou a um administrador.',
      CLIENT: `Se uma mensagem não sai ou um número aparece desconectado, a conexão do número precisa ser conferida. ${AGENCIA}`,
      COLLABORATOR: `Se uma mensagem não sai ou um número aparece desconectado, a conexão do número precisa ser conferida. ${DONO}`,
    },
    noSeuPapel: {
      OWNER: 'Você cadastra, altera e conecta números, cria e exclui lançamentos, exporta participantes e responde conversas, de qualquer cliente.',
      ADMIN: 'Você cadastra, altera e conecta números, cria e exclui lançamentos, exporta participantes e responde conversas, de qualquer cliente.',
      GESTOR: 'Nos clientes liberados para você, cadastra e altera os números, cria e exclui lançamentos, exporta participantes e responde conversas. Conectar o número (ler o QR Code) é com o dono e os administradores.',
      CLIENT: 'Você cadastra e altera os números do seu negócio, cria e exclui lançamentos, exporta participantes e responde conversas. Conectar o número (ler o QR Code) é com a agência.',
      COLLABORATOR: 'Você acompanha e responde as conversas liberadas. Cadastrar ou alterar números, criar ou excluir lançamentos e exportar participantes ficam com o dono da conta ou com a agência.',
    },
  },
  media: {
    titulo: 'Ajuda: mídia',
    oQueE:
      'Aqui fica a biblioteca de arquivos do cliente: imagens, vídeos e documentos. Envie um arquivo, veja os que já estão guardados e baixe quando precisar.',
    seNaoFunciona:
      'Se um envio falhar, confira o tipo e o tamanho do arquivo e tente de novo. Se um arquivo não abre, baixe e abra no seu aparelho.',
    seNaoFuncionaPorPapel: {},
    noSeuPapel: {
      OWNER: 'Você envia, baixa e apaga arquivos de qualquer cliente. Apagar não tem volta.',
      ADMIN: 'Você envia, baixa e apaga arquivos de qualquer cliente. Apagar não tem volta.',
      GESTOR: 'Nos clientes liberados para você, envia, baixa e apaga arquivos. Apagar não tem volta.',
      CLIENT: 'Você envia, baixa e apaga arquivos do seu negócio. Apagar não tem volta.',
      COLLABORATOR: 'Você envia e baixa arquivos. Apagar fica com o dono da conta ou com a agência.',
    },
  },
};

