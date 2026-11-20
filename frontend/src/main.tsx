import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { AuthGate, installAuthFetch } from './auth.tsx'
import { ToastRegion } from './components/ui/Toast.tsx'
import { DialogHost } from './components/ui/ConfirmDialog.tsx'

// Renova a sessão automaticamente e volta para o login quando ela expira
installAuthFetch()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthGate>{(user) => <App user={user} />}</AuthGate>
    <ToastRegion />
    <DialogHost />
  </StrictMode>,
)
