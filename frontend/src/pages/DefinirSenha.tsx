import { useEffect, useState } from 'react';
import { TrendingUp, Loader2, KeyRound } from 'lucide-react';
import { apiFetch, ApiError } from '../api';
import { Button } from '../components/ui/Button';
import { mensagemDoErro, tokenDoEndereco, validarSenha, MSG_LINK_VENCIDO } from './definirSenha';

type Estado =
  | { fase: 'checando' }
  | { fase: 'invalido'; texto: string }
  | { fase: 'form'; nome: string }
  | { fase: 'salvo' };

async function chamar(rota: 'check' | 'use', corpo: Record<string, string>) {
  try {
    const dados = await apiFetch(`/api/auth/access-link/${rota}`, { method: 'POST', body: corpo });
    return { status: 200, dados: (dados ?? {}) as Record<string, any> };
  } catch (e) {
    if (e instanceof ApiError) return { status: e.status, dados: { code: e.code } as Record<string, any> };
    return { status: 0, dados: {} as Record<string, any> };
  }
}

/** Página pública /definir-senha#t=<token>: a pessoa cria a própria senha com o link do admin. */
export default function DefinirSenha() {
  // O token fica só na memória; o endereço é limpo depois de salvar.
  const [token] = useState(() => tokenDoEndereco(window.location.hash));
  const [estado, setEstado] = useState<Estado>(() => (token ? { fase: 'checando' } : { fase: 'invalido', texto: MSG_LINK_VENCIDO }));
  const [senha, setSenha] = useState('');
  const [repetir, setRepetir] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    document.title = 'Definir senha';
    return () => meta.remove();
  }, []);

  useEffect(() => {
    if (!token) return;
    let vivo = true;
    chamar('check', { token }).then(({ status, dados }) => {
      if (!vivo) return;
      if (status === 200 && typeof dados.name === 'string') setEstado({ fase: 'form', nome: dados.name });
      else setEstado({ fase: 'invalido', texto: mensagemDoErro(status, dados.code) });
    });
    return () => { vivo = false; };
  }, [token]);

  const salvar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    const problema = validarSenha(senha, repetir);
    if (problema) { setErro(problema); return; }
    setErro(null);
    setSalvando(true);
    const { status, dados } = await chamar('use', { token, password: senha });
    setSalvando(false);
    if (status === 200) {
      window.history.replaceState(null, '', window.location.pathname);
      setSenha('');
      setRepetir('');
      setEstado({ fase: 'salvo' });
    } else if (status === 410) {
      setEstado({ fase: 'invalido', texto: mensagemDoErro(status, dados.code) });
    } else {
      setErro(mensagemDoErro(status, dados.code));
    }
  };

  const aviso = (cor: 'rose', texto: string) => (
    <div role="alert" style={{ fontSize: 'var(--fs-md)', color: `var(--accent-${cor})`, background: `var(--accent-${cor}-bg)`, border: `1px solid var(--accent-${cor}-border)`, borderRadius: 'var(--radius-sm)', padding: '8px 10px' }}>
      {texto}
    </div>
  );

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-canvas)', padding: 'var(--space-4)' }}>
      <form
        onSubmit={salvar}
        className="glass-panel"
        style={{ width: '100%', maxWidth: '380px', padding: '32px 28px', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginBottom: 'var(--space-2)' }}>
          <div style={{ width: '36px', height: '36px', borderRadius: 'var(--radius-md)', background: '#0F1626', border: '1px solid rgba(16, 185, 129, 0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <TrendingUp size={20} color="var(--accent-green)" />
          </div>
          <span style={{ fontWeight: 800, fontSize: 'var(--fs-xl)', letterSpacing: '-0.02em', color: 'var(--white)' }}>
            GFB <span style={{ color: 'var(--accent-green)' }}>GROWTH OS</span>
          </span>
        </div>

        <h1 style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, color: 'var(--white)', margin: 0 }}>Definir senha</h1>

        {estado.fase === 'checando' && (
          <div style={{ display: 'flex', justifyContent: 'center', padding: 'var(--space-4)' }} role="status" aria-label="Conferindo o link">
            <Loader2 size={20} color="var(--accent-green)" className="animate-spin" />
          </div>
        )}

        {estado.fase === 'invalido' && aviso('rose', estado.texto)}

        {estado.fase === 'form' && (
          <>
            <p style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)', margin: 0 }}>
              Olá, {estado.nome}. Crie a senha que você vai usar para entrar.
            </p>
            <label className="gfb-field">
              Nova senha
              <input type="password" autoComplete="new-password" required minLength={10} maxLength={128} value={senha} onChange={(e) => setSenha(e.target.value)} className="gfb-input" autoFocus />
              <span style={{ fontWeight: 400, fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>Mínimo de 10 caracteres.</span>
            </label>
            <label className="gfb-field">
              Repita a senha
              <input type="password" autoComplete="new-password" required value={repetir} onChange={(e) => setRepetir(e.target.value)} className="gfb-input" />
            </label>
            {erro && aviso('rose', erro)}
            <Button type="submit" variant="primary" disabled={salvando} style={{ justifyContent: 'center' }}>
              {salvando ? <Loader2 size={16} className="animate-spin" /> : <KeyRound size={16} />}
              {salvando ? 'Salvando…' : 'Salvar senha'}
            </Button>
          </>
        )}

        {estado.fase === 'salvo' && (
          <>
            <p role="status" style={{ fontSize: 'var(--fs-base)', color: 'var(--accent-green)', margin: 0 }}>Senha salva. Agora é só entrar.</p>
            <Button type="button" variant="primary" onClick={() => window.location.assign('/')} style={{ justifyContent: 'center' }}>
              Ir para o login
            </Button>
          </>
        )}
      </form>
    </div>
  );
}
