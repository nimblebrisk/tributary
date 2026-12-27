import '@fontsource-variable/inter/index.css'
import './styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { TroubleBoundary } from './components/Trouble'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TroubleBoundary>
      <App />
    </TroubleBoundary>
  </StrictMode>
)
