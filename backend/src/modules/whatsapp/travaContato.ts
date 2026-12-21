/**
 * Trava consultiva do descadastro do WhatsApp por (cliente, contato), ou (`org:<id>`, contato) no escopo da
 * organização. É a única função de trava do descadastro: SAIR, SIM, ENTRAR, botão da Meta, varredor, número mestre,
 * entrada antiga, opt-out manual do CRM, revogação e o envio da IA (6.8/1) chamam esta mesma `travar()`
 * (reexportada por descadastroConfirmacao.ts). Fica num módulo sem dependências para channels/suppressions.ts poder
 * usá-la sem import circular (FIX-travas-descadastro).
 *
 * Ordem: cliente, lead, contato; depois desta trava, a supressão (ou o opt-out do lead) e, por último, a fila.
 * Quem grava no escopo do cliente pega antes a barreira do cliente (`travarClienteEContato`): o INSERT da supressão
 * (e da fila) tem FK para `clients` e pede o cliente FOR KEY SHARE; sem a barreira antes, a rota seguraria o contato
 * (e linhas de entrada) esperando o offboarding (cliente FOR UPDATE), que por sua vez espera essas linhas.
 */
type Exec = { $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<number> };

/** Trava consultiva por (cliente, contato): SAIR, SIM e ENTRAR do mesmo contato não correm em paralelo. */
export async function travar(tx: Exec, clientId: string, hash: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`optout_wa:${clientId}:${hash}`}, 0))`;
}

/**
 * Barreira do cliente (FOR KEY SHARE, a mesma do portão da 6.8/1 e da exclusão LGPD) e depois a trava do contato no
 * cliente. Com o offboarding em curso (cliente FOR UPDATE), espera ali sem segurar nada.
 */
export async function travarClienteEContato(tx: Exec, clientId: string, hash: string): Promise<void> {
  await tx.$executeRaw`SELECT 1 FROM clients WHERE id = ${clientId} FOR KEY SHARE`;
  await travar(tx, clientId, hash);
}

/** Chave da trava no escopo da organização (número mestre, D28). */
export const escopoOrg = (organizationId: string): string => `org:${organizationId}`;
