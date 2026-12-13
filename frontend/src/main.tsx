import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import Pong from './Pong';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Pong />
  </StrictMode>,
);
