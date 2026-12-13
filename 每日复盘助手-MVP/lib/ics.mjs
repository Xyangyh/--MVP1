import { createHash } from 'node:crypto';

const DAY = 86400000;
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const formatters = new Map();
const pad = n => String(n).padStart(2, '0');
const dayString = p => `${p.year}-${pad(p.month)}-${pad(p.day)}`;
const timeString = p => `${pad(p.hour)}:${pad(p.minute)}`;
const dayNumber = p => Date.UTC(p.year, p.month - 1, p.day) / DAY;
function fromDay(n) { const d = new Date(n * DAY);return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }; }
function validParts(p) {
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day));
  return p.year >= 1900 && p.year <= 2200 && d.getUTCFullYear() === p.year && d.getUTCMonth() + 1 === p.month && d.getUTCDate() === p.day && (p.hour ?? 0) < 24 && (p.minute ?? 0) < 60 && (p.second ?? 0) < 60;
}
function partsAt(epoch, zone) {
  let f = formatters.get(zone);
  if (!f) { f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });formatters.set(zone, f); }
  return Object.fromEntries(f.formatToParts(epoch).filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
}
function toEpoch(p, zone) {
  const desired = Date.UTC(p.year, p.month - 1, p.day, p.hour || 0, p.minute || 0, p.second || 0);
  if (zone === 'UTC') return desired;
  let guess = desired;
  for (let i = 0; i < 4; i++) {
    const seen = partsAt(guess, zone);
    const offset = desired - Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute, seen.second);
    guess += offset;if (!offset) break;
  }
  const check = partsAt(guess, zone);
  if (['year', 'month', 'day', 'hour', 'minute', 'second'].some(k => (p[k] || 0) !== check[k])) throw new Error('时间落在时区夏令时跳变的无效时段');
  return guess;
}
function unescapeText(value = '') { return value.replace(/\\([nN,;\\])/g, (_, c) => /[nN]/.test(c) ? '\n' : c); }
function parseProperty(line) {
  let split = -1, quote = false;
  for (let i = 0; i < line.length; i++) { if (line[i] === '"') quote = !quote;if (line[i] === ':' && !quote) { split = i;break; } }
  if (split < 1) throw new Error('属性缺少冒号');
  const spec = line.slice(0, split).split(';');const name = spec.shift().toUpperCase(); const params = {};
  for (const s of spec) { const eq = s.indexOf('=');if (eq > 0) params[s.slice(0, eq).toUpperCase()] = s.slice(eq + 1).replace(/^"|"$/g, ''); }
  return { name, params, value: line.slice(split + 1) };
}
function parseDate(prop, fallbackZone) {
  if (!prop) throw new Error('缺少 DTSTART');
  const v = prop.value.trim();const date = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (date && (!prop.params.VALUE || prop.params.VALUE === 'DATE')) {
    const p = { year: +date[1], month: +date[2], day: +date[3] };if (!validParts(p)) throw new Error('日期无效');
    return { allDay: true, parts: p, day: dayNumber(p) };
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(v);
  if (!m || prop.params.VALUE === 'DATE') throw new Error('日期时间格式无效');
  const p = { year: +m[1], month: +m[2], day: +m[3], hour: +m[4], minute: +m[5], second: +(m[6] || 0) };
  if (!validParts(p)) throw new Error('日期或时间无效');
  const zone = m[7] ? 'UTC' : prop.params.TZID || fallbackZone;
  return { allDay: false, parts: p, zone, epoch: toEpoch(p, zone), day: dayNumber(p) };
}
function property(events, name) { return events.find(p => p.name === name); }
function durationMS(value) {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value);
  if (!m || !m.slice(1).some(x => x)) throw new Error('DURATION 无效');
  return ((+m[1] || 0) * 7 + (+m[2] || 0)) * DAY + (+m[3] || 0) * 3600000 + (+m[4] || 0) * 60000 + (+m[5] || 0) * 1000;
}
function recurrence(props, start, max, warn) {
  const rr = property(props, 'RRULE');
  if (!rr) return [start.day];
  const rules = {};
  for (const item of rr.value.toUpperCase().split(';')) { const pair = item.split('=');if (pair.length !== 2 || !pair[0] || !pair[1] || rules[pair[0]]) throw new Error('RRULE 格式异常');rules[pair[0]] = pair[1]; }
  const unsupported = Object.keys(rules).filter(k => !['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'WKST'].includes(k));
  if (!['DAILY', 'WEEKLY'].includes(rules.FREQ) || unsupported.length || (rules.BYDAY && rules.FREQ !== 'WEEKLY')) {
    warn('不支持此重复规则，仅导入起始日程；支持 DAILY 和 WEEKLY（可含 BYDAY）。');return [start.day];
  }
  const interval = rules.INTERVAL ? Number(rules.INTERVAL) : 1;
  const count = rules.COUNT ? Number(rules.COUNT) : Infinity;
  if (!Number.isInteger(interval) || interval < 1 || interval > 366 || (count !== Infinity && (!Number.isInteger(count) || count < 1))) throw new Error('RRULE 的 INTERVAL 或 COUNT 无效');
  const wkst = rules.WKST || 'MO';if (!DAYS.includes(wkst)) throw new Error('RRULE 的 WKST 无效');
  const bydays = rules.BYDAY ? rules.BYDAY.split(',') : [DAYS[new Date(start.day * DAY).getUTCDay()]];
  if (!bydays.every(d => DAYS.includes(d))) { warn('不支持带序号的 BYDAY，仅导入起始日程。');return [start.day]; }
  let until;
  if (rules.UNTIL) until = parseDate({ value: rules.UNTIL, params: {} }, start.zone || 'Asia/Shanghai');
  const results = [];const startWeek = start.day - ((new Date(start.day * DAY).getUTCDay() - DAYS.indexOf(wkst) + 7) % 7);
  const withinUntil = n => {
    if (!until) return true;
    if (until.allDay || start.allDay) return n <= until.day;
    const next = { ...start.parts, ...fromDay(n) };return toEpoch(next, start.zone) <= until.epoch;
  };
  // Bound scanning to five years and output to max. No unbounded RRULE work.
  for (let n = start.day; n <= start.day + 1830; n++) {
    if (!withinUntil(n)) break;
    const selected = rules.FREQ === 'DAILY' ? (n - start.day) % interval === 0 : Math.floor((n - startWeek) / 7) % interval === 0 && bydays.includes(DAYS[new Date(n * DAY).getUTCDay()]);
    if (selected || n === start.day) results.push(n);
    if (results.length >= count) break;
    if (results.length >= max) { warn(`重复日程最多展开 ${max} 次，已截断；请按需要分批导入。`);break; }
    if (n === start.day + 1830) warn('重复规则超出五年扫描范围，后续日期未导入。');
  }
  return results;
}

/** Parse iCalendar safely; unsupported complex recurrence is explicit rather than silently expanded. */
export function parseICS(input, { timezone = 'Asia/Shanghai', maxOccurrences = 120 } = {}) {
  if (typeof input !== 'string' || Buffer.byteLength(input) > 1_000_000) throw Object.assign(new Error('ICS 文件须为文本，且不超过 1 MB。'), { status: 400 });
  partsAt(Date.now(), timezone);
  const limit = Math.max(1, Math.min(365, Number(maxOccurrences) || 120));
  const warnings = [], events = [], groups = [];
  const rawLines = input.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const lines = [];
  for (const line of rawLines) { if (/^[ \t]/.test(line) && lines.length) lines[lines.length - 1] += line.slice(1);else lines.push(line); }
  if (!lines.some(l => l.toUpperCase() === 'BEGIN:VCALENDAR') || !lines.some(l => l.toUpperCase() === 'END:VCALENDAR')) throw Object.assign(new Error('不是完整的标准 ICS 日历文件（缺少 VCALENDAR 起止标记）。'), { status: 400 });
  let current = null, subcomponent = 0;
  for (const line of lines) {
    const upper = line.toUpperCase();
    if (upper === 'BEGIN:VEVENT') { if (current) warnings.push('跳过未闭合的日程记录。');current = [];subcomponent = 0;continue; }
    if (upper === 'END:VEVENT') { if (current) groups.push(current);current = null;continue; }
    if (!current || !line) continue;
    if (upper.startsWith('BEGIN:')) { subcomponent++;continue; }
    if (upper.startsWith('END:')) { subcomponent=Math.max(0,subcomponent-1);continue; }
    if (subcomponent) continue;
    try { current.push(parseProperty(line)); } catch { current.push({ name: '_INVALID', value: line }); }
  }
  if (current) warnings.push('末尾日程未闭合，已跳过。');
  if (groups.length > 500) warnings.push('单次最多处理 500 条日程定义，后续记录已跳过。');
  for (let index=0;index<Math.min(groups.length,500);index++) {
    const props = groups[index];const label = `第 ${index+1} 条日程`;
    const warn = message => warnings.push(`${label}：${message}`);
    try {
      if (property(props, '_INVALID')) throw new Error('含无法解析的属性');
      if (property(props, 'STATUS')?.value.toUpperCase() === 'CANCELLED') { warn('已取消，未导入。');continue; }
      if (property(props, 'RECURRENCE-ID')) { warn('重复事件的单次变更暂不支持，已跳过；请在应用中手动调整。');continue; }
      const start = parseDate(property(props, 'DTSTART'), timezone);
      const endProp = property(props, 'DTEND'),duration = property(props,'DURATION');
      const end = endProp ? parseDate(endProp, start.zone || timezone) : null;
      if (end && end.allDay !== start.allDay) throw new Error('起止时间类型不一致');
      if (duration && end) throw new Error('不能同时包含 DTEND 和 DURATION');
      let span;
      if (start.allDay) {
        span = end ? end.day-start.day : duration ? durationMS(duration.value)/DAY : 1;
        if (!Number.isInteger(span) || span < 1 || span > 366) throw new Error('全天活动结束日期必须晚于开始日期，跨度不超过366天');
      } else {
        span = end ? end.epoch-start.epoch : duration ? durationMS(duration.value) : 3600000;
        if (!end && !duration) warn('未提供结束时间，按 1 小时导入，请核对。');
        if (span <= 0 || span > DAY) throw new Error('开始结束时间不合法或跨日过长，请手动拆分');
      }
      const summary = unescapeText(property(props, 'SUMMARY')?.value || '').trim();
      if (!summary || summary.length > 300) throw new Error('标题为空或超过300字符');
      const uid = unescapeText(property(props, 'UID')?.value || '').trim() || 'generated-' + createHash('sha256').update(JSON.stringify(props)).digest('hex').slice(0, 24);
      const colorRaw = property(props,'COLOR')?.value || property(props,'X-APPLE-CALENDAR-COLOR')?.value || '';
      const color = /^#[0-9a-f]{6}$/i.test(colorRaw) ? colorRaw : '#6f8b71';
      const typeRaw=property(props,'CATEGORIES')?.value || '';
      const type = /课程|class|course/i.test(typeRaw) ? 'course' : 'activity';
      const exclusions = [];
      for (const p of props.filter(x=>x.name==='EXDATE')) {
        for(const value of p.value.split(',')) { try { exclusions.push(parseDate({...p,value},start.zone||timezone)); } catch { warn('EXDATE 无效，对应排除日期未应用，请核对。'); } }
      }
      if(property(props,'RDATE')) warn('RDATE 额外重复日期暂不支持，未展开；请手动补充。');
      const days = recurrence(props,start,limit,warn);
      for (const n of days) {
        const local = {...start.parts,...fromDay(n)};
        const epoch = start.allDay ? null : toEpoch(local,start.zone);
        if(exclusions.some(x=>x.allDay ? x.day===n : !start.allDay && x.epoch===epoch)) continue;
        let date,endDate,startTime='',endTime='';
        if(start.allDay) { date=dayString(local);endDate=dayString(fromDay(n+span-1)); }
        else {
          const s=partsAt(epoch,timezone),e=partsAt(epoch+span,timezone);
          date=dayString(s);endDate=dayString(e);startTime=timeString(s);endTime=timeString(e);
          if(date!==endDate || endTime<=startTime) { warn(`转换为${timezone}后跨日或不足一分钟，未导入 ${date}；请手动拆分。`);continue; }
        }
        events.push({ title:summary,type,date,endDate,startTime,endTime,allDay:start.allDay,location:unescapeText(property(props,'LOCATION')?.value||'').slice(0,1000),notes:unescapeText(property(props,'DESCRIPTION')?.value||'').slice(0,10000),color,importKey:uid+'|'+date+'|'+startTime,uid });
        if(events.length>=1000) { warnings.push('单次导入上限为1000个展开日程，后续已跳过。');return {events,warnings}; }
      }
    } catch(e) { warn(`已跳过：${e.message}。`); }
  }
  if(!groups.length) warnings.push('未发现可导入的 VEVENT 日程。');
  return {events,warnings};
}
