# DESIGN.md v0

Rascunho. Aprovação na 1.20/b (D62 a D66).

As seções de Tema a Faixa de aviso são o v0 da 0.31: só o que já existe em `src/index.css` e `src/components/ui/`, sem cor nem fonte nova. As seções a partir de Mapa do menu são propostas da 1.20/a e não valem até a aprovação. Nada aqui muda tela.

## Tema

Escuro. Não há tema claro.

## Tokens (`src/index.css`, `:root`)

- Fundos: `--bg-canvas`, `--bg-surface`, `--bg-surface-elevated`, `--bg-surface-hover`, `--bg-surface-active`, `--bg-card`, `--bg-subtle`, `--input-bg`.
- Bordas: `--border-subtle`, `--border-default`, `--border-highlight`, `--border-focus`.
- Texto: `--text-main`, `--text-muted`, `--text-dim`, `--text-inverse`.
- Destaques, cada um com `-bg` e `-border`: `--accent-green`, `-cyan`, `-amber`, `-rose`, `-purple`, `-blue`, `-indigo`. Verde é ação e sucesso, âmbar é atenção, rosa é erro.
- Fontes: `--font-sans` (Plus Jakarta Sans), `--font-mono` (JetBrains Mono).
- Escala de texto: `--fs-xs` 11, `--fs-sm` 12, `--fs-md` 13, `--fs-base` 14, `--fs-lg` 16, `--fs-xl` 18, `--fs-2xl` 22, `--fs-3xl` 28 (px).
- Espaço: `--space-1` a `--space-8` (4, 8, 12, 16, 20, 24, 32, 40 px).
- Raios: `--radius-sm` 6, `--radius-md` 10, `--radius-lg` 14, `--radius-xl` 18 (px).
- Ícones: `--icon-sm` 14, `--icon-md` 16, `--icon-lg` 20 (px).
- Sombras: `--shadow-sm`, `--shadow-md`, `--shadow-lg`.

## Regras da 9.3

1. Quatro estados em toda tela com dados: carregando, vazio, erro e com dados. Cada um tem texto próprio.
2. Alvo de toque de 44 px no mínimo, no celular (360 px) também.
3. Fonte mínima de 12 px. `--fs-xs` (11 px) fica abaixo disso: não usar em tela nova; a correção entra na 1.20.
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

Proposta da 9.4 do plano, para a D62. Regras:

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

Sem lugar na 9.4: o subitem "Recuperação" do CRM e o "LeadRadar B2B" (o backend dele saiu na 3L-b-2). Ficam como pergunta da D62.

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

Hoje, sem o módulo `automacoes` liberado, o item some do menu e o link `?aba=automacoes` abre outra aba sem aviso (`abaDaUrl` em `src/routes.ts`). Mostrar o texto acima pede mudança fora deste documento; fica como pergunta.

### Formulário de automação

| Estado | Texto proposto | 360 px | 1280 px |
|---|---|---|---|
| Vazio | Título "Nova automação" e "Escolha quando a automação começa." Botão "Salvar rascunho" desligado com o motivo "Escolha o Quando acontece para salvar." | Etapas empilhadas em uma coluna; botões fixos no rodapé | Etapas em passo a passo vertical à esquerda e prévia da mensagem à direita |
| Carregando | "Abrindo automação" (texto lido pelo leitor de tela) | Campos cinza no lugar das etapas; botões desligados | Campos cinza nas duas colunas; botões desligados |
| Erro | Ao abrir: "Não deu para abrir esta automação. Tente de novo." Ao salvar: "Não salvou. Confira os campos marcados." O que foi digitado continua na tela. | Aviso no topo e foco no primeiro campo com erro; erro escrito embaixo do campo | Aviso no topo e erro escrito embaixo de cada campo, pelo `Field` |
| Sem permissão | "Você pode ver esta automação, mas não pode mudar. Peça ao dono da conta." | Campos só leitura; botões desligados com o motivo escrito | Campos só leitura nas duas colunas; botões desligados com o motivo escrito |

Quem pode o quê sai da matriz de `docs/GOVERNANCA.md` (IG.0 y). Botão que o papel não pode usar aparece desligado com o motivo escrito (IG.0 m).

## Direção visual da 9.4

Proposta, ainda sem decisão:

- Tema escuro. Plus Jakarta Sans no texto; JetBrains Mono só em número e código.
- Fundo `--bg-canvas` #090D14 e cartão `--bg-card` #0F1524; texto #F8FAFC. A 9.4 propõe #8494AB para o texto apagado; hoje `--text-muted` é #94A3B8.
- Âmbar só para atenção, rosa só para erro; ciano e roxo só em gráfico.
- Sem gradiente, sem desfoque, sem grade de fundo. Sombra só em gaveta e janela. Raio `--radius-md` em campo e cartão.
- Corpo de 14 px, mínimo de 12 px, alvo de toque de 44 px.
- Voz: frase curta, botão com verbo ("Conectar número"), sem emoji, sem travessão.

## Perguntas abertas

O documento mostra o valor de hoje e a pergunta. A decisão é do dono, na 1.20/b.

- D62, mapa do menu. Hoje: 8 itens em caixa alta e duas entradas de chat. Aprova o mapa acima? Onde ficam "Recuperação" e "LeadRadar B2B"? O link sem acesso mostra o texto de "Sem permissão"?
- D63, tema. Hoje: só o escuro; `src/index.css` não tem tema claro. Fica só o escuro, ou quer o claro no celular da equipe?
- D64, ícones. Hoje: biblioteca lucide (`lucide-react`, 119 arquivos) e um ícone do Instagram desenhado à mão em `ClientSidebar.tsx:33-41`. Mantém a lucide no menu, ou quer um conjunto próprio?
- D65, grade de pontos. Hoje: grade de pontos de 32 px e gradiente no fundo da página (`src/index.css:118-124`). Aprova tirar? A troca é da 0.30.
- D66, cor de ação. Hoje: verde #10B981 (`--accent-green`), com texto #02180C no botão principal (`src/index.css:193`); a 9.4 propõe #02120A. O verde continua, ou há outra cor da marca da agência?
