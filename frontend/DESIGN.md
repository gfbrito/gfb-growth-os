# DESIGN.md v0

Só o que já existe em `src/index.css` e `src/components/ui/`. Sem cor nem fonte nova. A 1.20 amplia.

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
