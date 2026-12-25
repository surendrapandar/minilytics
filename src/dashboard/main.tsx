import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import './lib/motion'; // sets html.ml-motion before the first paint
import { restore } from './lib/cache';
import { preloadDashboard } from './lib/panels';

restore();
// Opening a site's dashboard directly: ask for its numbers now, alongside who is signed in.
const site = /^\/site\/([\w-]+)\/?$/.exec(window.location.pathname);
if (site) preloadDashboard(site[1]);

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
