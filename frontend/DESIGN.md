# DESIGN.md v0

Aprovado em 13/12/2026 pelo coordenador (D62 a D66 delegadas pelo dono).

As seções de Tema a Faixa de aviso são o v0 da 0.31: só o que já existe em `src/index.css` e `src/components/ui/`, sem cor nem fonte nova. As seções a partir de Mapa do menu vieram da 1.20/a e valem desde a aprovação. Nada aqui muda tela: cada mudança de tela é tarefa própria.

## Tema

Escuro. Não há tema claro.

## Tokens (`src/index.css`, `:root`)

- Fundos: `--bg-canvas`, `--bg-surface`, `--bg-surface-elevated`, `--bg-surface-hover`, `--bg-surface-active`, `--bg-card`, `--bg-subtle`, `--input-bg`.
- Bordas: `--border-subtle`, `--border-default`, `--border-highlight`, `--border-focus`.
- Texto: `--text-main`, `--text-muted`, `--text-dim`, `--text-inverse`.
- Destaques, cada um com `-bg` e `-border`: `--accent-green`, `-cyan`, `-amber`, `-rose`, `-purple`, `-blue`, `-indigo`. Verde é ação e sucesso, âmbar é atenção, rosa é erro.
- Fontes: `--font-sans` (Plus Jakarta Sans), `--font-mono` (JetBrains Mono).
- Escala de texto: `--fs-xs` 12, `--fs-sm` 12, `--fs-md` 13, `--fs-base` 14, `--fs-lg` 16, `--fs-xl` 18, `--fs-2xl` 22, `--fs-3xl` 28 (px).
- Espaço: `--space-1` a `--space-8` (4, 8, 12, 16, 20, 24, 32, 40 px).
- Raios: `--radius-sm` 6, `--radius-md` 10, `--radius-lg` 14, `--radius-xl` 18 (px).
- Ícones: `--icon-sm` 14, `--icon-md` 16, `--icon-lg` 20 (px).
- Sombras: `--shadow-sm`, `--shadow-md`, `--shadow-lg`.

## Regras da 9.3

1. Quatro estados em toda tela com dados: carregando, vazio, erro e com dados. Cada um tem texto próprio.
2. Alvo de toque de 44 px no mínimo, no celular (360 px) também.
3. Fonte mínima de 12 px. O piso está cumprido no token: `--fs-xs` vale 12 px (feito na 0.30). Tamanho fixo em px abaixo de 12 nas telas antigas sai quando a tela for tocada.
4. Sem emoji em texto de tela.
5. Sem travessão em texto de tela.
6. Texto em português simples, frase curta, sem jargão.
7. Chamada de API por `src/api.ts` (erro tipado, tempo limite). `fetch(` direto só no legado listado em `src/fetchRule.test.ts`.

## Componentes (`src/components/ui/`)

- `Button`: único botão do app. Variantes `primary`, `secondary`, `ghost`, `danger`; tamanhos `sm`, `md`. Não define `type`.
- `Field`: rótulo associado ao controle, com dica e erro ligados por `aria-describedby`. O controle usa `className="gfb-input"`.
- `ConfirmDialog`: `confirmDialog()` e `promptDialog()` no lugar de `window.confirm` e `window.prompt`. Monte `DialogHost` uma vez.
- `Toast`: `toast()`, `toast.success()`, `toast.error()` no lugar de `window.alert`. Monte `ToastRegion` uma vez.
- `DialogBehavior`: Esc fecha, foco entra e fica preso no painel, e volta ao elemento de origem. Para gaveta com layout próprio.
- `clickable.ts`: `activateOnKey`, Enter e Espaço em linha ou cartão clicável.

## Faixa de aviso

A definir na 0.12.

## Mapa do menu

Mapa da 9.4 do plano, aprovado na D62. Regras:

- O item só aparece quando a tela existe. Antes disso não aparece, nem como "em breve". Isso já vale no código: `abasVisiveis` em `src/routes.ts` tira a aba com `tela: null`.
- Uma só caixa de entrada: Conversas. Hoje há duas entradas para o mesmo chat.
- "Automações" é aba própria em `?aba=automacoes` (1.17-r). A aba já existe em `src/routes.ts` com `tela: null` e fica escondida até a tela da IG.9a. O subitem "Automações" do CRM passa a se chamar "Regras antigas".
- Rótulos sem caixa alta, sem "&" e sem selo de jargão ("NOVO", "CAPI").
- A rota antiga do chat leva para Conversas.

O que existe hoje vem de `src/components/ClientSidebar.tsx`: itens em 166-222, subitens do CRM em 75-88, subitens do WhatsApp em 90-95, título "MENU DO CLIENTE" em 310-312. O plano cita 80-93 e 168-211, linhas de uma base anterior.

| Rótulo proposto | O que existe hoje | Subitens propostos |
|---|---|---|
| Visão geral | "VISÃO GERAL" (`dashboard`) | nenhum |
| Conversas | "Chat WhatsApp" dentro de "CRM & VENDAS" e "Chat WhatsApp (Inbox)" dentro de "WHATSAPP" | filtros Minhas, Sem responsável e Todas, na única caixa de entrada |
| Leads e vendas | "CRM & VENDAS" (`crm`), com 12 subitens | Leads, Funil, Vendas, Produtos, Importar |
| Automações | subitem "Automações" do CRM; aba `automacoes` sem tela | Regras, Disparos por lead, Modelos |
| WhatsApp | "WHATSAPP", com "Lançamentos", "Chat WhatsApp (Inbox)", "Chips (Instâncias)" e "LeadRadar B2B" | Números e conexão, Lançamentos e grupos, Mensagens em massa |
| Tráfego | "TRÁFEGO PAGO" (`traffic`), selo "NOVO" | nenhum |
| Orgânico | "ORGÂNICO (IG)" (`organic`) | nenhum |
| Tarefas | "TAREFAS & SPRINT" (`tasks`), selo de atrasadas | nenhum; o selo de atrasadas fica |
| Relatórios | "RELATÓRIOS" (`reports`), selo "CAPI" | nenhum |
| Mídia | "MÍDIA" (`media`) | nenhum |
| Configurações | subitens "Notificações", "Assinaturas", "Gatilhos de Conversão" e "Configurações" do CRM | Notificações, Assinaturas, Gatilhos |

Sem lugar na 9.4: o subitem "Recuperação" do CRM e o "LeadRadar B2B" (o backend dele saiu na 3L-b-2). Decisão na D62: "Recuperação" fica onde está até haver tela nova; o LeadRadar já saiu.

"Disparos por lead" segue o glossário (execução vira "Disparo"); a 9.4 escreve "execuções por lead".

## Glossário

Termo em inglês só no código. Na tela vale o rótulo desta tabela. Os oito primeiros vêm da IG.0 (b2). O teste de texto da 0.43 vai reprovar rótulo fora desta lista.

| Termo interno | Rótulo na tela | Onde aparece |
|---|---|---|
| gatilho (`trigger`, a antiga `IgAutoRule`) | Quando acontece | formulário de automação, primeira etapa; coluna da lista de automações |
| ice breakers | Perguntas no início da conversa | formulário de automação do Instagram |
| ref (parâmetro do link) | Origem do link | formulário, gatilho por link; detalhe do disparo |
| execução (`run`) | Disparo | Automações, subitem Disparos por lead; ficha do lead |
| modo sem envio (`dry run`) | Teste sem enviar | situação da automação; aviso no topo do formulário |
| resposta pública | Resposta no comentário | formulário, etapa de resposta a comentário |
| resposta privada | Direct enviado pelo comentário | formulário, etapa de resposta a comentário |
| possível robô | Muitos disparos em 10 min | motivo escrito em "Pausada pelo sistema: <motivo>" |
| caixa de entrada (`inbox`) | Conversas | menu |
| chip, instância (`instance`) | Número | WhatsApp, subitem Números e conexão |

## Quatro estados

Divergência anotada: a regra 1 do v0 diz "carregando, vazio, erro e com dados". A tabela 1.20 do plano diz "vazio, carregando, erro, sem permissão". Para as telas novas valem os da 1.20. O estado "com dados" continua existindo, mas é a própria tela.

Regras comuns: textos sem código de erro técnico; botão com verbo; alvo de toque de 44 px; em 360 px tudo em uma coluna.

### Lista de automações

| Estado | Texto proposto | 360 px | 1280 px |
|---|---|---|---|
| Vazio | "Nenhuma automação ainda." e botão "Criar automação". Quem não pode criar vê só o texto. | Texto no centro e botão de largura total logo abaixo | Texto no centro da área da tabela; o botão "Criar automação" também fica no topo, à direita do título |
| Carregando | "Carregando automações" (texto lido pelo leitor de tela) | Três cartões cinza da altura do cartão real; título já visível | Cinco linhas cinza com as colunas da tabela; título e botão já visíveis |
| Erro | "Não deu para carregar as automações. Tente de novo." e botão "Tentar de novo". Se repetir: "Se continuar, fale com a agência." | Bloco com borda rosa no lugar dos cartões; botão de largura total | Mesmo bloco no lugar da tabela, largura da tabela |
| Sem permissão | "Você não tem acesso às automações deste cliente. Peça acesso ao dono da conta." | Só o texto, sem cartões nem botão de criar | Só o texto, no centro da área da tabela |

Hoje, sem o módulo `automacoes` liberado, o item some do menu e o link `?aba=automacoes` abre outra aba sem aviso (`abaDaUrl` em `src/routes.ts`). Decisão na D62: o link sem acesso mostra "Sem permissão". A mudança de tela é tarefa própria, com OK-DO-TEXTO.

### Formulário de automação

| Estado | Texto proposto | 360 px | 1280 px |
|---|---|---|---|
| Vazio | Título "Nova automação" e "Escolha quando a automação começa." Botão "Salvar rascunho" desligado com o motivo "Escolha o Quando acontece para salvar." | Etapas empilhadas em uma coluna; botões fixos no rodapé | Etapas em passo a passo vertical à esquerda e prévia da mensagem à direita |
| Carregando | "Abrindo automação" (texto lido pelo leitor de tela) | Campos cinza no lugar das etapas; botões desligados | Campos cinza nas duas colunas; botões desligados |
| Erro | Ao abrir: "Não deu para abrir esta automação. Tente de novo." Ao salvar: "Não salvou. Confira os campos marcados." O que foi digitado continua na tela. | Aviso no topo e foco no primeiro campo com erro; erro escrito embaixo do campo | Aviso no topo e erro escrito embaixo de cada campo, pelo `Field` |
| Sem permissão | "Você pode ver esta automação, mas não pode mudar. Peça ao dono da conta." | Campos só leitura; botões desligados com o motivo escrito | Campos só leitura nas duas colunas; botões desligados com o motivo escrito |

Quem pode o quê sai da matriz de `docs/GOVERNANCA.md` (IG.0 y). Botão que o papel não pode usar aparece desligado com o motivo escrito (IG.0 m).

## Direção visual da 9.4

Aceito, salvo onde está escrito "não adotado":

- Aceito: tema escuro. Plus Jakarta Sans no texto; JetBrains Mono só em número e código.
- Aceito: fundo `--bg-canvas` #090D14 e cartão `--bg-card` #0F1524; texto #F8FAFC.
- Não adotado: #8494AB no texto apagado. `--text-muted` continua #94A3B8, que tem mais contraste.
- Aceito: âmbar só para atenção, rosa só para erro; ciano e roxo só em gráfico.
- Aceito: sem gradiente, sem desfoque, sem grade de fundo (D65). Sombra só em gaveta e janela. Raio `--radius-md` em campo e cartão.
- Aceito: corpo de 14 px, mínimo de 12 px, alvo de toque de 44 px.
- Aceito: voz de frase curta, botão com verbo ("Conectar número"), sem emoji, sem travessão.
- Não adotado: #02120A no texto do botão principal. Fica #02180C (D66).

## Decisões

Aprovadas em 13/12/2026 pelo coordenador, por delegação do dono ("o que for melhor"). Prova: `coord/APROVACOES.md`, 13/12 noite. Mantém o tema escuro atual e corrige inconsistências.

- D62, mapa do menu: aprovado como está neste documento. O item só aparece quando a tela existe. "Recuperação" fica onde está até haver tela nova. O LeadRadar já saiu (3L-b). Link sem acesso mostra "Sem permissão". Rótulo novo na tela só com OK-DO-TEXTO.
- D63, tema: só o escuro. Um tema só evita o dobro de teste e de manutenção.
- D64, ícones: lucide mantida, nos tamanhos 14, 16 e 20 (`--icon-sm`, `--icon-md`, `--icon-lg`). O ícone do Instagram desenhado à mão fica, porque a lucide não tem a marca.
- D65, fundo: tirar a grade de pontos e o gradiente. Fundo liso `--bg-canvas`. Feito na 0.30.
- D66, cor de ação: o verde #10B981 continua. O texto do botão principal continua #02180C. Nenhuma cor nova.
- Regra nova: toda tela nova ou mudada passa por antislop-ui (`/root/estudos/anti-slop/skills/antislop-ui`) e cita este `DESIGN.md`.
