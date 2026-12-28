# Runbook da virada fiscal (01/01/2027)

Este runbook mostra como cadastrar, carregar, conferir e desfazer as regras de imposto de mídia paga (Meta e Google), e o que conferir nos primeiros documentos de 2027. Origem: PLANO_HUB 4.3.1 (tarefa HUB.5 / H0-20). Os caminhos de código são relativos a `backend/`.

## 1. O que existe hoje

| Existe | Não existe (faça à mão ou espere a tarefa) |
|---|---|
| Tabela `hub_tax_regime_versions`, só de inserção | Carga automática: a tabela fica vazia até alguém rodar o script |
| Seeds 2025, 2026 e 2027 em `src/modules/hub/money/regimes.seed.ts` | Qualquer leitor da tabela em produção (os chamadores chegam na HUB.3) |
| Conversão em `src/modules/hub/money/money.ts` | Alerta HUB-29, conciliação de recibos, selo "estimado", teto P2 e replay "como corrigido" |
| Script `scripts/hub-regimes-carga.mjs` | Correção H0-18 do relatório ao cliente (não está neste código) |

Consequência: carregar ou não os seeds não muda nenhuma tela, alerta ou relatório hoje. As proteções da virada descritas na seção 6 são **regras para pessoas**.

## 2. Quem decide

| Decisão | Quem |
|---|---|
| Rodar a carga em produção, publicar versão nova, desfazer | Dono (MASTER_AGENCY). Substituto pendente (ver `docs/RUNBOOK.md`) |
| Fórmula dos impostos (seção 3) e leitura de recibo ou NF que não bate | Contador orienta, dono decide |
| Editar o seed, fazer deploy, rodar o script e conferir | Quem opera a VPS, depois do ok do dono |
| Acompanhar o e-mail do Business Manager e a Central de Ajuda da Meta | **Sem responsável definido** (pergunta 50 do PLANO_HUB) |

## 3. Pontos abertos (ainda sem resposta)

1. **A URL oficial da Meta sobre impostos de 2027 não foi achada.** A fonte gravada nos seeds é uma [cópia de terceiro do comunicado de setembro de 2025](https://www.reformatributaria.com/wp-content/uploads/2025/09/Comunicado-oficial-Meta.pdf), que trata do repasse de 2026. Ela está nos seeds da Meta de 2025 e 2026, marcada como `kind: "IMPRENSA"` (não oficial), porque o endereço não é da Meta. Os seeds de 2027 citam só o PLANO_HUB, também como `IMPRENSA`. Para 2027, até 21/12/2026 não havia nada publicado.
2. **Meta 2027: o fator do plano pode estar errado.** O plano usa 1,138002 (ISS 2,9% por dentro, mais CBS 10,4% e IBS 0,1% por fora). Se o ISS sair da base de CBS e IBS na transição (LC 214/2025), o fator fica em cerca de **1,1349**. **Precisa de conferência com o contador.**
3. **Google 2027: não se sabe onde entram os 2,9%.** Se o ajuste vier **fora** do custo informado (`cost_micros`), o fator é **1,137045**. Se vier **dentro**, é **1,105**.

Não marque nenhuma versão 2027 como `CONFIRMED` sem um documento de 2027 (seção 7).

## 4. Carregar os seeds em produção

Os seeds 2027 já estão no arquivo como `PROVISIONAL` (`META_BR_FSOB_2027_v1` e `GOOGLE_BR_2027_v1`). O plano pede a criação deles até 28/12/2026.

### 4.1 Antes

- A versão do backend em produção contém a HUB.4 (migração `20261228120000_hub_4_regime_fiscal`).
- O dono autorizou a carga.
- Há backup recente do banco (`docs/RESTAURACAO.md`).

### 4.2 Rodar

No console do serviço `growthos-backend` (Easypanel, projeto `grupos`), na pasta `/app`:

```sh
node scripts/hub-regimes-carga.mjs --dry-run
```

O `--dry-run` lista os 8 regimes do código e não toca no banco. Confira a lista e grave:

```sh
HUB_REGIMES_CARGA_ENABLED=1 node scripts/hub-regimes-carga.mjs
```

Defina a variável só nesse comando. Não a deixe no ambiente do serviço. Na primeira vez, a saída é:

```
[hub-regimes-carga] concluída {"inseridos":8,"existentes":0}
```

Rodar de novo é seguro e mostra `{"inseridos":0,"existentes":8}`. `existentes` conta todas as linhas da tabela.

| Mensagem | O que fazer |
|---|---|
| `Recusado: em NODE_ENV=production defina HUB_REGIMES_CARGA_ENABLED=1` | Repita com a variável na frente do comando |
| `regime já publicado difere do seed (crie nova versão): ...` | Alguém editou uma versão já gravada. Reverta a edição e siga a seção 5 |
| `fator de ... não bate com os componentes` | Corrija o seed; nada foi gravado |
| `Invalid environment variables` | Você está fora do contêiner do backend, sem as variáveis dele |

### 4.3 Conferir

No console do serviço `growthos-db`, abra o banco:

```sh
psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"
```

```sql
SELECT id, status, factor_gross_over_net AS fator, valid_from, valid_to, supersedes
FROM hub_tax_regime_versions
ORDER BY platform, billing_entity, valid_from, id;
```

`valid_to` é exclusivo: `2027-01-01` significa que a versão vale até 31/12/2026.

| id | status | fator | valid_from | valid_to |
|---|---|---|---|---|
| `GOOGLE_FOREIGN_v1` | CONFIRMED | 1.000000 | 2000-01-01 | 2028-01-01 |
| `GOOGLE_BR_2025_v1` | CONFIRMED | 1.000000 | 2000-01-01 | 2026-01-01 |
| `GOOGLE_BR_2026_v1` | CONFIRMED | 1.000000 | 2026-01-01 | 2027-01-01 |
| `GOOGLE_BR_2027_v1` | PROVISIONAL | 1.137045 | 2027-01-01 | 2028-01-01 |
| `META_FOREIGN_v1` | CONFIRMED | 1.000000 | 2000-01-01 | 2028-01-01 |
| `META_BR_FSOB_2025_v1` | CONFIRMED | 1.000000 | 2000-01-01 | 2026-01-01 |
| `META_BR_FSOB_2026_v1` | CONFIRMED | 1.138304 | 2026-01-01 | 2027-01-01 |
| `META_BR_FSOB_2027_v1` | PROVISIONAL | 1.138002 | 2027-01-01 | 2028-01-01 |

### 4.4 Desfazer a carga

A tabela recusa `UPDATE`, `DELETE` e `TRUNCATE`. Para corrigir um valor, **publique uma versão nova** (seção 5). Apague linhas só se a carga inteira foi um erro, **enquanto nada lê a tabela** (antes da HUB.3), com ok do dono e backup:

```sql
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE hub_tax_regime_versions DISABLE TRIGGER hub_tax_regime_versions_no_update_delete;
DELETE FROM hub_tax_regime_versions WHERE id IN (
  'META_BR_FSOB_2025_v1','META_BR_FSOB_2026_v1','META_BR_FSOB_2027_v1',
  'GOOGLE_BR_2025_v1','GOOGLE_BR_2026_v1','GOOGLE_BR_2027_v1',
  'META_FOREIGN_v1','GOOGLE_FOREIGN_v1');
ALTER TABLE hub_tax_regime_versions ENABLE TRIGGER hub_tax_regime_versions_no_update_delete;
COMMIT;
```

Depois que algum cálculo guardar o id de uma versão, não apague. Para remover a tabela e as colunas da HUB.4, use a volta completa em `docs/SQL_MANUAL.md`, seção HUB.4.

## 5. Cadastrar uma versão nova de regime

### 5.1 Quando

- Um documento de 2027 confirmou o fator: `PROVISIONAL` vira `CONFIRMED`.
- Um documento mostrou outro fator ou outros impostos.
- A Meta ou o Google publicou uma regra nova.
- Antes de 31/12/2027: os seeds terminam em `2028-01-01`. Sem versão para 2028, a conversão devolve fator 1,0 com status `UNKNOWN`.

Uma regra oficial sem documento conferido entra como `PROVISIONAL`.

### 5.2 Regras

- Nunca edite uma entrada publicada. Acrescente outra, com `id` novo (`_v2`, `_v3`).
- Preencha `supersedes` com o `id` substituído. Sem isso, as duas versões se sobrepõem e a conversão lança `regimes sobrepostos`. A carga **não** detecta esse erro.
- `supersedes` só vale nas datas em que a versão nova vale. Para corrigir desde 1º de janeiro, use `validFrom: "2027-01-01"`. Para uma mudança no meio do ano, use a data da mudança: os dias anteriores continuam na versão antiga.
- Mantenha plataforma, entidade faturadora e moeda iguais às da versão substituída.
- `mode` e `factorGrossOverNet` precisam bater com os componentes.
- A conversão usa a data em que o gasto aconteceu, no fuso da conta. Gasto de 31/12 cobrado em janeiro segue 2026.

### 5.3 Exemplo: confirmar o cenário A da Meta

Acrescente ao array `TAX_REGIME_SEEDS`. Troque a data e a nota pelas do documento real. O `supersedes` fica **fora** de `regime()`, porque essa função sempre grava `null`.

```ts
  {
    ...regime({
      id: "META_BR_FSOB_2027_v2", ...br("META"), validFrom: "2027-01-01", validTo: "2028-01-01", mode: "MIX",
      components: [
        { name: "ISS", rate: "0.029", side: "IN" },
        { name: "CBS", rate: "0.104", side: "OUT" },
        { name: "IBS", rate: "0.001", side: "OUT" },
      ],
      factorGrossOverNet: "1.138002", status: "CONFIRMED",
      sources: [{ kind: "RECIBO", seenAt: "AAAA-MM-DD", note: "recibo FSOB de jan/2027; quem conferiu e quem aprovou" }],
    }),
    supersedes: "META_BR_FSOB_2027_v1",
  },
```

As colunas `confirmed_by`, `confirmed_at` e `evidence_ref` ficam vazias: o carregador não as preenche. Registre quem conferiu e a evidência em `sources.note`, sem dados pessoais de cliente.

Componentes para os outros casos:

| Caso | `mode` | Componentes (`rate`, `side`) | Fator |
|---|---|---|---|
| Meta B: mantém os 12,15% por dentro | `IN` | PIS `0.0165` IN, COFINS `0.076` IN, ISS `0.029` IN | 1.138304 |
| Meta C: volta a absorver os impostos | `NONE` | nenhum | 1.000000 |
| Meta, ISS fora da base de CBS e IBS | `MIX` | ISS `0.029` IN, CBS `0.100984` OUT, IBS `0.000971` OUT (alíquotas efetivas: nominal × 0,971) | 1.134866 |
| Google com os 2,9% dentro do `cost_micros` | `OUT` | CBS `0.104` OUT, IBS `0.001` OUT | 1.105000 |

A linha "ISS fora" é uma forma de representar a conta no modelo atual. Confirme com o contador antes de usar.

### 5.4 Publicar

1. Edite o seed e ajuste `money.test.ts`. Com o exemplo acima, 5 testes falham, porque exigem que toda versão com início em `2027-01-01` seja `PROVISIONAL` e usam `META_BR_FSOB_2027_v1` como a vigente. O build da imagem roda `npm test`: teste quebrado impede o deploy.
2. Rode `npm test` e `npm run typecheck`.
3. Depois da revisão e do deploy, rode a carga (seção 4.2). A saída mostra `"inseridos":1`.
4. Rode a consulta da seção 4.3 e confira `supersedes`.

Para desfazer uma versão publicada por engano, publique outra com os valores certos e `supersedes` apontando para a errada.

## 6. Calendário da virada

Como não há automação (seção 1), cada linha é uma ação ou um cuidado manual.

| Quando | O que fazer |
|---|---|
| Até 28/12/2026 | Carregar os seeds (seção 4). Procurar comunicado da Meta no e-mail do Business Manager e na Central de Ajuda |
| 31/12, 23h | Guardar os números de dezembro, calculados pela regra de 2026 |
| 01/01 a 07/01 | Tratar alertas de verba como no máximo P2. Não enviar ao cliente valor **com impostos** de janeiro sem a palavra "estimado" |
| 01/01 a 14/01 | No Google, tolerar até 3% a mais em custos (por exemplo, CPC): se os 2,9% vierem dentro do `cost_micros`, o custo sobe sem mudança de desempenho |
| Primeiro recibo e primeiro depósito pré-pago de janeiro | Conferir o fator (seção 7) |
| Cerca de 02/02 | Fechar a conciliação com a NF de janeiro |

## 7. Conferir os primeiros documentos de 2027

### 7.1 Tolerância de ±0,5%

Calcule `fator observado = total pago ÷ valor de mídia`. A versão confere quando:

```
| fator observado ÷ fator da versão − 1 | ≤ 0,005
```

O plano diz "±0,5%" sem detalhar; este runbook aplica a tolerância como diferença relativa.

| Fator esperado | Faixa aceita | Total para R$ 1.000,00 de mídia |
|---|---|---|
| Meta A, 1,138002 | 1,132312 a 1,143692 | R$ 1.138,00 |
| Meta B, 1,138304 | 1,132612 a 1,143996 | R$ 1.138,30 |
| Meta com ISS fora da base, 1,134866 | 1,129192 a 1,140540 | R$ 1.134,87 |
| Meta C, 1,000000 | 0,995000 a 1,005000 | R$ 1.000,00 |
| Google, 2,9% fora, 1,137045 | 1,131360 a 1,142730 | R$ 1.137,05 |
| Google, 2,9% dentro, 1,105000 | 1,099475 a 1,110525 | R$ 1.105,00 |

**Atenção: a tolerância não separa os candidatos da Meta.** A, B e "ISS fora" diferem em no máximo 0,31%, então um documento de um deles passa na faixa dos outros. Passar na tolerância mostra que o erro de dinheiro é pequeno, não que a fórmula está certa. Para marcar `CONFIRMED`, compare **cada linha de imposto** do documento. No cenário A, para R$ 1.000,00 de mídia, `splitTaxes` dá ISS R$ 29,87, CBS R$ 107,11 e IBS R$ 1,03 (sobra de −R$ 0,01 por arredondamento).

### 7.2 Primeiro documento da Meta

- [ ] Quem fatura continua sendo a Facebook Serviços Online do Brasil (FSOB), em reais.
- [ ] A competência é de janeiro de 2027, sem gasto de dezembro misturado.
- [ ] Quais impostos aparecem (ISS, CBS, IBS, PIS, Cofins), com quais alíquotas e sobre qual base.
- [ ] CBS e IBS são cobrados de fato ou só destacados.
- [ ] A base de CBS e IBS inclui ou não o ISS (ponto aberto 2).
- [ ] Fator observado dentro da faixa de qual candidato.
- [ ] No pré-pago: valor depositado ÷ crédito de mídia recebido. No cenário A, um depósito de R$ 1.000,00 rende cerca de R$ 878,73 de mídia.

### 7.3 Primeira fatura do Google

- [ ] Compare o total da fatura (`Invoice`: subtotal, impostos, total) com a soma de `cost_micros` do mesmo período, dividido por 1.000.000.
- [ ] `total ÷ custo` perto de 1,137 indica os 2,9% fora; perto de 1,105, dentro.
- [ ] Ajustes, créditos e taxas regulatórias (`regulatory_costs_*`) separados antes da conta.
- [ ] Impostos destacados e suas alíquotas.

Contas pré-pagas ou no cartão podem não ter `Invoice` pela API. Nesse caso, use o recibo ou a NF.

### 7.4 O que fazer com o resultado

| Resultado | Ação |
|---|---|
| Linhas de imposto e fator batem com a versão `v1` | Publicar `v2` `CONFIRMED` (seção 5) |
| Batem com outro candidato | Publicar `v2` com os componentes observados, `CONFIRMED` |
| Fator 1,0 ou fora de todos os candidatos | Avisar o dono e o contador, publicar versão nova desde 01/01 e anotar quais números já enviados mudam |
| Documento incompleto ou duvidoso | Manter `PROVISIONAL` |

Pelo plano, o alerta HUB-29 (ainda não implementado) sinaliza P3 com uma conta fora da tolerância, e P1 com 3 ou mais contas ou pelo menos 10% das contas conciliadas no mês. Até lá, quem confere avisa o dono. O plano também pede o alerta quando uma versão `PROVISIONAL` passa de 10 dias em uso: em 11/01, se nada foi confirmado, leve o assunto ao dono.
