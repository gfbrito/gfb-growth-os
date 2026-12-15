/** Chave de chip novo: sempre `gos-<org>-...`, para nunca colidir com instância de outro sistema. */

const SUFIXO = 10;
const ALFABETO = "abcdefghijklmnopqrstuvwxyz0123456789";

export function prefixoChip(orgId: string): string {
  const parte = String(orgId).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 20);
  return `gos-${parte}-`;
}

export function gerarChaveChip(orgId: string, rnd: () => number = Math.random): string {
  let sufixo = "";
  for (let i = 0; i < SUFIXO; i++) sufixo += ALFABETO[Math.min(ALFABETO.length - 1, Math.floor(rnd() * ALFABETO.length))];
  return prefixoChip(orgId) + sufixo;
}

export function chaveDaOrg(orgId: string, chave: string): boolean {
  return String(chave).startsWith(prefixoChip(orgId));
}
