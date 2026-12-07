import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

// Execute the shipped tab-selection logic with Herdr's live data mocked.
const source = readFileSync(new URL("../mods/chat-tabs/main.js", import.meta.url), "utf8")
  .replace(/^import .*;\n/gm, "")
  .replace("export default class Tabs", "class Tabs");

function selection({ address = "t1", label, chatTab, chatMod = "chat" }) {
  const terminal = { address, report: { app: "codex" }, labels: label ? { "chat.tab": label } : {} };
  const agent = { pane: "agent", tab: "work", terminal: address, focused: true };
  const allPanes = [agent, ...(chatTab ? [{ pane: "chat", tab: chatTab, mod: chatMod }] : [])];
  return runInNewContext(source + '\nnew Tabs().chatIn({ id: "work" }, { tabs: tabs })', {
    View: class {}, terminals: () => [terminal], activePage:()=>null,pageMeta:()=>null,findNode:()=>null,presentationPane:()=>null,panes: () => allPanes,
    tabs: [{ id: "work" }, ...(chatTab ? [{ id: chatTab }] : [])],
  });
}

test("offers Move to chat for an agent without a chat label", () => {
  assert.equal(selection({}).agent?.pane, "agent");
});
test("closing the chat tab in another layout leaves Move to chat available", () => {
  const result = selection({ label: "closed" });
  assert.equal(result.agent?.pane, "agent");
  assert.equal(result.back, undefined);
});
test("a surviving tab without a chat pane does not count as a chat", () => {
  const result = selection({ label: "old", chatTab: "old", chatMod: "files" });
  assert.equal(result.agent?.pane, "agent");
  assert.equal(result.back, undefined);
});
test("a live hidden chat offers Back to chat instead of a duplicate", () => {
  const result = selection({ label: "conversation", chatTab: "conversation" });
  assert.equal(result.agent, undefined);
  assert.equal(result.back, "conversation");
});
test("remote labels resolve against machine-qualified pane tab ids", () => {
  const result = selection({ address: "remote/t1", label: "conversation", chatTab: "remote/conversation" });
  assert.equal(result.agent, undefined);
  assert.equal(result.back, "remote/conversation");
});

// Run the same render prelude that reconciles the frame before building UI.
const framePrelude = source.slice(source.indexOf("    const space = spaces().find(p => p.active);"),
  source.indexOf("    // Settled tabs are put away"));
const findSource = source.slice(source.indexOf("function find("), source.indexOf("// Claude Code or Codex"));
function reconcile(paneList, color = "accent") {
  const tree = { id: "root", children: [{ id: "main", content: { pane: {
    border: { width: 1, color: "border" }, focus: { width: 1, color }, lone: true,
  } } }] };
  const calls = [];
  runInNewContext(findSource + "function reconcileFrame(){" + framePrelude + "} reconcileFrame();", {
    spaces: () => [{ active: true, tabs: [{ id: "work", active: true }] }],
    activePage:()=>null,pageMeta:()=>null,findNode:()=>null,presentationPane:()=>null,panes: () => paneList, layout: () => tree,
    run: (command, args) => calls.push({ command, args }),
  });
  return { tree, calls };
}
test("one pane keeps its normal frame while suppressing the focus accent", () => {
  const { tree, calls } = reconcile([{ tab: "work" }]);
  assert.equal(calls[0].args.layout.children[0].content.pane.focus.color, "border");
  assert.equal(calls[0].args.layout.children[0].content.pane.lone, true);
  assert.equal(tree.children[0].content.pane.focus.color, "accent");
});
test("a zoomed split uses the normal border", () => {
  const { calls } = reconcile([{ tab: "work", zoomed: true }, { tab: "work" }]);
  assert.equal(calls[0].args.layout.children[0].content.pane.focus.color, "border");
});
test("unzooming a split restores the focus accent", () => {
  const { calls } = reconcile([{ tab: "work" }, { tab: "work" }], "border");
  assert.equal(calls[0].args.layout.children[0].content.pane.focus.color, "accent");
});
test("panes in other tabs do not cause focus highlighting", () => {
  const { calls } = reconcile([{ tab: "work" }, { tab: "other" }]);
  assert.equal(calls[0].args.layout.children[0].content.pane.focus.color, "border");
});
test("a matching frame does not issue another layout mutation", () => {
  assert.equal(reconcile([{ tab: "work" }], "border").calls.length, 0);
});

test("pending border changes are not resent on every redraw", () => {
  const calls=[];
  const tree={id:'main',content:{pane:{border:{width:1,color:'border'},focus:{width:1,color:'accent'}}}};
  const context={spaces:()=>[{active:true,tabs:[{id:'work',active:true}]}],
    activePage:()=>null,pageMeta:()=>null,findNode:()=>null,presentationPane:()=>null,panes:()=>[{tab:'work'}],layout:()=>tree,run:(...args)=>calls.push(args)};
  runInNewContext(findSource + 'function renderFrame() {\n' + framePrelude + '\n}\nrenderFrame(); renderFrame();',context);
  assert.equal(calls.length,1);
});
test('switching to another tab leaves local Chat mode without changing shared panes',()=>{
 const calls=[];const owner={pane:'agent',tab:'previous',terminal:'t1'};
 const tree={id:'conversation-view',active:'conversation-page'};
 const context={spaces:()=>[{active:true,tabs:[{id:'next',active:true}]}],
  panes:()=>[owner],layout:()=>tree,findNode:(_tree,id)=>id==='conversation-view'?tree:id==='conversation-chat'?{content:{props:{}}}:null,
  activePage:()=>({content:{props:{}}}),pageMeta:p=>p?.content?.props,presentationPane:()=>owner,run:(command,args)=>calls.push({command,args})};
 runInNewContext(findSource+'function renderFrame() {\n'+framePrelude+'\n}\nrenderFrame(); renderFrame();',context);
 assert.deepEqual(calls.map(c=>c.command),['layout.select']);
 assert.equal(calls[0].args.child,'main');
});

test("Chat is restored when returning to its tab and explicit TUI choice is retained",()=>{
 let active="a";
 const terminal={pane:"p",tab:"a",terminal:"t1"};
 let tree={id:"conversation-view",active:"conversation-page",children:[{id:"conversation-page",content:{props:{terminal:"t1",owner_tab:"a",owner_pane:"p"}}}]};
 const calls=[];
 const find=(n,id)=>n.id===id?n:(n.children??[]).map(x=>find(x,id)).find(Boolean);
 const ctx={spaces:()=>[{active:true,tabs:[{id:active,active:true}]}],panes:()=>[terminal],layout:()=>tree,
 activePage:t=>find(t,t.active),pageMeta:p=>p?.content?.props,findNode:find,presentationPane:meta=>meta.owner_tab==="a"?terminal:null,
 viewLayout:(t,target,meta)=>({...t,active:"conversation-page"}),div:()=>({}),
 run:(command,args)=>{calls.push(command);if(command==="layout.select")tree.active=args.child;else tree=args.layout;}};
 const render=runInNewContext(findSource+"function frame(){"+framePrelude+"} frame;",ctx);
 render();active="b";render();assert.equal(tree.active,"main");active="a";render();assert.equal(tree.active,"conversation-page");
 tree.active="main";active="b";render();active="a";render();assert.equal(tree.active,"main");
});

test("syncPanel preserves chat-preview across space switches when present in panel-body",()=>{
  const calls=[];const store=new Map();
  const Tabs=runInNewContext(source+"\nTabs",{
    View:class{},terminals:()=>[],panes:()=>[],spaces:()=>[],layout:()=>({}),
    activePage:()=>null,pageMeta:()=>null,findNode:()=>null,presentationPane:()=>null,
    localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)},
    run:(command,args)=>calls.push({command,args}),
  });
  const tabs=new Tabs();tabs.panels={};tabs.space="space-a";
  const bodyWithPreview={active:"chat-preview",children:[{id:"files"},{id:"changes"},{id:"chat-preview"}]};
  tabs.syncPanel({id:"space-a"},{hidden:false},bodyWithPreview,["files","changes"]);
  assert.equal(tabs.panels["space-a"],"chat-preview");
  tabs.syncPanel({id:"space-b"},{hidden:false},bodyWithPreview,["files","changes"]);
  assert.equal(calls.at(-1).command,"layout.hide");
  calls.length=0;
  tabs.syncPanel({id:"space-a"},{hidden:true},bodyWithPreview,["files","changes"]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[
    {command:"layout.select",args:{stack:"panel-body",child:"chat-preview"}},
    {command:"layout.show",args:{id:"panel"}},
  ]);
  calls.length=0;tabs.space="space-b";
  tabs.syncPanel({id:"space-a"},{hidden:false},{active:"files",children:[{id:"files"}]},["files","changes"]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[{command:"layout.hide",args:{id:"panel"}}]);
});

test("pending async layout.select when restoring a Chat tab is not overridden by leaveChat on the next redraw",()=>{
  let active="a";
  const termA={pane:"pa",tab:"a",terminal:"t1"};
  const termB={pane:"pb",tab:"b",terminal:"t2"};
  const pageA={id:"page-a",content:{props:{terminal:"t1",owner_tab:"a",owner_pane:"pa"}}};
  const pageB={id:"page-b",content:{props:{terminal:"t2",owner_tab:"b",owner_pane:"pb"}}};
  let tree={id:"conversation-view",active:"page-a",children:[pageA,pageB]};
  const calls=[];
  const find=(n,id)=>n.id===id?n:(n.children??[]).map(x=>find(x,id)).find(Boolean);
  let asyncMode=false;
  const ctx={
    spaces:()=>[{active:true,tabs:[{id:active,active:true}]}],
    panes:()=>[termA,termB],
    layout:()=>tree,
    activePage:t=>find(t,t.active),
    pageMeta:p=>p?.content?.props,
    findNode:find,
    presentationPane:meta=>meta.owner_tab==="a"?termA:meta.owner_tab==="b"?termB:null,
    div:()=>({}),
    run:(command,args)=>{
      calls.push({command,args});
      if(!asyncMode && command==="layout.select") tree.active=args.child;
    },
  };
  const render=runInNewContext(findSource+"const self={}; function frame(){"+framePrelude.replaceAll("this.","self.")+"} frame;",ctx);
  // Seed tabViews for both tab a and tab b.
  render();
  active="b"; tree.active="page-b"; render();
  active="a"; render();
  assert.equal(tree.active,"page-a");
  // Now switch back to tab b with async lag (tree.active is STILL page-a on frame 2).
  calls.length=0;
  asyncMode=true;
  active="b";
  render(); // Issues layout.select(page-b)
  render(); // Redraw arrives before layout.select(page-b) lands: must NOT issue layout.select(main)!
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[
    {command:"layout.select",args:{stack:"conversation-view",child:"page-b"}},
  ]);
});
