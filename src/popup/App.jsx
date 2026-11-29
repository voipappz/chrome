import { useEffect, useMemo, useState } from 'react';
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { CacheProvider } from '@emotion/react';
import { CssBaseline, ThemeProvider } from '@mui/material';
import { createPopupTheme, ltrCache, rtlCache } from './theme.js';
import { endpoint, isAuthenticated } from '../session.js';
import { loadPortalBranding } from '../api.js';
import LoginPage from './LoginPage.jsx';
import MainPage from './MainPage.jsx';

// The login page is English and left to right; the main page is Hebrew and
// right to left, as in the Angular popup. Direction drives the MUI theme and
// the Emotion cache (see theme.js), and
// changing the cache regenerates every class, hence the key.
function Themed() {
  const { pathname } = useLocation();
  const direction = pathname.startsWith('/main') ? 'rtl' : 'ltr';
  const server = endpoint();
  const [portal, setPortal] = useState(null);
  const branding = portal?.server === server ? portal.branding : null;
  const theme = useMemo(() => createPopupTheme(direction, branding?.color), [direction, branding?.color]);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    loadPortalBranding(server, controller.signal).then((branding) => {
      if (!controller.signal.aborted) setPortal({ server, branding });
    }).finally(() => clearTimeout(timeout));
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [server]);

  useEffect(() => {
    document.documentElement.dir = direction;
    document.documentElement.lang = direction === 'rtl' ? 'he' : 'en';
  }, [direction]);

  useEffect(() => {
    document.title = branding?.name || 'VoipAppz';
    if (!branding?.icon) return;
    const favicon = document.createElement('link');
    favicon.rel = 'icon';
    favicon.href = branding.icon;
    document.head.append(favicon);
    return () => favicon.remove();
  }, [branding]);

  return (
    <CacheProvider value={direction === 'rtl' ? rtlCache : ltrCache} key={direction}>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <Routes>
          <Route path="/main" element={<RequireSession><MainPage branding={branding} /></RequireSession>} />
          <Route path="/login" element={<LoginPage branding={branding} />} />
          <Route path="*" element={<Navigate to="/main" replace />} />
        </Routes>
      </ThemeProvider>
    </CacheProvider>
  );
}

const RequireSession = ({ children }) => (isAuthenticated() ? children : <Navigate to="/login" replace />);

// Hash routes, because the manifest opens the popup as index.html and the e2e
// specs open index.html#/main: there is no server to route paths.
export default function App() {
  return (
    <HashRouter>
      <Themed />
    </HashRouter>
  );
}
