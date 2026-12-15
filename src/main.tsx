import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './styles.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('找不到 #root，index.html 與 src/main.tsx 不符。');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
