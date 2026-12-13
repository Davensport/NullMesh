import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { FloatingVoiceHud } from './components/FloatingVoiceHud.js';
import './styles/app.css';

const isHudView =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('view') === 'hud';

if (isHudView) {
  document.documentElement.classList.add('voice-hud-mode');
  document.body.classList.add('voice-hud-mode');
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      {isHudView ? <FloatingVoiceHud /> : <App />}
    </React.StrictMode>
  );
}
