import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,enqueue,claim,settleTurn,configure,normalizeConfig} from '../src/queue.mjs';
import {host,flush,find} from './helpers.mjs';
test('automatic retry defaults on and preserves an explicitly disabled setting',()=>{
 assert.equal(initialState('new').config.autoResumeInterrupted,true);
 assert.equal(normalizeConfig({}).autoResumeInterrupted,true);
 assert.equal(normalizeConfig({autoResumeInterrupted:false}).autoResumeInterrupted,false);
});
test('interrupted task is requeued for automatic retry when enabled',()=>{
 let s=configure(initialState('x'),{autoResumeInterrupted:true}); s=claim(enqueue(s,['hello']),1000).state;
 s=settleTurn(s,'aborted',2000); assert.equal(s.paused,false); assert.equal(s.pending[0].text,'hello'); assert.equal(claim(s,7000).task.text,'hello');
});
test('a second interruption pauses the queue and retains the interrupted task',()=>{
 let s=claim(enqueue(initialState('x'),['hello','next'], 'back',1000),1000).state;
 s=settleTurn(s,'aborted',2000);
 s=claim(s,7000).state;
 s=settleTurn(s,'aborted',8000);
 assert.equal(s.paused,true);
 assert.equal(s.pauseReason,'interrupted');
 assert.deepEqual(s.pending.map(task=>task.text),['hello','next']);
 assert.equal(claim(s,13000).task,null);
});
test('enabled setting resubmits the interrupted prompt after the timer',async()=>{
 const h=await host(); let timer;
 h.tools.clock.after=(ms,fn)=>{if(ms===5000)timer=fn;return {cancel(){}}};
 await h.cmd('pause'); await h.cmd('');
 let pane=await h.emit('ui.render',{component:'Pane',surface:'desktop',props:{bodyColumns:48}},{component:'Pane',requestId:'qm'});
 await find(pane,'qm-details').onPress();
 pane=await h.emit('ui.render',{component:'Pane',surface:'desktop',props:{bodyColumns:48}},{component:'Pane',requestId:'qm'});
 await find(pane,'qm-settings-save').onPress();
 await h.cmd('add hello'); await h.cmd('resume'); await flush();
 assert.equal(h.sent.length,1); await h.emit('turn.start',{turnId:'one'});
 await h.emit('turn.complete',{turnId:'one',isAborted:true}); await flush();
 assert.equal(typeof timer,'function'); h.tools.clock.now=async()=>6000; timer(); await flush();
 assert.equal(h.sent.length,2); assert.equal(h.sent[1].text,'hello');
});
test('manual pause and disabled setting keep interrupted work paused',()=>{
 for(const enabled of [false,true]){
  let s=configure(initialState('x'),{autoResumeInterrupted:enabled});
  s=claim(enqueue(s,['hello']),1000).state;
  if(enabled)s={...s,paused:true,pauseReason:'user'};
  s=settleTurn(s,'aborted',2000);
  assert.equal(s.paused,true); assert.equal(s.pending[0].text,'hello');
 }
});
