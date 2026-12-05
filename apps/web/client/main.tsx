import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Landing, Login, PublicPage } from './Public.js';
import { Panel } from './Panel.js';
import {AcceptInvitation} from './Invitations.js';
import './styles.css';
import './editorial.css';
import './scheduler.css';
import './workspace.css';
import './post-composer.css';
import './icons.css';

function App() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const navigate = () => setPath(window.location.pathname);
    window.addEventListener('popstate', navigate);
    return () => window.removeEventListener('popstate', navigate);
  }, []);
  useEffect(() => {
    document.title = path.startsWith('/app') ? 'Panel SosioLab — Ruang kerja pribadi' : path === '/login' ? 'Masuk operator — SosioLab' : 'SosioLab — Semua brand, satu alur kerja konten.';
  }, [path]);
  return path.startsWith('/app') ? <Panel path={path} /> : path === '/' ? <Landing /> : path === '/login' ? <Login /> : path==='/invite' ? <AcceptInvitation/> : <PublicPage path={path} />;
}

const root = document.getElementById('root');
if (!root) throw new Error('Root element missing');
createRoot(root).render(<App />);
