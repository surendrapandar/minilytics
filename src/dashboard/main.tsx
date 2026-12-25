import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import '@fontsource-variable/inter';
import './styles.css';
import './lib/motion'; // sets html.ml-motion before the first paint
import { restore } from './lib/cache';
import { preloadDashboard } from './lib/panels';
import { Dashboard } from './pages';

restore();
// Opening a dashboard directly: get its page and (for a site of one's own) its numbers now, alongside who is signed in.
const dashboard = /^\/(site|share)\/([\w-]+)\/?$/.exec(window.location.pathname);
if (dashboard) {
  Dashboard.preload();
  if (dashboard[1] === 'site') preloadDashboard(dashboard[2]);
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
