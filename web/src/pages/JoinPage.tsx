import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { ErrorNote, Spinner } from '../components/ui';

/** Landing page for a scanned team QR code: joins the team, then opens its project. */
export function JoinPage() {
  const { code } = useParams();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const startedFor = useRef<string | undefined>(undefined);

  useEffect(() => {
    // Run once per code: React StrictMode runs effects twice in development, and scanning a
    // second code reuses this component with a new `code`.
    if (startedFor.current === code) return;
    startedFor.current = code;
    setError(null);
    api<{ projectId: string }>('/teams/join', { body: { code } })
      .then((res) => navigate(`/projects/${res.projectId}`, { replace: true }))
      .catch((err) => setError(errorMessage(err)));
  }, [code, navigate]);

  if (error) {
    return (
      <div className="stack" style={{ maxWidth: 480 }}>
        <h1>Could not join</h1>
        <ErrorNote message={error} />
        <Link className="btn" to="/">Back to projects</Link>
      </div>
    );
  }
  return <Spinner label="Joining the team" />;
}
