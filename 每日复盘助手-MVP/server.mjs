import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {timingSafeEqual} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createStore,emptyState} from './lib/store.mjs';
import * as D from './lib/domain.mjs';
import * as model from './lib/model.mjs';
import {parseICS} from './lib/ics.mjs';

const ROOT=path.dirname(fileURLToPath(import.meta.url));
// Environment keys stay on the server. Existing process environment wins.
if(fs.existsSync(path.join(ROOT,'.env'))){for(const line of fs.readFileSync(path.join(ROOT,'.env'),'utf8').split(/\r?\n/)){const m=line.match(/^\s*([A-Z_][A-Z_0-9]*)\s*=\s*(.*?)\s*$/);if(m&&process.env[m[1]]===undefined)process.env[m[1]]=m[2].replace(/^(['"])(.*)\1$/,'$2');}}
const PORT=Number(process.env.PORT||4180),HOST=process.env.HOST||'127.0.0.1',APP_PASSWORD=process.env.APP_PASSWORD||'';
const allowedHosts=new Set(['localhost','127.0.0.1','[::1]',...((HOST==='0.0.0.0'||HOST==='::')?[os.hostname().toLowerCase(),...Object.values(os.networkInterfaces()).flat().filter(Boolean).map(x=>x.address)]:[HOST.toLowerCase()]),...(process.env.ALLOWED_HOSTS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean)]);
const store=createStore(path.resolve(process.env.DATA_DIR||path.join(ROOT,'data')));
const contentTypes={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon'};
function hasAccess(req){
  if(!APP_PASSWORD)return true;
  const header=String(req.headers.authorization||'');
  if(!header.startsWith('Basic '))return false;
  let value;try{value=Buffer.from(header.slice(6),'base64').toString('utf8')}catch{return false;}
  const cut=value.indexOf(':');if(cut<0)return false;
  const provided=Buffer.from(value.slice(cut+1));const expected=Buffer.from(APP_PASSWORD);
  return provided.length===expected.length&&timingSafeEqual(provided,expected);
}
function requireAccess(res){res.writeHead(401,{'WWW-Authenticate':'Basic realm="daily-review"','Cache-Control':'no-store','Content-Type':'text/plain; charset=utf-8'});res.end('需要访问密码');}
function seed(){const state=store.load();if(state.notes.some(n=>n.isDemo))return {seeded:false};const date=D.today();const note=D.makeNote({date,title:'示例 · 把一天的收获留下来',module:'学习方法',tags:['示例','复习'],sourceText:'主动回忆：合上笔记，用自己的话复述知识。\n间隔复习：在第 1、3、7、14、30 天复习。\n每次回顾先回忆，再对照笔记查漏补缺。'},[]);note.isDemo=true;note.status='generated';note.correctedText=note.sourceText;note.structured=D.manualOrganize(note);note.structured.highlights=['先尝试回忆，再查看答案。'];note.organizationMode='manual';note.suggestions=[D.makeSuggestion({original:'主动回忆',replacement:'主动提取',type:'表达选择',explanation:'这是供体验接受或忽略流程的人工示例，两种表达均可使用，并非 AI 发现的错误。',confidence:0.5},'sample')];state.notes.push(note);const cards=D.createCards(note,D.manualCards(note),state.cards);for(const card of cards){card.dueDate=date;card.isDemo=true;}state.cards.push(...cards);state.events.push({id:D.id(),...D.eventFields({title:'示例 · 晚间回忆时间',date,startTime:'20:30',endTime:'21:00',type:'activity',location:'书桌',notes:'回忆今天的重点，再对照笔记。',color:'#6e8b72'}),createdAt:D.now(),updatedAt:D.now(),isDemo:true});store.save(state);return {seeded:true};}
if(store.firstRun)seed();
function send(res,status,data,headers={}){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});res.end(JSON.stringify(data));}
function body(req,limit=1024*1024){return new Promise((resolve,reject)=>{let size=0,chunks=[],failed=false;req.on('data',c=>{size+=c.length;if(size>limit){if(!failed){failed=true;reject(D.error('请求数据过大',413,'PAYLOAD_TOO_LARGE'));}chunks=[];}else if(!failed)chunks.push(c);});req.on('end',()=>{if(failed)return;try{const v=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):{};if(!v||typeof v!=='object'||Array.isArray(v))throw Error();resolve(v);}catch{reject(D.error('请求必须是有效的 JSON 对象'));}});req.on('error',reject);});}
function getNote(state,id){const n=state.notes.find(n=>n.id===id);if(!n)throw D.error('笔记不存在',404,'NOT_FOUND');return n;}
function attachments(state,ids=[]){if(!Array.isArray(ids)||ids.length>10)throw D.error('最多选择 10 张图片');return [...new Set(ids)].map(id=>{const a=state.attachments.find(x=>x.id===id);if(!a)throw D.error('图片不存在，请重新上传',404);return a;});}
function imagePayload(items){return items.map(a=>({name:a.name,mime:a.mime,base64:store.readImage(a.id).toString('base64')}));}
function freshNote(n){const state=store.load(),current=getNote(state,n.id);if(JSON.stringify(current)!==JSON.stringify(n))throw D.error('笔记已在其他窗口修改，请刷新后重试',409,'VERSION_CONFLICT');return [state,current];}
function stats(s){return {notes:s.notes.length,events:s.events.length,cards:s.cards.length,due:s.cards.filter(c=>!c.stale&&c.dueDate<=D.today()).length,reviewedToday:s.reviews.filter(r=>r.date===D.today()).length,recalls:s.notes.reduce((sum,n)=>sum+n.recalls.length,0),days:new Set(s.notes.map(n=>n.date)).size};}
function validateBackup(input){
  if(input.version!==1||input.app!=='daily-review'||!input.state||typeof input.state!=='object'||Array.isArray(input.state))throw D.error('不是受支持的每日复盘助手备份');
  const raw=input.state;
  for(const key of ['notes','events','cards','reviews','attachments'])if(!Array.isArray(raw[key])||raw[key].length>100000)throw D.error('备份列表格式无效');
  const object=x=>{if(!x||typeof x!=='object'||Array.isArray(x))throw D.error('备份对象格式无效');return x;};
  const required=(v,max=40000)=>{if(typeof v!=='string')throw D.error('备份缺少必要文本字段');return D.text(v,max);};
  const timestamp=v=>{const t=required(v,40);if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(t)||!Number.isFinite(Date.parse(t)))throw D.error('备份时间戳无效');return t;};
  const identifier=v=>{if(typeof v!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(v))throw D.error('备份 ID 无效');return v;};
  const checkIds=arr=>{const seen=new Set();for(const x of arr){object(x);const id=identifier(x.id);if(seen.has(id))throw D.error('备份包含重复 ID');seen.add(id);}return seen;};
  const list=(v,max=10000)=>{if(!Array.isArray(v)||v.length>max)throw D.error('备份缺少必要列表或列表过大');return v;};
  const noteIds=checkIds(raw.notes),cardIds=checkIds(raw.cards);checkIds(raw.events);checkIds(raw.reviews);checkIds(raw.attachments);
  const images=[];
  const imageMeta=raw.attachments.map(a=>{const bytes=D.validateImage({mime:a.mime,data:a.data});images.push({id:a.id,bytes});return {id:a.id,name:required(a.name,255),mime:a.mime,size:bytes.length,url:'/uploads/'+a.id};});
  const imageMap=new Map(imageMeta.map(a=>[a.id,a]));
  const cleanAttachments=arr=>list(arr,10).map(a=>{object(a);const image=imageMap.get(a.id);if(!image)throw D.error('备份图片引用无效');return image;});
  function cleanSuggestion(s){object(s);if(typeof s.confidence!=='number'||!Number.isFinite(s.confidence)||s.confidence<0||s.confidence>1)throw D.error('备份建议置信度无效');const id=identifier(s.id);const validated=D.makeSuggestion({original:required(s.original,5000),replacement:required(s.replacement,5000),type:required(s.type,100),explanation:required(s.explanation,3000),confidence:s.confidence});if(!['pending','accepted','ignored'].includes(s.status)||!['manual','ai','sample'].includes(s.origin))throw D.error('备份建议状态或来源无效');return {...validated,id,status:s.status,origin:s.origin,...(s.decidedAt?{decidedAt:timestamp(s.decidedAt)}:{})};}
  function cleanOCR(o){if(o===null)return null;object(o);const text=required(o.text,60000);if(o.mode!=='ai')throw D.error('备份识别模式无效');const uncertain=list(o.uncertain,100).map(u=>{object(u);const part=required(u.text,3000);if(!part||!text.includes(part)||typeof u.confidence!=='number'||!Number.isFinite(u.confidence)||u.confidence<0||u.confidence>1)throw D.error('备份识别不确定片段无效');return {text:part,reason:required(u.reason,1000),confidence:u.confidence};});return {text,uncertain,mode:'ai'};}
  function cleanRecall(r,n){object(r);if(r.noteId!==n.id||r.date!==n.date)throw D.error('备份回忆关联错误');if(!['manual','ai'].includes(r.mode))throw D.error('备份回忆模式无效');object(r.report);const report={};for(const k of ['remembered','missing','incorrect','priority'])report[k]=D.strings(r.report[k],100,10000);if(r.report.notice!==undefined)report.notice=required(r.report.notice,5000);return {id:identifier(r.id),noteId:n.id,date:n.date,sourceText:required(r.sourceText),attachments:cleanAttachments(r.attachments),report,mode:r.mode,createdAt:timestamp(r.createdAt)};}
  function cleanNote(n,isSnapshot=false){
    object(n);const clean={id:identifier(n.id),date:D.date(n.date),title:required(n.title,200),module:required(n.module,80),tags:D.tags(list(n.tags,20)),sourceText:required(n.sourceText,60000),correctedText:required(n.correctedText,60000)};
    if(!['draft','confirmed','generated'].includes(n.status))throw D.error('备份笔记状态无效');
    if(![null,'manual','ai'].includes(n.organizationMode))throw D.error('备份笔记整理模式无效');
    if(n.structured!==null)object(n.structured);if(n.status==='generated'&&!n.structured)throw D.error('已生成笔记缺少整理稿');
    list(n.suggestions,10000);checkIds(n.suggestions);list(n.recalls,10000);checkIds(n.recalls);
    Object.assign(clean,{status:n.status,attachments:cleanAttachments(n.attachments),ocr:cleanOCR(n.ocr),suggestions:n.suggestions.map(cleanSuggestion),structured:n.structured?D.structured(n.structured):null,organizationMode:n.organizationMode,recalls:n.recalls.map(r=>cleanRecall(r,clean)),createdAt:timestamp(n.createdAt),updatedAt:timestamp(n.updatedAt)});
    if(n.isDemo===true)clean.isDemo=true;
    if(!isSnapshot){list(n.history,10000);checkIds(n.history);clean.history=n.history.map(h=>{object(h);const snapshot=cleanNote(h.snapshot,true);if(snapshot.id!==clean.id||snapshot.date!==clean.date)throw D.error('备份历史版本关联错误');return {id:identifier(h.id),at:timestamp(h.at),action:required(h.action,200),snapshot};});}
    return clean;
  }
  const notes=raw.notes.map(n=>cleanNote(n)),noteMap=new Map(notes.map(n=>[n.id,n]));
  const events=raw.events.map(e=>({id:e.id,...D.eventFields(e),createdAt:timestamp(e.createdAt),updatedAt:timestamp(e.updatedAt),...(e.importKey!==undefined?{importKey:required(e.importKey,3000)}:{}),...(e.isDemo===true?{isDemo:true}:{})}));
  const cards=raw.cards.map(c=>{if(c.stale!==undefined&&typeof c.stale!=='boolean')throw D.error('备份卡片更新标记无效');if(!noteIds.has(c.noteId)||c.date!==noteMap.get(c.noteId).date)throw D.error('备份卡片日期或笔记关联错误');if(!Number.isInteger(c.stage)||c.stage<0||c.stage>5||!['high','normal'].includes(c.priority)||![null,'known','fuzzy','forgot'].includes(c.lastGrade))throw D.error('备份卡片状态错误');return {id:c.id,noteId:c.noteId,date:c.date,question:required(c.question,3000),answer:required(c.answer,10000),priority:c.priority,dueDate:D.date(c.dueDate),stage:c.stage,lastGrade:c.lastGrade,stale:c.stale===true,createdAt:timestamp(c.createdAt),...(c.isDemo===true?{isDemo:true}:{})};});
  const cardMap=new Map(cards.map(c=>[c.id,c]));
  const reviews=raw.reviews.map(r=>{if(!cardIds.has(r.cardId)||r.noteId!==cardMap.get(r.cardId).noteId)throw D.error('备份复习关联错误');if(!['known','fuzzy','forgot'].includes(r.grade))throw D.error('备份复习等级错误');return {id:r.id,cardId:r.cardId,noteId:r.noteId,date:D.date(r.date),grade:r.grade,previousDueDate:D.date(r.previousDueDate),nextDueDate:D.date(r.nextDueDate),createdAt:timestamp(r.createdAt)};});
  object(raw.settings);if(!['light','warm'].includes(raw.settings.theme))throw D.error('备份主题配置无效');
  return {state:{notes,events,cards,reviews,attachments:imageMeta,settings:{theme:raw.settings.theme},initialized:true},images};
}

const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  try{
    let url;try{url=new URL(req.url,'http://'+req.headers.host);}catch{throw D.error('请求网址无效');}
    if(!allowedHosts.has(url.hostname.toLowerCase()))throw D.error('此主机名未获允许，请使用本机地址或在 ALLOWED_HOSTS 中配置',403,'HOST_DENIED');
    if(req.headers.origin){const origin=new URL(req.headers.origin);if(origin.host!==req.headers.host)throw D.error('不允许跨站访问',403,'ORIGIN_DENIED');}
    if(req.headers['sec-fetch-site']==='cross-site')throw D.error('不允许跨站访问',403,'ORIGIN_DENIED');
    const method=req.method,p=url.pathname;
    if(p!=='/api/health'&&!hasAccess(req))return requireAccess(res);
    if(p.startsWith('/api/')){
      if(method==='GET'&&p==='/api/health')return send(res,200,{ok:true});
      if(method==='GET'&&p==='/api/state'){const s=store.load();return send(res,200,{today:D.today(),notes:s.notes,events:s.events,cards:s.cards,reviews:s.reviews,settings:s.settings,model:model.modelStatus(),stats:stats(s)});}
      if(method==='GET'&&p==='/api/backup'){const s=store.load();for(const a of s.attachments)a.data=store.readImage(a.id).toString('base64');return send(res,200,{app:'daily-review',version:1,exportedAt:D.now(),state:s},{'Content-Disposition':`attachment; filename="daily-review-${D.today()}.json"`});}
      if(method==='POST'&&p==='/api/restore'){const input=await body(req,50*1024*1024);const {state:s,images}=validateBackup(input);const old=store.load();for(const image of images){const existing=old.attachments.find(x=>x.id===image.id);if(existing&&!store.readImage(image.id).equals(image.bytes))throw D.error('备份图片 ID 与现有内容冲突',409);}
        // Stage image files first; save is one SQLite transaction. No user state is replaced before validation.
        const written=[];try{for(const image of images){const file=path.join(store.uploadDir,image.id);if(fs.existsSync(file)){if(!fs.readFileSync(file).equals(image.bytes))throw D.error('图片文件冲突',409);}else{store.writeImage(image.id,image.bytes);written.push(image.id);}}store.save(s);}catch(e){for(const id of written)try{fs.unlinkSync(path.join(store.uploadDir,id));}catch{}throw e;}
        return send(res,200,{ok:true,notes:s.notes.length});}
      if(method==='DELETE'&&p==='/api/data'){const b=await body(req);if(b.confirmation!=='DELETE')throw D.error('请输入 DELETE 确认删除');const old=store.load();store.save(emptyState());for(const a of old.attachments)try{fs.unlinkSync(path.join(store.uploadDir,a.id));}catch{}return send(res,200,{ok:true});}
      if(method==='POST'&&p==='/api/demo')return send(res,200,seed());
      if(method==='PATCH'&&p==='/api/settings'){const b=await body(req);if(!['light','warm'].includes(b.theme))throw D.error('未知主题');const s=store.load();s.settings.theme=b.theme;store.save(s);return send(res,200,s.settings);}
      if(method==='POST'&&p==='/api/upload'){const b=await body(req,12*1024*1024);const bytes=D.validateImage(b);const a={id:D.id(),name:D.text(b.name,255)||'图片',mime:b.mime,size:bytes.length,url:''};a.url='/uploads/'+a.id;store.writeImage(a.id,bytes);const s=store.load();s.attachments.push(a);try{store.save(s);}catch(e){fs.unlinkSync(path.join(store.uploadDir,a.id));throw e;}return send(res,201,a);}
      if(method==='POST'&&p==='/api/ocr'){const b=await body(req),images=attachments(store.load(),b.attachmentIds);if(!images.length)throw D.error('请先上传图片');return send(res,200,await model.recognize(imagePayload(images)));}
      if(method==='POST'&&p==='/api/notes'){const b=await body(req),s=store.load(),n=D.makeNote(b,attachments(s,b.attachmentIds));s.notes.unshift(n);store.save(s);return send(res,201,n);}
      const noteMatch=p.match(/^\/api\/notes\/([^/]+)(?:\/(.*))?$/);
      if(noteMatch){const payload=['POST','PATCH'].includes(method)?await body(req):{};const nid=noteMatch[1],action=noteMatch[2]||'',state=store.load(),note=getNote(state,nid);
        if(method==='GET'&&action==='export'){res.writeHead(200,{'Content-Type':'text/markdown; charset=utf-8','Content-Disposition':`attachment; filename="note-${note.date}.md"; filename*=UTF-8''${encodeURIComponent(note.title+'.md')}`,'Cache-Control':'no-store'});return res.end(D.markdown(note));}
        if(method==='PATCH'&&!action){const b=payload;D.history(note,'编辑记录');for(const key of ['title','module'])if(b[key]!==undefined)note[key]=D.text(b[key],key==='title'?200:80)||note[key];if(b.tags!==undefined)note.tags=D.tags(b.tags);if(b.sourceText!==undefined){const source=D.text(b.sourceText);if(note.status!=='draft'&&source!==note.sourceText)throw D.error('已确认的原始内容不可覆盖，请编辑校订稿',409,'SOURCE_IMMUTABLE');note.sourceText=source;}if(b.correctedText!==undefined){D.checkConfirmed(note);if(D.text(b.correctedText)!==note.correctedText)D.invalidateCards(state.cards,note.id);note.correctedText=D.text(b.correctedText);note.structured=null;note.status='confirmed';note.organizationMode=null;}if(b.structured!==undefined){D.checkConfirmed(note);if(JSON.stringify(b.structured)!==JSON.stringify(note.structured))D.invalidateCards(state.cards,note.id);note.structured=D.structured(b.structured);note.status='generated';note.organizationMode='manual';}store.save(state);return send(res,200,note);}
        if(method==='POST'&&action==='confirm'){if(note.status!=='draft')return send(res,200,note);if(!note.sourceText.trim())throw D.error('请输入或校对识别文字后再确认');D.history(note,'确认原始内容');note.correctedText=note.sourceText;note.status='confirmed';store.save(state);return send(res,200,note);}
        if(method==='POST'&&action==='ocr'){if(note.status!=='draft')throw D.error('已确认笔记不能重新识别并覆盖原文',409);if(!note.attachments.length)throw D.error('请先上传图片');const result=await model.recognize(imagePayload(note.attachments));const [s,n]=freshNote(note);D.history(n,'识别图片待校对');n.ocr=result;n.sourceText=result.text;store.save(s);return send(res,200,n);}
        if(method==='POST'&&action==='analyze'){D.checkConfirmed(note);const results=await model.analyze(note);const [s,n]=freshNote(note);D.history(n,'生成待确认纠错建议');const seen=new Set(n.suggestions.map(x=>x.original+'|'+x.replacement));for(const suggestion of results){if(!seen.has(suggestion.original+'|'+suggestion.replacement)){n.suggestions.push(D.makeSuggestion(suggestion,'ai'));seen.add(suggestion.original+'|'+suggestion.replacement);}}store.save(s);return send(res,200,n);}
        if(method==='POST'&&action==='suggestions'){D.checkConfirmed(note);const b=payload;D.history(note,'添加手动修改建议');note.suggestions.push(D.makeSuggestion(b));store.save(state);return send(res,201,note);}
        if(method==='POST'&&action.startsWith('suggestions/')){const b=payload;D.applySuggestion(note,action.slice('suggestions/'.length),b.decision);if(b.decision==='accepted')D.invalidateCards(state.cards,note.id);store.save(state);return send(res,200,note);}
        if(method==='POST'&&action==='organize'){D.checkConfirmed(note);const b=payload;if(!['manual','ai'].includes(b.mode))throw D.error('请选择手动或 AI 整理模式');const result=b.mode==='ai'?await model.organize(note):D.manualOrganize(note);const [s,n]=freshNote(note);D.history(n,b.mode==='ai'?'AI 整理笔记':'手动整理笔记');const cleanStructure=D.structured(result);if(JSON.stringify(cleanStructure)!==JSON.stringify(n.structured))D.invalidateCards(s.cards,n.id);n.structured=cleanStructure;n.organizationMode=b.mode;n.status='generated';store.save(s);return send(res,200,n);}
        if(method==='POST'&&action==='recalls'){D.checkConfirmed(note);const b=payload;if(!['manual','ai'].includes(b.mode))throw D.error('请选择回忆对照模式');const sourceText=D.text(b.text);if(!sourceText)throw D.error('请输入回忆内容');const imgs=attachments(state,b.attachmentIds);const report=b.mode==='ai'?await model.compareRecall(note,sourceText):D.manualCompare(note,sourceText);const [s,n]=freshNote(note);D.history(n,'保存当晚回忆复盘');const recall={id:D.id(),noteId:n.id,date:n.date,sourceText,attachments:imgs,report,mode:b.mode,createdAt:D.now()};n.recalls.push(recall);store.save(s);return send(res,201,recall);}
        if(method==='POST'&&action==='cards'){D.checkConfirmed(note);const b=payload;if(!['manual','ai'].includes(b.mode))throw D.error('请选择卡片生成模式');const list=b.mode==='ai'?await model.generateCards(note):D.manualCards(note);const [s,n]=freshNote(note);const cards=D.createCards(n,list,s.cards);s.cards.push(...cards.filter(c=>!s.cards.some(old=>old.id===c.id)));store.save(s);return send(res,201,{cards});}
      }
      const cardMatch=p.match(/^\/api\/cards\/([^/]+)\/answer$/);if(method==='POST'&&cardMatch){const b=await body(req),s=store.load(),card=s.cards.find(x=>x.id===cardMatch[1]);if(!card)throw D.error('卡片不存在',404);const review=D.reviewCard(card,b.grade,s.reviews);s.reviews.push(review);store.save(s);return send(res,200,{card,review});}
      if(method==='POST'&&p==='/api/events/import'){const b=await body(req,2*1024*1024);const {events,warnings}=parseICS(D.text(b.ics,1024*1024));const s=store.load(),keys=new Set(s.events.map(e=>e.importKey).filter(Boolean));let imported=0,duplicates=0;for(const e of events){if(keys.has(e.importKey)){duplicates++;continue;}try{const clean=D.eventFields(e);s.events.push({id:D.id(),...clean,importKey:e.importKey,createdAt:D.now(),updatedAt:D.now()});keys.add(e.importKey);imported++;}catch(err){warnings.push(`已跳过 ${e.title||'未命名日程'}：${err.message}`);}}store.save(s);return send(res,200,{imported,duplicates,warnings});}
      if(method==='POST'&&p==='/api/events'){const b=await body(req),s=store.load(),e={id:D.id(),...D.eventFields(b),createdAt:D.now(),updatedAt:D.now()};s.events.push(e);store.save(s);return send(res,201,e);}
      const eventMatch=p.match(/^\/api\/events\/([^/]+)$/);if(eventMatch&&['PATCH','DELETE'].includes(method)){const b=method==='PATCH'?await body(req):{};const s=store.load(),i=s.events.findIndex(e=>e.id===eventMatch[1]);if(i<0)throw D.error('日程不存在',404);if(method==='DELETE'){s.events.splice(i,1);store.save(s);return send(res,200,{ok:true});}Object.assign(s.events[i],D.eventFields({...s.events[i],...b}),{updatedAt:D.now()});store.save(s);return send(res,200,s.events[i]);}
      throw D.error('接口不存在或请求方式不正确',404,'NOT_FOUND');
    }
    if(!['GET','HEAD'].includes(method))throw D.error('请求方式不支持',405);
    if(p.startsWith('/uploads/')){const a=store.load().attachments.find(x=>x.id===p.slice(9));if(!a)throw D.error('图片不存在',404);res.writeHead(200,{'Content-Type':a.mime,'Content-Length':a.size,'Cache-Control':'no-store'});return res.end(method==='HEAD'?undefined:store.readImage(a.id));}
    const relative=decodeURIComponent(p==='/'?'/index.html':p);const file=path.resolve(ROOT,'public','.'+relative);const pub=path.join(ROOT,'public')+path.sep;
    if(!file.startsWith(pub)||!contentTypes[path.extname(file)]||!fs.existsSync(file)||!fs.statSync(file).isFile())throw D.error('页面不存在',404);
    res.writeHead(200,{'Content-Type':contentTypes[path.extname(file)],'Cache-Control':'no-cache',...(relative==='/sw.js'?{'Service-Worker-Allowed':'/'}:{})});res.end(method==='HEAD'?undefined:fs.readFileSync(file));
  }catch(e){const status=Number(e.status)||500;const message=status===500?'服务暂时无法完成请求，请重试。原有数据不会因此丢失。':e.message;if(status===500)console.error('Request failed:',e.name);if(!res.headersSent)send(res,status,{error:message,code:e.code||'SERVER_ERROR'});else res.end();}
});
server.requestTimeout=45000;server.headersTimeout=10000;
server.listen(PORT,HOST,()=>console.log(`每日复盘助手 http://${HOST}:${PORT} | data: ${store.directory}`));
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>server.close(()=>{store.close();process.exit(0);}));
