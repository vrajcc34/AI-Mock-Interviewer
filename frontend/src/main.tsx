import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './mock.css'
import App from './MockInterviewApp'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
