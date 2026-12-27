import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import '@fontsource-variable/atkinson-hyperlegible-next';
import './styles.css';
import './features.css';
import Home from './pages/Home.jsx';
import Join from './pages/Join.jsx';
import Ticket from './pages/Ticket.jsx';
import Staff from './pages/Staff.jsx';
import Board from './pages/Board.jsx';
import Poster from './pages/Poster.jsx';
import Kiosk from './pages/Kiosk.jsx';
import Analytics from './pages/Analytics.jsx';
import Planner from './pages/Planner.jsx';
import Guide from './Guide.jsx';
import Admin from './pages/Admin.jsx';
import NotFound from './pages/NotFound.jsx';
import { registerServiceWorker } from './lib.js';

registerServiceWorker();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/v/:slug" element={<Join />} />
        <Route path="/v/:slug/staff" element={<Staff />} />
        <Route path="/v/:slug/board" element={<Board />} />
        <Route path="/v/:slug/poster" element={<Poster />} />
        <Route path="/v/:slug/kiosk" element={<Kiosk />} />
        <Route path="/v/:slug/analytics" element={<Analytics />} />
        <Route path="/v/:slug/plan" element={<Planner />} />
        <Route path="/v/:slug/admin" element={<Admin />} />
        <Route path="/t/:id" element={<Ticket />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
      <Guide />
    </BrowserRouter>
  </StrictMode>,
);
