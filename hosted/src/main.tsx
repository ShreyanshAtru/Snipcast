import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { CalendarClock, Check, Clapperboard, Clock3, Download, Film, LogOut, Pencil, Plus, RefreshCw, Trash2, Youtube } from 'lucide-react';
import './style.css';

type Batch = { id: string; title: string; description: string; created_at: string; status: string };
type Clip = { id: string; batch_id: string; part: number; duration_seconds: number | null; size_bytes: number | null; status: string };
type Publication = {
  id: string; clip_id: string; scheduled_at: string; timezone: string; title: string;
  description: string; tags: string[]; visibility: 'private' | 'unlisted' | 'public';
  made_for_kids: boolean; status: string; youtube_video_id: string | null; last_error: string | null;
};
type Draft = { title: string; description: string; tags: string; visibility: 'private' | 'unlisted' | 'public'; made_for_kids: boolean; scheduledLocal: string };

const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const pad = (n: number) => String(n).padStart(2, '0');
function localDateTime(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function prettyDate(value: string, zone = timezone) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: zone }).format(new Date(value));
}
function formatBytes(value: number | null) {
  if (!value) return 'Size pending';
  return value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(1)} GB` : `${(value / 1024 ** 2).toFixed(1)} MB`;
}
const env = import.meta.env as ImportMetaEnv & { VITE_SUPABASE_URL?: string; VITE_SUPABASE_PUBLISHABLE_KEY?: string };
const supabaseUrl = env.VITE_SUPABASE_URL;
const supabaseKey = env.VITE_SUPABASE_PUBLISHABLE_KEY;
const supabase: SupabaseClient | null = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

function App() {
  const [session, setSession] = useState<any>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signup, setSignup] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [clips, setClips] = useState<Clip[]>([]);
  const [publications, setPublications] = useState<Publication[]>([]);
  const [selected, setSelected] = useState<{ clip: Clip; publication?: Publication } | null>(null);
  const [draft, setDraft] = useState<Draft>(() => ({
    title: '', description: '', tags: '#Shorts', visibility: 'private', made_for_kids: false,
    scheduledLocal: localDateTime(new Date(Date.now() + 60 * 60 * 1000)),
  }));

  useEffect(() => {
    if (!supabase) { setLoading(false); return; }
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setLoading(false); });
    const { data } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => data.subscription.unsubscribe();
  }, []);

  const refresh = useCallback(async () => {
    if (!supabase || !session) return;
    setError('');
    const [batchResult, clipResult, publicationResult] = await Promise.all([
      supabase.from('batches').select('id,title,description,created_at,status').order('created_at', { ascending: false }),
      supabase.from('clips').select('id,batch_id,part,duration_seconds,size_bytes,status').eq('status', 'staged').order('part'),
      supabase.from('publications').select('id,clip_id,scheduled_at,timezone,title,description,tags,visibility,made_for_kids,status,youtube_video_id,last_error').order('scheduled_at'),
    ]);
    const failure = batchResult.error || clipResult.error || publicationResult.error;
    if (failure) throw failure;
    setBatches((batchResult.data || []) as Batch[]);
    setClips((clipResult.data || []) as Clip[]);
    setPublications((publicationResult.data || []) as Publication[]);
  }, [session]);

  useEffect(() => {
    if (!session) return;
    refresh().catch((reason: any) => setError(reason.message || 'Could not load your library.'));
  }, [session, refresh]);

  const batchById = useMemo(() => new Map(batches.map((batch) => [batch.id, batch])), [batches]);
  const publicationByClip = useMemo(() => new Map(publications.filter((job) => job.status !== 'cancelled').map((job) => [job.clip_id, job])), [publications]);
  const clipsByBatch = useMemo(() => {
    const grouped = new Map<string, Clip[]>();
    clips.forEach((clip) => grouped.set(clip.batch_id, [...(grouped.get(clip.batch_id) || []), clip]));
    return grouped;
  }, [clips]);

  async function submitAuth(event: React.FormEvent) {
    event.preventDefault(); if (!supabase) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = signup
        ? await supabase.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin } })
        : await supabase.auth.signInWithPassword({ email, password });
      if (result.error) throw result.error;
      if (signup && !result.data.session) setMessage('Check your email to confirm your account, then sign in.');
    } catch (reason: any) { setError(reason.message || 'Sign in failed.'); }
    finally { setBusy(false); }
  }

  function openComposer(clip: Clip, publication?: Publication) {
    setError(''); setMessage(''); setSelected({ clip, publication });
    const local = publication ? localDateTime(new Date(publication.scheduled_at)) : localDateTime(new Date(Date.now() + 60 * 60 * 1000));
    setDraft({
      title: publication?.title || `${batchById.get(clip.batch_id)?.title || 'Clip'} — Part ${clip.part}`,
      description: publication?.description || batchById.get(clip.batch_id)?.description || '',
      tags: publication?.tags?.join(', ') || '#Shorts', visibility: publication?.visibility || 'private',
      made_for_kids: publication?.made_for_kids || false, scheduledLocal: local,
    });
  }

  async function saveSchedule(event: React.FormEvent) {
    event.preventDefault(); if (!supabase || !selected) return;
    const scheduledAt = new Date(draft.scheduledLocal);
    if (!Number.isFinite(scheduledAt.valueOf()) || scheduledAt <= new Date()) { setError('Choose a schedule time in the future.'); return; }
    setBusy(true); setError('');
    const values = {
      scheduled_at: scheduledAt.toISOString(), timezone,
      title: draft.title.trim(), description: draft.description.trim(),
      tags: draft.tags.split(',').map((tag) => tag.trim()).filter(Boolean),
      visibility: draft.visibility, made_for_kids: draft.made_for_kids,
    };
    try {
      const result = selected.publication
        ? await supabase.from('publications').update(values).eq('id', selected.publication.id).eq('status', 'queued')
        : await supabase.from('publications').insert({ ...values, owner_id: session.user.id, clip_id: selected.clip.id });
      if (result.error) throw result.error;
      setSelected(null); await refresh(); setMessage('Schedule saved. This records the job; YouTube publishing is the next checkpoint.');
    } catch (reason: any) { setError(reason.message || 'Could not save the schedule.'); }
    finally { setBusy(false); }
  }

  async function cancelSchedule(job: Publication) {
    if (!supabase || job.status !== 'queued') return;
    setBusy(true); setError('');
    try {
      const { error: updateError } = await supabase.from('publications').update({ status: 'cancelled' }).eq('id', job.id).eq('status', 'queued');
      if (updateError) throw updateError;
      await refresh();
    } catch (reason: any) { setError(reason.message || 'Could not cancel this schedule.'); }
    finally { setBusy(false); }
  }

  async function downloadClip(clip: Clip) {
    if (!supabase) return;
    setError('');
    const { data, error: signedUrlError } = await supabase.storage.from('clips').createSignedUrl(`${session.user.id}/${clip.batch_id}/${clip.id}.mp4`, 60 * 10);
    if (signedUrlError) { setError(signedUrlError.message); return; }
    window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
  }

  if (!supabase) return <main className="config-screen"><section className="auth-card"><Brand /><h1>Connect your Supabase project</h1><p>Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> in the hosted app environment.</p></section></main>;
  if (loading) return <main className="config-screen"><p>Loading Snipcast…</p></main>;
  if (!session) return <main className="config-screen"><section className="auth-card"><Brand /><h1>{signup ? 'Create your account' : 'Welcome back'}</h1><p>Sign in to view your private clips and manage schedules.</p><form onSubmit={submitAuth}>
    <label>Email<input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
    <label>Password<input type="password" autoComplete={signup ? 'new-password' : 'current-password'} minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
    {error && <div className="alert error" role="alert">{error}</div>}{message && <div className="alert success" role="status">{message}</div>}
    <button className="primary wide" disabled={busy}>{busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}</button>
  </form><button className="text-button" onClick={() => { setSignup(!signup); setError(''); setMessage(''); }}>{signup ? 'Already have an account? Sign in' : 'New to Snipcast? Create an account'}</button></section></main>;

  return <div className="app-shell">
    <aside className="sidebar"><Brand /><div className="side-label">YOUR WORKSPACE</div><div className="side-nav active"><Film size={17} /> Clip library</div><button className="side-nav side-nav-button" onClick={() => document.getElementById('schedule-queue')?.scrollIntoView({ behavior: 'smooth' })}><CalendarClock size={17} /> Schedule <span>{publications.filter((job) => job.status === 'queued').length}</span></button><div className="side-bottom"><Youtube size={17} /><div>YouTube connection<small>Connect in the next step</small></div></div></aside>
    <main className="main-area"><header><div><span className="crumb">Snipcast</span><span className="crumb-sep">/</span> Clip library</div><div className="user-menu"><span>{session.user.email}</span><button className="icon-button" title="Sign out" onClick={() => supabase.auth.signOut()}><LogOut size={17} /></button></div></header>
      <section className="content"><div className="page-heading"><div><div className="eyebrow">YOUR CLOUD LIBRARY</div><h1>Clips & schedule</h1><p>Review clips staged from your local Snipcast app and plan when they should publish.</p></div><button className="secondary" onClick={() => refresh().catch((reason: any) => setError(reason.message))}><RefreshCw size={15} /> Refresh</button></div>
      {error && <div className="alert error" role="alert">{error}</div>}{message && <div className="alert success" role="status"><Check size={16} />{message}</div>}
      <div className="summary-grid"><div className="summary-card"><span>Ready clips</span><strong>{clips.length}</strong><small>Private in your Supabase library</small></div><div className="summary-card"><span>Upcoming schedules</span><strong>{publications.filter((job) => job.status === 'queued').length}</strong><small>Saved and waiting for publisher setup</small></div><div className="summary-card"><span>Connected channel</span><strong className="not-connected">Not connected</strong><small>YouTube OAuth is the next task</small></div></div>
      <section className="library-section"><div className="section-heading"><div><h2>Your staged clips</h2><p>Only completed uploads are available to schedule.</p></div></div>
        {batches.length === 0 && <div className="empty"><Clapperboard size={34} /><h3>No uploaded batches yet</h3><p>Sign in to your local clipper, finish a batch, and choose <strong>Upload ready clips</strong>.</p></div>}
        {batches.length > 0 && clips.length === 0 && <div className="empty"><Film size={34} /><h3>No staged clips yet</h3><p>Your batches will appear here after the local clipper finishes uploading and verifies the clips.</p></div>}
        {batches.map((batch) => {
          const batchClips = clipsByBatch.get(batch.id) || [];
          if (!batchClips.length) return null;
          return <article className="batch-card" key={batch.id}><div className="batch-heading"><div><span className="batch-icon"><Film size={17} /></span><div><h3>{batch.title || 'Untitled batch'}</h3><p>{batchClips.length} ready {batchClips.length === 1 ? 'clip' : 'clips'} · added {prettyDate(batch.created_at)}</p></div></div><span className="status-pill">Ready</span></div>
            <div className="clip-list">{batchClips.map((clip) => {
              const publication = publicationByClip.get(clip.id);
              return <div className="clip-row" key={clip.id}><div className="clip-thumb"><Film size={19} /><span>Part {clip.part}</span></div><div className="clip-info"><strong>{batch.title || 'Clip'} — Part {clip.part}</strong><small>{clip.duration_seconds ? `${Math.round(clip.duration_seconds)} sec · ` : ''}{formatBytes(clip.size_bytes)}</small></div>
                {publication ? <div className="schedule-summary"><span className={`status-pill ${publication.status}`}>{publication.status}</span><small>{prettyDate(publication.scheduled_at, publication.timezone)}</small></div> : <span className="not-scheduled">Not scheduled</span>}
                <div className="row-actions"><button className="icon-button" title="Download clip" onClick={() => downloadClip(clip)}><Download size={16} /></button>{publication?.status === 'queued' ? <><button className="icon-button" title="Edit schedule" onClick={() => openComposer(clip, publication)}><Pencil size={16} /></button><button className="icon-button danger-icon" title="Cancel schedule" disabled={busy} onClick={() => cancelSchedule(publication)}><Trash2 size={16} /></button></> : !publication && <button className="small-primary" onClick={() => openComposer(clip)}><Plus size={15} /> Schedule</button>}</div>
              </div>;
            })}</div>
          </article>;
        })}
      </section>
      <section id="schedule-queue" className="schedule-section"><div className="section-heading"><div><h2>Publication queue</h2><p>Times are shown in {timezone}; stored in UTC with the timezone recorded.</p></div></div>
        {publications.length === 0 ? <div className="queue-empty"><Clock3 size={17} /> No schedules yet.</div> : <div className="queue-list">{[...publications].sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at)).map((job) => {
          const clip = clips.find((item) => item.id === job.clip_id); const batch = clip ? batchById.get(clip.batch_id) : undefined;
          return <div className="queue-row" key={job.id}><div className="queue-date"><strong>{prettyDate(job.scheduled_at, job.timezone)}</strong><small>{job.timezone}</small></div><div className="queue-title"><strong>{job.title}</strong><small>{batch?.title || 'Clip'} · Part {clip?.part ?? '—'} · {job.visibility}</small></div><span className={`status-pill ${job.status}`}>{job.status}</span>{job.status === 'cancelled' && <span className="muted-label">Cancelled</span>}{job.youtube_video_id && <a href={`https://youtube.com/watch?v=${job.youtube_video_id}`} target="_blank" rel="noreferrer">Open video</a>}{job.last_error && <span className="error-detail" title={job.last_error}>Needs attention</span>}</div>;
        })}</div>}
      </section>
      <footer><span>Local FFmpeg clipping</span><span>Private cloud clip library</span><span>Publisher setup next</span></footer></section>
    </main>
    {selected && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelected(null); }}><section className="composer" role="dialog" aria-modal="true" aria-labelledby="composer-title"><div className="composer-heading"><div><div className="eyebrow">CLIP {selected.clip.part}</div><h2 id="composer-title">{selected.publication ? 'Edit schedule' : 'Schedule this clip'}</h2><p>{batchById.get(selected.clip.batch_id)?.title || 'Your clip'} · part {selected.clip.part}</p></div><button className="icon-button" onClick={() => setSelected(null)} aria-label="Close">×</button></div>
      <form onSubmit={saveSchedule}><label>Title<input maxLength={100} required value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label><label>Description<textarea rows={3} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></label><label>Tags <small>comma separated</small><input value={draft.tags} onChange={(event) => setDraft({ ...draft, tags: event.target.value })} placeholder="#Shorts, travel" /></label>
        <div className="form-grid"><label>Visibility<select value={draft.visibility} onChange={(event) => setDraft({ ...draft, visibility: event.target.value as Draft['visibility'] })}><option value="private">Private</option><option value="unlisted">Unlisted</option><option value="public">Public</option></select></label><label>Schedule time<input type="datetime-local" required value={draft.scheduledLocal} onChange={(event) => setDraft({ ...draft, scheduledLocal: event.target.value })} /></label></div>
        <label className="checkbox"><input type="checkbox" checked={draft.made_for_kids} onChange={(event) => setDraft({ ...draft, made_for_kids: event.target.checked })} /> This video is made for kids</label><p className="timezone-note"><Clock3 size={14} /> {timezone}. Schedule time is converted to UTC when saved.</p>
        {error && <div className="alert error" role="alert">{error}</div>}<div className="composer-actions"><button type="button" className="secondary" onClick={() => setSelected(null)}>Close</button><button className="primary" disabled={busy}>{busy ? 'Saving…' : selected.publication ? 'Save changes' : 'Save schedule'}</button></div>
      </form><div className="future-note"><CalendarClock size={16} /><span>This saves a schedule record only. It will not publish until YouTube is connected and the publisher worker is implemented.</span></div>
    </section></div>}
  </div>;
}

function Brand() { return <div className="brand"><span className="brand-mark"><Clapperboard size={21} /></span><span>snipcast</span></div>; }

createRoot(document.getElementById('root')!).render(<App />);
