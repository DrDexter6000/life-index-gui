import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/material-symbols-outlined/400.css'
import '@fontsource/material-symbols-rounded/400.css'
import '@/i18n'
import '@/styles/tailwind.css'
import { installVitePreloadRecovery } from '@/lib/lazy-route'
import App from './App'

installVitePreloadRecovery()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Register the static-shell service worker in production builds only, so dev
// HMR and test environments are never intercepted by cache-first fetching.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
