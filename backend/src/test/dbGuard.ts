// Guarda dos testes de banco: só roda contra banco local ou de CI cujo nome termina em _test.
const HOSTS_PERMITIDOS = ["localhost", "127.0.0.1", "postgres"];

export function assertTestDatabase(url: string | undefined): void {
  if (!url) throw new Error("DATABASE_URL vazia: teste de banco precisa de um banco que termine em _test.");
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error("DATABASE_URL inválida: não consegui ler o endereço do banco.");
  }
  const banco = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!banco.endsWith("_test")) {
    throw new Error(`Banco "${banco}" não termina em _test. Teste de banco não roda aqui.`);
  }
  if (!HOSTS_PERMITIDOS.includes(u.hostname)) {
    throw new Error(`Host "${u.hostname}" não é local nem de CI (${HOSTS_PERMITIDOS.join(", ")}). Teste de banco não roda aqui.`);
  }
}
