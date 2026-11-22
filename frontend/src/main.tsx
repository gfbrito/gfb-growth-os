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

// Link público do relatório (/r/:token): só leitura, sem login e sem o interceptador de sessão.
const PublicReport = lazy(() => import('./pages/PublicReport'))
const publicToken = /^\/r\/([A-Za-z0-9_-]{8,200})\/?$/.exec(window.location.pathname)?.[1] ?? null

// Renova a sessão automaticamente e volta para o login quando ela expira
if (!publicToken) installAuthFetch()

// App instalável (PWA): service worker (offline + notificações) e botão "Instalar app"
registerServiceWorker()
listenForInstallPrompt()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {publicToken ? (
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
