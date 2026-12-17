// @ts-nocheck — teste node:test (rodar: node --test src/fetchRule.test.ts); o tsconfig do app não carrega os tipos do Node
// Limite conhecido: a busca é por linha e só vê `fetch(`; `fetch\n(`, aliases (`const f = fetch`) e `fetch.call(` escapam, e o filtro de comentários não entende regex literal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('.', import.meta.url));

/** Sempre permitidos: o cliente comum e o interceptador de 401. */
const ALWAYS_OK = new Set(['src/api.ts', 'src/auth.tsx']);

/** Legado fechado: arquivo e motivo. A lista só encolhe; não acrescente linha. */
const LEGACY = new Map([
  ['src/components/inbox/useInboxEvents.ts', 'sondagem do status do canal SSE (EventSource não expõe o status); apiFetch esperaria o corpo do fluxo'],
  ['src/App.tsx', 'tela de clientes e administração; migra quando a pista dona tocar'],
  ['src/components/ClientDashboard.tsx', 'tela de clientes e administração; migra quando a pista dona tocar'],
  ['src/components/ClientList.tsx', 'tela de clientes e administração; migra quando a pista dona tocar'],
  ['src/components/ClientMedia.tsx', 'tela de clientes e administração; migra quando a pista dona tocar'],
  ['src/components/ClientPixelsPanel.tsx', 'tela de clientes e administração; migra quando a pista dona tocar'],
  ['src/components/ClientRegistration.tsx', 'tela de clientes e administração; migra quando a pista dona tocar'],
  ['src/components/ClientReports.tsx', 'tela de relatórios; migra quando a pista dona tocar'],
  ['src/components/ConversionRulesView.tsx', 'tela de clientes e administração; migra quando a pista dona tocar'],
  ['src/components/LeadNotifyAdmin.tsx', 'tela de clientes e administração; migra quando a pista dona tocar'],
  ['src/components/UsersAdmin.tsx', 'tela de clientes e administração; migra quando a pista dona tocar'],
  ['src/components/WhatsAppGatewayAdmin.tsx', 'tela de clientes e administração; migra quando a pista dona tocar'],
  ['src/components/crm/CrmBroadcasts.tsx', 'tela do CRM; migra quando a pista dona tocar'],
  ['src/components/crm/SalesWebhooksPanel.tsx', 'tela do CRM; migra quando a pista dona tocar'],
  ['src/components/crm/api.ts', 'cliente próprio do módulo; vira chamada de src/api.ts'],
  ['src/components/crm/leadExport.ts', 'tela do CRM; migra quando a pista dona tocar'],
  ['src/components/crm/useAutomations.ts', 'tela do CRM; migra quando a pista dona tocar'],
  ['src/components/crm/useCrmNotifications.ts', 'tela do CRM; migra quando a pista dona tocar'],
  ['src/components/crm/useCsvImport.ts', 'tela do CRM; migra quando a pista dona tocar'],
  ['src/components/crm/useLeads.ts', 'tela do CRM; migra quando a pista dona tocar'],
  ['src/components/crm/useRecovery.ts', 'tela do CRM; migra quando a pista dona tocar'],
  ['src/components/crm/useSales.ts', 'tela do CRM; migra quando a pista dona tocar'],
  ['src/components/crm/useWebhookSimulator.ts', 'tela do CRM; migra quando a pista dona tocar'],
  ['src/components/launches/launchApi.ts', 'cliente próprio do módulo; vira chamada de src/api.ts'],
  ['src/components/organic/ui/api.ts', 'cliente próprio do módulo; vira chamada de src/api.ts'],
  ['src/components/push/pushApi.ts', 'cliente próprio do módulo; vira chamada de src/api.ts'],
  ['src/components/reports/AgencyNote.tsx', 'tela de relatórios; migra quando a pista dona tocar'],
  ['src/components/reports/ReportSettings.tsx', 'tela de relatórios; migra quando a pista dona tocar'],
  ['src/components/reports/ReportTemplates.tsx', 'tela de relatórios; migra quando a pista dona tocar'],
  ['src/components/reports/builder/api.ts', 'cliente próprio do módulo; vira chamada de src/api.ts'],
  ['src/components/reports/useJson.ts', 'tela de relatórios; migra quando a pista dona tocar'],
  ['src/components/tasks/TaskBoard.tsx', 'tarefas; migra quando a pista dona tocar'],
  ['src/components/tasks/taskApi.ts', 'cliente próprio do módulo; vira chamada de src/api.ts'],
  ['src/components/traffic/leads/leadsApi.ts', 'cliente próprio do módulo; vira chamada de src/api.ts'],
  ['src/components/traffic/ui/api.ts', 'cliente próprio do módulo; vira chamada de src/api.ts'],
  ['src/components/whatsapp/useChats.ts', 'tela do WhatsApp; migra quando a pista dona tocar'],
  ['src/components/whatsapp/useChipActions.ts', 'tela do WhatsApp; migra quando a pista dona tocar'],
  ['src/components/whatsapp/useInstances.ts', 'tela do WhatsApp; migra quando a pista dona tocar'],
  ['src/components/whatsapp/useLeads.ts', 'tela do WhatsApp; migra quando a pista dona tocar'],
  ['src/components/whatsapp/useSpintaxPreview.ts', 'tela do WhatsApp; migra quando a pista dona tocar'],
  ['src/pages/PublicReport.tsx', 'tela de relatórios; migra quando a pista dona tocar'],
  ['src/portfolio.ts', 'tela de clientes e administração; migra quando a pista dona tocar'],
  ['src/pwa/NotificationsSettings.tsx', 'push e PWA; migra quando a pista dona tocar'],
  ['src/pwa/push.ts', 'push e PWA; migra quando a pista dona tocar'],
]);

const FETCH_CALL = /(?<![\w$])fetch\s*\(/;

/** Troca comentários por espaços, mantendo as quebras de linha (os números de linha não mudam). */
export function stripComments(code) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < code.length) {
    const c = code[i];
    const n = code[i + 1];
    if (quote) {
      out += c;
      if (c === '\\') {
        out += n ?? '';
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i++;
    } else if (c === '/' && n === '/') {
      while (i < code.length && code[i] !== '\n') i++;
    } else if (c === '/' && n === '*') {
      i += 2;
      while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
    } else {
      if (c === '"' || c === "'" || c === '`') quote = c;
      out += c;
      i++;
    }
  }
  return out;
}

/** Linhas (1-based) com `fetch(` fora de comentário. */
export function fetchLines(code) {
  return stripComments(code)
    .split('\n')
    .flatMap((l, i) => (FETCH_CALL.test(l) ? [i + 1] : []));
}

/** Arquivos que a regra vigia: src/**\/*.ts(x), sem *.test.ts(x). */
export function isGuarded(path) {
  return /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path);
}

/** Regra pura: devolve as violações de um conjunto { caminho: texto }. */
export function checkFiles(files, legacy = LEGACY) {
  const violations = [];
  const stale = [];
  for (const [path, code] of Object.entries(files)) {
    if (!isGuarded(path)) continue;
    const lines = fetchLines(code);
    if (ALWAYS_OK.has(path)) continue;
    if (legacy.has(path)) {
      if (lines.length === 0) stale.push(path);
      continue;
    }
    for (const line of lines) violations.push(`${path}:${line}: fetch( fora de src/api.ts; use src/api.ts`);
  }
  for (const path of legacy.keys()) if (!(path in files)) stale.push(path);
  return { violations, stale };
}

function walk(dir, acc = {}) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (isGuarded(e.name)) acc[relative(join(SRC, '..'), p).split(sep).join('/')] = readFileSync(p, 'utf8');
  }
  return acc;
}

test('fetch( só em src/api.ts, src/auth.tsx e no legado listado', () => {
  const { violations } = checkFiles(walk(SRC));
  assert.deepEqual(violations, [], `\n${violations.join('\n')}`);
});

test('legado que deixou de chamar fetch( sai da lista', () => {
  const { stale } = checkFiles(walk(SRC));
  assert.deepEqual(stale, [], `A lista de legado tem linha sobrando (remova): ${stale.join(', ')}`);
});

test('todo legado tem motivo', () => {
  for (const [path, why] of LEGACY) assert.ok(why && why.trim().length > 5, `sem motivo: ${path}`);
});

test('mutação: fetch( em arquivo novo reprova, com arquivo, linha e a dica', () => {
  const { violations } = checkFiles({ 'src/novo.ts': 'const a = 1;\nawait fetch("/api/x");\n' });
  assert.equal(violations.length, 1);
  assert.match(violations[0], /^src\/novo\.ts:2:.*use src\/api\.ts$/);
});

test('mutação: window.fetch( também reprova', () => {
  const { violations } = checkFiles({ 'src/novo.tsx': 'window.fetch("/api/x");' });
  assert.equal(violations.length, 1);
});

test('mutação: o mesmo texto em src/api.ts é aceito', () => {
  const { violations } = checkFiles({ 'src/api.ts': 'await fetch("/api/x");' });
  assert.deepEqual(violations, []);
});

test('mutação: comentário e teste são ignorados', () => {
  const code = '// fetch("/a")\n/* fetch(\n"/b") */\nconst x = 1;\n';
  assert.deepEqual(checkFiles({ 'src/novo.ts': code }).violations, []);
  assert.deepEqual(checkFiles({ 'src/novo.test.ts': 'fetch("/a")' }).violations, []);
});

test('nativeFetch( e outros nomes não contam', () => {
  assert.deepEqual(checkFiles({ 'src/novo.ts': 'nativeFetch("/a"); prefetch("/b");' }).violations, []);
});

test('mutação: legado sem fetch( avisa que a linha sobrou', () => {
  const legacy = new Map([['src/velho.ts', 'motivo']]);
  assert.deepEqual(checkFiles({ 'src/velho.ts': 'const a = 1;' }, legacy).stale, ['src/velho.ts']);
  assert.deepEqual(checkFiles({ 'src/velho.ts': 'fetch("/a")' }, legacy), { violations: [], stale: [] });
});
