import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
const source=readFileSync(new URL('../mods/chat/prompt.js',import.meta.url),'utf8');
const {menuAtBottom,parsePrompt,choose,toggleChoice,matchOptionIndex}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const parseSource=readFileSync(new URL('../mods/chat/parse.js',import.meta.url),'utf8');
const {Transcript,isSyncQuestionTool,parseAsyncQuestions,parseAgyQuestionAnswers,mapCodexQuestionAnswers}=await import('data:text/javascript;base64,'+Buffer.from(parseSource).toString('base64'));
const mainSource=readFileSync(new URL('../mods/chat/main.js',import.meta.url),'utf8');
const screen=`Previous assistant response
Worked for 10m

Approaching rate limits
Switch to gpt-6-luna for lower credit usage?

› 1. Switch to gpt-6-luna          Fast and affordable model for easier tasks.
  2. Keep current model
  3. Keep current model (never show again)   Hide future reminders.

  enter select · esc back`;
test('Codex rate limit prompt is recognized with the shorter enter select / esc back legend',()=>{
 assert.equal(menuAtBottom(screen),'menu');
 const prompt=parsePrompt(screen);assert.equal(prompt.selected,0);assert.equal(prompt.options.length,3);
 assert.ok(prompt.question.startsWith('Approaching rate limits'));assert.ok(!prompt.question.includes('Previous assistant'));
 assert.ok(prompt.options[1].includes('Keep current model'));assert.deepEqual(choose(prompt.selected,1),['down','enter']);
});
test('both old and new menu legends remain supported without treating normal TUI hints as prompts',()=>{
 assert.equal(menuAtBottom(screen.replace('enter select · esc back','Enter to select · Esc to cancel')),'menu');
 assert.equal(menuAtBottom('› Ask anything\nWorking · esc to interrupt\n← for agents · ? for shortcuts'),null);
 assert.equal(menuAtBottom('↑/↓ to navigate · Enter to confirm'),'menu');
});
test('multi-select checkbox prompts expose checked flags and toggleChoice sends space',()=>{
 const multi=`Pick features to enable
❯ 1. [x] Fast mode
  2. [ ] Audit logging
  3. Type something else
  Enter to confirm · Space to toggle`;
 const q=parsePrompt(multi);
 assert.equal(q.multi,true);
 assert.deepEqual(q.checked,[true,false,false]);
 assert.deepEqual(q.boxes,[true,true,false]);
 assert.deepEqual(q.options,['Fast mode','Audit logging','Type something else']);
 assert.deepEqual(toggleChoice(0,1),['down','space']);
});
test('Codex command approval strips preceding transcript and table scrollback and separates fields',()=>{
 const approval=`› 你知道怎么增强小米音箱的AI chat吗
───────────────────────── MiGPT ──────────
Worked for 26s · 20:06

› xiaogpt 也不用刷机吧

• 对，xiaogpt 不用刷机。它运行在电脑、NAS 等设备上。

  Would you like to run the following command?

  Environment: local
  Reason: 可以允许我通过 SSH 连接 t18，检查环境并部署 xiaogpt 吗？

  $ ssh -o BatchMode=yes -o ConnectTimeout=8 t18 'uname -a; command -v docker; command -v python3; id; pwd'

› 1. Yes, proceed (y)
  2. Yes, and don't ask again for commands that start with \`ssh -o BatchMode=yes\`
  3. No, and tell Codex what to do differently (esc)`;
 const q=parsePrompt(approval);
 assert.ok(q.question.startsWith('Would you like to run the following command?'));
 assert.ok(!q.question.includes('小米音箱'));
 assert.ok(!q.question.includes('Worked for 26s'));
 assert.ok(!q.question.includes('xiaogpt 不用刷机'));
 assert.deepEqual(q.question.split('\n\n'),[
  'Would you like to run the following command?',
  'Environment: local',
  'Reason: 可以允许我通过 SSH 连接 t18，检查环境并部署 xiaogpt 吗？',
  "$ ssh -o BatchMode=yes -o ConnectTimeout=8 t18 'uname -a; command -v docker; command -v python3; id; pwd'",
 ]);
 assert.equal(q.selected,0);
 assert.equal(q.options.length,3);
});

test('box-framed prompts with triangle/arrow cursors, Chinese hints, and matchOptionIndex work cleanly',()=>{
 const boxed=`┌──────────────────────────────────────────┐
│ 请选择数据库方案                          │
│ ▸ 1. PostgreSQL   推荐用于生产环境        │
│   2. SQLite       本地轻量开发            │
│   3. Other                                │
│ ↑/↓ 选择 · 回车确认 · Esc 取消            │
└──────────────────────────────────────────┘`;
 assert.equal(menuAtBottom(boxed),'menu');
 const q=parsePrompt(boxed);
 assert.equal(q.selected,0);
 assert.equal(q.options.length,3);
 assert.ok(q.question.includes('请选择数据库方案'));
 assert.equal(matchOptionIndex(q.options,'PostgreSQL',0),0);
 assert.equal(matchOptionIndex(q.options,'SQLite',1),1);
 assert.equal(matchOptionIndex(q.options,'SQLite',0),1);
 assert.equal(matchOptionIndex(q.options,'Unmatched label',2),2);
});

test('sync interactive question tools set interactive flag while async question tools stay non-interactive',()=>{
 assert.equal(isSyncQuestionTool('ask_question'),true);
 assert.equal(isSyncQuestionTool('request_user_input'),true);
 assert.equal(isSyncQuestionTool('request_user_input_async'),false);

 const multiQs=parseAsyncQuestions('ask_question',{
  questions:[{question:'Pick modules',is_multi_select:true,options:['Auth','Billing']}],
 });
 assert.equal(multiQs[0].multi,true);

 const t=new Transcript('agy');
 t.feed(JSON.stringify({
  type:'PLANNER_RESPONSE',
  step_index:1,
  tool_calls:[{id:'ask-1',name:'ask_question',args:{questions:[{question:'Choose DB',options:['Postgres','SQLite']}]}}],
 }));
 assert.equal(t.entries[0].kind,'question');
 assert.equal(t.entries[0].interactive,true);

 const tc=new Transcript('codex');
 tc.feed(JSON.stringify({
  type:'response_item',
  payload:{type:'function_call',name:'request_user_input_async',call_id:'async-1',arguments:JSON.stringify({questions:[{question:'Host?',options:[{label:'local'}]}]})},
 }));
 assert.equal(tc.entries[0].kind,'question');
 assert.equal(tc.entries[0].interactive,undefined);
});

const slicePromptMethods=(hc,sleep)=>{
 const part=mainSource.slice(mainSource.indexOf('  hasOpenInteractiveQuestion('),mainSource.indexOf('\n  questionCard('));
 const Cls=Function('hc','sleep','parsePrompt','choose','toggleChoice','menuAtBottom','matchOptionIndex','ASK_FIRST',`return class { ${part} }`)(hc,sleep,parsePrompt,choose,toggleChoice,menuAtBottom,matchOptionIndex,'Answer the question below first.');
 const proto=Cls.prototype;
 const out={};
 for(const k of Object.getOwnPropertyNames(proto)) if(k!=='constructor') out[k]=proto[k];
 return out;
};

test('sendPromptKeys paces navigation keys, blocks duplicate clicks, and refreshes multi-select / Q2 screens',async()=>{
 const events=[];
 let currentScreen=`Question 1 of 2
❯ 1. [ ] Alpha
  2. [ ] Beta
  Enter to confirm · Space to toggle`;
 const hc=async(args)=>{
  events.push(args);
  if(args[0]==='read') return {code:0,stdout:currentScreen};
  return {code:0,stdout:''};
 };
 const sleep=async(_cx,ms)=>{events.push(['sleep',ms]);};
 const methods=slicePromptMethods(hc,sleep);
 const tasks=[];
 const cx={notify(){},spawn(fn){tasks.push(()=>fn(cx));}};
 const chat={
  ...methods,
  term:'t1',
  screen:currentScreen,
  screenSeq:0,
  idleAsk:'menu',
  promptBusy:false,
  t:{pendingQuestion:{kind:'question',interactive:true,answered:false,closed:false},entries:[]},
  terminal:()=>({status:'working'}),
  syncAsking(){},
 };

 // Toggle option 2 -> paced ["down", sleep(35), "space"], then refresh reads updated checkbox.
 currentScreen=`Question 1 of 2
  1. [ ] Alpha
❯ 2. [x] Beta
  Enter to confirm · Space to toggle`;
 assert.equal(chat.sendPromptKeys(toggleChoice(0,1),cx),true);
 // Duplicate click while busy is ignored.
 assert.equal(chat.sendPromptKeys(['enter'],cx),false);
 assert.equal(tasks.length,1);
 await tasks.shift()();
 assert.deepEqual(events,[
  ['keys','t1','down'],
  ['sleep',35],
  ['keys','t1','space'],
  ['sleep',220],
  ['read','t1','--lines','40'],
 ]);
 assert.equal(chat.promptBusy,false);
 const updated=parsePrompt(chat.screen);
 assert.deepEqual(updated.checked,[false,true]);

 // Submitting advances to Q2, keeping promptBox open.
 events.length=0;
 currentScreen=`Question 2 of 2
❯ 1. Deploy now
  2. Skip
  Enter to select · Esc to cancel`;
 assert.equal(chat.sendPromptKeys(['enter'],cx),true);
 await tasks.shift()();
 assert.equal(chat.idleAsk,'menu');
 assert.ok(chat.screen.includes('Question 2 of 2'));

 // Answering Q2 closes the dialog cleanly.
 currentScreen='Working...';
 chat.t.pendingQuestion.answered=true;
 assert.equal(chat.sendPromptKeys(['enter'],cx),true);
 await tasks.shift()();
 assert.equal(chat.screen,null);
 assert.equal(chat.idleAsk,null);
});

test('answerQuestionCard drives live TUI keys for interactive questions instead of enqueuing raw outbox text',async()=>{
 const events=[];
 let outboxCalled=false;
 let screen=`Pick database
❯ 1. PostgreSQL
  2. SQLite
  Enter to select · Esc to cancel`;
 const hc=async(args)=>{
  events.push(args);
  if(args[0]==='read') return {code:0,stdout:screen};
  return {code:0,stdout:''};
 };
 const sleep=async(_cx,ms)=>{events.push(['sleep',ms]);};
 const methods=slicePromptMethods(hc,sleep);
 const tasks=[];
 const cx={notify(){},spawn(fn){tasks.push(()=>fn(cx));}};
 const entry={
  kind:'question',
  id:'ask-1',
  interactive:true,
  answered:false,
  closed:false,
  questions:[{question:'Pick database',options:[{label:'PostgreSQL'},{label:'SQLite'}]}],
 };
 const chat={
  ...methods,
  term:'t1',
  screen:null,
  screenSeq:0,
  idleAsk:null,
  promptBusy:false,
  t:{pendingQuestion:entry,entries:[entry],answerQuestion(ans){entry.answered=true;entry.answer=ans;}},
  terminal:()=>({status:'working'}),
  queueContext:()=>({scope:'agy:1'}),
  outbox:{enqueue(){outboxCalled=true;return null;}},
  saveOutbox(){},
  pumpOutbox(){},
  syncAsking(){},
 };

 // Click option 2 ("SQLite"): reads live TUI screen, navigates down+enter, never touches outbox.
 chat.answerQuestionCard(entry,'SQLite',cx,1);
 assert.equal(tasks.length,1);
 await tasks.shift()();
 assert.equal(outboxCalled,false);
 assert.equal(entry.answered,true);
 assert.equal(entry.answer,'SQLite');
 assert.deepEqual(events.slice(0,4),[
  ['read','t1','--lines','40'],
  ['keys','t1','down'],
  ['sleep',35],
  ['keys','t1','enter'],
 ]);
});

test('parseAgyQuestionAnswers and mapCodexQuestionAnswers map per-question answers accurately',()=>{
 const agyQs=[
  {id:null,header:'',question:'信息架构（Tab 划分）倾向哪种收口方式？',options:[]},
  {id:null,header:'',question:'从候选生成规则时，默认走哪种路径更顺手？',options:[]},
 ];
 const agyRes=parseAgyQuestionAnswers(
  'Q1: 信息架构\nA1: (Recommended) 3 个 Tab\nQ2: 生成路径\nA2: (Recommended) 主按钮「生成草案」',
  agyQs,
 );
 assert.deepEqual(agyRes.answers,['(Recommended) 3 个 Tab','(Recommended) 主按钮「生成草案」']);
 assert.equal(agyRes.summary,'(Recommended) 3 个 Tab, (Recommended) 主按钮「生成草案」');

 const codexQs=[
  {id:'q_env',header:'Env',question:'Target environment?',options:[]},
  {id:'q_mode',header:'Mode',question:'Deploy mode?',options:[]},
 ];
 // Out-of-order keys in Codex function_call_output must still map to the matching question index.
 const codexRes=mapCodexQuestionAnswers({
  q_mode:{answers:['canary']},
  q_env:{answers:['production']},
 },codexQs);
 assert.deepEqual(codexRes.answers,['production','canary']);
 assert.equal(codexRes.summary,'production, canary');

 // End-to-end Agy Transcript: optimistic click answer is overwritten by authoritative GENERIC output.
 const t=new Transcript('agy');
 t.feed(JSON.stringify({
  step_index:1,type:'PLANNER_RESPONSE',status:'DONE',
  tool_calls:[{id:'ask-m1',name:'ask_question',args:{questions:JSON.stringify([
   {question:'First Q?',options:['Opt A','Opt B']},
   {question:'Second Q?',options:['Opt X','Opt Y']},
  ])}}],
 }));
 t.answerQuestion('stale optimistic', 'ask-m1', ['stale optimistic'], false);
 t.feed(JSON.stringify({
  step_index:2,type:'GENERIC',status:'DONE',
  content:'Created At: 2026-12-07T10:00:00Z\nCompleted At: 2026-12-07T10:00:10Z\nA1: Opt B\nA2: Opt Y',
 }));
 const qEntry=t.entries.find((e)=>e.kind==='question');
 assert.equal(qEntry.answered,true);
 assert.deepEqual(qEntry.answers,['Opt B','Opt Y']);
 assert.equal(qEntry.answer,'Opt B, Opt Y');
});

test('answerQuestionCard refuses clicking Q2 while live TUI shows Q1 (even with identical option labels)',async()=>{
 const {runInNewContext}=await import('node:vm');
 const part=mainSource.slice(mainSource.indexOf('  hasOpenInteractiveQuestion('),mainSource.indexOf('\n  questionCard('));
 const events=[];
 const tasks=[];
 const screenQ1=[
  'Enable caching?',
  '❯ 1. Yes',
  '  2. No',
  '↑/↓ navigate · Enter confirm',
 ].join('\n');
 const cx={
  spawn(fn){tasks.push(()=>fn(cx));},
  notify(){events.push(['notify']);},
 };
 const ChatProto=runInNewContext(`class X {\n${part}\n}\nX.prototype`,{
  hc:async(args)=>{events.push(args);return {code:0,stdout:screenQ1};},
  sleep:async(_cx,ms)=>{events.push(['sleep',ms]);},
  parsePrompt,choose,toggleChoice,matchOptionIndex,
  menuAtBottom:()=>'menu',
  terminal:()=>({status:'working'}),
 });
 const entry={
  kind:'question',id:'ask-2q',interactive:true,answered:false,closed:false,answer:null,answers:[],
  questions:[
   {question:'Enable caching?',options:[{label:'Yes'},{label:'No'}]},
   {question:'Enable logging?',options:[{label:'Yes'},{label:'No'}]},
  ],
 };
 const chat={
  __proto__:ChatProto,
  term:'t1',screen:null,screenSeq:0,idleAsk:null,promptBusy:false,error:null,
  t:{pendingQuestion:entry,entries:[entry]},
  terminal:()=>({status:'working'}),
  syncAsking(){},
 };
 // User clicks Q2 ("Enable logging?") option 0 ("Yes") while TUI is still on Q1 ("Enable caching?").
 chat.answerQuestionCard(entry,'Yes',cx,0,1);
 await tasks.shift()();
 assert.equal(events.some((e)=>e[0]==='keys'),false,'must never send keys to Q1 when clicking Q2');
 assert.match(chat.error,/current question/i);
});

test('questionCard renders each per-question answer under its corresponding question',async()=>{
 const {runInNewContext}=await import('node:vm');
 const start=mainSource.indexOf('  questionCard(');
 const end=mainSource.indexOf('\n  // A question on the agent');
 const part=mainSource.slice(start,end);
 const texts=[];
 function el(){
  const node={children:[]};
  const proxy=new Proxy(node,{
   get(target,prop){
    if(prop in target) return target[prop];
    return (...args)=>{
     if(prop==='child'){
      for(const a of args){
       if(typeof a==='string') texts.push(a);
       target.children.push(a);
      }
     }
     return proxy;
    };
   },
  });
  return proxy;
 }
 const ChatProto=runInNewContext(`class X {\n${part}\n}\nX.prototype`,{
  div:el,v_flex:el,h_flex:el,
 });
 const view={
  __proto__:ChatProto,
  markdown:(_id,body)=>{texts.push(body);return el();},
  button:()=>el(),
 };
 view.questionCard({
  key:'e1',answered:true,closed:false,answer:'Opt A, Opt Y',answers:['Opt A','Opt Y'],
  questions:[
   {header:'DB',question:'Pick database?',options:[{label:'Opt A'},{label:'Opt B'}]},
   {header:'Cache',question:'Pick cache?',options:[{label:'Opt X'},{label:'Opt Y'}]},
  ],
 },{raised:'#111',border:'#222',blocked:'#f00',muted:'#888',foreground:'#fff',background:'#000',accent:'#0af'});
 // Verify strict per-question order: Q1 -> Pick database? -> Opt A -> Q2 -> Pick cache? -> Opt Y
 const iQ1=texts.indexOf('Pick database?');
 const iA1=texts.indexOf('Opt A');
 const iQ2=texts.indexOf('Pick cache?');
 const iA2=texts.indexOf('Opt Y');
 assert.ok(iQ1>=0&&iA1>iQ1&&iQ2>iA1&&iA2>iQ2,`expected per-question pairing, got: ${JSON.stringify(texts)}`);
});

test('interactive questions settle automatically when Agy emits a subsequent PLANNER_RESPONSE or Codex completes task',()=>{
 const agy=new Transcript('agy');
 agy.feed(JSON.stringify({
  step_index:1,type:'PLANNER_RESPONSE',status:'DONE',
  tool_calls:[{id:'ask-tui-1',name:'ask_question',args:{questions:JSON.stringify([{question:'Proceed?',options:['Yes','No']}])}}],
 }));
 assert.equal(agy.hasOpenQuestion(),true);
 // User answered/dismissed in TUI and Agy proceeded directly to next PLANNER_RESPONSE.
 agy.feed(JSON.stringify({
  step_index:2,type:'PLANNER_RESPONSE',status:'DONE',
  content:'All done!',
 }));
 assert.equal(agy.hasOpenQuestion(),false);

 const codex=new Transcript('codex');
 codex.feed(JSON.stringify({
  type:'response_item',
  payload:{type:'function_call',name:'request_user_input',call_id:'sync-1',arguments:JSON.stringify({questions:[{id:'q1',question:'Env?',options:[{label:'prod'}]}]})},
 }));
 assert.equal(codex.hasOpenQuestion(),true);
 codex.feed(JSON.stringify({type:'event_msg',payload:{type:'task_complete',turn_id:'t9'}}));
 assert.equal(codex.hasOpenQuestion(),false);
});
