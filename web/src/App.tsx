import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from './lib/auth';
import { isNative, onNativeMessage, sendToNative } from './lib/native';
import { Layout } from './components/Layout';
import { Spinner } from './components/ui';
import { LoginPage } from './pages/LoginPage';
import { FeedPage } from './pages/FeedPage';
import { ProjectPage } from './pages/ProjectPage';
import { NewProjectPage } from './pages/NewProjectPage';
import { JoinPage } from './pages/JoinPage';
import { ConciergePage } from './pages/ConciergePage';
import { TeamsPage } from './pages/TeamsPage';
import { InboxPage } from './pages/InboxPage';
import { DashboardPage } from './pages/DashboardPage';
import { ProfilePage } from './pages/ProfilePage';

export function App() {
  const { token, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  // A code scanned by the native camera lands on the same join page a QR link opens in a browser.
  useEffect(() => onNativeMessage((message) => {
    if (message.type === 'QR_RESULT') navigate(`/join/${message.teamCode}`);
    if (message.type === 'NAVIGATE') navigate(message.path);
  }), [navigate]);

  // Tell the native shell where we are, so its tab bar highlights the right tab.
  useEffect(() => {
    sendToNative({ type: 'ROUTE', path: location.pathname });
  }, [location.pathname]);

  if (!token) {
    // Inside the app, sign-in is native. The web layer just waits for the token to arrive.
    if (isNative) return <div className="center-screen"><Spinner label="Waiting for sign-in" /></div>;
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace state={{ from: location.pathname + location.search }} />} />
      </Routes>
    );
  }

  if (loading) return <div className="center-screen"><Spinner label="Loading" /></div>;

  return (
    <Layout>
      <Routes>
        <Route path="/" element={<FeedPage />} />
        <Route path="/projects/new" element={<NewProjectPage />} />
        <Route path="/projects/:id" element={<ProjectPage />} />
        <Route path="/join/:code" element={<JoinPage />} />
        <Route path="/concierge" element={<ConciergePage />} />
        <Route path="/teams" element={<TeamsPage />} />
        <Route path="/inbox" element={<InboxPage />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="/login" element={<Navigate to={(location.state as { from?: string } | null)?.from || '/'} replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}
