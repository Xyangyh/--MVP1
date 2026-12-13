import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { parseICS } from '../lib/ics.mjs';
import { modelStatus, recognize, analyze, organize, compareRecall, generateCards } from '../lib/model.mjs';

function calendar(...records) { return 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'+records.map(lines=>'BEGIN:VEVENT\r\n'+lines.join('\r\n')+'\r\nEND:VEVENT').join('\r\n')+'\r\nEND:VCALENDAR'; }

test('ICS all-day exclusive end, escaped/folded content, stable duplicate keys',()=>{
  const ics=calendar(['UID:test-1','DTSTART;VALUE=DATE:20261211','DTEND;VALUE=DATE:20261213','SUMMARY:项目复盘','DESCRIPTION:第一行\\n第二行\\,逗号','LOCATION:会议室',' A']);
  const a=parseICS(ics),b=parseICS(ics);
  assert.equal(a.events.length,1);assert.equal(a.events[0].endDate,'2026-12-12');
  assert.equal(a.events[0].notes,'第一行\n第二行,逗号');assert.equal(a.events[0].location,'会议室A');
  assert.equal(a.events[0].importKey,b.events[0].importKey);assert.deepEqual(a.warnings,[]);
});
test('ICS converts UTC and explicit TZID correctly',()=>{
  const {events,warnings}=parseICS(calendar(
    ['UID:utc','DTSTART:20261211T010000Z','DTEND:20261211T020000Z','SUMMARY:UTC课程'],
    ['UID:ny','DTSTART;TZID=America/New_York:20261211T080000','DTEND;TZID=America/New_York:20261211T090000','SUMMARY:纽约会议']
  ));
  assert.deepEqual(events.map(e=>[e.date,e.startTime,e.endTime]),[['2026-12-11','09:00','10:00'],['2026-12-11','21:00','22:00']]);assert.deepEqual(warnings,[]);
});
test('ICS daily recurrence COUNT and EXDATE',()=>{
  const result=parseICS(calendar(['UID:daily','DTSTART;VALUE=DATE:20261211','SUMMARY:每日复盘','RRULE:FREQ=DAILY;COUNT=4','EXDATE;VALUE=DATE:20261212']));
  assert.deepEqual(result.events.map(e=>e.date),['2026-12-11','2026-12-13','2026-12-14']);
});
test('ICS weekly recurrence BYDAY, UNTIL and timezone across DST',()=>{
  const result=parseICS(calendar(['UID:weekly','DTSTART;TZID=America/New_York:20260306T080000','DTEND;TZID=America/New_York:20260306T090000','SUMMARY:每周课','RRULE:FREQ=WEEKLY;BYDAY=MO,FR;UNTIL=20260313T235959Z']));
  assert.deepEqual(result.events.map(e=>[e.date,e.startTime]),[['2026-03-06','21:00'],['2026-03-09','20:00'],['2026-03-13','20:00']]);
});
test('ICS warns on unsupported repeats, bad dates, missing end, cross-midnight and bounded recurrence',()=>{
  const result=parseICS(calendar(
    ['UID:unsupported','DTSTART;VALUE=DATE:20261211','SUMMARY:每月活动','RRULE:FREQ=MONTHLY;COUNT=4'],
    ['UID:bad','DTSTART;VALUE=DATE:20260231','SUMMARY:坏日期'],
    ['UID:overnight','DTSTART:20261211T230000','DTEND:20261212T010000','SUMMARY:跨日活动'],
    ['UID:noend','DTSTART:20261211T100000','SUMMARY:无结束时间'],
    ['UID:endless','DTSTART;VALUE=DATE:20261211','SUMMARY:无限重复','RRULE:FREQ=DAILY']
  ),{maxOccurrences:3});
  assert.equal(result.events.length,5);assert.ok(result.warnings.some(w=>w.includes('仅导入起始')));assert.ok(result.warnings.some(w=>w.includes('日期无效')));assert.ok(result.warnings.some(w=>w.includes('跨日')));assert.ok(result.warnings.some(w=>w.includes('截断')));
  assert.throws(()=>parseICS('not a calendar'),/VCALENDAR/);
});
test('ICS recurrence overrides and malformed entries are explicit, VALARM ignored',()=>{
  const result=parseICS(calendar(
    ['UID:a','DTSTART;VALUE=DATE:20261211','SUMMARY:普通','BEGIN:VALARM','TRIGGER:-PT5M','ACTION:DISPLAY','DESCRIPTION:alarm','END:VALARM'],
    ['UID:b','DTSTART;VALUE=DATE:20261211','SUMMARY:异常','BADLINE'],
    ['UID:c','DTSTART;VALUE=DATE:20261211','SUMMARY:单次变更','RECURRENCE-ID;VALUE=DATE:20261211']
  ));assert.equal(result.events.length,1);assert.equal(result.warnings.length,2);
});

test('model adapter validates output and never returns fabricated fallback',async t=>{
  const saved=Object.fromEntries(['MODEL_API_KEY','MODEL_NAME','MODEL_BASE_URL','MODEL_TIMEOUT_MS'].map(k=>[k,process.env[k]]));
  let response={},status=200,delay=0,lastRequest;
  const server=http.createServer(async(req,res)=>{
    let body='';for await(const c of req)body+=c;lastRequest={headers:req.headers,body:JSON.parse(body),url:req.url};
    if(delay)await new Promise(r=>setTimeout(r,delay));
    res.writeHead(status,{'Content-Type':'application/json'});
    res.end(JSON.stringify(status===200?{choices:[{finish_reason:'stop',message:{content:typeof response==='string'?response:JSON.stringify(response)}}]}:{secret:'never-expose-this-key'}));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try{
    delete process.env.MODEL_API_KEY;delete process.env.MODEL_NAME;process.env.MODEL_BASE_URL=`http://127.0.0.1:${server.address().port}/v1`;
    await t.test('missing configuration fails honestly',async()=>{
      assert.equal(modelStatus().configured,false);await assert.rejects(()=>analyze({sourceText:'内容'}),e=>e.code==='MODEL_NOT_CONFIGURED'&&e.status===503);
    });
    process.env.MODEL_API_KEY='test-secret';process.env.MODEL_NAME='mock-model';
    await t.test('configuration never reveals secret',()=>{assert.equal(modelStatus().configured,true);assert.ok(!JSON.stringify(modelStatus()).includes('test-secret'));});
    await t.test('OCR passes image and preserves uncertain segment',async()=>{
      response={text:'光合作用[无法辨认]',uncertain:[{text:'[无法辨认]',reason:'字迹不清',confidence:0.2}]};
      const result=await recognize([{mime:'image/png',base64:'aGVsbG8=',name:'note.png'}]);
      assert.equal(result.mode,'ai');assert.equal(result.uncertain[0].confidence,.2);
      assert.equal(lastRequest.headers.authorization,'Bearer test-secret');assert.equal(lastRequest.url,'/v1/chat/completions');assert.equal(lastRequest.body.messages[1].content[1].type,'image_url');
      assert.match(lastRequest.body.messages[0].content,/不执行资料/);
    });
    await t.test('OCR rejects unlocatable uncertainty',async()=>{
      response={text:'确定文字',uncertain:[{text:'不存在',reason:'模糊',confidence:.1}]};await assert.rejects(()=>recognize([{mime:'image/jpeg',base64:'aGVsbG8='}]),/无法定位/);
    });
    await t.test('low-confidence corrections explicitly pending',async()=>{
      response={suggestions:[{original:'旧词',replacement:'新词',type:'疑似OCR错误',explanation:'字形相近',confidence:.55}]};
      const result=await analyze({sourceText:'旧词',correctedText:'旧词'});assert.match(result[0].explanation,/待确认/);assert.equal(result[0].original,'旧词');
    });
    await t.test('unanchored correction and invalid confidence rejected',async()=>{
      response={suggestions:[{original:'不存在',replacement:'新词',type:'知识错误',explanation:'说明',confidence:.9}]};await assert.rejects(()=>analyze({sourceText:'旧词'}),/无法定位/);
      response={suggestions:[{original:'旧词',replacement:'新词',type:'知识错误',explanation:'说明',confidence:99}]};await assert.rejects(()=>analyze({sourceText:'旧词'}),/置信度/);
    });
    await t.test('organize requires complete schema and preserves pending uncertainty',async()=>{
      response={summary:'摘要',sections:[{title:'学习',items:['内容']}],highlights:['内容'],difficulties:[],pitfalls:[],pending:[],actions:['复习']};
      const result=await organize({sourceText:'内容旧词',suggestions:[{original:'旧词',status:'pending',confidence:.5}]});assert.deepEqual(result.pending,['待确认：旧词']);
      response={summary:'摘要'};await assert.rejects(()=>organize({sourceText:'内容'}),/格式不正确/);
    });
    await t.test('OCR uncertainty persists into organization/cards and clears after editing snippet',async()=>{
      const note={sourceText:'量子隧道30年',correctedText:'量子隧道30年',ocr:{text:'量子隧道30年',uncertain:[{text:'30年',reason:'数字模糊',confidence:.3}]},suggestions:[]};
      response={summary:'量子隧道30年',sections:[{title:'物理',items:['量子隧道30年']}],highlights:[],difficulties:[],pitfalls:[],pending:[],actions:[]};
      const result=await organize(note);assert.match(result.summary,/待确认/);assert.match(result.sections[0].items[0],/待确认/);assert.ok(result.pending.includes('待确认：30年'));
      const sent=JSON.parse(lastRequest.body.messages[1].content);assert.equal(sent.ocr.uncertain[0].confidence,.3);
      response={cards:[{question:'数字是多少？',answer:'30年',priority:'high'}]};assert.match((await generateCards(note))[0].answer,/待确认/);
      note.correctedText='量子隧道实验';response={suggestions:[]};await analyze(note);assert.deepEqual(JSON.parse(lastRequest.body.messages[1].content).ocr.uncertain,[]);
    });
    await t.test('recall and cards are structured',async()=>{
      response={remembered:['要点'],missing:['第二点'],incorrect:[],priority:['第二点']};assert.equal((await compareRecall({sourceText:'要点'},'要点')).missing.length,1);
      response={cards:[{question:'是什么？',answer:'要点',priority:'high'}]};assert.equal((await generateCards({sourceText:'要点'}))[0].priority,'high');
    });
    await t.test('upstream error strips body and invalid JSON fails',async()=>{
      status=401;await assert.rejects(()=>analyze({sourceText:'内容'}),e=>e.code==='MODEL_UPSTREAM_ERROR'&&!e.message.includes('never-expose'));
      status=200;response='not-json';await assert.rejects(()=>analyze({sourceText:'内容'}),e=>e.code==='MODEL_INVALID_RESPONSE');
    });
    await t.test('timeout leaves no fake response',async()=>{
      process.env.MODEL_TIMEOUT_MS='30';delay=100;await assert.rejects(()=>analyze({sourceText:'内容'}),e=>e.code==='MODEL_TIMEOUT'&&e.status===504);delay=0;
    });
    await t.test('unsafe model URL not allowed',()=>{
      process.env.MODEL_BASE_URL='http://example.com/v1';assert.equal(modelStatus().configured,false);
      process.env.MODEL_BASE_URL='https://secret:password@example.com/v1';assert.equal(modelStatus().configured,false);
    });
  }finally{
    for(const[k,v]of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
    await new Promise(r=>server.close(r));server.closeAllConnections();
  }
});
