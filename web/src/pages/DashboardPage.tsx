import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useLoad } from '../lib/useLoad';
import { useAuth } from '../lib/auth';
import type { Dashboard } from '../types';
import { Chip, Empty, ErrorNote, PageHeader, Spinner } from '../components/ui';

type RecentStudent = Dashboard['recentStudents'][number];

export function DashboardPage() {
  const { user } = useAuth();
  const { data, error, loading, reload } = useLoad<Dashboard>('/dashboard');
  const [selectedStudent, setSelectedStudent] = useState<RecentStudent | null>(null);

  if (loading && !data) return <Spinner label="Loading dashboard" />;
  if (error || !data) return <ErrorNote message={error ?? 'Could not load'} onRetry={reload} />;

  const stats = [
    { label: 'Students', value: data.counts.students },
    { label: 'Open projects', value: data.counts.openProjects },
    { label: 'My teams', value: data.counts.myTeams },
    { label: 'Invites for me', value: data.counts.pendingInvites },
    { label: 'Requests to review', value: data.counts.requestsToReview },
  ];
  const max = Math.max(1, ...data.skillMarket.flatMap((s) => [s.demand, s.supply]));

  return (
    <>
      <PageHeader
        title={user?.name ? `Welcome, ${user.name}` : 'Dashboard'}
        subtitle="Your teams at a glance, and which skills are in demand right now."
      />
      <div className="stack-lg">
        <div className="grid-stats">
          {stats.map((s) => (
            <div key={s.label} className="stat">
              <strong>{s.value}</strong>
              <span className="muted small">{s.label}</span>
            </div>
          ))}
        </div>

        <section className="card stack">
          <div className="spread">
            <h2>Recent students</h2>
            <span className="muted small">Click a student to view profile &amp; skills</span>
          </div>
          {data.recentStudents.length === 0 ? (
            <Empty title="No students yet">New students will appear here once they join.</Empty>
          ) : (
            <>
              <div className="row-wrap">
                {data.recentStudents.map((student) => {
                  const isSelected = selectedStudent?.id === student.id;
                  return (
                    <button
                      key={student.id}
                      type="button"
                      onClick={() => setSelectedStudent(isSelected ? null : student)}
                      style={{
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        cursor: 'pointer',
                        opacity: selectedStudent && !isSelected ? 0.65 : 1,
                      }}
                    >
                      <Chip>{student.name}</Chip>
                    </button>
                  );
                })}
              </div>

              {selectedStudent && (
                <div
                  className="card stack"
                  style={{ marginTop: 12, borderColor: 'var(--accent)' }}
                >
                  <div className="spread">
                    <div>
                      <strong>{selectedStudent.name}</strong>
                      {selectedStudent.email && (
                        <div className="muted small">{selectedStudent.email}</div>
                      )}
                    </div>
                    <button
                      type="button"
                      className="btn btn-small"
                      onClick={() => setSelectedStudent(null)}
                    >
                      Close
                    </button>
                  </div>

                  <div>
                    <div className="muted small" style={{ marginBottom: 6 }}>Skills</div>
                    {selectedStudent.skills.length === 0 ? (
                      <span className="muted small">No skills added yet.</span>
                    ) : (
                      <div className="row-wrap">
                        {selectedStudent.skills.map((skill) => (
                          <Chip key={skill}>{skill}</Chip>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </section>

        <section className="card stack">
          <div className="spread">
            <h2>Skills: demand vs supply</h2>
            <div className="legend">
              <span><i style={{ background: 'var(--accent)', borderColor: 'var(--accent)' }} />Open roles asking for it</span>
              <span><i style={{ background: 'var(--text)', borderColor: 'var(--text)' }} />Students who have it</span>
            </div>
          </div>
          <div>
            {data.skillMarket.map((s) => (
              <div key={s.name} className="market-row">
                <strong>{s.name}</strong>
                <div className="market-bars">
                  <div><span className="bar"><span className="bar-fill bar-accent" style={{ width: `${(s.demand / max) * 100}%` }} /></span><span>{s.demand}</span></div>
                  <div><span className="bar"><span className="bar-fill" style={{ width: `${(s.supply / max) * 100}%` }} /></span><span>{s.supply}</span></div>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="card stack">
          <h2>Gaps in my teams</h2>
          {data.teamGaps.length === 0 ? (
            <Empty title="No open roles on your projects">Create a project, or let the concierge start one for you.</Empty>
          ) : (
            data.teamGaps.map((g) => (
              <div key={`${g.projectId}-${g.role}`} className="spread">
                <div>
                  <strong>{g.role}</strong> <span className="muted">for {g.title}</span>
                  <div className="row-wrap" style={{ marginTop: 6 }}>{g.skills.map((s) => <Chip key={s}>{s}</Chip>)}</div>
                </div>
                <Link className="btn btn-small" to={`/concierge?projectId=${g.projectId}`}>Find someone</Link>
              </div>
            ))
          )}
        </section>
      </div>
    </>
  );
}