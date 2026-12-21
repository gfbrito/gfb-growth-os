import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../index.css'
import './conectar.css'
import { ConectarPage } from './ConectarPage'

// Entrada própria da página /conectar: sem App, sem login automático, sem service worker e sem aviso de atualização do PWA.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConectarPage />
  </StrictMode>,
)
