# Modelos de mensagem do número mestre

Estes são os modelos de utilidade que o número mestre do WhatsApp oficial vai mandar para a equipe do cliente quando a V3 ligar: aviso de lead novo, relatório mensal pronto e teste do aviso. O dono aprovou o texto em 15/12. Falta o coordenador submeter na Meta.

- Nada é enviado com estes modelos até a V3.15b, que nasce atrás de chave desligada.
- A aprovação da Meta é à parte. A Meta pode aprovar um modelo como MARKETING. Se isso acontecer, o mestre não usa esse modelo, porque marketing custa perto de 9 vezes mais e o teto recusa marketing.
- O alerta operacional da agência (`alertOps`) fica fora: é para a equipe da agência e continua pela EvoGo e pelo e-mail.
- D28 está aberta (quem manda SAIR ao mestre deixa de receber avisos de lead?). Por isso o rodapé não oferece SAIR. Ele diz só que o número não lê respostas e para quem falar. O descadastro pelo mestre fica para a 1B.11/V3.17.
- Nenhuma variável leva quebra de linha. As respostas do formulário vão numa variável só, separadas por " | ". Inferência a conferir na página de modelos da Meta: o valor do parâmetro do corpo não aceita quebra de linha, tabulação nem mais de 4 espaços seguidos. Não conferido.
- Limites usados: corpo até 1024 caracteres, rodapé até 60, nome só com minúsculas, números e `_`. Limites lidos em `/root/auditorias/growthos-whatsapp-oficial-20261212.md` §6, não conferidos na página da Meta em 15/12.
- O teste `backend/src/docs/modelosMestre.test.ts` confere este formato.

## Modelo: aviso_lead_novo

- nome: `aviso_lead_novo`
- categoria: UTILITY
- idioma: pt_BR
- quem recebe: equipe do cliente que está no aviso de lead
- quando sai: quando um lead novo chega de um formulário do cliente
- corpo:

```
Novo lead: {{1}}
Recebido em {{2}}

Nome: {{3}}
Telefone: {{4}}
E-mail: {{5}}
Respostas: {{6}}

Chamar no WhatsApp: {{7}}

Fale com o lead o quanto antes.
```

- variáveis:

| variável | o que é | exemplo |
|---|---|---|
| {{1}} | nome do formulário ou, sem formulário, do cliente | FORMULÁRIO EXEMPLO |
| {{2}} | data, hora e origem do lead | 15/12/2026 às 14:30 • Instagram |
| {{3}} | nome do lead, ou "Sem nome" | Ana Exemplo |
| {{4}} | telefone do lead, ou "sem telefone" | (11) 90000-0000 |
| {{5}} | e-mail do lead, ou "sem e-mail" | ana@exemplo.com |
| {{6}} | respostas do formulário, separadas por " \| ", ou "sem respostas" | Cidade: Campinas \| Interesse: orçamento |
| {{7}} | link do WhatsApp do lead, ou "sem telefone" | https://wa.me/5511900000000 |

- rodapé: Este número não lê respostas. Fale com a agência.
- situação: proposto

## Modelo: relatorio_mensal_pronto

- nome: `relatorio_mensal_pronto`
- categoria: UTILITY
- idioma: pt_BR
- quem recebe: equipe do cliente que está no envio de relatório
- quando sai: quando o relatório do mês fica pronto e é enviado
- corpo:

```
O relatório de {{1}} está pronto.
Mês: {{2}}
Ver o relatório completo: {{3}}

Abra o link para ver os números e os destaques.
```

- variáveis:

| variável | o que é | exemplo |
|---|---|---|
| {{1}} | nome do cliente | Cliente Exemplo |
| {{2}} | mês e ano do relatório | novembro de 2026 |
| {{3}} | link do relatório (/r/token) | https://app.exemplo.com/r/abc123exemplo |

- rodapé: Este número não lê respostas. Fale com a agência.
- situação: proposto

## Modelo: aviso_teste

- nome: `aviso_teste`
- categoria: UTILITY
- idioma: pt_BR
- quem recebe: quem a agência indicar no botão de teste do aviso
- quando sai: quando alguém aperta o botão de teste do aviso de lead
- corpo:

```
Teste do aviso de novo lead. GFB Growth OS
```

- variáveis: nenhuma (o texto é fixo e não leva dado pessoal)
- rodapé: Este número não lê respostas. Fale com a agência.
- situação: proposto
