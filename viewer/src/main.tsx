import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import './index.css'
import App from './App'
import { AppProvider } from './app/AppContext'
import { startCspLog } from './lib/wallet'

startCspLog()

// Hash router only (ARCHITECTURE.md §6.1): no server rewrites, no 404.html trick, any origin.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <HashRouter>
      <AppProvider>
        <App />
      </AppProvider>
    </HashRouter>
  </StrictMode>,
)
