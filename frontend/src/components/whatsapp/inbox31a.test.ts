// @ts-nocheck — teste node:test (rodar: node --test src/components/whatsapp/inbox31a.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contrastRatio, AGENT_BUBBLE_BG_HEX, AGENT_BUBBLE_TEXT_HEX } from './chatBubble.ts';
import { caixa31aLigada, LARGURA_LADO_A_LADO, modoColunas, telaAntigaBusca } from '../inbox/inboxModo.ts';
import {
  aplicarErroAcao,
  avisoResponsavelRespondendo,
  aplicarErroLista,
  aplicarListaCarregando,
  aplicarListaSucesso,
  classeSituacao,
  contarFiltros,
  destinosTransferencia,
  estadoListaInicial,
  filtrarConversasCaixa,
  formatarNumero,
  iconeStatusMensagem,
  mensagemConflitoEnvio,
  nomeResponsavel,
  NOTA_MAX,
  podeAlterarSituacao,
  podeAssumir,
  podeSoltar,
  podeTransferirConversa,
  precisaRecarregarPorAlvo,
  RECURSOS_DESLIGADOS,
  recursosVisiveis,
  rotuloCanal,
  rotuloSituacao,
  rotuloStatusMensagem,
  TEXTO_NOTA_INVALIDA,
  validarNota,
  valorSeletorSituacao,
} from '../inbox/inboxRegras.ts';
import {
  alterarSituacaoApi,
  assumirConversaApi,
  criarNotaApi,
  enviarMensagemInbox,
  listarConversasInbox,
  listarMensagensInbox,
  listarNotasApi,
  listarUsuariosTransferencia,
  obterRecursosInbox,
  soltarConversaApi,
  transferirConversaApi,
  vincularLeadInbox,
} from '../inbox/inboxApi.ts';

test('chave VITE_INBOX_31A_ENABLED só liga com "1" e vem desligada por padrão', () => {
  assert.equal(caixa31aLigada('1'), true);
  for (const v of ['0', '', 'true', 'yes', undefined, null]) {
    assert.equal(caixa31aLigada(v), false);
  }
  assert.equal(caixa31aLigada(), false);
});

test('modoColunas mostra lista e conversa lado a lado em 1280 px e uma coluna abaixo de 900 px', () => {
  assert.equal(LARGURA_LADO_A_LADO, 900);
  assert.equal(modoColunas(1280, false), 'lado_a_lado');
  assert.equal(modoColunas(1280, true), 'lado_a_lado');
  assert.equal(modoColunas(900, false), 'lado_a_lado');
  assert.equal(modoColunas(899, false), 'lista');
  assert.equal(modoColunas(899, true), 'conversa');
  assert.equal(modoColunas(360, false), 'lista');
  assert.equal(modoColunas(360, true), 'conversa');
});

test('decisão de mostrar ações a partir de inbox-recursos', () => {
  assert.deepEqual(recursosVisiveis(RECURSOS_DESLIGADOS), {
    mostrarResponsavel: false,
    mostrarSituacao: false,
    mostrarNotas: false,
  });
  assert.deepEqual(recursosVisiveis({ assign: true, situation: false }), {
    mostrarResponsavel: true,
    mostrarSituacao: false,
    mostrarNotas: false,
  });
  assert.deepEqual(recursosVisiveis({ assign: false, situation: true }), {
    mostrarResponsavel: false,
    mostrarSituacao: true,
    mostrarNotas: true,
  });
  assert.deepEqual(recursosVisiveis({ assign: true, situation: true }), {
    mostrarResponsavel: true,
    mostrarSituacao: true,
    mostrarNotas: true,
  });
});

test('aviso de conflito usa nome do responsável e não aparece para conversa livre ou própria', () => {
  const nomes = new Map([['u2', 'Marina']]);
  assert.equal(avisoResponsavelRespondendo('u2', 'u1', nomes), 'Marina está respondendo');
  assert.equal(avisoResponsavelRespondendo('u1', 'u1', nomes), null);
  assert.equal(avisoResponsavelRespondendo(null, 'u1', nomes), null);
  assert.equal(avisoResponsavelRespondendo('u3', 'u1', nomes), null);
});

test('recusa de envio por SEND_LOCK mostra mensagem legível sem interferir no texto do compositor', () => {
  const bloqueio = Object.assign(new Error('Marina está responsável por esta conversa.'), {
    status: 403,
    code: 'ENVIO_BLOQUEADO_RESPONSAVEL',
  });
  assert.equal(mensagemConflitoEnvio(bloqueio), 'Marina está responsável por esta conversa.');
  assert.equal(mensagemConflitoEnvio({ status: 423, code: 'CONVERSATION_SEND_LOCK' }), 'Outra pessoa está respondendo nesta conversa. Sua mensagem continua no campo.');
  assert.equal(mensagemConflitoEnvio({ status: 409, code: 'CONVERSA_MUDOU' }), null);
  assert.equal(mensagemConflitoEnvio({ status: 500, code: 'HTTP_500' }), null);
});

test('404 numa ação não desliga o recurso, mostra o erro e pede recarga da lista', () => {
  const recursos = { assign: true, situation: true };
  const err404 = { status: 404, code: 'NOT_FOUND', message: 'Conversa não encontrada' };
  const r = aplicarErroAcao(recursos, err404, 'Não deu para assumir a conversa.', 'assumir');
  assert.deepEqual(r.recursos, { assign: true, situation: true });
  assert.equal(r.mensagem, 'Conversa não encontrada');
  assert.equal(r.recarregarLista, true);

  const rFallback = aplicarErroAcao(recursos, null, 'Não deu para soltar a conversa.', 'soltar');
  assert.deepEqual(rFallback.recursos, { assign: true, situation: true });
  assert.equal(rFallback.mensagem, 'Não deu para soltar a conversa.');
  assert.equal(rFallback.recarregarLista, true);
});

test('erro ao carregar a lista limpa as conversas para não exibir cliente anterior', () => {
  const carregado = aplicarListaSucesso([{ id: 'c-antigo', contactName: 'Cliente A' }]);
  assert.equal(carregado.conversations.length, 1);

  const recarregando = aplicarListaCarregando(carregado);
  assert.equal(recarregando.loading, true);

  const erro500 = aplicarErroLista({ status: 500, message: 'Falha' }, 'Fallback');
  assert.deepEqual(erro500.conversations, []);
  assert.equal(erro500.loading, false);
  assert.equal(erro500.forbidden, false);
  assert.equal(erro500.error, 'Falha');

  const erro403 = aplicarErroLista({ status: 403, message: 'Negado' }, 'Fallback');
  assert.deepEqual(erro403.conversations, []);
  assert.equal(erro403.forbidden, true);
  assert.equal(erro403.error, null);

  assert.deepEqual(estadoListaInicial(), { conversations: [], loading: true, error: null, forbidden: false });
});

test('rótulos e seletor de situação (incluindo conversa sem situação para gravar Aberta)', () => {
  assert.equal(rotuloSituacao('OPEN'), 'Aberta');
  assert.equal(rotuloSituacao('PENDING'), 'Aguardando');
  assert.equal(rotuloSituacao('RESOLVED'), 'Resolvida');
  assert.equal(rotuloSituacao(null), null);
  assert.equal(rotuloSituacao('OUTRA'), null);

  assert.equal(valorSeletorSituacao(null), '');
  assert.equal(valorSeletorSituacao(undefined), '');
  assert.equal(valorSeletorSituacao('OPEN'), 'OPEN');
  assert.equal(valorSeletorSituacao('PENDING'), 'PENDING');
  assert.equal(valorSeletorSituacao('RESOLVED'), 'RESOLVED');

  assert.equal(classeSituacao('OPEN'), 'badge badge-green');
  assert.equal(classeSituacao('PENDING'), 'badge badge-amber');
  assert.equal(classeSituacao('RESOLVED'), 'badge');
});

test('status de mensagem e ícones: SENT com um tique, Entregue e Lida com tique duplo', () => {
  assert.equal(rotuloStatusMensagem('QUEUED'), 'Na fila de envio');
  assert.equal(rotuloStatusMensagem('SENDING'), 'Enviando');
  assert.equal(rotuloStatusMensagem('SENT'), 'Enviada');
  assert.equal(rotuloStatusMensagem('DELIVERED'), 'Entregue');
  assert.equal(rotuloStatusMensagem('READ'), 'Lida');
  assert.equal(rotuloStatusMensagem('FAILED'), 'Falhou');
  assert.equal(rotuloStatusMensagem('NOT_SENT'), 'Não enviada');
  assert.equal(rotuloStatusMensagem(null), '');

  assert.equal(iconeStatusMensagem('SENT'), 'check');
  assert.equal(iconeStatusMensagem('DELIVERED'), 'check_double');
  assert.equal(iconeStatusMensagem('READ'), 'check_double');
  assert.equal(iconeStatusMensagem('QUEUED'), 'none');
  assert.equal(iconeStatusMensagem('FAILED'), 'none');
  assert.equal(iconeStatusMensagem(null), 'none');
});

test('canal em texto (Oficial / Não oficial) e número com nome e final sem chave técnica', () => {
  assert.equal(rotuloCanal({ isOfficial: true }), 'Oficial');
  assert.equal(rotuloCanal({ channelKind: 'OFFICIAL' }), 'Oficial');
  assert.equal(rotuloCanal({ channelKind: 'EVOGO' }), 'Não oficial');
  assert.equal(rotuloCanal({}), 'Não oficial');

  const instances = [
    { instanceKey: 'org1_comercial_99', name: 'Comercial GFB', phone: '+55 11 98765-4321' },
    { instanceKey: 'org1_suporte', name: 'Suporte', phone: '' },
  ];
  assert.equal(formatarNumero('org1_comercial_99', instances), 'Comercial GFB (final 4321)');
  assert.equal(formatarNumero('org1_suporte', instances), 'Suporte');
  assert.equal(formatarNumero('org1_desconhecido', instances), 'Número não identificado');
});

test('regras de responsável: nome, assumir, soltar, transferir e mudar situação', () => {
  const usuarios = new Map([
    ['u1', 'Ana'],
    ['u2', 'Bruno'],
  ]);
  assert.equal(nomeResponsavel(null, 'u1', usuarios), 'Sem responsável');
  assert.equal(nomeResponsavel('u1', 'u1', usuarios), 'Você');
  assert.equal(nomeResponsavel('u2', 'u1', usuarios), 'Bruno');
  assert.equal(nomeResponsavel('u9', 'u1', usuarios), 'Outra pessoa');

  assert.equal(podeAssumir(null), true);
  assert.equal(podeAssumir('u1'), false);

  assert.equal(podeSoltar(null, 'u1', 'OWNER'), false);
  assert.equal(podeSoltar('u1', 'u1', 'COLLABORATOR'), true);
  assert.equal(podeSoltar('u2', 'u1', 'COLLABORATOR'), false);
  assert.equal(podeSoltar('u2', 'u1', 'ADMIN'), true);
  assert.equal(podeSoltar('u2', 'u1', 'OWNER'), true);
  assert.equal(podeSoltar('u2', 'u1', 'SUPER_ADMIN'), false);

  assert.equal(podeTransferirConversa(null, 'u1', 'COLLABORATOR'), false);
  assert.equal(podeTransferirConversa(null, 'u1', 'OWNER'), true);
  assert.equal(podeTransferirConversa('u1', 'u1', 'COLLABORATOR'), true);
  assert.equal(podeTransferirConversa('u2', 'u1', 'COLLABORATOR'), false);
  assert.equal(podeTransferirConversa('u2', 'u1', 'ADMIN'), true);

  assert.equal(podeAlterarSituacao('u2', 'u1', 'COLLABORATOR', false), true);
  assert.equal(podeAlterarSituacao(null, 'u1', 'COLLABORATOR', true), true);
  assert.equal(podeAlterarSituacao('u1', 'u1', 'COLLABORATOR', true), true);
  assert.equal(podeAlterarSituacao('u2', 'u1', 'COLLABORATOR', true), false);
  assert.equal(podeAlterarSituacao('u2', 'u1', 'OWNER', true), true);

  const lista = [
    { id: 'u1', name: 'Ana' },
    { id: 'u2', name: 'Bruno' },
  ];
  assert.deepEqual(destinosTransferencia(lista, 'u1'), [{ id: 'u2', name: 'Bruno' }]);
  assert.deepEqual(destinosTransferencia(lista, null), lista);
});

test('contagens e filtros da lista (Todas, Minhas, Sem responsável, Não lidas, Situação e busca)', () => {
  const conversas = [
    { id: 'c1', contactName: 'Maria Silva', phone: '+5511999990001', lastMessage: 'Quero orçamento', assignedUserId: 'u1', situation: 'OPEN', unreadCount: 2 },
    { id: 'c2', contactName: 'João Souza', phone: '+5511999990002', lastMessage: 'Obrigado', assignedUserId: null, situation: 'PENDING', unreadCount: 0 },
    { id: 'c3', contactName: 'Carla Lima', phone: '+5511999990003', lastMessage: 'Resolvido aqui', assignedUserId: 'u2', situation: 'RESOLVED', unreadCount: 1 },
  ];

  assert.deepEqual(contarFiltros(conversas, 'u1'), {
    total: 3,
    minhas: 1,
    semResponsavel: 1,
    naoLidas: 2,
  });

  assert.deepEqual(filtrarConversasCaixa(conversas, 'MINE', 'ALL', '', 'u1').map((c) => c.id), ['c1']);
  assert.deepEqual(filtrarConversasCaixa(conversas, 'UNASSIGNED', 'ALL', '', 'u1').map((c) => c.id), ['c2']);
  assert.deepEqual(filtrarConversasCaixa(conversas, 'UNREAD', 'ALL', '', 'u1').map((c) => c.id), ['c1', 'c3']);
  assert.deepEqual(filtrarConversasCaixa(conversas, 'ALL', 'RESOLVED', '', 'u1').map((c) => c.id), ['c3']);
  assert.deepEqual(filtrarConversasCaixa(conversas, 'ALL', 'ALL', '0002', 'u1').map((c) => c.id), ['c2']);
  assert.deepEqual(filtrarConversasCaixa(conversas, 'ALL', 'ALL', 'orçamento', 'u1').map((c) => c.id), ['c1']);
});

test('validação de nota interna respeita 1 a 2000 caracteres com o texto da 2.1c', () => {
  assert.deepEqual(validarNota('   '), { ok: false, erro: TEXTO_NOTA_INVALIDA });
  assert.deepEqual(validarNota('a'.repeat(NOTA_MAX + 1)), { ok: false, erro: TEXTO_NOTA_INVALIDA });
  assert.deepEqual(validarNota('  Cliente pediu retorno às 15h  '), { ok: true, texto: 'Cliente pediu retorno às 15h' });
  assert.equal(validarNota('x'.repeat(NOTA_MAX)).ok, true);
});

test('inboxApi chama os caminhos, métodos e corpos certos (fetch falso)', async () => {
  const original = globalThis.fetch;
  const calls = [];
  const jsonRes = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  try {
    globalThis.fetch = async (url, init) => {
      calls.push({
        url: String(url),
        method: init?.method || 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (String(url).startsWith('/api/whatsapp/inbox-recursos')) return jsonRes({ assign: true, situation: true });
      if (String(url).startsWith('/api/whatsapp/chats?')) return jsonRes({ conversations: [{ id: 'c1' }] });
      if (String(url).endsWith('/messages')) return jsonRes({ messages: [{ id: 'm1', sender: 'AGENT', text: 'Oi', time: '10:00' }] });
      if (String(url).endsWith('/send')) return jsonRes({ message: { id: 'm2', sender: 'AGENT', text: 'Olá', time: '10:01' } });
      if (String(url) === '/api/users?assignable=true') return jsonRes({ users: [{ id: 'u1', name: 'Ana', role: 'ADMIN' }] });
      if (String(url).endsWith('/notes') && (init?.method || 'GET') === 'GET') return jsonRes({ notes: [] });
      if (String(url).endsWith('/notes') && init?.method === 'POST') return jsonRes({ note: { id: 'n1', text: 'Obs', createdAt: '2026-12-16T12:00:00Z', author: null } }, 201);
      return jsonRes({ conversation: { id: 'c1', assignedUserId: 'u2', assignedAt: null, situation: 'OPEN', leadId: 'l1' } });
    };

    const rec = await obterRecursosInbox('cli 1');
    assert.deepEqual(rec, { assign: true, situation: true });

    const convs = await listarConversasInbox('cli 1');
    assert.equal(convs.length, 1);

    const msgs = await listarMensagensInbox('c/1');
    assert.equal(msgs.length, 1);

    await enviarMensagemInbox('c1', 'Olá', 'req-12345678');
    await vincularLeadInbox('c1', 'lead-9');
    const users = await listarUsuariosTransferencia();
    assert.deepEqual(users, [{ id: 'u1', name: 'Ana', role: 'ADMIN' }]);
    await assumirConversaApi('c1');
    await soltarConversaApi('c1');
    await transferirConversaApi('c1', 'u2', 'u1');
    await alterarSituacaoApi('c1', 'OPEN');
    await listarNotasApi('c1');
    await criarNotaApi('c1', 'Obs');

    assert.deepEqual(calls, [
      { url: '/api/whatsapp/inbox-recursos?clientId=cli%201', method: 'GET', body: undefined },
      { url: '/api/whatsapp/chats?clientId=cli%201', method: 'GET', body: undefined },
      { url: '/api/whatsapp/chats/c%2F1/messages', method: 'GET', body: undefined },
      { url: '/api/whatsapp/chats/send', method: 'POST', body: { conversationId: 'c1', text: 'Olá', clientRequestId: 'req-12345678' } },
      { url: '/api/whatsapp/chats/c1', method: 'PATCH', body: { leadId: 'lead-9' } },
      { url: '/api/users?assignable=true', method: 'GET', body: undefined },
      { url: '/api/whatsapp/chats/c1/assign', method: 'POST', body: undefined },
      { url: '/api/whatsapp/chats/c1/release', method: 'POST', body: undefined },
      { url: '/api/whatsapp/chats/c1/transfer', method: 'POST', body: { toUserId: 'u2', expectedAssignedUserId: 'u1' } },
      { url: '/api/whatsapp/chats/c1/situation', method: 'POST', body: { situation: 'OPEN' } },
      { url: '/api/whatsapp/chats/c1/notes', method: 'GET', body: undefined },
      { url: '/api/whatsapp/chats/c1/notes', method: 'POST', body: { text: 'Obs' } },
    ]);

    // Falha em obterRecursosInbox devolve tudo desligado sem lançar erro
    globalThis.fetch = async () => jsonRes({ error: 'Negado' }, 403);
    assert.deepEqual(await obterRecursosInbox('cli1'), RECURSOS_DESLIGADOS);
  } finally {
    globalThis.fetch = original;
  }
});

test('contraste WCAG, acessibilidade e regras 9.3/DESIGN.md nos arquivos da caixa 3.1a', () => {
  assert.equal(AGENT_BUBBLE_BG_HEX, '#10B981');
  assert.equal(AGENT_BUBBLE_TEXT_HEX, '#02120A');
  assert.equal(Number(contrastRatio(AGENT_BUBBLE_TEXT_HEX, AGENT_BUBBLE_BG_HEX).toFixed(2)), 7.57);
  assert.ok(contrastRatio('#F8FAFC', '#141B2C') >= 4.5);
  assert.ok(contrastRatio('#F8FAFC', '#0F1524') >= 4.5);
  assert.ok(contrastRatio('#94A3B8', '#0F1524') >= 4.5);
  assert.ok(contrastRatio('#8494AB', '#0F1524') >= 4.5);
  assert.ok(contrastRatio('#10B981', '#0F1524') >= 3.0);

  const panel = readFileSync(new URL('../inbox/InboxPanel.tsx', import.meta.url), 'utf8');
  const drawer = readFileSync(new URL('../inbox/LeadDrawer.tsx', import.meta.url), 'utf8');
  const notes = readFileSync(new URL('../inbox/InboxNotesPanel.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../inbox/inbox.css', import.meta.url), 'utf8');
  const chatTab = readFileSync(new URL('./ChatTab.tsx', import.meta.url), 'utf8');

  for (const src of [panel, drawer, notes]) {
    assert.ok(!src.includes('\u2014'), 'sem travessão em texto de tela');
    assert.ok(!src.includes('\u2013'), 'sem meia-risca em texto de tela');
    assert.doesNotMatch(src, /\p{Extended_Pictographic}/u, 'sem emoji');
    assert.ok(!src.includes('SendGate'), 'sem jargão SendGate');
    assert.ok(!src.includes('Ficha 360'), 'sem jargão Ficha 360');
  }

  // Sem <div> dentro do <button className="gfb-inbox__row">
  const btnIni = panel.indexOf('className="gfb-inbox__row"');
  const btnFim = panel.indexOf('</button>', btnIni);
  assert.ok(btnIni > 0 && btnFim > btnIni);
  assert.ok(!panel.slice(btnIni, btnFim).includes('<div'), 'não usar div dentro de button');

  assert.ok(panel.includes('Escreva a mensagem'));
  assert.ok(panel.includes('Sem situação'));
  assert.ok(panel.includes('aria-live="polite"'));
  assert.ok(panel.includes('aria-describedby='));
  assert.ok(panel.includes('role="log"'));
  assert.ok(panel.includes('transferSelectRef.current?.focus()'));
  assert.ok(notes.includes('inputRef.current?.focus()'));
  assert.ok(drawer.includes('Dados do lead'));
  assert.ok(drawer.includes('DialogBehavior'));
  assert.ok(!css.includes('linear-gradient'));
  assert.ok(css.includes('min-height: 44px'));
  assert.ok(chatTab.includes('lazy('));
  assert.ok(chatTab.includes('VITE_INBOX_31A_ENABLED'));
});

test('só assumir, soltar, transferir e situação recarregam a lista ao falhar', () => {
  const recursos = { assign: true, situation: true };
  const err = { status: 500, message: 'Erro' };
  for (const acao of ['assumir', 'soltar', 'transferir', 'situacao']) {
    assert.equal(aplicarErroAcao(recursos, err, 'x', acao).recarregarLista, true, acao);
  }
  for (const acao of ['nota', 'enviar', 'vincular']) {
    const r = aplicarErroAcao(recursos, err, 'x', acao);
    assert.equal(r.recarregarLista, false, acao);
    assert.deepEqual(r.recursos, recursos);
  }
});

test('tela antiga não busca lista nem mensagens com a chave ligada; desligada, busca como hoje', () => {
  assert.deepEqual(telaAntigaBusca(true), { lista: false, mensagens: false });
  assert.deepEqual(telaAntigaBusca(false), { lista: true, mensagens: true });
  assert.deepEqual(telaAntigaBusca(caixa31aLigada('1')), { lista: false, mensagens: false });
  assert.deepEqual(telaAntigaBusca(caixa31aLigada(undefined)), { lista: true, mensagens: true });
});

test('conversa pedida de fora e ausente da lista recarrega a lista uma vez', () => {
  const lista = [{ id: 'a' }, { id: 'b' }];
  assert.equal(precisaRecarregarPorAlvo('', lista, false, null), false);
  assert.equal(precisaRecarregarPorAlvo('a', lista, false, null), false);
  assert.equal(precisaRecarregarPorAlvo('z', lista, true, null), false);
  assert.equal(precisaRecarregarPorAlvo('z', lista, false, null), true);
  assert.equal(precisaRecarregarPorAlvo('z', lista, false, 'z'), false);
  assert.equal(precisaRecarregarPorAlvo('z', [], false, 'a'), true);
});

test('caixa nova não abre conversa sozinha', () => {
  const src = readFileSync(new URL('../inbox/InboxPanel.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /conversations\[0\]/);
  assert.match(src, /Nenhuma conversa selecionada/);
});
