import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const image='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+afo0AAAAASUVORK5CYII=';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const freePort=()=>new Promise(resolve=>{const socket=net.createServer();socket.listen(0,'127.0.0.1',()=>{const p=socket.address().port;socket.close(()=>resolve(p));});});

test('configured model HTTP workflow retains OCR uncertainty, original text, decisions, recall and cards', {timeout:90000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'daily-review-model-routes-'));
  let nextOutput={},upstreamFailure=false,child,logs='',requests=[];
  const provider=http.createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const request=JSON.parse(Buffer.concat(chunks).toString('utf8'));requests.push(request);
    assert.equal(req.url,'/v1/chat/completions');assert.equal(req.headers.authorization,'Bearer route-test-secret');
    if(upstreamFailure){res.writeHead(503,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:'private route-test-secret provider diagnostic'}));}
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(nextOutput)},finish_reason:'stop'}]}));
  });
  await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
  const providerPort=provider.address().port,port=await freePort(),base=`http://127.0.0.1:${port}`;
  async function api(route,{method='GET',body,expected=200}={}){
    const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    const raw=await response.text();assert.equal(response.status,expected,method+' '+route+' '+raw);return JSON.parse(raw);
  }
  try{
    child=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,DATA_DIR:directory,HOST:'127.0.0.1',PORT:String(port),MODEL_API_KEY:'route-test-secret',MODEL_NAME:'test-vision',MODEL_BASE_URL:`http://127.0.0.1:${providerPort}/v1`,MODEL_TIMEOUT_MS:'5000'},stdio:['ignore','pipe','pipe']});
    child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);
    let started=false;for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok){started=true;break;}}catch{}if(child.exitCode!==null)throw Error(logs);await delay(60);}assert.ok(started,logs);
    let state=await api('/api/state');assert.equal(state.model.configured,true);assert.ok(!JSON.stringify(state).includes('route-test-secret'));
    const date=state.today;
    const attachment=await api('/api/upload',{method:'POST',body:{name:'handwriting.png',mime:'image/png',data:image},expected:201});
    let note=await api('/api/notes',{method:'POST',body:{date,title:'AI 接口测试笔记',module:'物理',sourceText:'',attachmentIds:[attachment.id]},expected:201});
    const route='/api/notes/'+note.id;
    // A failed OCR request leaves the draft and uploaded original intact, allowing retry.
    upstreamFailure=true;const failed=await api(route+'/ocr',{method:'POST',body:{},expected:502});assert.equal(failed.code,'MODEL_UPSTREAM_ERROR');assert.ok(!JSON.stringify(failed).includes('route-test-secret'));
    state=await api('/api/state');assert.equal(state.notes.find(n=>n.id===note.id).sourceText,'');assert.equal(state.notes.find(n=>n.id===note.id).attachments[0].id,attachment.id);
    upstreamFailure=false;
    nextOutput={text:'牛顿第二定律：F=mv。\n重点：[无法辨认]。',uncertain:[{text:'[无法辨认]',reason:'手写模糊，需要用户校对。',confidence:.2}]};
    note=await api(route+'/ocr',{method:'POST',body:{}});
    assert.equal(note.status,'draft');assert.equal(note.ocr.text,nextOutput.text);assert.deepEqual(note.ocr.uncertain,nextOutput.uncertain);assert.equal(note.sourceText,nextOutput.text);
    assert.ok(Array.isArray(requests.at(-1).messages[1].content));assert.match(requests.at(-1).messages[1].content[1].image_url.url,/^data:image\/png;base64,/);
    const original='牛顿第二定律：F=mv。\n重点：先画受力图。';
    note=await api(route,{method:'PATCH',body:{sourceText:original}});note=await api(route+'/confirm',{method:'POST',body:{}});
    assert.equal(note.sourceText,original);assert.match(note.ocr.text,/无法辨认/,'raw OCR retained after human correction');
    nextOutput={suggestions:[{original:'F=mv',replacement:'F=ma',type:'知识错误',explanation:'此处应为力等于质量乘加速度。',confidence:.95},{original:'先画受力图',replacement:'先列方程',type:'逻辑问题',explanation:'步骤可能需要调整。',confidence:.5}]};
    note=await api(route+'/analyze',{method:'POST',body:{}});assert.equal(note.suggestions.length,2);assert.ok(note.suggestions.every(s=>s.status==='pending'&&s.origin==='ai'));assert.equal(note.correctedText,original);
    assert.match(note.suggestions[1].explanation,/待确认/);
    note=await api(route+'/suggestions/'+note.suggestions[0].id,{method:'POST',body:{decision:'accepted'}});
    note=await api(route+'/suggestions/'+note.suggestions[1].id,{method:'POST',body:{decision:'ignored'}});
    assert.equal(note.sourceText,original);assert.equal(note.correctedText,'牛顿第二定律：F=ma。\n重点：先画受力图。');assert.deepEqual(note.suggestions.map(s=>s.status),['accepted','ignored']);
    nextOutput={summary:'复习牛顿第二定律与受力分析。',sections:[{title:'物理',items:['F=ma。','先画受力图。']}],highlights:['F=ma。'],difficulties:['根据受力图列方程。'],pitfalls:['不要将力与动量混淆。'],pending:[],actions:['次日回忆受力分析步骤。']};
    note=await api(route+'/organize',{method:'POST',body:{mode:'ai'}});assert.equal(note.organizationMode,'ai');assert.equal(note.status,'generated');assert.deepEqual(note.structured,nextOutput);assert.ok(note.history.length>=6);
    const organizeInput=JSON.parse(requests.at(-1).messages[1].content);assert.equal(organizeInput.correctedText,note.correctedText);assert.equal(organizeInput.sourceText,original);
    nextOutput={remembered:['F=ma。'],missing:['先画受力图。'],incorrect:[],priority:['受力分析步骤。']};
    const recall=await api(route+'/recalls',{method:'POST',body:{text:'我记得 F=ma。',mode:'ai',attachmentIds:[attachment.id]},expected:201});
    assert.equal(recall.noteId,note.id);assert.equal(recall.date,date);assert.equal(recall.mode,'ai');assert.deepEqual(recall.report,nextOutput);assert.equal(recall.attachments[0].id,attachment.id);
    nextOutput={cards:[{question:'力与质量和加速度有何关系？',answer:'F=ma。',priority:'high'},{question:'列方程前先做什么？',answer:'先画受力图。',priority:'high'},{question:'此次容易混淆的概念是什么？',answer:'力与动量。',priority:'normal'}]};
    const generated=await api(route+'/cards',{method:'POST',body:{mode:'ai'},expected:201});assert.equal(generated.cards.length,3);assert.ok(generated.cards.every(c=>c.noteId===note.id&&c.date===date));
    const duplicate=await api(route+'/cards',{method:'POST',body:{mode:'ai'},expected:201});assert.equal(duplicate.cards.length,0);
    state=await api('/api/state');const before=JSON.stringify(state.notes.find(n=>n.id===note.id));const cardsBefore=JSON.stringify(state.cards);
    upstreamFailure=true;
    for(const [action,body]of [['analyze',{}],['organize',{mode:'ai'}],['recalls',{text:'第二次回忆',mode:'ai'}],['cards',{mode:'ai'}]]){
      await api(route+'/'+action,{method:'POST',body,expected:502});
      const after=await api('/api/state');assert.equal(JSON.stringify(after.notes.find(n=>n.id===note.id)),before,action+' failure must preserve note');assert.equal(JSON.stringify(after.cards),cardsBefore,action+' failure must preserve cards');
    }
    const backup=await api('/api/backup');assert.ok(!JSON.stringify(backup).includes('route-test-secret'));
    // Corrupt backups are rejected before replacing any live records.
    const badMutations=[
      s=>{delete s.notes.find(n=>n.id===note.id).sourceText;},
      s=>{delete s.notes.find(n=>n.id===note.id).tags;},
      s=>{s.notes.find(n=>n.id===note.id).ocr.uncertain='not-an-array';},
      s=>{delete s.notes.find(n=>n.id===note.id).history[0].snapshot;},
      s=>{delete s.notes.find(n=>n.id===note.id).suggestions[0].id;},
      s=>{s.cards.find(c=>c.noteId===note.id).date='2000-01-01';},
      s=>{const card=s.cards.find(c=>c.noteId===note.id),other=s.notes.find(n=>n.id!==note.id);s.reviews.push({id:'invalid-link-test',cardId:card.id,noteId:other.id,date,grade:'known',previousDueDate:date,nextDueDate:date,createdAt:new Date().toISOString()});}
    ];
    for(const mutate of badMutations){const broken=structuredClone(backup);mutate(broken.state);await api('/api/restore',{method:'POST',body:broken,expected:400});const unchanged=await api('/api/state');assert.equal(JSON.stringify(unchanged.notes.find(n=>n.id===note.id)),before);assert.equal(JSON.stringify(unchanged.cards),cardsBefore);}
    await api('/api/restore',{method:'POST',body:backup});
    // Corrected content invalidates every existing card; regenerated answers update existing IDs.
    upstreamFailure=false;
    await api(route,{method:'PATCH',body:{correctedText:'牛顿第二定律：F=mass*a。\n重点：先画受力图。'}});
    const stale=(await api('/api/state')).cards.filter(c=>c.noteId===note.id);assert.ok(stale.every(c=>c.stale));
    await api('/api/cards/'+stale[0].id+'/answer',{method:'POST',body:{grade:'known'},expected:409});
    nextOutput={cards:[{question:'力与质量和加速度有何关系？',answer:'F=mass*a。',priority:'high'},{question:'列方程前先做什么？',answer:'先画受力图。',priority:'high'},{question:'此次容易混淆的概念是什么？',answer:'力与动量。',priority:'normal'}]};
    const refreshed=await api(route+'/cards',{method:'POST',body:{mode:'ai'},expected:201});assert.equal(refreshed.cards.length,3);assert.equal(refreshed.cards[0].id,generated.cards[0].id);assert.equal(refreshed.cards[0].answer,'F=mass*a。');assert.ok(refreshed.cards.every(c=>c.stale===false));
    assert.equal((await api('/api/state')).cards.filter(c=>c.noteId===note.id).length,3);
    assert.ok((await fetch(base+attachment.url)).ok);assert.ok(!logs.includes('route-test-secret'));
  }finally{
    if(child&&child.exitCode===null)await new Promise(resolve=>{child.once('exit',resolve);child.kill();});
    await new Promise(resolve=>provider.close(resolve));
    assert.equal(path.dirname(path.resolve(directory)),path.resolve(tmpdir()));assert.ok(path.basename(directory).startsWith('daily-review-model-routes-'));await rm(directory,{recursive:true,force:true});
  }
});
