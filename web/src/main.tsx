import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import { ConfirmProvider, Spinner, ToastProvider } from './components/ui';
import { Layout } from './components/Layout';
import { ApiError, onAuthError } from './lib/api';
import { AppProvider, useMeta } from './lib/app';
import './index.css';
import { AgentsPage } from './pages/Agents';
import { AlertsPage } from './pages/Alerts';
import { ApprovalPage } from './pages/Approval';
import { BoardPage } from './pages/Board';
import { ChipsPage } from './pages/Chips';
import { ConversationsPage } from './pages/Conversations';
import { DashboardPage } from './pages/Dashboard';
import { FlowsPage } from './pages/Flows';
import { LeadsPage } from './pages/Leads';
import { LoginPage, PasswordPage } from './pages/Login';
import { QueuePage } from './pages/Queue';
import { ReactivationPage } from './pages/Reactivation';
import { ReportsPage } from './pages/Reports';
import { SettingsPage } from './pages/Settings';
import { TeamPage } from './pages/Team';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      refetchOnWindowFocus: false,
      retry: (count, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && count < 2,
    },
  },
});

function AuthRedirects() {
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(
    () =>
      onAuthError((e) => {
        if (e.code === 'must_change_password') navigate('/trocar-senha', { replace: true });
        else if (location.pathname !== '/login') navigate(`/login?volta=${encodeURIComponent(location.pathname)}`, { replace: true });
      }),
    [navigate, location.pathname],
  );
  return null;
}

function Protected() {
  const meta = useMeta();
  if (meta.isLoading) return <Spinner />;
  if (meta.error instanceof ApiError && meta.error.code === 'must_change_password') return <Navigate to="/trocar-senha" replace />;
  if (!meta.data) return <Navigate to="/login" replace />;
  return (
    <AppProvider meta={meta.data}>
      <Layout />
    </AppProvider>
  );
}

function App() {
  return (
    <>
      <AuthRedirects />
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/trocar-senha" element={<PasswordPage />} />
        <Route element={<Protected />}>
          <Route index element={<DashboardPage />} />
          <Route path="quadro" element={<BoardPage />} />
          <Route path="conversas" element={<ConversationsPage />} />
          <Route path="conversas/:leadId" element={<ConversationsPage />} />
          <Route path="fila" element={<QueuePage />} />
          <Route path="leads" element={<LeadsPage />} />
          <Route path="aprovacao" element={<ApprovalPage />} />
          <Route path="fluxos" element={<FlowsPage />} />
          <Route path="reativacao" element={<ReactivationPage />} />
          <Route path="agentes" element={<AgentsPage />} />
          <Route path="relatorios" element={<ReportsPage />} />
          <Route path="alertas" element={<AlertsPage />} />
          <Route path="chips" element={<ChipsPage />} />
          <Route path="equipe" element={<TeamPage />} />
          <Route path="configuracoes" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ToastProvider>
          <ConfirmProvider>
            <App />
          </ConfirmProvider>
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
