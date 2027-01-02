/**
 * The card an AI app shows in its chat (Figma 85): the MCP Apps standard, so one page works in Claude and ChatGPT. It runs
 * in the app's sandbox, may load nothing but the pictures that wait, gets its content from the tool's hidden `_meta`, and answers by calling
 * `card_answer` through the app. All words from outside go in as text, never as HTML.
 *
 * Several videos asked for at once (Figma 109) come as `rows`: one line each, a button for all, answered through `videos_answer`.
 */
export const CARD_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page Manager</title>
<style>
:root{color-scheme:dark;--bg:#181c21;--raised:#262c34;--line:#262b32;--fg:#eceef1;--fg2:#a7aeb8;--fg3:#8d95a0;--accent:#7ab2ff;--on:#0b1524;--mine:#16263b;--ok:#5ccb8e;--warn:#e6be55;--bad:#f26d6a;--onbad:#2a0b0a}
:root[data-theme=light]{color-scheme:light;--bg:#fff;--raised:#f1f3f6;--line:#dfe3e8;--fg:#15181d;--fg2:#4a525d;--fg3:#626b77;--accent:#1f5fbf;--on:#fff;--mine:#dbe8fb;--ok:#1b7a47;--warn:#8a5a00;--bad:#b3261e;--onbad:#fff}
*{box-sizing:border-box;margin:0}
body{background:var(--bg);color:var(--fg);font:14px/20px var(--font-sans,ui-sans-serif,system-ui,sans-serif);-webkit-font-smoothing:antialiased}
main{padding:16px;min-width:0}
header{display:flex;gap:12px;align-items:center}
header svg{flex:none}
h1{font-size:15px;line-height:20px;font-weight:600;overflow-wrap:anywhere}
.sub,.who,.foot{color:var(--fg3);font-size:13px;line-height:18px}
#body{display:flex;flex-direction:column;gap:12px;margin-top:16px}
#body:empty,#foot:empty,#note:empty,#actions:empty,#lead:empty,#rows:empty{display:none}
#lead{margin-top:12px;color:var(--fg2);overflow-wrap:anywhere}
#lead b{font-weight:600;color:var(--fg)}
#lead.ok b{color:var(--ok)}#lead.warn b{color:var(--warn)}#lead.bad b{color:var(--bad)}
#rows{list-style:none;padding:0;margin-top:12px;border-top:1px solid var(--line);border-bottom:1px solid var(--line);max-height:456px;overflow-y:auto;scrollbar-width:none}
#rows::-webkit-scrollbar{display:none}
#rows li{border-bottom:1px solid var(--line);min-width:0}
#rows li:last-child{border-bottom:0}
.line{display:flex;align-items:center;gap:12px;width:100%;min-height:64px;padding:8px 0;border-radius:6px;text-align:left;font-weight:400;color:inherit}
button.line:hover{background:transparent}
button.line:hover .rt b{text-decoration:underline}
.thumb{flex:none;display:block;width:27px;height:48px;border-radius:4px;object-fit:cover;background:var(--raised)}
.rt{flex:1;min-width:0}
.rt b,.rt i{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-style:normal}
.rt b{font-weight:500;color:var(--fg)}
.rt i{color:var(--fg3);font-size:13px;line-height:18px}
.mark{flex:none;display:flex;align-items:center;gap:6px;font-size:13px;line-height:18px;color:var(--fg2);white-space:nowrap;font-variant-numeric:tabular-nums}
.mark.warn{color:var(--warn)}.mark.bad{color:var(--bad)}.mark.ok{color:var(--ok)}
.mark svg{flex:none}
.ring{width:12px;height:12px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:spin .8s linear infinite}
.out .thumb,.out .rt,.cant .thumb,.cant .rt{opacity:.45}
button.back{flex:none;min-height:44px;padding:0 4px;color:var(--accent);font-size:13px}
button.back:hover{background:transparent;color:var(--accent);text-decoration:underline}
button.fold{display:block;width:100%;min-height:44px;padding:0;border-radius:6px;text-align:left;font-weight:400;color:var(--fg2)}
button.fold:hover{background:transparent;color:var(--fg)}
.opened{display:flex;gap:12px;padding:4px 0 16px 39px;min-width:0}
.opened img{flex:none;width:72px;height:128px;border-radius:6px;object-fit:cover;background:var(--raised)}
.opened div{min-width:0;flex:1}
.opened .words{margin-bottom:6px}
.opened button{margin-top:10px;border:1px solid var(--line);color:var(--fg)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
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
#rows:not(:empty)~#foot{padding-bottom:0}
#note{margin-top:12px;overflow-wrap:anywhere;color:var(--fg2)}
#note.ok b{color:var(--ok)}#note.warn b{color:var(--warn)}#note.bad b{color:var(--bad)}
#note b{font-weight:500}
#actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:16px}
button{min-height:36px;padding:7px 14px;border:0;border-radius:8px;font:inherit;font-weight:500;color:var(--fg2);background:transparent;cursor:pointer}
button:hover{background:var(--raised);color:var(--fg)}
button.second{background:var(--raised);color:var(--fg)}
button.first{background:var(--accent);color:var(--on)}
button.first:hover{filter:brightness(1.08)}
button.danger{background:var(--bad);color:var(--onbad)}
button.danger:hover{background:var(--bad);color:var(--onbad);filter:brightness(1.08)}
button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
button:disabled{cursor:default;opacity:.6}
button[aria-busy=true]{opacity:1}
button[aria-busy=true] span{visibility:hidden}
button{position:relative}
button[aria-busy=true]::after{content:"";position:absolute;inset:0;margin:auto;width:16px;height:16px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(1turn)}}
@media(prefers-reduced-motion:reduce){button[aria-busy=true]::after,.ring{animation-duration:3s}}
@media(max-width:419px){#actions{flex-direction:column-reverse}#actions button{width:100%;min-height:44px;font-size:16px}.opened button{min-height:44px}.opened{padding-left:0}}
</style>
</head>
<body>
<main>
<header>
<svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true"><rect x=".5" y=".5" width="31" height="31" rx="6.5" fill="#16263B" stroke="#3A5C88"/><path d="M11 9.500v13l11-6.500z" fill="#7AB2FF" stroke="#7AB2FF" stroke-width="2" stroke-linejoin="round"/></svg>
<div style="min-width:0"><h1 id="title">Page Manager</h1><p class="sub" id="sub">Getting it ready…</p></div>
</header>
<p id="lead"></p>
<ul id="rows"></ul>
<div id="body"></div>
<p class="foot" id="foot"></p>
<p id="note" role="status" tabindex="-1"></p>
<div id="actions"></div>
</main>
<script>
(function(){
"use strict";
var KEY="page-manager/card", host=window.parent, last=0, open={}, card=null, zone, tongue, polls=0, busy=false, told="", turn=0;
// A list of videos: which are left out, which row is open, and whether the rest is unfolded.
var omit={}, openRow="", unfolded=false;
var ICON={ok:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M2.500 7.500l3 3 6-7" stroke="currentColor" stroke-width="1.600" stroke-linecap="round" stroke-linejoin="round"/></svg>',warn:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7 1.800l5.700 10H1.300z" stroke="currentColor" stroke-width="1.400" stroke-linejoin="round"/><path d="M7 5.800v2.700M7 10.300v.100" stroke="currentColor" stroke-width="1.400" stroke-linecap="round"/></svg>',bad:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M3.500 3.500l7 7M10.500 3.500l-7 7" stroke="currentColor" stroke-width="1.600" stroke-linecap="round"/></svg>'};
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
function hour(iso){var d=new Date(iso);try{return d.toLocaleTimeString(tongue,{timeZone:zone,hour:"numeric",minute:"2-digit"})}catch(e){return d.toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"})}}
// "Today 6:00 PM", "Sat 9:00 AM"; on a narrow card a full hour drops its minutes.
function stamp(iso){
  var d=new Date(iso), f=function(o){try{return d.toLocaleString(tongue,Object.assign({timeZone:zone},o))}catch(e){return d.toLocaleString(undefined,o)}};
  var day=function(x){try{return x.toLocaleDateString("en-CA",{timeZone:zone})}catch(e){return x.toLocaleDateString("en-CA")}};
  var now=Date.now(), on=day(d), off=function(n){return day(new Date(now+n*864e5))}, far=Math.abs(d.getTime()-now)>6*864e5;
  var name=on===off(0)?"Today":on===off(1)?"Tomorrow":far?f({month:"short",day:"numeric"}):f({weekday:"short"});
  var time=f({hour:"numeric",minute:"2-digit"});
  return name+" "+(narrow()?time.replace(":00",""):time);
}
function narrow(){return document.documentElement.clientWidth<420}
function icon(name){var s=el("span");s.innerHTML=ICON[name];return s.firstChild}
function count(n){var a=card.ask||{};return n===1?"1 "+(a.one||"video"):n+" "+(a.many||"videos")}
function left(){return (card.rows||[]).filter(function(r){return r.state==="waiting"&&!omit[r.id]}).length}
function el(tag,cls,words){var e=document.createElement(tag);if(cls)e.className=cls;if(words!==undefined)e.textContent=words;return e}
function bubble(who,words,mine){var m=el("div","msg"+(mine?" mine":""));m.append(el("p","who",who),el("p","bubble",words));return m}
function side(name,cls,words){var d=el("div",cls);d.append(el("p","who",name),el("p","val"+(words?"":" none"),words||"Empty"));return d}
function change(c){var d=el("section","change"),two=el("div","two-up");two.append(side("Now","old",c.before),side("New","",c.after));d.append(el("h2","",c.label),two);return d}
function button(label,cls,run){var b=el("button",cls);b.type="button";b.append(el("span","",label));b.onclick=function(){run(b)};return b}
function go(url){ask("ui/open-link",{url:url}).catch(function(){say("Open this address: "+url,"")})}
function say(words,tone,strong){var n=$("note");n.className=tone||"";n.replaceChildren();if(strong)n.append(el("b","",strong+(words?" ":"")));if(words)n.append(words)}
function mark(r){
  var m=el("span","mark");
  if(r.mark){m.className="mark "+(r.mark.tone==="plain"?"":r.mark.tone);if(ICON[r.mark.tone])m.append(icon(r.mark.tone));m.append(r.mark.text);return m}
  if(r.state==="running"){m.append(el("span","ring"),/^Scheduling/.test(card.title)?"Scheduling…":/^Deleting/.test(card.title)?"Deleting…":"Posting…");return m}
  if(r.state==="done"&&card.poll){m.className="mark ok";m.append(icon("ok"),el("span","sr","Done"));return m}
  if(r.when){m.append(stamp(r.when));return m}
  return null;
}
function thumb(r,cls){
  if(!r.picture)return card.bare?"":el("span",cls||"thumb");
  var im=el("img",cls||"thumb");im.alt="";im.onerror=function(){im.replaceWith(el("span",cls||"thumb"));unseenRows()};im.src=r.picture;return im;
}
function row(r){
  var li=el("li",omit[r.id]?"out":r.state==="cant"?"cant":""), words=el("span","rt"), m=mark(r);
  words.append(el("b","",r.title),el("i","",r.sub));
  if(omit[r.id]){
    var kept=el("div","line");
    kept.append(thumb(r),words,button("Put back","back",function(){delete omit[r.id];draw()}));
    li.append(kept);
    return li;
  }
  var opens=card.ask||r.state==="failed"||r.state==="unknown"||r.state==="cant", line=el(opens||r.url?"button":"div","line");
  line.append(thumb(r),words);
  if(m)line.append(m);
  li.append(line);
  if(line.tagName!=="BUTTON")return li;
  line.type="button";
  if(!opens){line.onclick=function(){go(r.url)};return li}
  var isOpen=openRow===r.id;
  line.setAttribute("aria-expanded",isOpen?"true":"false");
  line.onclick=function(){openRow=isOpen?"":r.id;draw()};
  if(isOpen){
    var more=el("div","opened"), side=el("div");
    if(r.picture&&card.ask)more.append(thumb(r,"big"));
    if(r.words)side.append(el("p","words",r.words));
    if(r.detail)side.append(el("p","sub",r.detail));
    if(card.ask&&r.state==="waiting")side.append(button("Leave out","",function(){omit[r.id]=true;openRow="";draw()}));
    more.append(side);
    li.append(more);
  }
  return li;
}
function rows(){
  var ul=$("rows"), lead=$("lead"), l=card.lead, at=ul.scrollTop;
  lead.className=l&&l.tone||"";
  lead.replaceChildren();
  if(l){if(l.strong)lead.append(el("b","",l.strong+(l.at?" "+hour(l.at)+".":"")+(l.text?" ":"")));if(l.text)lead.append(l.text)}
  ul.replaceChildren();
  var all=card.rows||[], n=unfolded?all.length:Math.min(all.length,narrow()?Math.min(card.show||6,4):card.show||6);
  all.slice(0,n).forEach(function(r){ul.append(row(r))});
  if(all.length>n){var li=el("li");li.append(button((all.length-n)+" "+(card.fold||"more…"),"fold",function(){unfolded=true;draw()}));ul.append(li)}
  ul.scrollTop=at;
  if(!card.ask)return;
  // The title and the button count what a yes would send.
  var gone=Object.keys(omit).length, go_=left(), verb=card.ask.verb;
  $("title").textContent=count(all.length-gone)+" to "+verb.toLowerCase();
  $("sub").textContent=(card.sub||"")+(gone?" · "+gone+" left out":"");
  (card.buttons||[]).forEach(function(b){if(b.answer==="yes")b.label=card.ask.cant?verb+" the other "+go_:verb+" "+count(go_)});
}
// A thumbnail that doesn't load: nobody approves what they can't see.
function unseenRows(){
  if(!card.unseen||!(card.buttons||[]).some(function(b){return b.answer==="yes"}))return;
  card.buttons=[];
  card.ask=null;
  card.link=card.unseen;
  card.unseen=null;
  card.note={text:"Nobody approves what they can’t see: look at them in Page Manager."};
  draw();
}
function draw(){
  $("title").textContent=card.title;
  $("sub").textContent=card.sub||"";
  rows();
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
  (card.buttons||[]).forEach(function(b){var x=button(b.label,b.kind||"",function(e){press(b.answer,e)});if(card.ask&&b.answer==="yes"&&!left())x.disabled=true;a.append(x)});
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
    // A look at a list brings no new code: the one the card holds stays good.
    if(card&&next.group&&next.group===card.group&&!next.code&&(next.buttons||next.poll))next.code=card.code;
    if(!next.ask)omit={};
    card=next;
  }else{
    var out=result&&result.structuredContent, first=result&&result.content&&result.content[0], url=/https:\/\/\S+?\/approve\/[0-9a-f-]+/.exec(out&&out.next_step||"");
    card=result&&result.isError||!out
      ?{title:"Page Manager",note:{text:first&&first.text&&first.text.length<400?first.text:"This app doesn’t pass on what the card needs. Use the link in the chat, or open Page Manager."}}
      :{title:out.summary||"Page Manager",note:{text:url?"This app doesn’t pass on what the card needs. Answer it in Page Manager.":"Status: "+out.status},link:url&&{label:"Open in Page Manager",url:url[0]}};
  }
  draw();
  if(card.open)go(card.open);
  // A list goes out video by video, so its card looks for longer: every 4 seconds at first, then every 15.
  if(card.poll&&polls++<(card.group?135:15))setTimeout(function(){if(!busy)call("look").catch(function(){})},card.group&&polls>15?15000:4000);
}
function call(answer){
  var mine=turn;
  return ask("tools/call",{name:card.test?"press_test_card":card.group?"videos_answer":"card_answer",arguments:card.test?{code:card.code}:card.group?{group_id:card.group,code:card.code||"",answer:answer,leave_out:Object.keys(omit)}:{approval_id:card.id,code:card.code,answer:answer,seen:card.seen||undefined}},answer==="yes"?60000:20000).then(function(r){
    // A look that was overtaken by a press would draw what is no longer so.
    if(answer==="look"&&(busy||mine!==turn))return;
    var next=r&&r._meta&&r._meta[KEY];
    if(!next)throw new Error("no card"); // nobody knows what came of it
    busy=false;
    if(next.problem){card.note={text:next.problem};draw();return}
    show(r);
    if(card.tell&&told!==card.tell){told=card.tell;ask("ui/update-model-context",{content:[{type:"text",text:card.tell}]}).catch(function(){})}
  });
}
function press(answer,b){
  [].forEach.call(document.querySelectorAll("#actions button"),function(x){x.disabled=true});
  b.setAttribute("aria-busy","true");
  busy=true;
  polls=0;
  turn++;
  call(answer).catch(function(){
    busy=false;
    var sure=answer!=="yes"&&answer!=="retry";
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
