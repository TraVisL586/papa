import '@fontsource-variable/newsreader'
import '@fontsource/be-vietnam-pro/400.css'
import '@fontsource/be-vietnam-pro/500.css'
import '@fontsource/be-vietnam-pro/600.css'
import '@fontsource/be-vietnam-pro/700.css'
import '@fontsource-variable/jetbrains-mono'
import './styles/papa-tokens.css'
import './styles/papa-workspace.css'

import { createRoot } from 'react-dom/client'
import { App } from './app/App'

// Apply saved theme immediately before first render to prevent FOUC.
try {
  const saved = window.localStorage.getItem('papa-theme')
  if (saved === 'light' || saved === 'dark') {
    document.documentElement.setAttribute('data-theme', saved)
  }
} catch {
  // Ignore storage restrictions.
}

createRoot(document.getElementById('root')!).render(<App />)
