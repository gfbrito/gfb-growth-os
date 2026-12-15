/** IG.6b-a: frase do painel quando automações do Instagram pararam por conexão caída. */
export function fraseAutomacoesPausadas(n: number): { titulo: string; orientacao: string } | null {
  if (!Number.isFinite(n) || n <= 0) return null;
  const titulo = n === 1
    ? '1 automação do Instagram parou porque a conexão caiu.'
    : `${n} automações do Instagram pararam porque a conexão caiu.`;
  return { titulo, orientacao: 'Depois de reconectar, religue cada uma. Elas não voltam sozinhas.' };
}
