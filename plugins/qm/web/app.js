import { reliabilityStrings } from '/reliability-locales.mjs';
import { LANGUAGES, EXTRA_MESSAGES, RECOVERY_MESSAGES, SINGLE_MESSAGES, canonicalLocale } from '/locales.mjs';
import { configDraft, parseSettings, configSignature, FORM_KEYS } from '/settings.mjs';
import { settingsStrings } from '/settings-locales.mjs';
// Browser-only UI; the authoritative queue lives in the Claude Code mod.
// A localhost dashboard queues operations for the mod to validate and commit.
const $ = id => document.getElementById(id);
const autoRetryField=document.createElement('div');
autoRetryField.className='setting-field';
autoRetryField.innerHTML='<label id="setting-label-autoResumeInterrupted" for="setting-autoResumeInterrupted"></label><input id="setting-autoResumeInterrupted" type="checkbox">';
$('settings-fields').append(autoRetryField);
const query = new URLSearchParams(location.hash.slice(1));
const token = query.get('token') || '';
const selected = new Set();
let snapshot = null;
let revision = -1;
let pendingActionId = null;
let pendingDraft = null;
let searchTerm = '';
let dragging = null;
let locale = 'tr';
let toastTimer;
let online=false;
let modalSelection=[];
let repeatDraftPending=null;
let lastFocus=null;
let settingsEditor=null;
let settingsPending=null;
let taskEditor=null,editPending=null,archivePreview=null,restorePending=false,importEpoch=0;

function translateSettings(){
  const m=settingsStrings(locale);
  $('settings-retry-hint').textContent=m.retryHint;
  $('settings-defaults-hint').textContent=m.defaultsHint;
  $('settings-defaults').textContent=m.defaults;
  for(const [id,key] of [['settings-title','title'],['settings-hint','hint'],['settings-ai-hint','aiHint'],['settings-save','apply'],['settings-reset','reset'],['settings-retry-last','retryLast']])$(id).textContent=m[key];
  for(const key of FORM_KEYS)$('setting-label-'+key).textContent=(key==='autoResumeInterrupted'?(locale==='tr'?'Kesintiden sonra otomatik devam et (aynı iş tekrarlanabilir)':'Automatically retry after interruption (work may repeat)'):m[key])+(key==='contextPercent'?' · 0–99':'');
  const off=EXTRA_MESSAGES[locale]?.off || (locale==='tr'?'Kapalı':'Off');
  for(const [key,options] of [['verify',[['off',off],['marker','Marker'],['ai','AI']]],['onFail',[['pause',t().pause],['continue',t().resume]]]]){
    const value=$('setting-'+key).value;
    $('setting-'+key).replaceChildren(...options.map(([value,label])=>{const option=document.createElement('option');option.value=value;option.textContent=label;return option;}));
    $('setting-'+key).value=value;
  }
}
function renderSettings(){
  const s=snapshot,m=settingsStrings(locale);
  if(s?.config&&(!settingsEditor||(!settingsEditor.dirty&&!settingsPending))){
    settingsEditor={base:{...s.config},draft:configDraft(s.config),dirty:false,error:null};
  }
  if(settingsEditor)for(const key of FORM_KEYS){const input=$('setting-'+key),value=settingsEditor.draft[key];if(key==='autoResumeInterrupted')input.checked=value==='true';else if(input.value!==value)input.value=value;}
  $('settings-fields').disabled=!online||!s||Boolean(settingsPending);
  $('settings-save').disabled=!online||!s||!settingsEditor||Boolean(s.running)||Boolean(pendingActionId);
  $('settings-reset').disabled=!s||Boolean(pendingActionId);
  $('settings-defaults').disabled=!online||!s?.defaults||!settingsEditor||Boolean(s.running)||Boolean(pendingActionId);
  $('settings-retry-last').disabled=!online||!s||Boolean(s.running)||Boolean(pendingActionId)||!(s.history||[]).some(x=>['failure','timeout','unknown'].includes(x.status));
  const stale=settingsEditor?.dirty&&configSignature(settingsEditor.base)!==configSignature(s?.config);
  $('settings-status').textContent=settingsEditor?.error||(stale?m.stale:s?.running?m.running:'');
  $('settings-status').classList.toggle('error',Boolean(settingsEditor?.error));
}

const labels = {
  en: {
    analyticsSection: 'ANALYTICS', analyticsTitle: 'Task outcomes', contextName: 'Context', unavailable: 'unavailable', passed: 'passed', failedCount: 'failed', retried: 'retried', skipped: 'skipped',
    headline: 'One task at a time.', subtitle: 'Your current Claude task keeps running. Future tasks wait their turn.',
    pending: 'PENDING', active: 'ACTIVE', done: 'COMPLETED', mode: 'QUEUE STATUS', tasks: 'Pending tasks',
    ready: 'Ready', paused: 'Paused', working: 'Working', running: 'Running', pause: 'Pause', resume: 'Resume',
    search: 'Filter tasks…', selectAll: 'Select visible', selected: 'selected', deselect: 'Clear selection',
    drag: 'Drag ⠿ to reorder', filtered: 'Clear the filter to drag and reorder.',
    top: '↑ Top', bottom: '↓ Bottom', remove: 'Delete selected',
    empty: 'No pending tasks. Paste tasks in the panel to the right.', noMatch: 'No tasks match this filter.',
    waiting: 'Waiting for Claude Code to apply change…', connected: 'Local · Connected', disconnected: 'Disconnected',
    taskList: 'TASK BACKLOG', countHint: 'pending tasks', queueHint: 'Drag multiple selected rows together',
    activeSection: 'CURRENT TURN', activeEmpty: 'No active queue task', activeDesc: 'The browser cannot interrupt your running task.',
    addSection: 'ADD TASKS', addTitle: 'Batch entry', addDesc: 'Paste one task per line or separate with ||.',
    add: '+ Add to queue', limit: 'Up to 200 per addition • 500 pending total', privacySection: 'LOCAL ONLY',
    privacy: 'This dashboard runs on 127.0.0.1. Queue data stays inside your Claude Code session. No cloud relay.',
    confirm: 'Delete selected tasks?', confirmText: 'Only selected pending tasks will be removed. The active task is untouched.',
    cancel: 'Cancel', delete: 'Delete', invalid: 'Enter 1–200 non-empty tasks.',
    applied: 'Queue updated', failed: 'Change rejected', stale: 'Queue changed; retry after refreshing',
    busy: 'Waiting for the previous change', auth: 'Invalid dashboard token. Open the URL shown by /qm web.',
    noDragFilter: 'Clear the filter before dragging tasks.',
  },
  tr: {
    analyticsSection: 'İSTATİSTİKLER', analyticsTitle: 'Görev sonuçları', contextName: 'Bağlam', unavailable: 'bilinmiyor', passed: 'başarılı', failedCount: 'başarısız', retried: 'tekrar', skipped: 'atlanan',
    headline: 'Görevler tek tek çalışır.', subtitle: 'Claude mevcut işine devam eder. Sonraki görevler sırayla bekler.',
    pending: 'BEKLEYEN', active: 'AKTİF', done: 'TAMAMLANAN', mode: 'KUYRUK DURUMU', tasks: 'Bekleyen görevler',
    ready: 'Hazır', paused: 'Duraklatıldı', working: 'Meşgul', running: 'Çalışıyor', pause: 'Duraklat', resume: 'Devam ettir',
    search: 'Görevlerde ara…', selectAll: 'Görünenleri seç', selected: 'seçili', deselect: 'Seçimi kaldır',
    drag: '⠿ simgesini sürükleyerek sırala', filtered: 'Sıralama için arama filtresini temizle.',
    top: '↑ En üste', bottom: '↓ En alta', remove: 'Seçilenleri sil',
    empty: 'Bekleyen görev yok. Sağ panelden görev ekleyebilirsin.', noMatch: 'Aramaya uyan görev yok.',
    waiting: 'Claude Code değişikliği uyguluyor…', connected: 'Yerel · Bağlı', disconnected: 'Bağlantı kesildi',
    taskList: 'GÖREV KUYRUĞU', countHint: 'bekleyen görev', queueHint: 'Birden fazla seçili görevi birlikte sürükle',
    activeSection: 'ÇALIŞAN TUR', activeEmpty: 'Kuyrukta çalışan görev yok', activeDesc: 'Tarayıcı, Claude’un çalışan görevini kesmez.',
    addSection: 'GÖREV EKLE', addTitle: 'Toplu ekleme', addDesc: 'Her satıra bir görev yaz veya || ile ayır.',
    add: '+ Kuyruğa ekle', limit: 'Tek seferde 200 • Toplamda 500 bekleyen görev', privacySection: 'YEREL BAĞLANTI',
    privacy: 'Bu panel 127.0.0.1 üzerinden çalışır. Kuyruk Claude Code oturumunda tutulur, bulut aktarımı yoktur.',
    confirm: 'Seçili görevler silinsin mi?', confirmText: 'Yalnızca seçili bekleyen görevler silinir. Aktif görev etkilenmez.',
    cancel: 'Vazgeç', delete: 'Sil', invalid: '1–200 boş olmayan görev gir.',
    applied: 'Kuyruk güncellendi', failed: 'İşlem reddedildi', stale: 'Kuyruk değişti; yenileyip tekrar dene',
    busy: 'Önceki işlem tamamlanıyor', auth: 'Geçersiz panel anahtarı. /qm web bağlantısını aç.',
    noDragFilter: 'Sürüklemek için arama filtresini temizle.'
  }
};
Object.assign(labels.en,{headline:'Your task queue',subtitle:'One session. One task at a time.',empty:'Your queue is empty. Add a task to get started.',repeatTitle:'Repeat a message',count:'Count',message:'Message',repeatAdd:'Add repetitions',current:'Current task',pauseHelp:'Pause waits for the current turn to finish; pending tasks stay queued.',starts:'Adding tasks starts the first one immediately when Claude is idle.',held:'Tasks stay pending until you resume.',retryConnection:'Connection lost. Reconnecting automatically… Your draft is kept.',stopped:'Claude session is not responding. Reopen /qm web in that session.',missingContext:'Host has not reported usage yet. Readings become available after a model response.',session:'Session',up:'Move up',down:'Move down',selectTask:'Select task',historyTitle:'History and analytics'});
Object.assign(labels.tr,{headline:'Görev kuyruğun',subtitle:'Tek oturum. Her seferinde bir görev.',empty:'Kuyruk boş. Başlamak için bir görev ekle.',repeatTitle:'Mesajı tekrarla',count:'Adet',message:'Mesaj',repeatAdd:'Tekrarları ekle',current:'Çalışan görev',pauseHelp:'Duraklat, çalışan turun bitmesini bekler; bekleyen görevleri başlatmaz.',starts:'Claude boştaysa eklediğin ilk görev hemen başlar.',held:'Görevler devam ettirene kadar bekler.',retryConnection:'Bağlantı kesildi. Otomatik yeniden bağlanılıyor… Taslağın korundu.',stopped:'Claude oturumu yanıt vermiyor. O oturumda /qm web komutunu yeniden aç.',missingContext:'Host henüz kullanım verisi bildirmedi. Model yanıtından sonra veri alınabilir.',session:'Oturum',up:'Yukarı taşı',down:'Aşağı taşı',selectTask:'Görevi seç',historyTitle:'Geçmiş ve istatistikler'});
for(const [code,m] of Object.entries(EXTRA_MESSAGES))labels[code]={
 analyticsSection:m.analytics,analyticsTitle:m.analytics,contextName:m.contextLabel,unavailable:m.unavailable,passed:m.done,failedCount:m.failure,retried:m.retryLabel,skipped:m.skipped,
 headline:m.title,subtitle:m.oneAtTime,pending:m.pending,active:m.active,done:m.done,mode:m.title,tasks:m.pending,
 ready:m.ready,paused:m.paused,working:m.working,running:m.running,pause:m.pause,resume:m.resume,search:m.search,selectAll:m.selectAll,selected:m.selected,deselect:m.deselectAll,
 drag:'⠿ · '+m.moveTop+' / '+m.moveBottom,filtered:m.search+' → '+m.deselectAll,top:m.moveTop,bottom:m.moveBottom,remove:m.remove,empty:m.empty,noMatch:m.noMatch,
 waiting:m.working,connected:m.connected,disconnected:m.disconnected,taskList:m.pending,countHint:m.pending,queueHint:m.selected+' · ⠿',
 activeSection:m.active,activeEmpty:m.noActive,activeDesc:m.pauseHint,addSection:m.addButton,addTitle:m.addButton,addDesc:m.addHint,add:m.addButton,limit:'200 / 500 · '+m.pending,
 privacySection:m.openWeb,privacy:'127.0.0.1 · '+m.openWeb,confirm:m.confirm+'?',confirmText:m.clearWarn,cancel:m.cancel,delete:m.remove,invalid:m.invalidRepeat,
 applied:m.save,failed:m.unavailable,stale:m.working,busy:m.working,auth:m.unavailable+' · /qm web',noDragFilter:m.search+' → '+m.deselectAll,
 repeatTitle:m.repeatButton,count:m.count,message:m.repeatMessage,repeatAdd:m.repeatButton,current:m.active,pauseHelp:m.pauseHint,starts:m.addStarts,held:m.addPaused,
 retryConnection:m.unavailable+' · '+m.retryLabel,stopped:m.sessionsLabel+' · '+m.unavailable+' · /qm web',missingContext:m.contextMissing,session:m.sessionsLabel,up:m.moveTop,down:m.moveBottom,selectTask:m.select,historyTitle:m.historyLabel+' / '+m.analytics};
const t = () => labels[locale];
for(const [code,messages] of Object.entries(RECOVERY_MESSAGES))Object.assign(labels[code],messages);
for(const [code,messages] of Object.entries(SINGLE_MESSAGES))Object.assign(labels[code],messages);
function toast(message, bad = false) {
  const el = $('toast'); el.textContent = message;
  el.style.borderColor = bad ? '#ba6271' : '#557388';
  el.classList.add('show'); clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4200);
}
async function request(path, options = {}) {
  const result = await fetch(path, {
    ...options,
    headers: { 'X-QM-Token': token, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    cache: 'no-store', credentials: 'omit', redirect: 'error'
  });
  const data = await result.json();
  if (!result.ok) { const err = new Error(data.error || `HTTP ${result.status}`); err.status = result.status; throw err; }
  return data;
}
function markConnected(ok) {
  online=ok;
  $('connection-error').classList.toggle('hidden',ok);
  $('connection-error').textContent=ok?'':t().retryConnection;
  $('conn').textContent = '● ' + (ok ? t().connected : t().disconnected);
  $('conn').classList.toggle('offline', !ok);
}
function translated() {
  translateSettings();
  const m = t();
  $('headline').textContent = m.headline; $('subtitle').textContent = m.subtitle;
  $('eyebrow-analytics').textContent = m.analyticsSection; $('analytics-title').textContent = m.analyticsTitle;
  $('metric-pending').textContent = m.pending; $('metric-active').textContent = m.active;
  $('metric-done').textContent = m.done; $('metric-mode').textContent = m.mode;
  $('tasks-title').firstChild.textContent = m.tasks + ' ';
  $('eyebrow-tasks').textContent = m.taskList; $('eyebrow-active').textContent = m.activeSection;
  $('eyebrow-add').textContent = m.addSection; $('eyebrow-privacy').textContent = m.privacySection;
  $('privacy').textContent = m.privacy; $('add-title').textContent = m.addTitle;
  $('add-help').textContent = m.addDesc; $('add-tasks').textContent = m.add;
  $('limit').textContent = m.limit; $('search').placeholder = m.search;
  $('select-all').textContent = m.selectAll; $('undo-selection').textContent = m.deselect;
  $('move-top').textContent = m.top; $('move-bottom').textContent = m.bottom;
  $('delete-selected').textContent = m.remove; $('confirm-title').textContent = m.confirm;
  $('confirm-text').textContent = m.confirmText; $('cancel-confirm').textContent = m.cancel;
  $('confirm-delete').textContent = m.delete; $('queue-hint').textContent = m.queueHint;
  $('repeat-title').textContent=m.repeatTitle; $('repeat-count-label').textContent=m.count; $('repeat-message-label').textContent=m.message; $('repeat-add').textContent=m.repeatAdd;
  $('current-title').textContent=m.current; $('pause-help').textContent=m.pauseHelp; $('tasks-label').textContent=m.addSection;
  $('analytics-title').textContent=m.historyTitle; $('tasks-input').placeholder=EXTRA_MESSAGES[locale]?.addHint || (locale==='tr'?'Testleri çalıştır\nHataları düzelt':'Run tests\nFix failures');
  $('repeat-message').placeholder=EXTRA_MESSAGES[locale]?.repeatMessage || (locale==='tr'?'Devam et':'Continue'); $('locale').setAttribute('aria-label',EXTRA_MESSAGES[locale]?.language || (locale==='tr'?'Dil':'Language')); 
  $('search').setAttribute('aria-label',m.search);
  document.documentElement.lang = locale; document.documentElement.dir=['ar','fa'].includes(locale)?'rtl':'ltr';
}
function el(tag, classes, text) {
  const e = document.createElement(tag);
  if (classes) e.className = classes;
  if (text !== undefined) e.textContent = text;
  return e;
}
function taskIds() { return snapshot?.pending.map(p => p.id) || []; }
function selectedIds() { return taskIds().filter(id => selected.has(id)); }
function render() {
  renderSettings();
 renderReliability();
  const focusKey = document.activeElement?.id;
  const m = t(); const s = snapshot;
  const recovering=Boolean(s?.running&&s?.recoverable);
  const singleTask=s?.singleRun?s.pending.find(task=>task.id===s.singleRun.taskId):s?.running?.singleOnce?s.running:null;
  $('single-panel').classList.toggle('hidden',!s?.singleRun&&!s?.running?.singleOnce);
  $('single-title').textContent=`${s?.singleRun?m.singleQueued:m.singleActive}: ${singleTask?.text||m.singleMissing}`;
  $('single-hint').textContent=m.singleHint;
  $('cancel-single').textContent=m.cancelSingle;$('cancel-single').classList.toggle('hidden',!s?.singleRun);
  $('cancel-single').disabled=!online||Boolean(pendingActionId);
  $('recovery-panel').classList.toggle('hidden',!recovering);
  $('recovery-title').textContent=m.recoveryState;
  $('recovery-task').textContent=recovering?s.running.text:'';
  $('recovery-hint').textContent=m.recoveryHint+(s?.hostActive?' '+m.recoveryWait:'');
  $('pending-count').textContent = s ? s.pending.length : '—';
  $('active-count').textContent = s ? Number(Boolean(s.running)&&!recovering) : '—';
  $('done-count').textContent = s ? (s.stats ? (s.stats.success||0)+(s.stats.failure||0)+(s.stats.timeout||0)+(s.stats.unknown||0) : s.done.length) : '—';
  const singleReason=({'single-task-complete':m.singleDone,'single-task-skipped':m.singleSkipped,'single-task-cancelled':m.singleMissing})[s?.pauseReason];
  $('status').textContent = s ? recovering?m.recoveryState:singleReason|| (s.paused ? m.paused : s.running ? m.running : s.busy ? m.working : m.ready) : '—';
  $('status').style.color=recovering||s?.paused?'var(--pause)':'var(--accent)';
  $('toggle-pause').textContent = recovering?m.recoveryAction:s?.paused ? m.resume : m.pause;
  $('toggle-pause').disabled = !online || !s || Boolean(pendingActionId);
  $('toggle-pause').classList.toggle('paused',Boolean(s?.paused));
  $('session-id').textContent=s?.sessionId?`${m.session}: ${s.sessionId}`:'—';
  $('add-behavior').textContent=s?.singleRun||s?.running?.singleOnce||recovering||s?.paused?m.held:m.starts;
  $('repeat-add').disabled=!online||!s||Boolean(pendingActionId);
  $('add-tasks').disabled = !online || !s || Boolean(pendingActionId);
  $('active-title').textContent = recovering?m.recoveryState:s?.running?.text || m.activeEmpty;
  $('active-subtitle').textContent = s?.running?.singleOnce?m.singleHint:m.activeDesc;
  $('context-panel').textContent = `${m.contextName}: ${s?.context ? `${s.context.percent}% (${s.context.tokens}/${s.context.window})` : m.missingContext}`;
  const counts = s?.stats;
  $('stats-panel').textContent = counts ? `${counts.success} ${m.passed} • ${(counts.failure||0)+(counts.timeout||0)} ${m.failedCount} • ${counts.retried||0} ${m.retried} • ${counts.skipped||0} ${m.skipped}` : '—';
  const history = $('history-panel'); history.replaceChildren();
  for (const item of (s?.history || []).slice(0, 5)) {
    history.append(el('p', `muted tiny outcome-${item.status}`,  `${({success:m.passed,failure:m.failedCount,timeout:EXTRA_MESSAGES[locale]?.timeoutLabel || (locale==='tr'?'zaman aşımı':'timeout'),unknown:m.unavailable,skipped:m.skipped})[item.status] || item.status || m.passed} · ${Math.round((item.durationMs || 0)/1000)}s · ${item.text.slice(0, 75)}`));
  }

  $('drag-tip').textContent = searchTerm ? m.filtered : m.drag;
  const items = s?.pending || [];
  for (const id of selected) if (!items.some(x => x.id === id)) selected.delete(id);
  const selection = selectedIds();
  $('run-selected').textContent=m.runOne;$('run-selected').title=m.singleHint;
  $('run-selected').classList.toggle('hidden',selection.length!==1||recovering||Boolean(s?.singleRun)||Boolean(s?.running?.singleOnce));
  $('run-selected').disabled=!online||Boolean(pendingActionId);
  $('selected-badge').textContent = selection.length ? `(${selection.length})` : '';
  $('selected-label').textContent = `${selection.length} ${m.selected}`;
  $('batch-actions').classList.toggle('hidden', !selection.length);
  for (const button of ['move-top','move-bottom','delete-selected']) $(button).disabled = !online || !selection.length || Boolean(pendingActionId);
  $('queue-count').textContent = `${items.length} ${m.countHint}${pendingActionId ? ' · ' + m.waiting : ''}`;
  const filtered = items.filter(x => x.text.toLocaleLowerCase().includes(searchTerm));
  const holder = $('task-list'); if(taskEditor&&holder.querySelector?.('#task-edit-text')&&snapshot?.pending.some(x=>x.id===taskEditor.id))return; holder.replaceChildren();
  if (!filtered.length) {
    holder.append(el('p','empty',!items.length ? m.empty : m.noMatch));
    return;
  }
  for (const task of filtered) {
    const index = items.findIndex(x => x.id === task.id) + 1;
    const row = el('div', `row-task${selected.has(task.id) ? ' is-selected' : ''}`);
    row.dataset.taskId = task.id;
    row.draggable = online && !searchTerm && !pendingActionId;
    const grip = el('button', 'grab' + (searchTerm ? ' disabled' : ''), '⠿');
    grip.type = 'button'; grip.title = m.drag; grip.setAttribute('aria-label',m.drag);
    const check = el('input','task-check'); check.type = 'checkbox'; check.checked = selected.has(task.id);
    check.id = `qm-task-${task.id}`;
    check.setAttribute('aria-label',`${m.selectTask} ${index}`);
    check.addEventListener('change', () => {
      if (check.checked) selected.add(task.id); else selected.delete(task.id);
      render();
    });
    const label = el('span','number',String(index).padStart(2,'0'));
    const content = el('div','task-content',(task.when && task.when !== 'always' ? `[if ${task.when}] ` : '') + task.text);
    const actions = el('div','row-actions');
    const moveUp = el('button','icon-button','↑'); moveUp.title = m.up; moveUp.setAttribute('aria-label',m.up);
    moveUp.disabled = !online || pendingActionId || index === 1;
    moveUp.onclick = () => moveOne(task.id, -1);
    const moveDown = el('button','icon-button','↓'); moveDown.title = m.down; moveDown.setAttribute('aria-label',m.down);
    moveDown.disabled = pendingActionId || index === items.length;
    moveDown.onclick = () => moveOne(task.id, +1);
    const editButton=el('button','btn soft',reliabilityStrings(locale).edit);editButton.type='button';editButton.disabled=!online||Boolean(pendingActionId);editButton.onclick=()=>{taskEditor={id:task.id,text:task.text,original:task.text};render();document.getElementById('task-edit-text')?.focus();};
 actions.append(editButton,moveUp,moveDown);
    row.append(grip,check,label,content,actions);
 if(taskEditor?.id===task.id){
 const form=el('form','task-edit-form');form.setAttribute('aria-label',editButton.textContent);
 const label=el('label','',editButton.textContent);label.htmlFor='task-edit-text';
 const area=el('textarea','');area.id='task-edit-text';area.name='text';area.rows=8;area.maxLength=20000;area.required=true;area.value=taskEditor.text;area.oninput=()=>taskEditor.text=area.value;
 const save=el('button','btn primary',settingsStrings(locale).apply);save.type='submit';save.disabled=Boolean(pendingActionId);
 const cancel=el('button','btn soft',t().cancel);cancel.type='button';cancel.onclick=()=>{taskEditor=null;render();};
 form.append(label,area,save,cancel);form.onsubmit=async e=>{e.preventDefault();if(await action({type:'edit',id:task.id,text:taskEditor.text,baseText:taskEditor.original}))editPending=task.id;};
 row.append(form);row.draggable=false;
 }
    if (!searchTerm) {
      row.addEventListener('dragstart', e => {
        dragging = selected.has(task.id) ? selectedIds() : [task.id];
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain',String(task.id));
        row.classList.add('dragging');
      });
      row.addEventListener('dragend', () => { dragging = null; holder.querySelectorAll('.row-task').forEach(x => x.classList.remove('dragging','over-before','over-after')); });
      row.addEventListener('dragover', e => {
        if (!dragging || dragging.includes(task.id)) return;
        e.preventDefault();
        const isBefore = e.clientY < row.getBoundingClientRect().top + row.offsetHeight / 2;
        row.classList.toggle('over-before',isBefore);row.classList.toggle('over-after',!isBefore);
      });
      row.addEventListener('dragleave', () => row.classList.remove('over-before','over-after'));
      row.addEventListener('drop', e => {
        e.preventDefault();
        if (!dragging || dragging.includes(task.id)) return;
        const before = e.clientY < row.getBoundingClientRect().top + row.offsetHeight / 2;
        const moved = new Set(dragging);
        const rest = taskIds().filter(id => !moved.has(id));
        const position = rest.indexOf(task.id) + (before ? 0 : 1);
        const newOrder = [...rest.slice(0,position),...taskIds().filter(id => moved.has(id)),...rest.slice(position)];
        dragging = null;
        void action({type:'reorder',ids:newOrder});
      });
    }
    holder.append(row);
  }
  if (focusKey?.startsWith('qm-task-')) document.getElementById(focusKey)?.focus({preventScroll:true});
}
async function refresh() {
  if (!token) { markConnected(false); return; }
  try {
    const data = await request('/api/state');
    markConnected(!data.lastModContact || Date.now()-data.lastModContact<8000);
    if(!online)$('connection-error').textContent=t().stopped;
    revision = data.revision;
    snapshot = data.state;
    if (pendingActionId && data.lastAck?.id === pendingActionId) {
      const ack = data.lastAck; pendingActionId = null;
 if(editPending){if(ack.ok)taskEditor=null;editPending=null;}
 if(restorePending){if(ack.ok){archivePreview=null;$('backup-file').value='';}restorePending=false;}
      if(settingsPending){
        if(ack.ok){settingsEditor=null;}else if(settingsEditor){settingsEditor.error=settingsStrings(locale)[ack.error]||settingsStrings(locale).error+': '+ack.error;}
        settingsPending=null;
      }
      if (ack.ok && pendingDraft !== null && $('tasks-input').value === pendingDraft) $('tasks-input').value = '';
      pendingDraft = null;
      if(ack.ok && repeatDraftPending && $('repeat-message').value===repeatDraftPending.message){$('repeat-message').value='';}
      repeatDraftPending=null;
      toast(ack.ok ? t().applied : `${t().failed}: ${ack.error}`,!ack.ok);
    }
    // A running drag must not be interrupted by a periodic rerender.
    if (!dragging) render();
  } catch (error) {
    markConnected(false);
    render();
    if (error.status === 401) toast(t().auth,true);
  }
}
async function action(operation) {
  if (pendingActionId) { toast(t().busy,true);return; }
  if (!online || !snapshot) { toast(t().disconnected,true);return; }
  try {
    const data = await request('/api/action',{method:'POST',body:JSON.stringify({revision,operation})});
    pendingActionId = data.accepted;
    render();
    return true;
  } catch (error) {
    const r=reliabilityStrings(locale);
    const settingsError=({archiveInvalid:t().invalid,archiveBusy:r.busy,archiveStale:r.stale})[error.message]||settingsStrings(locale)[error.message]||RECOVERY_MESSAGES[locale]?.[error.message]||SINGLE_MESSAGES[locale]?.[error.message];
    if(operation.type==='configure'&&settingsEditor)settingsEditor.error=settingsError||settingsStrings(locale).error+': '+error.message;
    toast(error.status===409?r.stale:settingsError||error.message,true);await refresh();return false;
  }
}
function moveOne(id, delta) {
  const ordered = taskIds(); const at = ordered.indexOf(id); const target = at + delta;
  if (at < 0 || target < 0 || target >= ordered.length) return;
  [ordered[at],ordered[target]] = [ordered[target],ordered[at]];
  void action({type:'reorder',ids:ordered});
}
function moveGroup(place) {
  const chosen = new Set(selectedIds()); const ordered = taskIds();
  const picked = ordered.filter(id => chosen.has(id)); const other = ordered.filter(id => !chosen.has(id));
  void action({type:'reorder',ids:place==='top'?[...picked,...other]:[...other,...picked]});
}
async function addTasks() {
  const draft = $('tasks-input').value;
  const texts = $('tasks-input').value.split(/\r?\n|\s+\|\|\s+/).map(x => x.trim()).filter(Boolean);
  if (!texts.length || texts.length > 200 || texts.some(x => x.length > 20000)) { toast(t().invalid,true);return; }
  // Preserve the draft until the mod actually acknowledges a successful add.
  if (await action({type:'add',texts})) pendingDraft = draft;
}
function confirmDelete() { modalSelection=selectedIds(); lastFocus=document.activeElement; $('overlay').classList.remove('hidden'); $('cancel-confirm').focus(); }
function dismissDelete() { $('overlay').classList.add('hidden'); lastFocus?.focus(); }
$('toggle-pause').onclick = () => void action({type:snapshot?.recoverable&&snapshot?.running?'recover':snapshot?.paused?'resume':'pause'});
$('undo-selection').onclick = () => { selected.clear(); render(); };
$('select-all').onclick = () => {
  const items=snapshot?.pending.filter(x=>x.text.toLocaleLowerCase().includes(searchTerm))||[];
  for(const x of items) selected.add(x.id);
  render();
};
$('move-top').onclick=()=>moveGroup('top');
$('move-bottom').onclick=()=>moveGroup('bottom');
$('delete-selected').onclick=confirmDelete;
$('run-selected').onclick=()=>{const ids=selectedIds();if(ids.length===1)void action({type:'run-one',id:ids[0]});};
$('cancel-single').onclick=()=>void action({type:'cancel-one'});
$('cancel-confirm').onclick=dismissDelete;
$('confirm-delete').onclick=()=>{dismissDelete();void action({type:'remove',ids:modalSelection});};
$('overlay').onclick=e=>{if(e.target===$('overlay'))dismissDelete();};
$('search').oninput=e=>{searchTerm=String(e.target.value).toLocaleLowerCase().trim();render();};
$('add-tasks').onclick=addTasks;
$('locale').onchange=e=>{locale=canonicalLocale(e.target.value)||'tr';try{localStorage.setItem('qm-locale',locale);}catch{}translated();render();markConnected(online);};
$('repeat-add').onclick=async()=>{const count=Number($('repeat-count').value),message=$('repeat-message').value.trim();if(!Number.isInteger(count)||count<1||count>200||!message||message.length>20000){toast(t().invalid,true);return;}if(await action({type:'add',texts:Array(count).fill(message)}))repeatDraftPending={message};};
for(const key of FORM_KEYS)$('setting-'+key).oninput=e=>{
  if(!settingsEditor)return;settingsEditor.draft[key]=String(key==='autoResumeInterrupted'?e.target.checked:e.target.value);settingsEditor.dirty=true;settingsEditor.error=null;
};
$('settings-form').onsubmit=async e=>{
  e.preventDefault();if(!settingsEditor||pendingActionId)return;
  const m=settingsStrings(locale);
  let updates;
  try{updates=parseSettings(settingsEditor.draft);}catch(error){settingsEditor.error=m.invalid+': '+(m[error.message]||error.message);renderSettings();return;}
  if(await action({type:'configure',updates,base:settingsEditor.base})){settingsPending=true;renderSettings();}
};
$('settings-reset').onclick=()=>{settingsEditor=null;clearTimeout(toastTimer);$('toast').classList.remove('show');renderSettings();};
$('settings-defaults').onclick=async()=>{
  if(!settingsEditor||!snapshot?.defaults||snapshot.running||pendingActionId||!online)return;
  settingsEditor.draft=configDraft(snapshot.defaults);settingsEditor.dirty=true;settingsEditor.error=null;
  if(await action({type:'configure',updates:{...snapshot.defaults},base:settingsEditor.base})){settingsPending=true;renderSettings();}
};
$('settings-retry-last').onclick=()=>void action({type:'retry-last'});
document.addEventListener?.('keydown',e=>{if($('overlay').classList.contains('hidden'))return;if(e.key==='Escape')dismissDelete();if(e.key==='Tab'){e.preventDefault();(document.activeElement===$('cancel-confirm')?$('confirm-delete'):$('cancel-confirm')).focus();}});
$('locale').replaceChildren(...LANGUAGES.map(x=>{const option=document.createElement('option');option.value=x.value;option.textContent=x.label;return option;}));
try{locale=canonicalLocale(localStorage.getItem('qm-locale'))||'tr';}catch{} $('locale').value=locale;
if (!token) toast('Open the private URL from /qm web (missing token).',true);
translated();
void refresh();
setInterval(refresh,1200);

function renderReliability(){
 const r=reliabilityStrings(locale);
 for(const [id,key]of [['backup-title','backups'],['backup-refresh','backups'],['backup-export','export'],['backup-import-label','import'],['backup-select-label','preview'],['backup-redo','redo'],['backup-restore','restore']])$(id).textContent=r[key];
 $('backup-cancel').textContent=t().cancel;$('backup-warning').textContent=r.warning;
 $('backup-preview').hidden=!archivePreview;
 $('backup-content').textContent=archivePreview?archivePreview.archive.pending.map((x,i)=>(i+1)+'. '+x.text).join('\n\n'):'';
 $('backup-redo').disabled=!online||pendingActionId||!snapshot?.redoCount||snapshot?.recoverable;
 $('backup-restore').disabled=!online||pendingActionId||snapshot?.busy||Boolean(snapshot?.running);
 $('stall-notice').classList.toggle('hidden',!snapshot?.stall);$('stall-notice').textContent=r.stall;
 $('backup-error').classList.toggle('hidden',!snapshot?.backupIssue);$('backup-error').textContent=snapshot?.backupUnavailable?r.backups+' · Node.js 20+ · '+t().failed:r.backupError;
}
$('backup-refresh').onclick=async()=>{try{const data=await request('/api/backups');$('backup-select').replaceChildren(new Option('—',''),...data.entries.map(x=>new Option(new Date(x.createdAt).toLocaleString(locale)+' · '+x.count+' · '+x.preview.join(' / '),x.id)));$('backup-status').textContent=data.entries.length?'':t().empty;}catch(error){$('backup-status').textContent=error.message;}};
$('backup-select').onchange=async()=>{if(!$('backup-select').value)return;try{const data=await request('/api/backup?id='+encodeURIComponent($('backup-select').value));archivePreview={archive:data.archive,base:JSON.stringify(snapshot.pending)};renderReliability();}catch(error){toast(error.message,true);}};
$('backup-file').onchange=async()=>{const epoch=++importEpoch;archivePreview=null;renderReliability();const file=$('backup-file').files[0];if(!file||!snapshot)return;try{if(file.size>3*1024*1024)throw new Error(t().invalid);const archive=JSON.parse(await file.text());if(epoch!==importEpoch)return;if(archive.format!=='qm-backup'||archive.version!==1||!Array.isArray(archive.pending)||archive.pending.length>500||archive.pending.some(x=>typeof x.text!=='string'||!x.text.trim()||x.text.length>20000||!['always','success','failure'].includes(x.when)))throw new Error(t().invalid);archivePreview={archive,base:JSON.stringify(snapshot.pending)};renderReliability();}catch(error){if(epoch===importEpoch){archivePreview=null;renderReliability();toast(reliabilityStrings(locale).import+' · '+t().failed,true);}}};
$('backup-restore').onclick=async()=>{if(archivePreview&&await action({type:'restore-backup',archive:archivePreview.archive,base:archivePreview.base}))restorePending=true;};
$('backup-cancel').onclick=()=>{importEpoch++;archivePreview=null;renderReliability();};
$('backup-redo').onclick=()=>void action({type:'redo'});
$('backup-export').onclick=async()=>{try{const archive=await request('/api/export'),blob=new Blob([JSON.stringify(archive,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download='qm-backup.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(error){toast(error.message,true);}};

