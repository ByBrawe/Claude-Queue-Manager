// Pure, dependency-free queue state machine. Claude prompts are dispatched by the mod only.
export const MAX_BATCH = 200;
export const MAX_PENDING = 500;
export const VERSION = 3;
export const MAX_HISTORY = 250;
const MAX_DONE = 20;
const MAX_UNDO = 10;

export const DEFAULT_CONFIG = Object.freeze({
  verify: 'off', model: 'haiku', retries: 0, retryDelayMs: 0,
  timeoutMs: 0, contextPercent: 0, onFail: 'pause', autoResumeInterrupted: true
});
const STAT_KEYS = ['success', 'failure', 'timeout', 'unknown', 'skipped', 'interrupted', 'retried', 'durationMs'];
export const initialStats = () => Object.fromEntries(STAT_KEYS.map(k => [k, 0]));
const validTask = task => task && Number.isSafeInteger(task.id) && task.id > 0 && typeof task.text === 'string';
const whenOf = task => ['always', 'success', 'failure'].includes(task?.when) ? task.when : 'always';
export function normalizeConfig(raw) {
  const cfg = { ...DEFAULT_CONFIG };
  if (!raw || typeof raw !== 'object') return cfg;
  if (['off', 'marker', 'ai'].includes(raw.verify)) cfg.verify = raw.verify;
  if (typeof raw.model === 'string' && /^[a-z0-9._-]{1,100}$/i.test(raw.model)) cfg.model = raw.model;
  if (Number.isInteger(raw.retries) && raw.retries >= 0 && raw.retries <= 5) cfg.retries = raw.retries;
  if (Number.isInteger(raw.retryDelayMs) && raw.retryDelayMs >= 0 && raw.retryDelayMs <= 600000) cfg.retryDelayMs = raw.retryDelayMs;
  if (Number.isInteger(raw.timeoutMs) && raw.timeoutMs >= 0 && raw.timeoutMs <= 86400000) cfg.timeoutMs = raw.timeoutMs;
  if (Number.isInteger(raw.contextPercent) && raw.contextPercent >= 0 && raw.contextPercent <= 99) cfg.contextPercent = raw.contextPercent;
  if (['pause', 'continue'].includes(raw.onFail)) cfg.onFail = raw.onFail;
  if (typeof raw.autoResumeInterrupted === 'boolean') cfg.autoResumeInterrupted = raw.autoResumeInterrupted;
  return cfg;
}

export function initialState(sessionId, now = Date.now()) {
  return {
    version: VERSION, sessionId, pending: [], running: null, done: [], history: [],
    nextId: 1, paused: false, busy: false, undo: [], redo: [], updatedAt: now,
    config: { ...DEFAULT_CONFIG }, stats: initialStats(), lastOutcome: null,
    context: null, pauseReason: null, transferredTo: null, recoverable: false, singleRun:null
  };
}

export function normalizeState(raw, sessionId, now = Date.now()) {
  const state = initialState(sessionId, now);
  if (!raw || typeof raw !== 'object' || ![1, 2, VERSION].includes(raw.version)) return state;
  const pending = Array.isArray(raw.pending) ? raw.pending.filter(validTask).slice(0, MAX_PENDING) : [];
  state.pending = pending.map(t => ({ ...t, when: whenOf(t), attempts: Math.max(0, Math.min(100, Number(t.attempts) || 0)) }));
  state.done = Array.isArray(raw.done) ? raw.done.filter(validTask).slice(0, MAX_DONE) : [];
  state.history = Array.isArray(raw.history) ? raw.history.filter(validTask).slice(0, MAX_HISTORY)
    : [...state.done];
  state.running = validTask(raw.running) ? { ...raw.running, when: whenOf(raw.running), attempts: Math.max(1, Number(raw.running.attempts) || 1) } : null;
  if(Number.isSafeInteger(raw.singleRun?.taskId)&&state.pending.some(t=>t.id===raw.singleRun.taskId)){
    state.singleRun={taskId:raw.singleRun.taskId,waitForId:Number.isSafeInteger(raw.singleRun.waitForId)?raw.singleRun.waitForId:null};
  }
  state.paused = raw.paused === true || Boolean(state.running) || Boolean(raw.singleRun); // Reloaded work requires review.
  state.recoverable = Boolean(state.running);
  state.busy = Boolean(state.running);
  // Old snapshots did not retire started IDs. Their safety cannot be inferred
  // from the bounded history, so migrate the work but discard old undo entries.
  state.undo = raw.version === VERSION && Array.isArray(raw.undo) ? raw.undo.slice(0, MAX_UNDO) : [];
  state.redo = raw.version === VERSION && Array.isArray(raw.redo) ? raw.redo.slice(0, MAX_UNDO) : [];
  state.config = normalizeConfig(raw.config);
  state.stats = { ...initialStats() };
  for (const key of STAT_KEYS) if (Number.isFinite(raw.stats?.[key]) && raw.stats[key] >= 0) state.stats[key] = raw.stats[key];
  state.lastOutcome = ['success', 'failure', 'unknown'].includes(raw.lastOutcome) ? raw.lastOutcome : null;
  state.context = normalizeUsage(raw.context);
  state.pauseReason = typeof raw.pauseReason === 'string' ? raw.pauseReason : state.running ? 'recovery' : null;
  state.transferredTo = typeof raw.transferredTo === 'string' ? raw.transferredTo : null;
  state.nextId = Math.max(1, Number(raw.nextId) || 1,
    ...[...state.pending, ...state.done, ...state.history, state.running].filter(Boolean).map(item => item.id + 1));
  state.updatedAt = now;
  return state;
}

export function normalizeUsage(input) {
  const x = input?.context && typeof input.context === 'object' ? input.context : input;
  if (!x || typeof x !== 'object') return null;
  // Missing/null host readings are unknown, never a fabricated zero percent.
  const tokens = x.tokens, window = x.window;
  if (!Number.isFinite(tokens) || tokens < 0 || !Number.isFinite(window) || window <= 0) return null;
  return { tokens: Math.round(tokens), window: Math.round(window),
    percent: Math.max(0, Math.min(100, Math.round(tokens / window * 1000) / 10)) };
}

function snapshot(state, next) {
  const undo = [{ pending: state.pending, paused: state.paused }, ...state.undo].slice(0, MAX_UNDO);
  return { ...next, undo, redo: [] };
}
export function enqueue(state, texts, where = 'end', now = Date.now(), when = 'always') {
  if (!Array.isArray(texts) || texts.length < 1 || texts.length > MAX_BATCH) throw new Error(`Provide 1-${MAX_BATCH} non-empty tasks`);
  if (!['always', 'success', 'failure'].includes(when)) throw new Error('Condition must be always, success or failure');
  const cleaned = texts.map(text => String(text ?? '').trim());
  if (cleaned.some(text => !text || text.length > 20000)) throw new Error('Tasks must be non-empty and at most 20000 characters');
  if (state.pending.length + cleaned.length > MAX_PENDING) throw new Error(`Queue limit: ${MAX_PENDING} pending tasks`);
  const created = cleaned.map((text, i) => ({ id: state.nextId + i, text, when, attempts: 0, createdAt: now }));
  const pending = where === 'front' ? [...created, ...state.pending] : [...state.pending, ...created];
  return snapshot(state, { ...state, pending, nextId: state.nextId + created.length, updatedAt: now });
}
export function remove(state, position) {
  if (!Number.isInteger(position) || position < 1 || position > state.pending.length) throw new Error('No task at that position');
  return snapshot(state, { ...state, pending: state.pending.filter((_, i) => i !== position - 1) });
}
export function move(state, from, to) {
  const n = state.pending.length;
  if (![from, to].every(Number.isInteger) || from < 1 || to < 1 || from > n || to > n) throw new Error('Invalid task position');
  if (from === to) return state;
  const pending = state.pending.slice();
  pending.splice(to - 1, 0, ...pending.splice(from - 1, 1));
  return snapshot(state, { ...state, pending });
}
export function edit(state, position, text) {
  const value = String(text ?? '').trim();
  if (!value || value.length > 20000) throw new Error('Task text must contain 1-20000 characters');
  if (!Number.isInteger(position) || position < 1 || position > state.pending.length) throw new Error('No task at that position');
  return snapshot(state, { ...state, pending: state.pending.map((t, i) => i === position - 1 ? { ...t, text: value } : t) });
}
export function clear(state) {
  if (!state.pending.length) return state;
  return snapshot(state, { ...state, pending: [] });
}
export function undo(state) {
  if (!state.undo.length) throw new Error('Nothing to undo');
  const [previous, ...rest] = state.undo;
  const started = new Set([...state.history, ...state.done, state.running].filter(Boolean).map(t => t.id));
  return { ...state, pending: previous.pending.filter(t => !started.has(t.id)), paused: previous.paused, undo: rest,
    redo: [{pending:state.pending,paused:state.paused},...(state.redo||[])].slice(0,MAX_UNDO) };
}
export function redo(state) {
  if (!state.redo?.length) throw new Error('Nothing to redo');
  const [entry,...rest]=state.redo;
  const started=new Set([...state.history,...state.done,state.running].filter(Boolean).map(t=>t.id));
  return {...state,pending:entry.pending.filter(t=>!started.has(t.id)),paused:true,pauseReason:'user',
    undo:[{pending:state.pending,paused:state.paused},...state.undo].slice(0,MAX_UNDO),redo:rest};
}
function archive(state, record) {
  return { ...state, done: [record, ...state.done].slice(0, MAX_DONE),
    history: [record, ...state.history].slice(0, MAX_HISTORY),
    undo: retireUndo(state.undo, record.id), redo: retireUndo(state.redo||[],record.id) };
}
// A started/skipped ID must never reappear through an old edit snapshot,
// even after the bounded outcome history has forgotten it.
function retireUndo(entries, id) {
  return entries.map(entry => ({ ...entry, pending: entry.pending.filter(task => task.id !== id) }));
}
export function canStart(state,now=Date.now()) {
  const candidate=state.singleRun?state.pending.find(t=>t.id===state.singleRun.waitForId)??state.pending.find(t=>t.id===state.singleRun.taskId):state.pending[0];
  return !state.transferredTo&&!state.paused&&!state.busy&&!state.running&&Boolean(candidate)&&!(candidate.notBefore>now);
}

export function runOne(state,taskId) {
  if(state.recoverable||state.transferredTo)throw new Error('recoveryState');
  if(state.singleRun||state.running?.singleOnce)throw new Error('singleBusy');
  if(!Number.isSafeInteger(taskId)||!state.pending.some(t=>t.id===taskId))throw new Error('singleMissing');
  const task=state.pending.find(t=>t.id===taskId);
  return {...state,pending:[task,...state.pending.filter(t=>t.id!==taskId)],singleRun:{taskId,waitForId:state.running?.id??null},paused:false,pauseReason:null};
}
export function cancelOne(state) {
  if(!state.singleRun)throw new Error('singleMissing');
  const pending=state.pending.map(task=>{if(task.id!==state.singleRun.taskId)return task;const {singleOnce,...rest}=task;return rest;});
  return {...state,pending,singleRun:null,paused:true,pauseReason:'user'};
}

// A conditional task is evaluated against the last EXECUTED task's result.
// Skipped tasks do not replace that result, so adjacent success/failure branches work.
export function claim(state, now = Date.now()) {
  if (state.paused || state.busy || state.running || state.transferredTo) return { state, task: null };
  let next = state;
  if(next.singleRun){
    const target=next.pending.find(t=>t.id===next.singleRun.taskId);
    if(!target)return {state:{...next,singleRun:null,paused:true,pauseReason:'single-task-cancelled'},task:null};
    // Finish retries of the task that was already running before the manual request.
    const predecessor=next.pending.find(t=>t.id===next.singleRun.waitForId);
    const first=predecessor??target;
    next={...next,pending:[first,...next.pending.filter(t=>t.id!==first.id)]};
  }
  while (next.pending.length) {
    const [candidate, ...rest] = next.pending;
    const single=next.singleRun?.taskId===candidate.id;
    if (whenOf(candidate) !== 'always' && whenOf(candidate) !== next.lastOutcome) {
      const skipped = { ...candidate, status: 'skipped', finishedAt: now, reason: `condition:${whenOf(candidate)}` };
      next = archive({ ...next, pending: rest, stats: { ...next.stats, skipped: next.stats.skipped + 1 } }, skipped);
      if(single)return {state:{...next,singleRun:null,paused:true,pauseReason:'single-task-skipped'},task:null};
      continue;
    }
    if (candidate.notBefore > now) return { state: next, task: null, waitMs: candidate.notBefore - now };
    const running = { ...candidate, attempts: (candidate.attempts || 0) + 1, startedAt: now,
      ...(single?{singleOnce:true}:{}),
      contextAtStart: next.context ? { ...next.context } : null };
    next = { ...next, pending: rest, running, busy: true, updatedAt: now, recoverable: false,
      singleRun:single?null:next.singleRun,
      undo: retireUndo(next.undo, running.id), redo: retireUndo(next.redo||[],running.id) };
    return { state: next, task: running };
  }
  return { state: { ...next, updatedAt: now }, task: null };
}

export function settleTurn(state, outcome, now = Date.now(), details = {}) {
  if (!state.running) return { ...state, busy: false, updatedAt: now };
  const status = ['success','failure','timeout','unknown','aborted'].includes(outcome) ? outcome : 'unknown';
  const running = state.running;
  const durationMs = Math.max(0, Number.isFinite(details.durationMs) ? details.durationMs : now - (running.startedAt || now));
  const base = { ...state, running: null, busy: false, updatedAt: now, recoverable: false };
  if (status === 'aborted') {
    const { startedAt, contextAtStart, notBefore, ...task } = running;
    // Only the first execution can retry an interruption automatically.
    // The persisted attempt count also caps queues saved by older versions.
    const retry = state.config.autoResumeInterrupted && !state.paused && running.attempts === 1;
    return { ...base, pending: [{ ...task, ...(retry ? {notBefore: now + 5000} : {}) }, ...state.pending], paused: !retry,
      singleRun:running.singleOnce?{taskId:running.id,waitForId:null}:state.singleRun,
      pauseReason: retry ? null : (state.paused ? state.pauseReason : 'interrupted'), stats: { ...state.stats, interrupted: state.stats.interrupted + 1 } };
  }
  if (['failure','timeout'].includes(status) && running.attempts <= state.config.retries) {
    const { startedAt, contextAtStart, ...task } = running;
    return { ...base, pending: [{ ...task, notBefore: now + state.config.retryDelayMs }, ...state.pending],
      singleRun:running.singleOnce?{taskId:running.id,waitForId:null}:state.singleRun,
      stats: { ...state.stats, retried: state.stats.retried + 1 }, pauseReason: state.paused ? state.pauseReason : null };
  }
  const record = { ...running, status, durationMs, finishedAt: now,
    reason: typeof details.reason === 'string' ? details.reason.slice(0, 300) : null,
    contextAtEnd: state.context ? { ...state.context } : null };
  const stats = { ...state.stats, [status]: state.stats[status] + 1,
    durationMs: state.stats.durationMs + durationMs };
  const singleRun=state.singleRun?.waitForId===running.id?{...state.singleRun,waitForId:null}:base.singleRun;
  const resolved = archive({ ...base, stats, singleRun, lastOutcome: status === 'success' ? 'success' : status === 'unknown' ? 'unknown' : 'failure' }, record);
  if (state.paused) return { ...resolved, paused: true, pauseReason: state.pauseReason };
  if(running.singleOnce)return {...resolved,singleRun:null,paused:true,pauseReason:status==='success'?'single-task-complete':status==='unknown'?'verify-unknown':status};
  if (status === 'success') return { ...resolved, pauseReason: null };
  return { ...resolved, paused: status === 'unknown' || state.config.onFail === 'pause',
    pauseReason: status === 'unknown' ? 'verify-unknown' : state.config.onFail === 'pause' ? status : null };
}

// Preserve backwards compatibility with callers that only know completion boolean.
export function completeTurn(state, successful, now = Date.now()) {
  return settleTurn(state, successful ? 'success' : 'aborted', now);
}
export function recordContext(state, usage) {
  const context = normalizeUsage(usage);
  if (!context) return state;
  const threshold = state.config.contextPercent;
  const exceeded = threshold > 0 && context.percent >= threshold;
  return { ...state, context, paused: state.paused || exceeded,
    pauseReason: exceeded ? `context:${threshold}` : state.pauseReason };
}
export function configure(state, updates) {
  const next = normalizeConfig({ ...state.config, ...updates });
  for (const key of Object.keys(updates)) if (JSON.stringify(next[key]) !== JSON.stringify(updates[key])) throw new Error(`Invalid ${key} setting`);
  return { ...state, config: next };
}
export function statsText(state) {
  const s = state.stats;
  const total = s.success + s.failure + s.timeout + s.unknown;
  const avg = total ? Math.round(s.durationMs / total / 1000) : 0;
  const u = state.context;
  return `QM stats (this session): ${total} finished; ${s.success} success, ${s.failure} failure, ${s.timeout} timeout, ${s.unknown} unverified; ${s.skipped} skipped, ${s.retried} retries, ${s.interrupted} interruptions; avg ${avg}s/finished turn. Context: ${u ? `${u.tokens}/${u.window} (${u.percent}%)` : 'unavailable'}.`;
}
export function retryLast(state, now = Date.now()) {
  const record = state.history.find(t => ['failure','timeout','unknown'].includes(t.status));
  if (!record) throw new Error('No failed/unknown task in recent history');
  const next = enqueue(state, [record.text], 'front', now, record.when || 'always');
  return { ...next, paused: true, pauseReason: 'manual-retry' };
}
export function rejectSubmission(state, taskId) {
  if (state.running?.id !== taskId) return state;
  const { startedAt, contextAtStart, notBefore, ...task } = state.running;
  return { ...state, running: null, pending: [task, ...state.pending], paused: true,
    singleRun:state.running.singleOnce?{taskId:taskId,waitForId:null}:state.singleRun,
    pauseReason: 'submit-rejected', busy: false };
}
export function recover(state) {
  if (!state.running) throw new Error('No in-flight task to recover');
  if (!state.recoverable) throw new Error('Task is still live. Recover is only for an orphaned task after restarting its session.');
  const { startedAt, contextAtStart, notBefore, ...task } = state.running;
  return { ...state, running: null, busy: false, recoverable: false, paused: true,
    singleRun:state.running.singleOnce?{taskId:state.running.id,waitForId:null}:state.singleRun,
    pauseReason: 'recovered-needs-review', pending: [task, ...state.pending] };
}
export function removeByIds(state, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.some(id => !Number.isSafeInteger(id))) throw new Error('Select one or more pending tasks');
  const wanted = new Set(ids);
  if (wanted.size !== ids.length || !ids.every(id => state.pending.some(task => task.id === id))) throw new Error('Selection is stale; refresh the queue');
  return snapshot(state, { ...state, pending: state.pending.filter(task => !wanted.has(task.id)) });
}
export function reorderByIds(state, ids) {
  if (!Array.isArray(ids) || ids.length !== state.pending.length || ids.some(id => !Number.isSafeInteger(id))) throw new Error('New order must contain every pending task');
  const byId = new Map(state.pending.map(task => [task.id, task]));
  if (new Set(ids).size !== ids.length || ids.some(id => !byId.has(id))) throw new Error('New order is stale or has duplicate IDs');
  if (ids.every((id, i) => id === state.pending[i].id)) return state;
  return snapshot(state, { ...state, pending: ids.map(id => byId.get(id)) });
}
export function moveSelected(state, ids, placement = 'front') {
  if (!['front','back'].includes(placement)) throw new Error('Invalid group position');
  const wanted = new Set(ids);
  if (!ids.length || ids.length !== wanted.size || ids.some(id => !state.pending.some(t => t.id === id))) throw new Error('Selection is stale; refresh the queue');
  const selected = state.pending.filter(t => wanted.has(t.id)).map(t => t.id);
  const remaining = state.pending.filter(t => !wanted.has(t.id)).map(t => t.id);
  return reorderByIds(state, placement === 'front' ? [...selected, ...remaining] : [...remaining, ...selected]);
}

