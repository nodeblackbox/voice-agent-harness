import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { applyTheme, readStoredTheme } from './lib/theme-mode'
import { startRendererPerfWatch } from './lib/perfWatch'

// freeze diagnosis: a blocked UI thread lands in app.log (docs/DEBUGGING.md "Whole-PC freezes")
startRendererPerfWatch()

// before the first paint, from the copy kept in localStorage; the store re-applies it once settings arrive
applyTheme(readStoredTheme())

const root = document.getElementById('root')
if (!root) throw new Error('missing #root')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>
)
