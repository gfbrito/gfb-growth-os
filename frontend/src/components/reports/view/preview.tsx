/** Prévia isolada do ReportView com o payload de exemplo (ver preview.html). Só para desenvolvimento. */
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../index.css';
import ReportView from './ReportView';
import { layoutFixture, reportFixture, reportFixtureMinimo } from './__fixture__';

// Miniatura falsa: "quebrada" testa o fallback de erro de carregamento.
const thumbUrl = (key: string) =>
  key === 'quebrada' ? '/nao-existe.png' : `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="#0072B2"/><text x="100" y="108" font-size="20" text-anchor="middle" fill="#fff">${key}</text></svg>`)}`;

function Preview() {
  // ?caso=grade&editor=1 abre direto num caso (útil para captura de tela)
  const q = new URLSearchParams(window.location.search);
  const [caso, setCaso] = useState<'completo' | 'minimo' | 'grade'>(() => (['minimo', 'grade'].includes(q.get('caso') ?? '') ? (q.get('caso') as 'minimo' | 'grade') : 'completo'));
  const [editor, setEditor] = useState(() => q.get('editor') === '1');
  const base = caso === 'minimo' ? reportFixtureMinimo : reportFixture;
  const payload = { ...base, layout: caso === 'grade' ? layoutFixture : null, pode_editar: editor };
  return (
    <div style={{ padding: 16 }}>
      <div className="no-print" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        {(['completo', 'minimo', 'grade'] as const).map((c) => (
          <button key={c} type="button" className={`o-btn${caso === c ? ' o-btn--primary' : ''}`} onClick={() => setCaso(c)}>{c}</button>
        ))}
        <label className="o-btn"><input type="checkbox" checked={editor} onChange={(e) => setEditor(e.target.checked)} /> aba interna (renderNote)</label>
        <button type="button" className="o-btn" onClick={() => window.print()}>Imprimir</button>
      </div>
      <ReportView
        payload={payload}
        thumbUrl={thumbUrl}
        renderNote={editor ? (s) => <textarea className="gfb-input" aria-label={`Comentário: ${s}`} defaultValue={payload.notas[s]?.texto ?? ''} rows={2} /> : undefined}
      />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Preview /></StrictMode>);
