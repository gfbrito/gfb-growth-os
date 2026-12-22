# Governança dos gestores: finalidade, aviso à equipe e o que não é registrado

> **TRAVA DO PILOTO.** Este texto é um rascunho para aprovação do dono, no lote de textos. **Nenhuma chave do piloto liga sem o ok do dono sobre este documento** (e sem o parecer da D-09, onde o texto marca "[pendente: parecer D-09]"). O aviso da seção 2 só é enviado aos gestores depois do ok. Enquanto não houver ok, nada aqui vale como política.

Fonte: auditoria de governança dos gestores (pasta `/root/auditorias/governanca-gestores/`): decisão D-09, regras RB-41 e RB-42, item GOV-21, rodadas R14 e R15. "D-09" é a decisão do dono sobre LGPD da equipe e cultura justa (a LGPD é a Lei Geral de Proteção de Dados, Lei 13.709/2018).

## 1. Finalidade do acompanhamento dos gestores

**Em uma frase:** comprovar o acompanhamento da conta; não medir pessoa.

**Para que serve o registro da operação**
- **Qualidade do serviço ao cliente.** Cada conta tem alguém olhando por ela, e dá para mostrar isso ao cliente e a nós mesmos.
- **Continuidade quando alguém falta.** Férias, doença ou troca de gestor não deixam a conta sem dono: quem assume vê o que foi decidido e o que está pendente.
- **Responsabilidade clara.** Fica registrado quem é o titular de cada conta, quem a cobre e quem decidiu o quê, para que ninguém seja cobrado pelo que não era seu e nada fique sem responsável.

**Para que NÃO serve**
- Vigiar produtividade pessoal.
- Fazer ranking, nota automática ou comparação punitiva entre gestores. A quantidade de contas por gestor é mostrada sem limite e sem ranking.
- Monitorar a pessoa fora do trabalho.
- Servir de prova para punição. Por decisão recomendada (D-09, opção A), check-in, decisão e incidente ficam **fora da avaliação**; podem servir só de contexto, com o gestor ciente. Motivo: quem teme ser punido por registrar um problema passa a não registrar. [pendente: ok do dono sobre a opção A]

## 2. Aviso à equipe (texto para o dono enviar antes de ligar o piloto)

> **Assunto: o que o sistema vai passar a registrar do nosso trabalho com as contas**
>
> Pessoal, antes de começarmos o piloto, quero deixar claro o que muda e o que não muda.
>
> **O que passa a ser registrado.** Quem é o responsável por cada conta (e quem cobre nas ausências); o check-in diário de cada conta, com o resultado e uma nota curta se você quiser; as decisões e incidentes que você registrar; e as ações sensíveis feitas no sistema (por exemplo, pausar uma campanha), com quem fez e quando.
>
> **Por que.** Para garantir que cada cliente seja bem atendido, que a conta não fique sem ninguém quando alguém faltar, e que fique claro quem é responsável pelo quê. O objetivo é comprovar o acompanhamento da conta. Não é medir pessoa.
>
> **O que NÃO é registrado.** Tempo de tela, horário em que você trabalha, cliques, quanto tempo você levou para preencher um check-in, localização e conversas pessoais. A lista completa está abaixo, no documento.
>
> **Quem vê.** Você vê tudo o que é seu: seus check-ins, suas contas e suas ações. O dono e a gestão do time veem o registro das contas para acompanhar o serviço. O cliente não vê a análise interna. [pendente: o dono confirma quem, além dele, enxerga os registros por gestor]
>
> **Por quanto tempo.** [pendente: parecer D-09; o prazo de guarda ainda não foi definido]. Até lá, nada é apagado.
>
> **Como contestar ou corrigir.** Se um registro estiver errado ou injusto, fale comigo diretamente, ou por [canal a definir pelo dono]. O registro não é apagado: ele é corrigido ou recebe uma observação sua ao lado, para a história continuar completa e honesta. Nenhuma nota ou ranking é calculado sobre você, e nenhuma decisão sobre você é tomada só pelo sistema: sempre há uma pessoa decidindo, e você pode recorrer.
>
> Se algo aqui não ficou claro, pergunte antes de começarmos.

## 3. O que NÃO é registrado

**Definido pela pesquisa** (regra RB-41, item GOV-21 e testes T-21-2, T-08 da auditoria):
- Tempo de tela e tempo de uso do sistema por pessoa.
- Horário habitual de trabalho da pessoa.
- Cliques e navegação por pessoa.
- Duração de cada check-in (quanto tempo a pessoa levou para preenchê-lo).
- Último acesso como sinal de trabalho. O uso das abas do sistema continua agrupado por papel, sem identificar usuário.
- Motivo de ausência: só se registram as datas, sem detalhe.
- Nota, ranking ou pontuação automática de pessoa.

Isso é garantido por teste: o modelo de dados não pode ter coluna de tempo de tela, horário de trabalho nem cliques por pessoa.

**Precisa de confirmação do dono** (a pesquisa fala em "registrar decisão e alteração, não tela aberta", mas não lista estes itens por nome; proponho incluí-los no aviso):
- Localização da pessoa.
- Conversas pessoais e mensagens fora do sistema.

**Esclarecimento honesto sobre horário.** Cada registro, como qualquer registro, tem a data e a hora em que foi feito, e isso é necessário para saber quem decidiu o quê e quando. Essa hora do registro **não** é usada para medir jornada, pontualidade ou ritmo da pessoa. [pendente: o dono confirma que esta redação é suficiente]

## 4. Base legal e retenção

Só o que a pesquisa já definiu.

- **Finalidade:** a da seção 1. A LGPD (art. 6º) pede finalidade legítima, específica, explícita e informada à pessoa; necessidade (só o mínimo); e transparência. É isso que este documento e o aviso cumprem.
- **Minimização:** registra-se decisão e alteração, não tela aberta. Não há campo de tempo pessoal.
- **Transparência:** cada gestor lê os próprios check-ins, atribuições e eventos (RB-42).
- **Sem decisão só do sistema:** a LGPD (art. 20) dá direito de revisão de decisão tomada unicamente por tratamento automatizado que afete o perfil profissional. Por isso não há nota nem ranking automático, e a decisão final é humana, com recurso.
- **Base legal** (por exemplo, legítimo interesse com avaliação de impacto, execução do contrato de trabalho ou outra): [pendente: parecer D-09]. A pesquisa recomenda parecer jurídico antes do piloto, inclusive sobre o lado trabalhista. O guia da ANPD (autoridade de proteção de dados) sobre legítimo interesse não foi lido na íntegra.
- **Retenção (por quanto tempo se guarda):** [pendente: parecer D-09]. A recomendação é definir o prazo junto com o hub. Até lá, nada de governança é apagado.
- **Ex-membro:** a pesquisa recomenda manter o histórico de responsabilidade, trocando a identificação da pessoa por um código (pseudonimização) em vez de apagar. Prazo e procedimento: [pendente: parecer D-09].
- **Uso em avaliação (D-09, item d):** recomendação A, fora da avaliação. [pendente: ok do dono]

## 5. Pontos que dependem do dono

1. Aprovar a finalidade (seção 1) e o aviso (seção 2) antes de qualquer chave do piloto ligar.
2. Confirmar que check-in, decisão e incidente ficam fora da avaliação (opção A da D-09).
3. Dizer quem, além do dono, vê os registros por gestor.
4. Definir o canal para contestar ou corrigir um registro.
5. Confirmar a inclusão de localização e conversas pessoais na lista do que não é registrado, e a redação sobre a hora do registro.
6. Obter o parecer jurídico da D-09: base legal, retenção, ex-membro e aspecto trabalhista.
7. Escolher quem envia o aviso, a data, e guardar o registro de entrega (o piloto fica bloqueado sem ele).
