import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { ArrowRight, CalendarClock, Check, CheckCircle2, Clapperboard, Clock3, Download, Film, LockKeyhole, LogOut, Pencil, Plus, RefreshCw, ShieldCheck, Sparkles, Trash2, Youtube } from 'lucide-react';
import './style.css';

type Batch = { id: string; title: string; description: string; created_at: string; status: string };
type Clip = { id: string; batch_id: string; part: number; duration_seconds: number | null; size_bytes: number | null; status: string };
type Publication = {
  id: string; clip_id: string; scheduled_at: string; timezone: string; title: string;
  description: string; tags: string[]; visibility: 'public';
  made_for_kids: boolean; status: string; youtube_video_id: string | null; last_error: string | null; youtube_connection_id: string | null;
};
type YouTubeAccount = {
  id: string; channelId: string; channelName: string; channelThumbnailUrl: string | null; googleAccount: string;
  connectedAt: string; status: 'connected' | 'reauthorization_required' | 'disconnected'; scheduledCount: number;
};
type PendingChannel = { id: string; title: string; thumbnail_url: string | null };
type Draft = { title: string; description: string; tags: string; visibility: 'public'; made_for_kids: boolean; scheduledLocal: string; youtube_connection_id: string };

const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const activePublication = (status: string) => ['queued', 'uploading', 'scheduled'].includes(status);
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
  const [youtubeAccounts, setYoutubeAccounts] = useState<YouTubeAccount[]>([]);
  const [pendingGoogleAccount, setPendingGoogleAccount] = useState('');
  const [pendingChannels, setPendingChannels] = useState<PendingChannel[]>([]);
  const [pendingChannelIds, setPendingChannelIds] = useState<string[]>([]);
  const [youtubeBusy, setYoutubeBusy] = useState(false);
  const [view, setView] = useState<'library' | 'schedule' | 'connections'>('library');
  const [connectionNotice, setConnectionNotice] = useState('');
  const [selected, setSelected] = useState<{ clip: Clip; publication?: Publication } | null>(null);
  const [draft, setDraft] = useState<Draft>(() => ({
    title: '', description: '', tags: '#Shorts', visibility: 'public', made_for_kids: false,
    scheduledLocal: localDateTime(new Date(Date.now() + 60 * 60 * 1000)),
    youtube_connection_id: '',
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
      supabase.from('publications').select('id,clip_id,scheduled_at,timezone,title,description,tags,visibility,made_for_kids,status,youtube_video_id,last_error,youtube_connection_id').order('scheduled_at'),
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

  const youtubeApi = useCallback(async (path: string, method = 'GET', body?: unknown) => {
    if (!session?.access_token) throw new Error('Sign in again to manage YouTube connections.');
    const response = await fetch(`/api/youtube/${path}`, {
      method,
      headers: { Authorization: `Bearer ${session.access_token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(payload?.error || `YouTube request failed (${response.status}).`);
    return payload;
  }, [session?.access_token]);

  const publicationApi = useCallback(async (method: 'POST' | 'PUT' | 'DELETE', body: unknown) => {
    if (!session?.access_token) throw new Error('Sign in again to manage schedules.');
    const response = await fetch('/api/publications', {
      method,
      headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(payload?.error || `Schedule request failed (${response.status}).`);
    return payload;
  }, [session?.access_token]);

  const refreshYoutubeAccounts = useCallback(async () => {
    const payload = await youtubeApi('connections');
    setYoutubeAccounts(payload.accounts || []);
  }, [youtubeApi]);

  const loadPendingYoutubeChannels = useCallback(async () => {
    const payload = await youtubeApi('pending');
    setPendingGoogleAccount(payload.googleAccount || '');
    setPendingChannels(payload.channels || []);
    setPendingChannelIds((payload.channels || []).map((channel: PendingChannel) => channel.id));
  }, [youtubeApi]);

  useEffect(() => {
    if (!session) return;
    refreshYoutubeAccounts().catch((reason: any) => setConnectionNotice(reason.message || 'YouTube connection service is not available.'));
    const params = new URLSearchParams(window.location.search);
    const youtubeResult = params.get('youtube');
    const oauthError = params.get('youtube_error');
    if (youtubeResult === 'choose') {
      setView('connections');
      loadPendingYoutubeChannels().catch((reason: any) => setConnectionNotice(reason.message || 'Could not load the channels Google authorized.'));
    } else if (youtubeResult === 'connected') {
      setView('connections');
      setConnectionNotice('YouTube channel connected.');
    } else if (oauthError) {
      const messages: Record<string, string> = {
        access_denied: 'Google authorization was cancelled. No channel was connected.',
        expired_state: 'The Google authorization expired. Start the connection again.',
        missing_refresh_token: 'Google did not return offline access. Retry authorization and approve access.',
        missing_scope: 'YouTube upload and channel-read access are required to connect.',
        no_channel: 'No YouTube channel was found for this Google account.',
        identity_unavailable: 'Google did not return a verified account identity.',
        invalid_callback: 'The Google authorization response was incomplete.',
        oauth_failed: 'Google authorization could not be completed.',
        callback_failed: 'YouTube authorization could not be completed. Please try again.',
      };
      setView('connections');
      setConnectionNotice(messages[oauthError] || 'YouTube authorization failed. Please try again.');
    }
    if (youtubeResult || oauthError) window.history.replaceState({}, '', window.location.pathname);
  }, [session?.access_token, refreshYoutubeAccounts, loadPendingYoutubeChannels]);

  async function startYoutubeConnect() {
    setYoutubeBusy(true); setConnectionNotice('');
    try {
      const payload = await youtubeApi('connect', 'POST', {});
      if (!payload.authorization_url) throw new Error('Google authorization URL was not returned.');
      window.location.assign(payload.authorization_url);
    } catch (reason: any) { setConnectionNotice(reason.message || 'Could not start Google authorization.'); }
    finally { setYoutubeBusy(false); }
  }

  async function finishYoutubeConnect(event: React.FormEvent) {
    event.preventDefault(); setYoutubeBusy(true); setConnectionNotice('');
    try {
      await youtubeApi('pending', 'POST', { channel_ids: pendingChannelIds });
      setPendingGoogleAccount(''); setPendingChannels([]); setPendingChannelIds([]);
      await refreshYoutubeAccounts();
      setConnectionNotice('YouTube channel connection saved.');
      window.history.replaceState({}, '', window.location.pathname);
    } catch (reason: any) { setConnectionNotice(reason.message || 'Could not save the selected YouTube channels.'); }
    finally { setYoutubeBusy(false); }
  }

  async function cancelPendingYoutubeConnect() {
    setYoutubeBusy(true);
    try { await youtubeApi('pending', 'DELETE'); }
    catch (reason: any) { setConnectionNotice(reason.message || 'Could not clear the pending channel selection.'); }
    finally { setPendingGoogleAccount(''); setPendingChannels([]); setPendingChannelIds([]); setYoutubeBusy(false); }
  }

  async function disconnectYoutubeAccount(account: YouTubeAccount) {
    setYoutubeBusy(true); setConnectionNotice('');
    try {
      await youtubeApi('disconnect', 'POST', { id: account.id });
      await refreshYoutubeAccounts();
      setConnectionNotice(`${account.channelName} disconnected. Existing schedules remain assigned to that channel.`);
    } catch (reason: any) { setConnectionNotice(reason.message || 'Could not disconnect this channel.'); }
    finally { setYoutubeBusy(false); }
  }

  async function checkYoutubeAccount(account: YouTubeAccount) {
    setYoutubeBusy(true); setConnectionNotice('Checking YouTube authorization…');
    try {
      await youtubeApi('refresh', 'POST', { id: account.id });
      await refreshYoutubeAccounts();
      setConnectionNotice(`${account.channelName} authorization is active.`);
    } catch (reason: any) { await refreshYoutubeAccounts().catch(() => {}); setConnectionNotice(reason.message || 'Could not refresh this connection.'); }
    finally { setYoutubeBusy(false); }
  }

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
    setView('schedule');
    const scheduledAt = publication ? new Date(publication.scheduled_at).valueOf() : 0;
    const scheduleStillValid = scheduledAt >= Date.now() + 15 * 60 * 1000 && scheduledAt <= Date.now() + 12 * 60 * 60 * 1000;
    const local = scheduleStillValid ? localDateTime(new Date(scheduledAt)) : localDateTime(new Date(Date.now() + 60 * 60 * 1000));
    setDraft({
      title: publication?.title || `${batchById.get(clip.batch_id)?.title || 'Clip'} — Part ${clip.part}`,
      description: publication?.description || batchById.get(clip.batch_id)?.description || '',
      tags: publication?.tags?.join(', ') || '#Shorts', visibility: 'public',
      made_for_kids: publication?.made_for_kids || false, scheduledLocal: local,
      youtube_connection_id: publication?.youtube_connection_id || (youtubeAccounts.filter((account) => account.status === 'connected').length === 1 ? youtubeAccounts.find((account) => account.status === 'connected')?.id || '' : ''),
    });
  }

  async function saveSchedule(event: React.FormEvent) {
    event.preventDefault(); if (!supabase || !selected) return;
    const hasConnectedAccount = youtubeAccounts.some((account) => account.status === 'connected');
    const pinnedDisconnected = selected.publication?.youtube_connection_id && youtubeAccounts.some((account) => account.id === selected.publication?.youtube_connection_id && account.status !== 'connected');
    if (!hasConnectedAccount) { setError('Connect a YouTube channel before creating a schedule.'); setView('connections'); return; }
    if (!draft.youtube_connection_id) { setError('Choose the YouTube channel for this schedule.'); return; }
    if (draft.youtube_connection_id && !youtubeAccounts.some((account) => account.id === draft.youtube_connection_id && (account.status === 'connected' || (pinnedDisconnected && account.id === selected.publication?.youtube_connection_id)))) {
      setError('Choose an active YouTube channel, or reconnect the channel already assigned to this schedule.'); return;
    }
    const scheduledAt = new Date(draft.scheduledLocal);
    if (!Number.isFinite(scheduledAt.valueOf()) || scheduledAt.valueOf() < Date.now() + 15 * 60 * 1000) { setError('Choose a publishing time at least 15 minutes from now.'); return; }
    if (scheduledAt.valueOf() > Date.now() + 12 * 60 * 60 * 1000) { setError('Schedules can be set up to 12 hours ahead.'); return; }
    setBusy(true); setError('');
    const values = {
      scheduled_at: scheduledAt.toISOString(), timezone,
      title: draft.title.trim(), description: draft.description.trim(),
      tags: draft.tags.split(',').map((tag) => tag.trim()).filter(Boolean),
      visibility: draft.visibility, made_for_kids: draft.made_for_kids,
      youtube_connection_id: draft.youtube_connection_id || null,
    };
    try {
      await publicationApi(selected.publication ? 'PUT' : 'POST', {
        ...values,
        clip_id: selected.clip.id,
        ...(selected.publication ? { id: selected.publication.id } : {}),
      });
      setSelected(null); await refresh(); setMessage('Schedule saved. The clip uploads privately and stays private until its release time.');
    } catch (reason: any) { setError(reason.message || 'Could not save the schedule.'); }
    finally { setBusy(false); }
  }

  async function cancelSchedule(job: Publication) {
    if (!supabase || !['queued', 'scheduled'].includes(job.status)) return;
    setBusy(true); setError('');
    try {
      await publicationApi('DELETE', { id: job.id });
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
  if (!session) return <main className="auth-layout"><section className="auth-showcase"><Brand /><div className="showcase-copy"><span className="showcase-kicker"><Sparkles size={14} /> YOUR CLIPS, READY FOR WHAT'S NEXT</span><h2>Make your best moments impossible to miss.</h2><p>Clip on your computer. Keep your videos private. Plan each release from one calm workspace.</p><div className="showcase-window"><div className="window-top"><span /><span /><span /><small>SNIPCAST · CLIP LIBRARY</small></div><div className="window-content"><div className="mock-video"><Film size={25} /><span>PART 01</span></div><div className="mock-lines"><b>One great moment</b><i /><i /><em><CalendarClock size={13} /> READY TO SCHEDULE</em></div></div></div><div className="showcase-foot"><span><ShieldCheck size={15} /> Private by default</span><span>FFmpeg stays local</span></div></div></section><section className="auth-side"><div className="auth-card"><span className="auth-eyebrow">SNIPCAST ACCOUNT</span><h1>{signup ? 'Create your account' : 'Welcome back'}</h1><p>Sign in to view your private clips and manage schedules.</p><form onSubmit={submitAuth}>
    <label>Email<input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
    <label>Password<input type="password" autoComplete={signup ? 'new-password' : 'current-password'} minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
    {error && <div className="alert error" role="alert">{error}</div>}{message && <div className="alert success" role="status">{message}</div>}
    <button className="primary wide" disabled={busy}>{busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}</button>
  </form><button className="text-button" onClick={() => { setSignup(!signup); setError(''); setMessage(''); }}>{signup ? 'Already have an account? Sign in' : 'New to Snipcast? Create an account'}</button><div className="auth-trust"><ShieldCheck size={15} /> Your account only sees your own clips and schedules.</div></div></section></main>;

  return <div className="app-shell">
    <div className="app-topbar"><div className="app-topbar-inner"><Brand /><nav className="primary-nav" aria-label="Main navigation">
      <button className={view === 'library' ? 'active' : ''} onClick={() => setView('library')}><Film size={17} /> Library</button>
      <button className={view === 'schedule' ? 'active' : ''} onClick={() => setView('schedule')}><CalendarClock size={17} /> Schedule <span className="nav-count">{publications.filter((job) => activePublication(job.status)).length}</span></button>
      <button className={view === 'connections' ? 'active' : ''} onClick={() => { setView('connections'); setConnectionNotice(''); }}><Youtube size={17} /> Connections</button>
    </nav><div className="topbar-actions"><span className="service-state"><span className="status-dot" />{youtubeAccounts.some((account) => account.status === 'connected') ? `${youtubeAccounts.filter((account) => account.status === 'connected').length} channel${youtubeAccounts.filter((account) => account.status === 'connected').length === 1 ? '' : 's'} connected` : 'YouTube not connected'}</span><span className="account-email">{session.user.email}</span><button className="icon-button" title="Sign out" onClick={() => supabase.auth.signOut()}><LogOut size={17} /></button></div></div></div>
    <main className="main-area">
      {view === 'library' ? <section className="content redesign-content">
        {error && <div className="alert error" role="alert">{error}</div>}{message && <div className="alert success" role="status"><Check size={16} />{message}</div>}
        <div className="design-heading"><div><div className="eyebrow">YOUR CLOUD LIBRARY</div><h1>Every clip, ready to ship.</h1><p>Review clips staged from your Snipcast clipper and plan when they should publish.</p></div><button className="secondary" onClick={() => refresh().catch((reason: any) => setError(reason.message))}><RefreshCw size={15} /> Refresh</button></div>
        <div className="summary-grid"><div className="summary-card"><span>READY CLIPS</span><strong>{clips.length}</strong><small>Completed uploads, ready to schedule</small></div><div className="summary-card"><span>UPCOMING SCHEDULES</span><strong>{publications.filter((job) => activePublication(job.status)).length}</strong><small>Queued, uploading, or awaiting release</small></div><div className="summary-card"><span>CONNECTED CHANNELS</span><strong className="not-connected">{youtubeAccounts.length || 'None yet'}</strong><small>{youtubeAccounts.length ? 'Choose a destination per clip' : 'Connect channels from Connections'}</small></div></div>
        <section id="clip-library" className="library-section redesign-section"><div className="section-heading"><div><div className="eyebrow">YOUR CLOUD LIBRARY</div><h2>Your staged clips</h2><p>Only completed uploads are available to schedule.</p></div><span className="library-count">{clips.length} {clips.length === 1 ? 'clip' : 'clips'} ready</span></div>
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
                  <div className="row-actions"><button className="icon-button" title="Download clip" onClick={() => downloadClip(clip)}><Download size={16} /></button>{publication?.status === 'queued' ? <><button className="icon-button" title="Edit schedule" onClick={() => openComposer(clip, publication)}><Pencil size={16} /></button><button className="icon-button danger-icon" title="Cancel schedule" disabled={busy} onClick={() => cancelSchedule(publication)}><Trash2 size={16} /></button></> : publication?.status === 'scheduled' ? <button className="icon-button danger-icon" title="Cancel YouTube release" disabled={busy} onClick={() => cancelSchedule(publication)}><Trash2 size={16} /></button> : publication?.status === 'failed' ? <button className="small-primary" onClick={() => openComposer(clip, publication)}><RefreshCw size={15} /> Retry</button> : !publication && <button className="small-primary" onClick={() => openComposer(clip)}><Plus size={15} /> Schedule</button>}</div>
                </div>;
              })}</div>
            </article>;
          })}
        </section><footer><span>Local FFmpeg clipping</span><span>Private cloud clip library</span><span>YouTube scheduling available</span></footer>
      </section> : view === 'schedule' ? <section className="content redesign-content schedule-page">
        {error && <div className="alert error" role="alert">{error}</div>}{message && <div className="alert success" role="status"><Check size={16} />{message}</div>}
        <div className="design-heading"><div><div className="eyebrow">PUBLISHING</div><h1>Your publishing runway.</h1><p>Times are shown in {timezone}; saved in UTC with the timezone recorded.</p></div></div>
        <div className="schedule-readiness" role="status"><span className="readiness-icon"><CalendarClock size={19} /></span><div><strong>Clips upload ahead of their release.</strong><p>Choose a connected channel and a release time 15 minutes to 12 hours from now. Allow extra upload time for larger clips; YouTube keeps a clip private until its release.</p></div><button className="text-link" onClick={() => setView('connections')}>Manage channels <ArrowRight size={15} /></button></div>
        <div className="schedule-workspace"><section className="schedule-editor-card"><div className="section-heading"><div><div className="eyebrow">PLAN A RELEASE</div><h2>{selected?.publication ? 'Edit schedule' : 'New schedule'}</h2></div></div>
          {!selected ? <div className="clip-select-state"><label htmlFor="schedule-clip">Clip</label><select id="schedule-clip" value="" onChange={(event) => { const clip = clips.find((item) => item.id === event.target.value); if (clip) openComposer(clip); }}><option value="">Choose a staged clip</option>{clips.filter((clip) => !publicationByClip.has(clip.id)).map((clip) => <option key={clip.id} value={clip.id}>{batchById.get(clip.batch_id)?.title || 'Clip'} — Part {clip.part}</option>)}</select>{clips.filter((clip) => !publicationByClip.has(clip.id)).length === 0 && <p className="form-hint">No unscheduled clips are available. Upload clips from the local clipper or edit a queued schedule.</p>}</div> : <><div className="selected-clip-strip"><span className="clip-thumb"><Film size={18} /><span>Part {selected.clip.part}</span></span><div><strong>{batchById.get(selected.clip.batch_id)?.title || 'Clip'} — Part {selected.clip.part}</strong><small>{selected.publication ? 'Editing a saved schedule' : 'Ready to schedule'}</small></div><button type="button" className="text-link" onClick={() => setSelected(null)}>Change</button></div>
          <form className="inline-schedule-form" onSubmit={saveSchedule}><label>Title<input maxLength={100} required value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label><label>Description<textarea rows={3} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></label><label>Tags <small>comma separated</small><input value={draft.tags} onChange={(event) => setDraft({ ...draft, tags: event.target.value })} placeholder="#Shorts, travel" /></label><div className="form-grid"><label>Publish at<input type="datetime-local" required value={draft.scheduledLocal} onChange={(event) => setDraft({ ...draft, scheduledLocal: event.target.value })} /></label><div className="visibility-note"><span>Visibility</span><strong>Public at release</strong><small>Uploaded as private until the scheduled time.</small></div></div>{(youtubeAccounts.some((account) => account.status === 'connected') || youtubeAccounts.some((account) => account.id === selected.publication?.youtube_connection_id)) ? <label>YouTube channel<select required value={draft.youtube_connection_id} onChange={(event) => setDraft({ ...draft, youtube_connection_id: event.target.value })}><option value="">Choose a channel</option>{youtubeAccounts.filter((account) => account.status === 'connected' || account.id === selected.publication?.youtube_connection_id).map((account) => <option key={account.id} value={account.id}>{account.channelName}{account.status === 'connected' ? '' : ' · reconnect required'}</option>)}</select></label> : <div className="destination-note"><Youtube size={16} /><span>Connect a YouTube channel before scheduling. <button type="button" className="text-link" onClick={() => setView('connections')}>Go to Connections</button></span></div>}<label className="checkbox"><input type="checkbox" checked={draft.made_for_kids} onChange={(event) => setDraft({ ...draft, made_for_kids: event.target.checked })} /> This video is made for kids</label><p className="timezone-note"><Clock3 size={14} /> Schedule time will be converted from {timezone} to UTC.</p><div className="composer-actions"><button type="button" className="secondary" onClick={() => setSelected(null)}>Clear</button><button className="primary" disabled={busy || !youtubeAccounts.some((account) => account.status === 'connected')}>{busy ? 'Saving…' : selected.publication ? 'Save changes' : 'Save schedule'}</button></div></form></>}
        </section><section className="schedule-queue-card"><div className="section-heading"><div><div className="eyebrow">YOUR PLAN</div><h2>Publication queue</h2></div><span className="library-count">{publications.filter((job) => activePublication(job.status)).length} active</span></div>
          {publications.length === 0 ? <div className="queue-empty"><Clock3 size={17} /> No schedules yet. Pick a staged clip to plan its release.</div> : <div className="timeline-list">{[...publications].sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at)).map((job) => { const clip = clips.find((item) => item.id === job.clip_id); const batch = clip ? batchById.get(clip.batch_id) : undefined; const targetChannel = youtubeAccounts.find((account) => account.id === job.youtube_connection_id); return <article className="timeline-item" key={job.id}><span className="timeline-marker" /><div className="timeline-date"><strong>{prettyDate(job.scheduled_at, job.timezone)}</strong><small>{job.timezone}</small></div><div className="timeline-main"><div className="timeline-title-row"><strong>{job.title}</strong><span className={`status-pill ${job.status}`}>{job.status}</span></div><p>{batch?.title || 'Clip'} · Part {clip?.part ?? '—'} · public at release{targetChannel ? ` · ${targetChannel.channelName}` : ' · No channel selected'}</p>{targetChannel && targetChannel.status !== 'connected' && <small className="error-detail">This schedule is pinned to {targetChannel.channelName}, which is disconnected. Reconnect it to keep this schedule usable.</small>}{job.last_error && <small className="error-detail">Needs attention: {job.last_error}</small>}{job.youtube_video_id && <a href={`https://youtube.com/watch?v=${job.youtube_video_id}`} target="_blank" rel="noreferrer">Open video</a>}<div className="timeline-actions">{['queued', 'failed'].includes(job.status) && clip && <button className="text-link" onClick={() => openComposer(clip, job)}><Pencil size={13} /> {job.status === 'failed' ? 'Edit & retry' : 'Edit'}</button>}{['queued', 'scheduled'].includes(job.status) && <button className="text-link cancel-link" disabled={busy} onClick={() => cancelSchedule(job)}><Trash2 size={13} /> Cancel</button>}</div></div></article>; })}</div>}
        </section></div><footer><span>Schedules are saved to your account</span><span>Publishing runs in the background</span></footer>
      </section> : <section className="content connections-content redesign-content">
        <div className="page-heading connection-heading"><div><div className="eyebrow">ACCOUNT SETTINGS · CHANNELS</div><h1>Your YouTube accounts</h1><p>Connect every channel you manage, then choose the right one for each scheduled clip.</p></div><span className="connection-state"><span className="status-dot" /> {youtubeAccounts.filter((account) => account.status === 'connected').length} active {youtubeAccounts.filter((account) => account.status === 'connected').length === 1 ? 'channel' : 'channels'}</span></div>
        {connectionNotice && <div className="connection-notice" role="status"><ShieldCheck size={17} /><div><strong>{connectionNotice}</strong><span>Disconnecting removes that channel’s saved Snipcast token. You can also remove Snipcast’s access from your Google Account settings.</span></div><button className="icon-button" onClick={() => setConnectionNotice('')} aria-label="Dismiss message">×</button></div>}
        <section className="connection-hero"><div className="connection-hero-copy"><span className="connection-kicker"><Youtube size={14} /> MULTI-CHANNEL WORKSPACE</span><h2>Every channel, in one calm workspace.</h2><p>Connect multiple YouTube accounts and select the right destination when you schedule each clip.</p><button className="connect-button" disabled={youtubeBusy} onClick={startYoutubeConnect}><Youtube size={17} /> {youtubeBusy ? 'Opening Google…' : youtubeAccounts.length ? 'Add another account' : 'Connect your first account'} <ArrowRight size={16} /></button><small className="connect-caption">Google asks you to approve access; Snipcast never receives your password.</small></div><div className="connection-orbit" aria-hidden="true"><span className="orbit-ring orbit-ring-a" /><span className="orbit-ring orbit-ring-b" /><div className="youtube-tile"><Youtube size={38} fill="currentColor" /><span>YOUR CHANNELS</span></div><span className="orbit-check"><Check size={14} /></span></div></section>
        {pendingChannels.length > 0 && <section className="oauth-pending-card"><div><span className="eyebrow">GOOGLE AUTHORIZED</span><h2>Choose channels to connect</h2><p>Google account: <strong>{pendingGoogleAccount}</strong>. Select the channels this Snipcast account may publish to.</p></div><form onSubmit={finishYoutubeConnect}><div className="pending-channel-grid">{pendingChannels.map((channel) => <label className="pending-channel-option" key={channel.id}><input type="checkbox" checked={pendingChannelIds.includes(channel.id)} onChange={(event) => setPendingChannelIds((current) => event.target.checked ? [...new Set([...current, channel.id])] : current.filter((id) => id !== channel.id))} /><span className="pending-channel-avatar">{channel.thumbnail_url ? <img src={channel.thumbnail_url} alt="" /> : <Youtube size={18} />}</span><span><strong>{channel.title}</strong><small>{channel.id}</small></span></label>)}</div><div className="pending-actions"><button type="button" className="secondary" disabled={youtubeBusy} onClick={cancelPendingYoutubeConnect}>Cancel</button><button className="primary" disabled={youtubeBusy || pendingChannelIds.length === 0}>{youtubeBusy ? 'Saving…' : `Connect ${pendingChannelIds.length} channel${pendingChannelIds.length === 1 ? '' : 's'}`}</button></div></form></section>}
        <div className="connection-grid"><section className="connection-card current-connection"><div className="connection-card-heading"><div><span className="eyebrow">CHANNEL MANAGER</span><h2>Connected accounts</h2></div><span className="status-pill">{youtubeAccounts.filter((account) => account.status === 'connected').length} active</span></div>{youtubeAccounts.length === 0 ? <div className="channel-empty"><div className="channel-avatar"><Youtube size={25} /></div><div><strong>No YouTube accounts yet</strong><p>Each channel you connect will appear here with its own status and schedule count.</p></div></div> : <div className="channel-list">{youtubeAccounts.map((account) => <article className="connected-channel-row" key={account.id}><div className="channel-avatar">{account.channelThumbnailUrl ? <img src={account.channelThumbnailUrl} alt="" /> : <Youtube size={22} />}</div><div className="connected-channel-main"><strong>{account.channelName}</strong><small>{account.googleAccount} · {account.scheduledCount} upcoming</small><small>{account.status === 'disconnected' ? 'Disconnected' : `Connected ${prettyDate(account.connectedAt)}`}</small></div><span className={`status-pill ${account.status === 'connected' ? 'uploaded' : 'disconnected'}`}>{account.status === 'connected' ? 'Connected' : account.status === 'disconnected' ? 'Disconnected' : 'Reconnect'}</span>{account.status === 'connected' && <button className="secondary account-action" disabled={youtubeBusy} onClick={() => checkYoutubeAccount(account)}>Check</button>}{account.status !== 'connected' ? <button className="secondary account-action" disabled={youtubeBusy} onClick={startYoutubeConnect}>Reconnect</button> : <button className="text-link account-action disconnect-action" disabled={youtubeBusy} onClick={() => disconnectYoutubeAccount(account)}>Disconnect</button>}</article>)}</div>}<div className="channel-empty-actions"><span>Each schedule can target a different connected channel.</span><button className="secondary" disabled={youtubeBusy} onClick={startYoutubeConnect}><Plus size={14} /> Add account</button></div></section>
          <section className="connection-card privacy-card"><div className="privacy-icon"><ShieldCheck size={20} /></div><span className="eyebrow">MULTIPLE CHANNELS</span><h2>Separate connections</h2><p>Each channel is stored as its own connection. Refresh tokens are encrypted on the server and never returned to the browser.</p><div className="privacy-points"><div><CheckCircle2 size={15} /><span>Connect more than one channel</span></div><div><CheckCircle2 size={15} /><span>Choose a destination for each schedule</span></div><div><CheckCircle2 size={15} /><span>Manage or reconnect channels separately</span></div></div></section></div>
        <section className="connection-steps"><div className="section-heading"><div><div className="eyebrow">CONNECTION FLOW</div><h2>What happens when you connect</h2><p>Each channel gets its own connection and schedule destination.</p></div></div><div className="steps-grid"><article><span>01</span><div className="step-icon"><LockKeyhole size={18} /></div><h3>Approve on Google</h3><p>Sign in to Google and review the access Snipcast requests.</p></article><article><span>02</span><div className="step-icon"><Youtube size={18} /></div><h3>Choose your channel</h3><p>Confirm which YouTube channel should receive your clips.</p></article><article><span>03</span><div className="step-icon"><CalendarClock size={18} /></div><h3>Schedule with confidence</h3><p>Pick a release time for each staged clip from your library.</p></article></div></section>
        <div className="connection-footnote"><ShieldCheck size={16} /><span>Disconnecting a channel keeps existing schedules assigned to that channel. Reconnect it or update each schedule yourself.</span></div>
        <footer><span>Local FFmpeg clipping</span><span>Private cloud clip library</span><span>Encrypted Google tokens</span></footer>
      </section>}
    </main>
  </div>;
}

function Brand() { return <div className="brand"><span className="brand-mark"><Clapperboard size={21} /></span><span>snipcast</span></div>; }

createRoot(document.getElementById('root')!).render(<App />);
