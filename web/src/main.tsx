import React,{useState,useEffect} from 'react';
import {createRoot} from 'react-dom/client';
import {Film,FolderOpen,ArrowRight,Plus,Check,Pause,Play,RefreshCw,X,CalendarDays,Settings2,Clapperboard,ChevronRight,ChevronDown,HardDrive,Radio,Trash2} from 'lucide-react';
import './style.css';
type Channel={id:string;name:string;providerIdentifier:string};
type Form={source:string;destination:string;folder:string;clip_seconds:number;framing:string;start_date:string;timezone:string;channels:{id:string;name:string}[];clips_per_day:number;window_start:string;window_end:string;title:string;description:string;hashtags:string;visibility:string;made_for_kids:string;schedule:boolean};
async function api(path:string,body?:unknown,method?:string){const m=method??(body===undefined?'GET':'POST');const r=await fetch('/api'+path,{method:m,headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const d=await r.json();if(!r.ok)throw Error(typeof d.detail==='string'?d.detail:JSON.stringify(d.detail));return d;}
const tabPaths:Record<string,string>={new:'/create',jobs:'/batches',settings:'/connections'};
function currentTab(){return Object.keys(tabPaths).find(key=>tabPaths[key]===window.location.pathname)||'new'}
function App(){
 const [auth,setAuth]=useState(false),[password,setPassword]=useState(''),[error,setError]=useState(''),[status,setStatus]=useState<any>({}),[channels,setChannels]=useState<Channel[]>([]),[jobs,setJobs]=useState<any[]>([]),[selected,setSelected]=useState<any>(null),[tab,updateTab]=useState(currentTab),[busy,setBusy]=useState(false),[preview,setPreview]=useState<any>(null),[picker,setPicker]=useState<'source'|'destination'|null>(null),[listing,setListing]=useState<any>(null),[confirmDelete,setConfirmDelete]=useState<any>(null),[batchSubTab,setBatchSubTab]=useState<'schedule'|'clips'|'events'>('schedule'),[selectedFailedPubs,setSelectedFailedPubs]=useState<string[]>([]),[rescheduleModal,setRescheduleModal]=useState<boolean>(false),[rescheduleForm,setRescheduleForm]=useState<any>({start_date:'',clips_per_day:5,window_start:'08:00',window_end:'20:00',timezone:'Asia/Kolkata',ids:[]});
 function setTab(next:string){if(window.location.pathname!==tabPaths[next])window.history.pushState(null,'',tabPaths[next]);updateTab(next)}
 useEffect(()=>{if(window.location.pathname==='/')window.history.replaceState(null,'',tabPaths.new);const onPop=()=>updateTab(currentTab());window.addEventListener('popstate',onPop);return()=>window.removeEventListener('popstate',onPop)},[]);
 const [form,setForm]=useState<Form>({source:'',destination:'',folder:'my-first-batch',clip_seconds:59,framing:'crop',start_date:new Date(Date.now()+86400000).toISOString().slice(0,10),timezone:'Asia/Kolkata',channels:[],clips_per_day:5,window_start:'08:00',window_end:'20:00',title:'{video_name} — Part {part}',description:'',hashtags:'#Shorts',visibility:'private',made_for_kids:'no',schedule:false});
 const update=(k:keyof Form,v:any)=>{setForm(f=>({...f,[k]:v}));setPreview(null)};
 async function load(){setStatus(await api('/status'));setJobs(await api('/jobs'));}
 useEffect(()=>{api('/session').then(d=>setAuth(d.authenticated)).catch(e=>setError(e.message))},[]);
 useEffect(()=>{if(!auth)return;load().catch(e=>setError(e.message));api('/channels').then(setChannels).catch(e=>setError(e.message));const timer=setInterval(()=>{load().catch(()=>{});},3500);return()=>clearInterval(timer)},[auth]);
 useEffect(()=>{if(!selected)return;const timer=setInterval(()=>{api('/jobs/'+selected.id).then(setSelected).catch(()=>{})},2500);return()=>clearInterval(timer)},[selected?.id]);
 async function act(fn:()=>Promise<void>){setError('');setBusy(true);try{await fn()}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 async function browse(kind:'source'|'destination',path?:string){setPicker(kind);await act(async()=>setListing(await api('/files'+(path?'?path='+encodeURIComponent(path):''))))}
 function openRescheduleModal(targetIds?:string[]){
  const eligible=selected?.publications?.filter((p:any)=>p.state!=='published')||[];
  const ids=targetIds&&targetIds.length>0?targetIds:(selectedFailedPubs.length>0?selectedFailedPubs:eligible.map((p:any)=>p.id));
  if(!ids.length)return;
  const cfg=selected?.config||{};
  const now=new Date();
  now.setMinutes(now.getMinutes()+5);
  const pad=(n:number)=>String(n).padStart(2,'0');
  const defaultStart=`${pad(now.getHours())}:${pad(now.getMinutes())}`;
  setRescheduleForm({
   start_date:new Date().toISOString().slice(0,10),
   clips_per_day:cfg.clips_per_day||selected?.clips?.length||20,
   window_start:defaultStart,
   window_end:'23:59',
   timezone:cfg.timezone||'Asia/Kolkata',
   ids
  });
  setRescheduleModal(true);
 }
 async function toggleJob(id:string){
  if(selected?.id===id){
   setSelected(null);
   setSelectedFailedPubs([]);
  }else{
   await act(async()=>{setSelected(await api('/jobs/'+id));setTab('jobs');setBatchSubTab('schedule');setSelectedFailedPubs([])});
  }
 }
 function body(){return form;}
 if(!auth)return <main className="login"><div className="login-card"><div className="brand"><span className="logo"><Clapperboard size={23}/></span>clipdesk<span className="badge">LOCAL</span></div><h1>Your videos.<br/>A little less work.</h1><p>Sign in to the workspace running on this computer.</p><form onSubmit={e=>{e.preventDefault();act(async()=>{await api('/login',{password});setAuth(true)})}}><label>Workspace password<input type="password" value={password} onChange={e=>setPassword(e.target.value)} required autoComplete="current-password"/></label><button disabled={busy} className="primary">Open workspace <ArrowRight size={17}/></button></form><p className="muted">Your password is in the local .env file created during setup.</p>{error&&<div className="error" role="alert">{error}</div>}</div></main>;
 return <div className="shell"><aside><div className="brand"><span className="logo"><Clapperboard size={23}/></span>clipdesk</div><div className="workspace"><span className="avatar">SJ</span><div>Local workspace<small>Video publishing studio</small></div></div><div className="nav-label">WORKSPACE</div><button className={'nav '+(tab==='new'?'active':'')} onClick={()=>{setTab('new');setSelected(null)}}><Plus size={18}/> Create batch</button><button className={'nav '+(tab==='jobs'?'active':'')} onClick={()=>setTab('jobs')}><Film size={18}/> My batches <span>{jobs.length}</span></button><button className={'nav '+(tab==='settings'?'active':'')} onClick={()=>setTab('settings')}><Settings2 size={18}/> Connections</button><div className="aside-bottom"><HardDrive size={18}/><div>Processed on this computer<small>Your original stays local.</small></div></div></aside>
 <div className="main"><header><span>Workspace <ChevronRight size={14}/> {tab==='new'?'Create batch':tab==='jobs'?'My batches':'Connections'}</span><div className="header-right"><span className={'pill '+(status.mode==='demo'?'amber':'green')}>{status.mode==='demo'?'Demo · no real uploads':'Live Postiz'}</span><button className="icon" title="Sign out" onClick={()=>act(async()=>{await api('/logout',{});setAuth(false)})}><X size={16}/></button></div></header>
 <section className="content">{error&&<div className="error" role="alert">{error}<button className="icon" onClick={()=>setError('')}><X size={16}/></button></div>}
 {tab==='new'&&<><div className="page-title"><div className="eyebrow">FROM LONG FORM TO NEXT IN LINE</div><h1>One video. A full queue.</h1><p>Clip locally, add your details, and let Postiz handle the schedule.</p></div><div className="stepper"><span><b>1</b> Source & clips</span><i/><span><b>2</b> Publishing details</span><i/><span><b>3</b> Review & start</span></div>
 <div className="editor-grid"><div><section className="card"><div className="card-title"><span className="number">01</span><div><h2>Start with your video</h2><p>Choose a file and where the clips should live.</p></div><Film size={21}/></div><label>Source video<div className="path-input"><input placeholder="/Users/you/Movies/episode.mp4" value={form.source} onChange={e=>update('source',e.target.value)}/><button onClick={()=>browse('source')}><FolderOpen size={17}/> Browse</button></div></label><div className="two"><label>Destination directory<div className="path-input"><input placeholder="/Users/you/Clips" value={form.destination} onChange={e=>update('destination',e.target.value)}/><button title="Browse output folders" onClick={()=>browse('destination')}><FolderOpen size={17}/></button></div></label><label>New folder name<input value={form.folder} onChange={e=>update('folder',e.target.value)}/></label></div><div className="two"><label>Clip duration<div className="suffix"><input type="number" min="1" max="60" value={form.clip_seconds} onChange={e=>update('clip_seconds',Number(e.target.value))}/><span>seconds</span></div></label><label>Framing<select value={form.framing} onChange={e=>update('framing',e.target.value)}><option value="crop">9:16 · Centre crop</option><option value="fit">9:16 · Fit with black padding</option></select></label></div><p className="hint">1080 × 1920 MP4 · Original audio · Final shorter clip included</p></section>
 <section className="card"><div className="card-title"><span className="number">02</span><div><h2>Give every clip its details</h2><p>Templates keep your whole batch consistent.</p></div></div><label>Title template<input value={form.title} onChange={e=>update('title',e.target.value)}/></label><p className="hint">Available: {'{video_name}'} and {'{part}'}</p><label>Description<textarea rows={3} placeholder="Add a description for this batch…" value={form.description} onChange={e=>update('description',e.target.value)}/></label><label>Hashtags<input value={form.hashtags} onChange={e=>update('hashtags',e.target.value)}/></label></section>
 <section className="card"><div className="card-title"><span className="number">03</span><div><h2>Choose your publishing plan</h2><p>Process only, or send the finished clips to Postiz.</p></div></div><div className="segmented"><button className={!form.schedule?'chosen':''} onClick={()=>update('schedule',false)}>Clip only</button><button className={form.schedule?'chosen':''} onClick={()=>update('schedule',true)}>Clip + schedule</button></div>{form.schedule&&<><label>Destination channels</label><div className="channel-list">{channels.map(ch=><label className="channel" key={ch.id}><input type="checkbox" checked={form.channels.some(c=>c.id===ch.id)} onChange={e=>update('channels',e.target.checked?[...form.channels,{id:ch.id,name:ch.name}]:form.channels.filter(c=>c.id!==ch.id))}/><span className="youtube">▶</span>{ch.name}</label>)}{!channels.length&&<p>No channels available. Set up Postiz in Connections.</p>}</div><div className="two"><label>Start date<input type="date" value={form.start_date} onChange={e=>update('start_date',e.target.value)}/></label><label>Clips per day<input type="number" min="1" max="24" value={form.clips_per_day} onChange={e=>update('clips_per_day',Math.max(1,Number(e.target.value)))}/></label></div><div className="two"><label>Posting window start (HH:MM)<input type="time" value={form.window_start} onChange={e=>update('window_start',e.target.value)}/></label><label>Posting window end (HH:MM)<input type="time" value={form.window_end} onChange={e=>update('window_end',e.target.value)}/></label></div><div className="two"><label>Timezone<input value={form.timezone} onChange={e=>update('timezone',e.target.value)}/></label><label>Visibility<select value={form.visibility} onChange={e=>update('visibility',e.target.value)}><option value="private">Private</option><option value="unlisted">Unlisted</option><option value="public">Public</option></select></label></div><label>Audience<select value={form.made_for_kids} onChange={e=>update('made_for_kids',e.target.value)}><option value="no">Not made for kids</option><option value="yes">Made for kids</option></select></label><p className="hint">Occupied and past slots are skipped. Clips are scheduled sequentially across days.</p></>}</section></div>
 <div className="summary"><section className="card"><div className="preview-art"><div className="frame"><Clapperboard size={32}/><span>9:16</span></div><div className="art-label">MADE FOR THE SMALL SCREEN</div></div><h2>Your batch, at a glance</h2><dl><dt>Output</dt><dd>{form.folder||'Choose a folder'}</dd><dt>Format</dt><dd>Vertical MP4</dd><dt>Clip length</dt><dd>{form.clip_seconds}s</dd><dt>Action</dt><dd>{form.schedule?'Clip & schedule':'Clipping only'}</dd></dl>{preview&&<div className="plan-result"><Check size={18}/><div><strong>{preview.count} clips planned</strong><small>{Math.round(preview.video.duration)} seconds of source video</small><small>{preview.publications.length} scheduled destinations</small></div></div>}<button className="secondary full" disabled={busy} onClick={()=>act(async()=>setPreview(await api('/preview',body())))}>Preview plan <CalendarDays size={16}/></button><button className="primary full" disabled={busy||!preview} onClick={()=>act(async()=>{const j=await api('/jobs',{...body(),preview_token:preview.preview_token});setSelected(j);setTab('jobs');await load()})}>{busy?'Working…':form.schedule?'Process & schedule':'Start clipping'}<ArrowRight size={17}/></button><p className="hint center">{status.mode==='demo'?'Demo schedules stay local. Nothing is posted.':'Scheduling sends posts to your connected channels.'}</p></section>{preview?.publications?.length>0&&<section className="card"><h3>Upcoming slots</h3>{preview.publications.map((p:any,i:number)=><div className="slot" key={i}><span>Part {p.part}<small>{channels.find(c=>c.id===p.channel)?.name||p.channel}</small></span><strong>{new Date(p.scheduled).toLocaleString(undefined,{timeZone:form.timezone,month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})}</strong></div>)}</section>}</div></div></>}
  {tab==='jobs'&&<><div className="page-title"><div className="eyebrow">YOUR PRODUCTION QUEUE</div><h1>My batches</h1><p>Follow each video from local file to scheduled post.</p></div>{!jobs.length&&<section className="card empty"><Film size={40}/><h2>Your first batch starts here</h2><p>Choose a video and turn it into a queue of clips.</p><button className="primary" onClick={()=>setTab('new')}>Create batch <Plus size={16}/></button></section>}<div className="job-list">{jobs.map(j=>{
   const isExpanded = selected?.id === j.id;
   return <div key={j.id} className={'job-accordion-item '+(isExpanded?'open':'')}>
    <button className={'job-card '+(isExpanded?'selected':'')} onClick={()=>toggleJob(j.id)}>
     <div className="job-icon"><Film size={22}/></div>
     <div><strong>{j.output.split('/').pop()}</strong><small>{j.stage}</small><div className="progress"><i style={{width:`${Math.round(j.progress*100)}%`}}/></div></div>
     <span className="pill">{j.state}</span>
     {isExpanded?<ChevronDown size={18}/>:<ChevronRight size={18}/>}
    </button>
    {isExpanded&&selected&&<section className="card detail accordion-detail">
     <div className="card-title"><div><h2>{selected.config.folder}</h2><p>{selected.stage} · {Math.round(selected.progress*100)}%</p></div><span className="badge">{selected.mode}</span></div>
     {selected.error&&<div className="error">{selected.error}</div>}
     <div className="actions"><button className="secondary" disabled={busy||!['running','queued'].includes(selected.state)} onClick={()=>act(async()=>{await api(`/jobs/${selected.id}/pause`,{});setSelected(await api('/jobs/'+selected.id))})}><Pause size={15}/> Pause</button><button className="secondary" disabled={busy||!['paused','failed','running','queued','cancelled'].includes(selected.state)} onClick={()=>act(async()=>{await api(`/jobs/${selected.id}/resume`,{});setSelected(await api('/jobs/'+selected.id))})}><Play size={15}/> Resume / retry</button><button className="secondary" disabled={busy} onClick={()=>act(async()=>setSelected(await api(`/jobs/${selected.id}/refresh`,{})))}><RefreshCw size={15}/> Refresh Postiz status</button>{selected.publications?.some((p:any)=>p.state!=='published')&&<button className="primary" disabled={busy} onClick={()=>openRescheduleModal()} title="Reschedule unposted or failed clips"><CalendarDays size={15}/> 🔄 Reschedule ({selected.publications.filter((p:any)=>p.state!=='published').length})</button>}<button className="secondary" disabled={busy} onClick={()=>{if(confirm('Stop pending local work? Posts already scheduled in Postiz will remain scheduled.'))act(async()=>{await api(`/jobs/${selected.id}/cancel`,{});setSelected(await api('/jobs/'+selected.id))})}}><X size={15}/> Cancel pending</button><button className="danger" disabled={busy} onClick={()=>setConfirmDelete(selected)}><Trash2 size={15}/> Delete batch</button></div>
     <p className="hint">Pause and cancel do not remove posts already scheduled in Postiz. Manage those in Postiz.</p>
     <div className="segmented" style={{margin:'20px 0 12px'}}><button className={batchSubTab==='schedule'?'chosen':''} onClick={()=>setBatchSubTab('schedule')}>Schedule & Uploads ({selected.publications.length})</button><button className={batchSubTab==='clips'?'chosen':''} onClick={()=>setBatchSubTab('clips')}>Local Clips ({selected.clips.length})</button><button className={batchSubTab==='events'?'chosen':''} onClick={()=>setBatchSubTab('events')}>Activity ({selected.events.length})</button></div>
     {batchSubTab==='schedule'&&(()=>{
      const eligibleList=selected.publications.filter((p:any)=>p.state!=='published');
      const allEligibleSelected=eligibleList.length>0&&eligibleList.every((p:any)=>selectedFailedPubs.includes(p.id));
      const toggleAllEligible=()=>{
       if(allEligibleSelected){
        setSelectedFailedPubs(prev=>prev.filter(id=>!eligibleList.some((p:any)=>p.id===id)));
       }else{
        setSelectedFailedPubs(Array.from(new Set([...selectedFailedPubs,...eligibleList.map((p:any)=>p.id)])));
       }
      };
      const daysMap=new Map<string,any[]>();
      selected.publications.forEach((p:any)=>{
       const d=new Date(p.scheduled).toLocaleDateString(undefined,{weekday:'short',year:'numeric',month:'short',day:'numeric'});
       if(!daysMap.has(d)) daysMap.set(d,[]);
       daysMap.get(d)!.push(p);
      });
      const dayEntries=Array.from(daysMap.entries());
      return <div className="schedule-timeline">
       {eligibleList.length>0&&<div className="selection-bar">
        <span><strong>{selectedFailedPubs.length}</strong> of <strong>{eligibleList.length}</strong> unposted clip(s) selected</span>
        <div className="selection-actions">
         <button className="secondary" onClick={toggleAllEligible}>{allEligibleSelected?'Deselect all':'Select all ('+eligibleList.length+')'}</button>
         <button className="primary" disabled={busy||(selectedFailedPubs.length===0&&eligibleList.length===0)} onClick={()=>openRescheduleModal(selectedFailedPubs.length>0?selectedFailedPubs:eligibleList.map((p:any)=>p.id))}><CalendarDays size={15}/> 🔄 Reschedule {selectedFailedPubs.length>0?`selected (${selectedFailedPubs.length})`:`all (${eligibleList.length})`}</button>
        </div>
       </div>}
       {!dayEntries.length&&<p className="hint">No posts scheduled for this batch.</p>}
       {dayEntries.map(([dayDate,pubs],dIdx)=>{
        const pubCount=pubs.filter((p:any)=>p.state==='published').length;
        const schedCount=pubs.filter((p:any)=>p.state==='scheduled').length;
        const failCount=pubs.filter((p:any)=>p.state==='publish_failed').length;
        return <div className="day-group-card" key={dIdx}>
         <div className="day-header">
          <div><strong>Day {dIdx+1} — {dayDate}</strong><small>{pubs.length} clips scheduled · {pubCount} published · {schedCount} in queue{failCount>0?` · ${failCount} failed`:''}</small></div>
          <span className={'pill '+(pubCount===pubs.length?'green':schedCount>0?'amber':failCount>0?'red':'')}>{pubCount===pubs.length?'Completed':schedCount>0?'Scheduled':failCount>0?'Has Failed':'Pending'}</span>
         </div>
         <div className="table-wrap"><table><thead><tr><th style={{width:36}}><input type="checkbox" title="Select all unposted in this batch" checked={allEligibleSelected} onChange={toggleAllEligible} disabled={!eligibleList.length}/></th><th>Clip</th><th>Channel</th><th>Time</th><th>Status</th><th>Actions</th></tr></thead><tbody>
          {pubs.map((p:any)=>{
           const isEligible=p.state!=='published';
           const isChecked=selectedFailedPubs.includes(p.id);
           return <tr key={p.id} className={isChecked?'row-selected':''}>
            <td style={{width:36}}>{isEligible&&<input type="checkbox" checked={isChecked} onChange={e=>setSelectedFailedPubs(prev=>e.target.checked?[...prev,p.id]:prev.filter(x=>x!==p.id))}/>}</td>
            <td>{p.title}</td>
            <td>{channels.find(c=>c.id===p.channel)?.name||p.channel}</td>
            <td>{new Date(p.scheduled).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</td>
            <td>{p.url?<a href={p.url.replace('watch?v=','shorts/').replace('youtu.be/','youtube.com/shorts/')} target="_blank" rel="noreferrer" className="pill green" title="View Short on YouTube">▶ Shorts ↗</a>:<span className={'pill '+(p.state==='published'?'green':p.state==='scheduled'?'amber':p.state==='publish_failed'?'red':'')}>{p.state}</span>}</td>
            <td>
             {isEligible&&<button className="link" onClick={()=>openRescheduleModal([p.id])}>🔄 Reschedule</button>}
             {['unknown','submitting'].includes(p.state)&&<button className="link" onClick={()=>{const id=prompt('Inspect Postiz first. Enter the existing Postiz post ID to link (never a YouTube video ID).');if(id)act(async()=>{await api(`/publications/${p.id}/resolve`,{post_id:id});setSelected(await api('/jobs/'+selected.id))})}}>Link existing post</button>}
            </td>
           </tr>;
          })}
         </tbody></table></div>
        </div>;
       })}
      </div>;
     })()}
     {batchSubTab==='clips'&&<div className="clips">{selected.clips.map((c:any)=><a key={c.id} className={'clip '+(c.state==='ready'?'ready':'')} href={c.state==='ready'?'/api/clips/'+c.id:undefined} target="_blank" rel="noreferrer"><Film size={17}/> Part {c.part}<small>{c.state}</small></a>)}</div>}
     {batchSubTab==='events'&&<div className="events-list">
      {!selected.events?.length&&<p className="hint">No activity logged yet.</p>}
      {selected.events.map((e:any,i:number)=><div className="event-item" key={i}>
       <span className="event-time">{new Date(e.at*1000).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'})}</span>
       <span className="event-msg">{e.message}</span>
      </div>)}
     </div>}
    </section>}
   </div>;
  })}</div></>}
  {tab==='settings'&&<><div className="page-title"><div className="eyebrow">CONNECTED, LOCALLY</div><h1>Connections</h1><p>Check the services behind your publishing pipeline.</p></div><section className="card"><h2>Local services</h2>{[['FFmpeg',status.ffmpeg],['ffprobe',status.ffprobe],['Celery Redis broker',status.redis],['Postiz configuration',status.postiz_configured]].map(([name,ok])=><div className="connection" key={String(name)}><span><Radio size={18}/>{name}</span><span className={'pill '+(ok?'green':'amber')}>{ok?'Available':'Not configured'}</span></div>)}<p className="hint">Redis availability does not prove a worker is running. Start scripts/start.sh to run the API, worker and dispatcher together.</p><label>Accessible media root<input readOnly value={status.media_root||''}/></label></section><section className="card"><h2>YouTube channels</h2><p>Credentials stay in the local .env file. Connect channels through Postiz, then refresh here.</p><button className="secondary" onClick={()=>act(async()=>{setChannels(await api('/channels'));await load()})}><RefreshCw size={16}/> Refresh channels</button>{channels.map(c=><div className="connection" key={c.id}><span className="channel"><span className="youtube">▶</span>{c.name}</span><small>{c.id}</small></div>)}<p className="hint">Current mode: {status.mode}. Change POSTIZ_MODE to live and set POSTIZ_API_KEY in .env, then restart the app and worker. Google testing accounts may require reconnection after seven days.</p></section></>}
 </section><footer>clipdesk <span>Local processing. Thoughtful publishing.</span><span>v0.2 · Local MVP</span></footer></div>
 {confirmDelete&&<div className="modal-bg"><section className="modal"><div className="card-title"><div><h2>Delete batch?</h2><p><strong>{confirmDelete.config?.folder}</strong></p></div><button className="icon" onClick={()=>setConfirmDelete(null)}><X/></button></div><div className="delete-warning"><Trash2 size={28}/><p>This will permanently:</p><ul><li>Cancel and delete all queued Postiz posts for this batch</li><li>Delete all local clip files from disk</li><li>Remove this batch record entirely — no undo</li></ul></div><div className="modal-actions"><button className="danger full" disabled={busy} onClick={()=>act(async()=>{await api(`/jobs/${confirmDelete.id}`,undefined,'DELETE');setConfirmDelete(null);setSelected(null);await load()})}>Yes, delete everything</button><button className="secondary full" onClick={()=>setConfirmDelete(null)}>Cancel</button></div></section></div>}
 {picker&&<div className="modal-bg"><section className="modal"><div className="card-title"><div><h2>{picker==='source'?'Choose a video':'Choose output directory'}</h2><p>{listing?.path||'Loading…'}</p></div><button className="icon" onClick={()=>setPicker(null)}><X/></button></div>{listing?.parent&&<button className="file-row" onClick={()=>browse(picker,listing.parent)}>↑ Parent directory</button>}<div className="file-list">{listing?.entries?.filter((e:any)=>picker==='source'||e.directory).map((e:any)=><button className="file-row" key={e.path} onClick={()=>{if(e.directory)browse(picker,e.path);else{update('source',e.path);setPicker(null)}}}>{e.directory?<FolderOpen size={18}/>:<Film size={18}/>} {e.name} {e.directory&&<ChevronRight size={15}/>}</button>)}</div>{picker==='destination'&&<button className="primary full" onClick={()=>{update('destination',listing.path);setPicker(null)}}>Use this directory <Check size={17}/></button>}</section></div>}
 {rescheduleModal&&<div className="modal-bg"><section className="modal">
  <div className="card-title"><div><h2>🔄 Reschedule Failed Clips</h2><p>{rescheduleForm.ids.length} clip(s) selected for <strong>{selected?.config?.folder}</strong></p></div><button className="icon" onClick={()=>setRescheduleModal(false)}><X/></button></div>
  <div className="two">
   <label>Start date<input type="date" value={rescheduleForm.start_date} onChange={e=>setRescheduleForm((f:any)=>({...f,start_date:e.target.value}))}/></label>
   <label>Clips per day<input type="number" min="1" max="24" value={rescheduleForm.clips_per_day} onChange={e=>setRescheduleForm((f:any)=>({...f,clips_per_day:Math.max(1,Number(e.target.value))}))}/></label>
  </div>
  <div className="two">
   <label>Posting window start (HH:MM)<input type="time" value={rescheduleForm.window_start} onChange={e=>setRescheduleForm((f:any)=>({...f,window_start:e.target.value}))}/></label>
   <label>Posting window end (HH:MM)<input type="time" value={rescheduleForm.window_end} onChange={e=>setRescheduleForm((f:any)=>({...f,window_end:e.target.value}))}/></label>
  </div>
  <label>Timezone<input value={rescheduleForm.timezone} onChange={e=>setRescheduleForm((f:any)=>({...f,timezone:e.target.value}))}/></label>
  <div className="plan-result" style={{margin:'18px 0'}}>
   <CalendarDays size={18}/>
   <div>
    <strong>Rescheduling {rescheduleForm.ids.length} clip(s) to future slots</strong>
    <small>Clips are already encoded on disk and will not be re-clipped.</small>
    <small>New posting slots will be generated starting from {rescheduleForm.start_date} ({rescheduleForm.timezone}).</small>
   </div>
  </div>
  <div className="modal-actions">
   <button className="primary full" disabled={busy} onClick={()=>act(async()=>{
    const res=await api(`/jobs/${selected.id}/reschedule`,{
     publication_ids:rescheduleForm.ids,
     start_date:rescheduleForm.start_date,
     clips_per_day:rescheduleForm.clips_per_day,
     window_start:rescheduleForm.window_start,
     window_end:rescheduleForm.window_end,
     timezone:rescheduleForm.timezone
    });
    setSelected(res);
    setSelectedFailedPubs([]);
    setRescheduleModal(false);
    await load();
   })}>{busy?'Rescheduling…':'🚀 Confirm & Start Uploading'} <ArrowRight size={16}/></button>
   <button className="secondary full" onClick={()=>setRescheduleModal(false)}>Cancel</button>
  </div>
 </section></div>}
 </div>
}
createRoot(document.getElementById('root')!).render(<App/>);
