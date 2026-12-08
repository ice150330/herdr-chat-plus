import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
const load=async path=>import('data:text/javascript;base64,'+Buffer.from(readFileSync(new URL(path,import.meta.url),'utf8')).toString('base64'));
const {collectionPosition}=await load('../mods/chat-preview/collection.js');
const {sidebarVisible,hoverGeometry}=await load('../mods/chat/hover-diff.js');
const files=[{path:'one.js',diff:'-a\n+b'},{path:'two.js',diff:'+c'},{path:'three.js',diff:'+d'}];
test('the current filename remains pinned until the next file header pushes it out',()=>{
 assert.equal(collectionPosition(files,[300,400,500],0,200).index,0);
 const pushing=collectionPosition(files,[300,400,500],280,200);
 assert.equal(pushing.index,0);assert.equal(pushing.headerTop,-24);
 const next=collectionPosition(files,[300,400,500],300,200);
 assert.equal(next.index,1);assert.equal(next.headerTop,0);
 const third=collectionPosition(files,[300,400,500],700,200);
 assert.equal(third.index,2);assert.equal(third.headerTop,0);
});
test('diff scrolling clamps at both ends and accounts for measured section heights',()=>{
 assert.equal(collectionPosition(files,[300,400,500],-30,200).offset,0);
 assert.equal(collectionPosition(files,[300,400,500],9000,200).offset,1000);
 assert.equal(collectionPosition(files,[300,400,500],200,2000).offset,0);
 const estimated=collectionPosition(files,[],0,200);assert(estimated.total>0);
 assert.equal(collectionPosition(files,[300,400,500],0,200).total,1200);
});
test('hover diff pins below upper rows, above lower rows and stays narrower than the card',()=>{
 const viewport={y:100,height:700};
 const upper=hoverGeometry({y:180,height:30},viewport,700);
 assert.equal(upper.anchor,'top_left');assert.equal(upper.width,676);
 const lower=hoverGeometry({y:700,height:30},viewport,700);
 assert.equal(lower.anchor,'bottom_left');assert.equal(lower.width,676);assert(lower.height<=360);
});
test('a visible right sidebar suppresses hover previews regardless of its selected page',()=>{
 assert.equal(sidebarVisible({id:'root',children:[{id:'panel',hidden:true}]}),false);
 assert.equal(sidebarVisible({id:'root',children:[{id:'panel',hidden:false}]}),true);
 assert.equal(sidebarVisible({id:'root'}),false);
});

test('changeBlock hides all file rows by default and expands on heading click',async()=>{
 const {runInNewContext}=await import('node:vm');
 const mainSource=readFileSync(new URL('../mods/chat/main.js',import.meta.url),'utf8');
 const start=mainSource.indexOf('  changeBlock(');
 const end=mainSource.indexOf('\n  shellDetails(');
 const part=mainSource.slice(start,end);
 const elements=new Map();
 function el(){
  const node={nodeId:null,click:null};
  const proxy=new Proxy(node,{
   get(target,prop){
    if(prop in target) return target[prop];
    return (...args)=>{
     if(prop==='id'){target.nodeId=args[0];elements.set(args[0],target);}
     if(prop==='on_click') target.click=args[0];
     if(prop==='when'&&args[0]) args[1](proxy);
     return proxy;
    };
   },
  });
  return proxy;
 }
 const ChatProto=runInNewContext(`class X {\n${part}\n}\nX.prototype`,{
  div:el,v_flex:el,h_flex:el,svg:el,
  unzoom:(v)=>v,
  settings:()=>({dark:true}),
  cachedChangeOverview:(list)=>({added:12,removed:3,labels:list.map((f)=>f.path)}),
 });
 const opened=[];
 const view={
  __proto__:ChatProto,
  open:new Set(),
  changeHover:(_id,trigger)=>trigger,
  toggleCard(key){this.open.has(key)?this.open.delete(key):this.open.add(key);},
  openChanges(entry){opened.push(entry.key);},
 };
 const entry={
  key:'ch-1',
  files:[
   {path:'a.js',added:5,removed:1},
   {path:'b.js',added:4,removed:1},
   {path:'c.js',added:3,removed:1},
  ],
 };
 const theme={chrome:'#222',border:'#333',input:'#444',hover:'#555',muted:'#888',dim:'#777',foreground:'#fff',accent:'#0af',done:'#0f0',ansi1:'#f00'};

 // Default collapsed: 0 file rows shown.
 elements.clear();
 view.changeBlock(entry,theme);
 assert.ok(elements.has('change-heading-ch-1'));
 assert.ok(!elements.has('file-ch-1-0'),'must show 0 file rows by default');
 assert.ok(!elements.has('file-ch-1-1'));
 assert.ok(!elements.has('file-ch-1-2'));

 // Clicking heading expands all file rows.
 elements.get('change-heading-ch-1').click({},{notify(){}});
 elements.clear();
 view.changeBlock(entry,theme);
 assert.ok(elements.has('file-ch-1-0'));
 assert.ok(elements.has('file-ch-1-1'));
 assert.ok(elements.has('file-ch-1-2'));

 // Clicking View changes calls openChanges with stop_propagation.
 let stopped=false;
 elements.get('diff-toggle-ch-1').click({},{stop_propagation(){stopped=true;}});
 assert.equal(stopped,true);
 assert.deepEqual(opened,['ch-1']);
});
