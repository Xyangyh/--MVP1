import {randomUUID} from 'node:crypto';
export const id=()=>randomUUID();
export const now=()=>new Date().toISOString();
export function today(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}
export function error(message,status=400,code='VALIDATION_ERROR'){return Object.assign(new Error(message),{status,code});}
export function text(value,max=40000,fallback=''){if(value===undefined)return fallback;if(typeof value!=='string'||value.length>max)throw error(`文本格式错误或超过 ${max} 字限制`);return value.trim();}
export function date(value){const s=text(value,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s+'T00:00:00Z'))||new Date(s+'T00:00:00Z').toISOString().slice(0,10)!==s)throw error('日期必须是有效的 YYYY-MM-DD');return s;}
export function addDays(value,days){let d=new Date(value+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}
export function strings(value,maxItems=50,maxLength=1000){if(!Array.isArray(value)||value.length>maxItems)throw error('列表格式不正确');return value.map(x=>text(x,maxLength));}
export function tags(value=[]){return [...new Set(strings(value,20,40))].filter(Boolean);}
export function structured(value){if(!value||typeof value!=='object'||Array.isArray(value))throw error('笔记结构不正确');if(!Array.isArray(value.sections)||value.sections.length>40)throw error('模块结构不正确');return {summary:text(value.summary,5000),sections:value.sections.map(s=>({title:text(s.title,200),items:strings(s.items,80,5000)})),highlights:strings(value.highlights??[],50,5000),difficulties:strings(value.difficulties??[],50,5000),pitfalls:strings(value.pitfalls??[],50,5000),pending:strings(value.pending??[],50,5000),actions:strings(value.actions??[],50,5000)};}
export function history(note,action){const snapshot=structuredClone(note);delete snapshot.history;note.history.push({id:id(),at:now(),action,snapshot});note.updatedAt=now();}
export function makeNote(body,attachments){const d=date(body.date||today());return {id:id(),date:d,title:text(body.title,200)||'未命名记录',module:text(body.module,80)||'日常记录',tags:tags(body.tags),sourceText:text(body.sourceText),correctedText:'',status:'draft',attachments,ocr:null,suggestions:[],structured:null,organizationMode:null,history:[],recalls:[],createdAt:now(),updatedAt:now()};}
export function checkConfirmed(note){if(note.status==='draft')throw error('请先校对并确认原始内容',409,'NOT_CONFIRMED');}
export function makeSuggestion(body,origin='manual'){const original=text(body.original,5000),replacement=text(body.replacement,5000);if(!original)throw error('请填写需要修改的原文');const conf=body.confidence??0.5;if(typeof conf!=='number'||!Number.isFinite(conf)||conf<0||conf>1)throw error('置信度应为 0 到 1');return {id:id(),original,replacement,type:text(body.type,100)||'表达不清',explanation:text(body.explanation,3000)||'由用户手动添加，请核对后决定。',confidence:conf,status:'pending',origin};}
export function applySuggestion(note,sid,decision){checkConfirmed(note);if(!['accepted','ignored'].includes(decision))throw error('修改决定无效');const s=note.suggestions.find(x=>x.id===sid);if(!s)throw error('修改建议不存在',404);if(s.status!=='pending')throw error('该建议已经处理',409);if(decision==='accepted'){const parts=note.correctedText.split(s.original);if(parts.length!==2)throw error('原文位置已变化或出现多次，请先手动编辑对应位置再忽略此建议',409,'AMBIGUOUS_CORRECTION');history(note,'接受修改建议');note.correctedText=parts[0]+s.replacement+parts[1];}else history(note,'忽略修改建议');s.status=decision;s.decidedAt=now();if(decision==='accepted'){note.structured=null;note.status='confirmed';note.organizationMode=null;}return note;}
export function manualOrganize(note){checkConfirmed(note);const lines=note.correctedText.split(/\n+/).map(s=>s.trim()).filter(Boolean);return {summary:lines[0]||note.title,sections:[{title:note.module,items:lines}],highlights:[],difficulties:[],pitfalls:note.suggestions.filter(s=>s.status==='accepted').map(s=>`${s.original} → ${s.replacement}`),pending:note.suggestions.filter(s=>s.status==='pending').map(s=>`${s.original}：${s.explanation}`),actions:[]};}
function uncertainFragments(note){
  const suggestions=note.suggestions.filter(s=>s.status==='pending').map(s=>s.original);
  const ignored=new Set(note.suggestions.filter(s=>s.status==='ignored').map(s=>s.original));
  const ocr=(note.ocr?.uncertain||[]).map(s=>s.text).filter(s=>note.correctedText.includes(s)&&!ignored.has(s));
  return [...new Set([...suggestions,...ocr].filter(Boolean))];
}
function pointUncertain(note,value){return value.includes('待确认')||uncertainFragments(note).some(fragment=>value.includes(fragment));}
function points(note){const s=note.structured;return [...new Set([...(s?.highlights||[]),...(s?.pitfalls||[]),...note.suggestions.filter(x=>x.status==='accepted').map(x=>x.replacement),...(note.recalls.at(-1)?.report.priority||[]),...(s?.sections||[]).flatMap(x=>x.items),...note.correctedText.split(/\n+/)].map(x=>x.trim()).filter(Boolean))];}
export function manualCompare(note,recall){
  const normalized=s=>s.replace(/[\s，。！？,.!?；;：:]/g,'').toLowerCase();const r=normalized(recall);
  const all=points(note).slice(0,30),uncertain=all.filter(x=>pointUncertain(note,x)),items=all.filter(x=>!pointUncertain(note,x));
  const remembered=items.filter(x=>r.includes(normalized(x)));const missing=items.filter(x=>!remembered.includes(x));
  return {remembered,missing,incorrect:[],priority:[...uncertain.map(x=>'待确认：'+x),...missing].slice(0,6),notice:'手动模式仅按字面匹配生成核对清单；未匹配不代表没有记住，未进行语义判断或事实纠错。含待处理建议或仍未辨清的内容只列为待确认，不作为记忆正确性的标准。'};
}
export function manualCards(note){
  const items=points(note);if(!items.length)return [];
  const candidates=items.slice(0,8).map((answer,i)=>pointUncertain(note,answer)?
    {question:`「${note.title}」要点 ${i+1} 尚待确认，请对照原始资料核实哪些内容？`,answer:`待确认：${answer}\n请核对原图、可靠资料或处理修改建议后，再把它作为确定知识复习。`,priority:'high'}:
    {question:`回忆「${note.title}」要点 ${i+1}：${answer.slice(0,12)}${answer.length>12?'…':''} 的完整内容是什么？`,answer,priority:i<3?'high':'normal'});
  if(candidates.length<3){const uncertain=pointUncertain(note,note.correctedText);candidates.push({question:uncertain?`「${note.title}」的哪些原始内容仍需核实？`:`「${note.title}」的核心内容是什么？请用自己的话概括。`,answer:uncertain?'待确认：以下原文含未解决的问题，不应直接作为标准答案。\n'+note.correctedText:note.correctedText,priority:'normal'});}
  if(candidates.length<3){const corrections=note.suggestions.filter(s=>s.status==='accepted');candidates.push({question:`「${note.title}」有哪些已确认的纠错点？`,answer:corrections.length?corrections.map(s=>`${s.original} → ${s.replacement}（用户已接受）`).join('\n'):'目前没有已确认的纠错点。待确认或已忽略的建议不作为正确答案，请对照原始内容自行检查。',priority:'normal'});}
  return candidates;
}
export function invalidateCards(cards,noteId){for(const card of cards)if(card.noteId===noteId)card.stale=true;}
export function createCards(note,list,existing){
  checkConfirmed(note);if(!Array.isArray(list)||list.length>8)throw error('卡片数量不正确');
  const dueDate=note.date<today()?today():addDays(note.date,1),result=[],seen=new Set();
  for(const x of list){
    const question=text(x.question,3000),answer=text(x.answer,10000),priority=x.priority==='high'?'high':'normal';if(!question||!answer||seen.has(question))continue;seen.add(question);
    const card=existing.find(c=>c.noteId===note.id&&c.question===question);
    if(card){
      const changed=card.answer!==answer;if(!changed&&!card.stale&&card.priority===priority)continue;
      Object.assign(card,{answer,priority,stale:false});if(changed)Object.assign(card,{stage:0,lastGrade:null,dueDate});result.push(card);
    }else result.push({id:id(),noteId:note.id,date:note.date,question,answer,priority,dueDate,stage:0,lastGrade:null,stale:false,createdAt:now()});
  }
  return result;
}
export function reviewCard(card,grade,reviews,on=today()){if(card.stale)throw error('笔记已更新，请重新生成复习卡片后再复习',409,'STALE_CARD');if(!['forgot','fuzzy','known'].includes(grade))throw error('请选择不会、模糊或掌握');if(card.dueDate>on)throw error('该卡片尚未到期',409,'NOT_DUE');if(reviews.some(r=>r.cardId===card.id&&r.date===on))throw error('这张卡片今天已经复习过',409,'ALREADY_REVIEWED');const intervals=[1,3,7,14,30];const previousDueDate=card.dueDate;let interval=1;if(grade==='known'){interval=intervals[Math.min(card.stage,4)];card.stage=Math.min(card.stage+1,5);}else if(grade==='forgot')card.stage=0;card.lastGrade=grade;card.dueDate=addDays(on,interval);return {id:id(),cardId:card.id,noteId:card.noteId,date:on,grade,previousDueDate,nextDueDate:card.dueDate,createdAt:now()};}
export function eventFields(body){const d=date(body.date),endDate=date(body.endDate||d);const allDay=body.allDay===true;const title=text(body.title,200);if(!title)throw error('请输入日程标题');if(endDate<d)throw error('结束日期不能早于开始日期');const startTime=allDay?'':text(body.startTime,5),endTime=allDay?'':text(body.endTime,5);if(!allDay&&(!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(endTime)||startTime>=endTime||endDate!==d))throw error('请选择当天有效的起止时间，结束须晚于开始');const color=text(body.color,7)||'#6e8b72';if(!/^#[0-9a-fA-F]{6}$/.test(color))throw error('颜色格式不正确');return {title,type:text(body.type,40)||'activity',date:d,endDate,startTime,endTime,allDay,location:text(body.location,300),notes:text(body.notes,5000),color};}
export function validateImage(body){const mime=body.mime;if(!['image/jpeg','image/png','image/webp'].includes(mime))throw error('仅支持 JPEG、PNG 和 WEBP 图片',415);if(typeof body.data!=='string'||!body.data.length||body.data.length>12*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(body.data))throw error('图片数据无效');const bytes=Buffer.from(body.data,'base64');if(!bytes.length||bytes.length>8*1024*1024)throw error('每张图片最大 8MB',413);const valid=mime==='image/jpeg'?bytes.length>3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255:mime==='image/png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP';if(!valid)throw error('文件内容与图片类型不匹配',415);return bytes;}
export function markdown(note){const s=note.structured;let out=`# ${note.title}\n\n日期：${note.date}  \n模块：${note.module}  \n标签：${note.tags.join('、')}\n\n## 原始内容\n\n${note.sourceText}\n\n## 校订稿\n\n${note.correctedText}\n`;if(s){out+=`\n## 今日内容摘要\n\n${s.summary}\n`;for(const sec of s.sections)out+=`\n### ${sec.title}\n\n${sec.items.map(x=>'- '+x).join('\n')}\n`;for(const [key,title] of [['highlights','重点'],['difficulties','难点'],['pitfalls','易错点'],['pending','待确认问题'],['actions','后续行动']])out+=`\n## ${title}\n\n${s[key].map(x=>'- '+x).join('\n')||'暂无'}\n`;}out+='\n## 纠错记录\n\n'+(note.suggestions.map(x=>`- [${x.status}] ${x.original} → ${x.replacement}\n  ${x.explanation}；置信度 ${x.confidence}；来源 ${x.origin}`).join('\n')||'暂无')+'\n';for(const r of note.recalls){out+=`\n## 当晚回忆 ${r.createdAt}\n\n${r.sourceText}\n\n${r.report.notice||''}\n`;for(const [key,title]of [['remembered','已记住或字面匹配'],['missing','遗漏或未匹配'],['incorrect','可能记错'],['priority','优先复习']])out+=`\n### ${title}\n\n${r.report[key].map(x=>'- '+x).join('\n')||'暂无'}\n`;}return out;}
