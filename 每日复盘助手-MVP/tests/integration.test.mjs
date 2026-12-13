import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+afo0AAAAASUVORK5CYII=';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function port(){return await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});}

test('persistent complete manual workflow, validation, calendar, recall, spaced review and backup', {timeout:90000},async(t)=>{
  const dir=await mkdtemp(path.join(tmpdir(),'daily-review-integration-'));
  const p=await port(),base=`http://127.0.0.1:${p}`;
  let child,logs='';
  async function start(){
    child=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:String(p),HOST:'127.0.0.1',DATA_DIR:dir,MODEL_API_KEY:'',MODEL_NAME:'',MODEL_BASE_URL:''},stdio:['ignore','pipe','pipe']});
    child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);
    for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok)return;}catch{}if(child.exitCode!==null)throw Error(logs);await delay(80);}
    throw Error('Server failed to start: '+logs);
  }
  async function stop(){if(child&&child.exitCode===null){await new Promise(resolve=>{child.once('exit',resolve);child.kill();});}}
  async function api(route,{method='GET',body,expected=200,headers={}}={}){
    const r=await fetch(base+route,{method,headers:{'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});
    const raw=await r.text();let value;try{value=JSON.parse(raw);}catch{value=raw;}
    if(Array.isArray(expected))assert.ok(expected.includes(r.status),`${method} ${route}: ${r.status} ${raw}`);else assert.equal(r.status,expected,`${method} ${route}: ${raw}`);
    return value;
  }
  try{
    await start();let state=await api('/api/state');const today=state.today;const yesterday=new Date(today+'T12:00:00Z');yesterday.setUTCDate(yesterday.getUTCDate()-1);const date=yesterday.toISOString().slice(0,10);
    assert.ok(state.notes.length&&state.events.length&&state.cards.length,'first-run sample content');
    assert.equal(state.model.configured,false);
    const source='牛顿第二定律：F=mv。\n重点：先画受力图，再列方程。\n行动：复习质量与加速度的关系。';
    const photo=await api('/api/upload',{method:'POST',body:{name:'paper.png',mime:'image/png',data:png},expected:[200,201]});
    assert.ok(photo.id&&photo.url);assert.equal((await fetch(base+photo.url)).status,200);
    let note=await api('/api/notes',{method:'POST',body:{date,title:'积分测试物理笔记',module:'物理',tags:['力学'],sourceText:source,attachmentIds:[photo.id]},expected:[200,201]});
    assert.equal(note.sourceText,source);assert.equal(note.attachments[0].id,photo.id);
    await api(`/api/notes/${note.id}/ocr`,{method:'POST',body:{},expected:503});
    // OCR unavailable still permits manual text edit and confirmation.
    note=await api(`/api/notes/${note.id}`,{method:'PATCH',body:{sourceText:source+'\n难点：区分动量与力。'}});
    const original=note.sourceText;
    note=await api(`/api/notes/${note.id}/confirm`,{method:'POST',body:{}});
    assert.equal(note.status,'confirmed');
    await api(`/api/notes/${note.id}`,{method:'PATCH',body:{sourceText:'Overwrite forbidden'},expected:[400,409,422]});
    await api(`/api/notes/${note.id}/analyze`,{method:'POST',body:{},expected:503});
    note=await api(`/api/notes/${note.id}/suggestions`,{method:'POST',body:{original:'F=mv',replacement:'F=ma',type:'知识错误',explanation:'手动校对：力等于质量乘以加速度。',confidence:1},expected:[200,201]});
    const sid=note.suggestions.at(-1).id;
    note=await api(`/api/notes/${note.id}/suggestions/${sid}`,{method:'POST',body:{decision:'accepted'}});
    assert.equal(note.sourceText,original);assert.match(note.correctedText,/F=ma/);assert.equal(note.suggestions.find(s=>s.id===sid).status,'accepted');
    note=await api(`/api/notes/${note.id}/suggestions`,{method:'POST',body:{original:'先画受力图',replacement:'不需要受力图',type:'表达不清',explanation:'用于测试忽略',confidence:.4},expected:[200,201]});
    const rejected=note.suggestions.at(-1).id;
    note=await api(`/api/notes/${note.id}/suggestions/${rejected}`,{method:'POST',body:{decision:'ignored'}});
    assert.match(note.correctedText,/先画受力图/);
    note=await api(`/api/notes/${note.id}/organize`,{method:'POST',body:{mode:'manual'}});
    assert.equal(note.organizationMode,'manual');assert.ok(note.structured.summary);assert.ok(note.history.length>=3);
    const recall=await api(`/api/notes/${note.id}/recalls`,{method:'POST',body:{text:'重点：先画受力图，再列方程。',attachmentIds:[photo.id],mode:'manual'},expected:[200,201]});
    assert.equal(recall.noteId,note.id);assert.equal(recall.date,date);assert.ok(Array.isArray(recall.report.missing));
    const {cards}=await api(`/api/notes/${note.id}/cards`,{method:'POST',body:{mode:'manual'},expected:[200,201]});
    assert.ok(cards.length>=1&&cards.length<=8);assert.ok(cards.every(c=>c.noteId===note.id));
    const first=cards[0];const {card,review}=await api(`/api/cards/${first.id}/answer`,{method:'POST',body:{grade:'known'}});
    assert.equal(review.noteId,note.id);assert.equal(review.date,today);assert.ok(card.dueDate>today);
    await api(`/api/cards/${first.id}/answer`,{method:'POST',body:{grade:'known'},expected:409});
    if(cards.length>1){const {card:forgot}=await api(`/api/cards/${cards[1].id}/answer`,{method:'POST',body:{grade:'forgot'}});assert.equal(forgot.stage,0);}
    const event=await api('/api/events',{method:'POST',body:{date,title:'物理小组',type:'课程',startTime:'10:00',endTime:'11:00',allDay:false,location:'图书馆',notes:'受力分析',color:'#56836d'},expected:[200,201]});
    const updated=await api(`/api/events/${event.id}`,{method:'PATCH',body:{title:'物理小组讨论'}});assert.equal(updated.title,'物理小组讨论');
    await api('/api/events',{method:'POST',body:{date,title:'错误日程',startTime:'18:00',endTime:'17:00',allDay:false},expected:[400,422]});
    const ics='BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:test-import\r\nDTSTART;VALUE=DATE:20261220\r\nDTEND;VALUE=DATE:20261221\r\nSUMMARY:全天活动\r\nEND:VEVENT\r\nEND:VCALENDAR';
    const imp=await api('/api/events/import',{method:'POST',body:{ics}});assert.equal(imp.imported,1);
    const imp2=await api('/api/events/import',{method:'POST',body:{ics}});assert.equal(imp2.imported,0);assert.equal(imp2.duplicates,1);
    const exported=await fetch(base+`/api/notes/${note.id}/export`);assert.equal(exported.status,200);assert.match(await exported.text(),/F=ma/);
    await api('/api/upload',{method:'POST',body:{name:'evil.png',mime:'image/png',data:Buffer.from('<script>alert(1)</script>').toString('base64')},expected:[400,415,422]});
    await api('/api/notes',{method:'POST',body:{date:'2026-02-30',sourceText:'x'},expected:[400,422]});
    await api('/api/events',{method:'POST',headers:{Origin:'https://evil.example'},body:{date,title:'CSRF'},expected:403});
    for(const target of ['/data/app.db','/.env','/server.mjs','/lib/model.mjs'])assert.notEqual((await fetch(base+target)).status,200,target);
    state=await api('/api/state');const stored=state.notes.find(n=>n.id===note.id);
    assert.equal(stored.sourceText,original);assert.equal(stored.recalls.length,1);assert.ok(state.reviews.some(r=>r.noteId===note.id));assert.ok(state.events.some(e=>e.date===date&&e.id===event.id));
    const backup=await api('/api/backup');assert.ok(backup);
    await stop();await start();
    state=await api('/api/state');assert.ok(state.notes.some(n=>n.id===note.id&&n.sourceText===original));assert.ok(state.reviews.some(r=>r.cardId===first.id));assert.equal((await fetch(base+photo.url)).status,200);
    await api('/api/restore',{method:'POST',body:{broken:true},expected:[400,422]});assert.ok((await api('/api/state')).notes.some(n=>n.id===note.id));
    await api('/api/data',{method:'DELETE',body:{confirmation:'DELETE'}});assert.equal((await api('/api/state')).notes.length,0);
    await stop();await start();assert.equal((await api('/api/state')).notes.length,0,'explicit deletion is not reseeded on restart');
    await api('/api/restore',{method:'POST',body:backup});state=await api('/api/state');assert.ok(state.notes.some(n=>n.id===note.id));assert.equal((await fetch(base+photo.url)).status,200);
    await api(`/api/events/${event.id}`,{method:'DELETE'});assert.ok(!(await api('/api/state')).events.some(e=>e.id===event.id));
  }finally{await stop();assert.equal(path.dirname(path.resolve(dir)),path.resolve(tmpdir()));assert.ok(path.basename(dir).startsWith('daily-review-integration-'));await rm(dir,{recursive:true,force:true});}
});
