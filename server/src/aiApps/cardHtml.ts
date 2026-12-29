/**
 * The card an AI app shows in its chat (Figma 85): the MCP Apps standard, so one page works in Claude and ChatGPT. It runs
 * in the app's sandbox, may load nothing but the pictures that wait, gets its content from the tool's hidden `_meta`, and answers by calling
 * `card_answer` through the app. All words from outside go in as text, never as HTML.
 */
export const CARD_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page Manager</title>
<style>
:root{color-scheme:dark;--bg:#181c21;--raised:#262c34;--line:#262b32;--fg:#eceef1;--fg2:#a7aeb8;--fg3:#8d95a0;--accent:#7ab2ff;--on:#0b1524;--mine:#16263b;--ok:#5ccb8e;--warn:#e6be55;--bad:#f26d6a}
:root[data-theme=light]{color-scheme:light;--bg:#fff;--raised:#f1f3f6;--line:#dfe3e8;--fg:#15181d;--fg2:#4a525d;--fg3:#626b77;--accent:#1f5fbf;--on:#fff;--mine:#dbe8fb;--ok:#1b7a47;--warn:#8a5a00;--bad:#b3261e}
*{box-sizing:border-box;margin:0}
body{background:var(--bg);color:var(--fg);font:14px/20px var(--font-sans,ui-sans-serif,system-ui,sans-serif);-webkit-font-smoothing:antialiased}
main{padding:16px;min-width:0}
header{display:flex;gap:12px;align-items:center}
header svg{flex:none}
h1{font-size:15px;line-height:20px;font-weight:600;overflow-wrap:anywhere}
.sub,.who,.foot{color:var(--fg3);font-size:13px;line-height:18px}
#body{display:flex;flex-direction:column;gap:12px;margin-top:16px}
#body:empty,#foot:empty,#note:empty,#actions:empty{display:none}
.msg{display:flex;flex-direction:column;align-items:flex-start;min-width:0}
.msg.mine{align-items:flex-end}
.who{margin-bottom:4px}
.bubble{max-width:85%;padding:8px 12px;border-radius:12px;background:var(--raised);white-space:pre-line;overflow-wrap:anywhere}
.mine .bubble{background:var(--mine)}
.words{white-space:pre-line;overflow-wrap:anywhere;color:var(--fg2)}
.pics{display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(120px,1fr))}
.pics img{display:block;width:100%;max-height:320px;object-fit:contain;border-radius:8px;background:var(--raised)}
.pics figure{min-width:0}
.pics.two{grid-template-columns:repeat(2,minmax(0,1fr))}
.change{min-width:0}
.change h2{font-size:14px;line-height:20px;font-weight:600}
.two-up{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-top:4px}
.two-up .who{margin-bottom:2px}
.two-up .old{color:var(--fg2)}
.val{white-space:pre-line;overflow-wrap:anywhere}
.val.none{color:var(--fg3)}
#foot{margin-top:12px}
#note{margin-top:12px;overflow-wrap:anywhere;color:var(--fg2)}
#note.ok b{color:var(--ok)}#note.warn b{color:var(--warn)}#note.bad b{color:var(--bad)}
#note b{font-weight:500}
#actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:16px}
button{min-height:36px;padding:7px 14px;border:0;border-radius:8px;font:inherit;font-weight:500;color:var(--fg2);background:transparent;cursor:pointer}
button:hover{background:var(--raised);color:var(--fg)}
button.second{background:var(--raised);color:var(--fg)}
button.first{background:var(--accent);color:var(--on)}
button.first:hover{filter:brightness(1.08)}
button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
button:disabled{cursor:default;opacity:.6}
button[aria-busy=true]{opacity:1}
button[aria-busy=true] span{visibility:hidden}
button{position:relative}
button[aria-busy=true]::after{content:"";position:absolute;inset:0;margin:auto;width:16px;height:16px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(1turn)}}
@media(prefers-reduced-motion:reduce){button[aria-busy=true]::after{animation-duration:3s}}
@media(max-width:419px){#actions{flex-direction:column-reverse}button{width:100%;min-height:44px;font-size:16px}}
</style>
</head>
<body>
<main>
<header>
<svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true"><rect x=".5" y=".5" width="31" height="31" rx="6.5" fill="#16263B" stroke="#3A5C88"/><path d="M11 9.500v13l11-6.500z" fill="#7AB2FF" stroke="#7AB2FF" stroke-width="2" stroke-linejoin="round"/></svg>
<div style="min-width:0"><h1 id="title">Page Manager</h1><p class="sub" id="sub">Getting it ready…</p></div>
</header>
<div id="body"></div>
<p class="foot" id="foot"></p>
<p id="note" role="status" tabindex="-1"></p>
<div id="actions"></div>
</main>
<script>
(function(){
"use strict";
var KEY="page-manager/card", host=window.parent, last=0, open={}, card=null, zone, tongue, polls=0, busy=false, told=false;
var $=function(id){return document.getElementById(id)};
var post=function(m){m.jsonrpc="2.0";host.postMessage(m,"*")};
function ask(method,params,ms){
  return new Promise(function(ok,no){
    var id=++last;
    open[id]={ok:ok,no:no};
    setTimeout(function(){if(open[id]){delete open[id];no(new Error("no answer"))}},ms||15000);
    post({id:id,method:method,params:params});
  });
}
function look(c){
  if(!c)return;
  if(c.theme)document.documentElement.dataset.theme=c.theme;
  if(c.timeZone)zone=c.timeZone;
  if(c.locale)tongue=c.locale;
  var v=c.styles&&c.styles.variables;
  if(v&&v["--font-sans"])document.documentElement.style.setProperty("--font-sans",v["--font-sans"]);
  var s=c.safeAreaInsets;
  if(s)document.body.style.padding=[s.top,s.right,s.bottom,s.left].map(function(n){return(n||0)+"px"}).join(" ");
  if(card&&!busy)draw(); // while a press is on its way its buttons stay off
}
function text(iso){
  var d=new Date(iso);
  var f=function(o){try{return d.toLocaleString(tongue,Object.assign({timeZone:zone},o))}catch(e){return d.toLocaleString(undefined,o)}};
  var day=function(x){try{return x.toLocaleDateString("en-CA",{timeZone:zone})}catch(e){return x.toLocaleDateString("en-CA")}};
  var now=new Date(), off=function(n){return day(new Date(now.getTime()+n*864e5))}, on=day(d);
  var name=on===off(0)?"today":on===off(1)?"tomorrow":on===off(-1)?"yesterday":"on "+f({month:"short",day:"numeric"});
  return f({hour:"numeric",minute:"2-digit"})+" "+name;
}
function el(tag,cls,words){var e=document.createElement(tag);if(cls)e.className=cls;if(words!==undefined)e.textContent=words;return e}
function bubble(who,words,mine){var m=el("div","msg"+(mine?" mine":""));m.append(el("p","who",who),el("p","bubble",words));return m}
function side(name,cls,words){var d=el("div",cls);d.append(el("p","who",name),el("p","val"+(words?"":" none"),words||"Empty"));return d}
function change(c){var d=el("section","change"),two=el("div","two-up");two.append(side("Now","old",c.before),side("New","",c.after));d.append(el("h2","",c.label),two);return d}
function button(label,cls,run){var b=el("button",cls);b.type="button";b.append(el("span","",label));b.onclick=function(){run(b)};return b}
function go(url){ask("ui/open-link",{url:url}).catch(function(){say("Open this address: "+url,"")})}
function say(words,tone,strong){var n=$("note");n.className=tone||"";n.replaceChildren();if(strong)n.append(el("b","",strong+(words?" ":"")));if(words)n.append(words)}
function draw(){
  $("title").textContent=card.title;
  $("sub").textContent=card.sub||"";
  var body=$("body");
  body.replaceChildren();
  (card.pictures||[]).length&&body.append((function(){var names=card.captions||[],p=el("div","pics"+(names.length===2?" two":""));card.pictures.forEach(function(src,i){var im=el("img"),f=el("figure");im.alt=names[i]?(names[i]==="Now"?"The picture that is there now":"The new picture"):"Photo "+(i+1)+" of "+card.pictures.length;im.onerror=function(){unseen(im)};im.src=src;if(names[i])f.append(el("figcaption","who",names[i]));f.append(im);p.append(f)});return p})());
  (card.messages||[]).forEach(function(m){body.append(bubble(m.who+", "+text(m.at),m.text,m.mine))});
  if(card.reply)body.append(bubble("The reply",card.reply,true));
  (card.changes||[]).forEach(function(c){body.append(change(c))});
  if(card.words&&!card.changes)body.append(el("p","words",card.words));
  $("foot").textContent=card.until?"Facebook delivers it until "+text(card.until)+".":card.goesOut?"Goes out "+text(card.goesOut)+".":card.more||"";
  var n=card.note;
  n?say(n.text,n.tone,n.strong&&n.at?n.strong+" "+text(n.at)+".":n.strong):say("");
  buttons();
}
function buttons(){
  var a=$("actions");
  a.replaceChildren();
  (card.buttons||[]).forEach(function(b){a.append(button(b.label,b.kind||"",function(e){press(b.answer,e)}))});
  if(card.link)a.append(button(card.link.label,(card.buttons||[]).length?"":"second",function(){go(card.link.url)}));
  fit(); // at once: a tab in the background draws, and measures, later
}
var tall=0;
function fit(){
  var h=Math.ceil(document.documentElement.getBoundingClientRect().height);
  if(h!==tall)post({method:"ui/notifications/size-changed",params:{width:document.documentElement.clientWidth,height:tall=h}});
}
function unseen(im){
  im.replaceWith(el("p","words","This photo can’t be shown here."));
  if(!card.unseen||card.settled)return;
  card.buttons=(card.buttons||[]).filter(function(b){return b.answer!=="yes"});
  card.link=card.unseen;
  card.unseen=null;
  buttons();
}
function show(result){
  var meta=result&&result._meta||{}, alt=!card&&window.openai&&window.openai.toolResponseMetadata||{}; // that one is only ever the first result
  var next=meta[KEY]||alt[KEY]||alt._meta&&alt._meta[KEY];
  if(next){
    // Once it is settled the server has forgotten the words; the card keeps them on the screen.
    if(card&&next.settled)["messages","reply","words","changes","pictures","captions","code"].forEach(function(k){if(!next[k])next[k]=card[k]});
    card=next;
  }else{
    var out=result&&result.structuredContent, first=result&&result.content&&result.content[0], url=/https:\/\/\S+?\/approve\/[0-9a-f-]+/.exec(out&&out.next_step||"");
    card=result&&result.isError||!out
      ?{title:"Page Manager",note:{text:first&&first.text&&first.text.length<400?first.text:"This app doesn’t pass on what the card needs. Use the link in the chat, or open Page Manager."}}
      :{title:out.summary||"Page Manager",note:{text:url?"This app doesn’t pass on what the card needs. Answer it in Page Manager.":"Status: "+out.status},link:url&&{label:"Open in Page Manager",url:url[0]}};
  }
  draw();
  if(card.open)go(card.open);
  if(card.poll&&polls++<15)setTimeout(function(){call("look").catch(function(){})},4000);
}
function call(answer){
  return ask("tools/call",{name:card.test?"press_test_card":"card_answer",arguments:card.test?{code:card.code}:{approval_id:card.id,code:card.code,answer:answer,seen:card.seen||undefined}},answer==="yes"?60000:20000).then(function(r){
    var next=r&&r._meta&&r._meta[KEY];
    if(!next)throw new Error("no card"); // nobody knows what came of it
    busy=false;
    if(next.problem){card.note={text:next.problem};draw();return}
    show(r);
    if(card.tell&&!told){told=true;ask("ui/update-model-context",{content:[{type:"text",text:card.tell}]}).catch(function(){})}
  });
}
function press(answer,b){
  [].forEach.call(document.querySelectorAll("#actions button"),function(x){x.disabled=true});
  b.setAttribute("aria-busy","true");
  busy=true;
  polls=0;
  call(answer).catch(function(){
    busy=false;
    var sure=answer!=="yes";
    card.buttons=sure?card.buttons:[];
    card.link=sure?card.link:card.where||card.link;
    card.note=sure?{text:"That didn’t work. Try again."}:{strong:"It may have gone through.",text:card.where?"Look at it before you try again.":"",tone:"warn"};
    draw();
  }).then(function(){$("note").focus({preventScroll:true})});
}
window.addEventListener("message",function(e){
  var m=e.data;
  if(e.source!==host||!m||m.jsonrpc!=="2.0")return;
  if(!m.method&&open[m.id]){
    var w=open[m.id];
    delete open[m.id];
    return m.error?w.no(new Error(m.error.message)):w.ok(m.result);
  }
  if(m.method==="ui/notifications/tool-result")show(m.params);
  else if(m.method==="ui/notifications/tool-cancelled"){card={title:"Page Manager",note:{text:"This was stopped. Nothing was sent."}};draw()}
  else if(m.method==="ui/notifications/host-context-changed")look(m.params);
  else if(m.method==="ui/resource-teardown"||m.method==="ping")post({id:m.id,result:{}});
  else if(m.method&&m.id!==undefined)post({id:m.id,error:{code:-32601,message:"Not supported"}});
});
if(matchMedia("(prefers-color-scheme: light)").matches)document.documentElement.dataset.theme="light";
new ResizeObserver(fit).observe(document.documentElement);
ask("ui/initialize",{protocolVersion:"2026-01-26",appInfo:{name:"page-manager",title:"Page Manager",version:"1.0.0"},appCapabilities:{}},3000).then(function(r){look(r&&r.hostContext)}).catch(function(){}).then(function(){post({method:"ui/notifications/initialized",params:{}})});
})();
</script>
</body>
</html>`;
