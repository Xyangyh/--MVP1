import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as D from '../lib/domain.mjs';
import {createStore,emptyState} from '../lib/store.mjs';

test('confirmed originals survive accepted and ignored corrections with versions',()=>{
  const n=D.makeNote({date:'2026-12-11',sourceText:'地球是平的。阅读后应主动回忆。'},[]);n.status='confirmed';n.correctedText=n.sourceText;
  const a=D.makeSuggestion({original:'地球是平的',replacement:'地球近似球形',confidence:.9});n.suggestions.push(a);D.applySuggestion(n,a.id,'accepted');
  assert.equal(n.sourceText,'地球是平的。阅读后应主动回忆。');assert.equal(n.correctedText,'地球近似球形。阅读后应主动回忆。');assert.equal(n.history.length,1);
  const b=D.makeSuggestion({original:'阅读',replacement:'朗读',confidence:.2});n.suggestions.push(b);D.applySuggestion(n,b.id,'ignored');assert.ok(n.correctedText.includes('阅读'));assert.equal(n.suggestions[1].status,'ignored');
});
test('ambiguous correction never does a global replacement',()=>{const n=D.makeNote({sourceText:'错。错。'},[]);n.status='confirmed';n.correctedText=n.sourceText;const s=D.makeSuggestion({original:'错',replacement:'对'});n.suggestions.push(s);assert.throws(()=>D.applySuggestion(n,s.id,'accepted'),e=>e.status===409);assert.equal(n.correctedText,n.sourceText);});
test('review scheduling advances 1 3 7 14 30 and resets forgot',()=>{
  let c={id:'c',noteId:'n',dueDate:'2026-12-11',stage:0};const reviews=[];let day='2026-12-11';
  for(const interval of [1,3,7,14,30]){const r=D.reviewCard(c,'known',reviews,day);reviews.push(r);assert.equal(c.dueDate,D.addDays(day,interval));day=c.dueDate;}
  const fuzzy=D.reviewCard(c,'fuzzy',reviews,day);assert.equal(c.stage,5);assert.equal(c.dueDate,D.addDays(day,1));reviews.push(fuzzy);day=c.dueDate;
  const forgot=D.reviewCard(c,'forgot',reviews,day);assert.equal(c.stage,0);assert.equal(c.dueDate,D.addDays(day,1));reviews.push(forgot);assert.throws(()=>D.reviewCard(c,'known',reviews,day),e=>e.status===409);
});
test('calendar date arithmetic crosses leap years and month boundary',()=>{assert.equal(D.addDays('2028-02-28',1),'2028-02-29');assert.equal(D.addDays('2026-12-31',1),'2027-01-01');assert.throws(()=>D.date('2026-02-29'));});
test('manual fallback is transparent and does not invent remembered facts',()=>{const n=D.makeNote({sourceText:'主动回忆可以检测掌握情况。\n间隔复习分散安排。'},[]);n.status='confirmed';n.correctedText=n.sourceText;n.structured=D.manualOrganize(n);const r=D.manualCompare(n,'主动回忆可以检测掌握情况。');assert.equal(r.remembered.length,1);assert.equal(r.missing.length,1);assert.match(r.notice,/字面/);assert.deepEqual(r.incorrect,[]);const cards=D.createCards(n,D.manualCards(n),[]);assert.ok(cards.length>=3);assert.equal(D.createCards(n,D.manualCards(n),cards).length,0);});
test('image type spoofing and oversized text rejected',()=>{assert.throws(()=>D.validateImage({mime:'image/png',data:Buffer.from('<script>bad</script>').toString('base64')}),e=>e.status===415);assert.throws(()=>D.text('a'.repeat(40001)));assert.throws(()=>D.eventFields({title:'test',date:'2026-12-11',startTime:'12:00',endTime:'11:00'}));});
test('SQLite survives a connection restart and reset does not reseed',()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'daily-review-unit-'));let s=createStore(dir);assert.equal(s.firstRun,true);const state=emptyState();state.notes.push(D.makeNote({sourceText:'持久化测试'},[]));s.save(state);s.close();s=createStore(dir);assert.equal(s.firstRun,false);assert.equal(s.load().notes[0].sourceText,'持久化测试');s.save(emptyState());s.close();s=createStore(dir);assert.equal(s.firstRun,false);assert.equal(s.load().notes.length,0);s.close();fs.rmSync(dir,{recursive:true,force:true});});
test('pending factual and OCR uncertainty is never taught or judged as established fact',()=>{
  const claim='水在任何条件下都在100摄氏度沸腾。';const n=D.makeNote({sourceText:claim},[]);n.status='confirmed';n.correctedText=claim;
  n.suggestions.push(D.makeSuggestion({original:claim,replacement:'应核对温度与气压条件。',type:'知识错误',confidence:.5}));n.structured=D.manualOrganize(n);
  const cards=D.manualCards(n);assert.ok(cards.length>=3);for(const card of cards.filter(c=>c.answer.includes(claim)))assert.match(card.answer,/待确认/);
  const recall=D.manualCompare(n,claim);assert.deepEqual(recall.remembered,[]);assert.deepEqual(recall.missing,[]);assert.deepEqual(recall.incorrect,[]);assert.match(recall.priority[0],/待确认/);
  n.suggestions=[];n.ocr={text:claim,uncertain:[{text:'100',confidence:.3,reason:'笔迹模糊'}]};
  for(const card of D.manualCards(n).filter(c=>c.answer.includes(claim)))assert.match(card.answer,/待确认/);
});
test('ignoring a suggestion preserves edited structured notes and removes pending treatment',()=>{
  const n=D.makeNote({sourceText:'先画受力图。'},[]);n.status='generated';n.correctedText=n.sourceText;n.structured={...D.manualOrganize(n),summary:'用户自己编辑的摘要'};n.organizationMode='manual';
  const suggestion=D.makeSuggestion({original:'先画受力图',replacement:'先列方程',confidence:.5});n.suggestions.push(suggestion);const previous=structuredClone(n.structured);
  D.applySuggestion(n,suggestion.id,'ignored');assert.deepEqual(n.structured,previous);assert.equal(n.status,'generated');assert.equal(n.organizationMode,'manual');assert.equal(D.manualCompare(n,n.sourceText).remembered[0],n.sourceText);
});
test('updated source invalidates old cards and regeneration refreshes same question without losing identity',()=>{
  const n=D.makeNote({date:'2020-01-01',sourceText:'牛顿第二定律说明力和质量的关系，F=mv。'},[]);n.status='confirmed';n.correctedText=n.sourceText;
  const originalCards=D.createCards(n,D.manualCards(n),[]);const originalId=originalCards[0].id;originalCards[0].stage=4;
  n.correctedText=n.correctedText.replace('F=mv','F=ma');D.invalidateCards(originalCards,n.id);assert.ok(originalCards.every(c=>c.stale));
  assert.throws(()=>D.reviewCard(originalCards[0],'known',[]),e=>e.code==='STALE_CARD');
  const refreshed=D.createCards(n,D.manualCards(n),originalCards);assert.equal(refreshed[0].id,originalId);assert.match(refreshed[0].answer,/F=ma/);assert.ok(!refreshed[0].answer.includes('F=mv'));assert.equal(refreshed[0].stage,0);assert.equal(refreshed[0].stale,false);
  assert.equal(D.createCards(n,D.manualCards(n),originalCards).length,0);assert.equal(originalCards.filter(c=>c.id===originalId).length,1);
});
