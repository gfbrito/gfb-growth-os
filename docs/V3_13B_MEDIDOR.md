# V3.13b: dados para o medidor

DECISAO PROVISÓRIA: D78 está pendente. C2 guardará em `chat_messages` a categoria e o indicador de cobrança recebidos no status da Meta. Ambos são opcionais: nulo significa desconhecido, inclusive para mensagens anteriores; `false` significa explicitamente não cobrável. A categoria é texto para não antecipar uma lista fechada de valores da Meta (N38 ainda precisa de conferência).

A contagem diária será calculada a partir das mensagens por número e categoria. A estimativa usará a tarifa versionada de `cost_rates` aplicável à data, país, moeda e categoria; não é valor faturado pela Meta. A escolha de pagador, franquia e repasse depende de D78. Esta migração não liga o medidor, não preenche histórico e não define preços ou custos individuais.
