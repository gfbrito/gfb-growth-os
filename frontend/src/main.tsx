import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { AuthGate, installAuthFetch } from './auth.tsx'
import { ToastRegion } from './components/ui/Toast.tsx'
import { DialogHost } from './components/ui/ConfirmDialog.tsx'
import { registerServiceWorker } from './pwa/serviceWorker.ts'
import { listenForInstallPrompt } from './pwa/install.ts'
import { UpdatePrompt } from './pwa/UpdatePrompt.tsx'
import { tokenPublico } from './nav.ts'

// Link público do relatório (/r/:token): só leitura, sem login e sem o interceptador de sessão.
const PublicReport = lazy(() => import('./pages/PublicReport'))
const publicToken = tokenPublico(window.location.pathname)

// Página pública de definir senha (/definir-senha#t=<token>): sem login e sem o interceptador de sessão.
const DefinirSenha = lazy(() => import('./pages/DefinirSenha'))
const definirSenha = /^\/definir-senha\/?$/.test(window.location.pathname)

// Renova a sessão automaticamente e volta para o login quando ela expira
if (!publicToken && !definirSenha) installAuthFetch()

// App instalável (PWA): service worker (offline + notificações) e botão "Instalar app"
registerServiceWorker()
listenForInstallPrompt()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {definirSenha ? (
      <Suspense fallback={null}>
        <DefinirSenha />
      </Suspense>
    ) : publicToken ? (
      <Suspense fallback={null}>
        <PublicReport token={publicToken} />
      </Suspense>
    ) : (
      <AuthGate>{(user) => <App user={user} />}</AuthGate>
    )}
    <ToastRegion />
    <DialogHost />
    <UpdatePrompt />
  </StrictMode>,
)
