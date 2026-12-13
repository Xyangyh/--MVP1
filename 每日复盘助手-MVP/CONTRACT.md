# Daily Review MVP implementation contract

Node >=24, ES modules, built-in node:sqlite, http server. No build step. Root owns package.json, tests, README; backend owns server.mjs, lib/store.mjs, lib/domain.mjs; frontend owns public/; adapters own lib/model.mjs and lib/ics.mjs plus adapter tests. Base localhost:4180.

## API
All JSON errors `{error,code?}`. All writes same-origin checked. `/api/state` returns `{today,notes:[],events:[],cards:[],reviews:[],settings:{theme},model:{configured,model,baseUrl},stats:{...}}`. today uses Asia/Shanghai. IDs UUID strings. Data has no secrets. Each note includes attachments as full metadata objects. Successful mutations return entity or `{...}` described below. POST note returns note, PATCH note returns note. POST analyze/organize/suggestion/confirm returns updated note. POST recall returns recall. POST cards returns `{cards:[...]}`. POST card answer returns `{card,review}`. DELETE returns `{ok:true}`. Note refs always `noteId`.

Note `{id,date,title,module,tags:[],sourceText,correctedText,status:'draft'|'confirmed'|'generated',attachments:[],ocr:null|{text,uncertain:[],mode},suggestions:[],structured:null|{summary,sections:[{title,items:[]}],highlights:[],difficulties:[],pitfalls:[],pending:[],actions:[]},organizationMode:'manual'|'ai'|null,history:[],recalls:[],createdAt,updatedAt}`. Source text immutable after confirm; user edits correctedText thereafter. sourceText is the user's confirmed baseline, OCR raw text separately persisted in ocr. Attachment `{id,name,mime,size,url}`; history `{id,at,action,snapshot}`. No source overwrite when accepting suggestions.

- GET `/api/health` -> `{ok:true}`
- GET `/api/state`
- POST `/api/upload` `{name,mime,data}` base64; <=8MB each; JPEG PNG WEBP validated by signature. Returns attachment metadata. Serve only validated bytes from `/uploads/:id`.
- POST `/api/ocr` `{attachmentIds:[...]}` -> `{text,uncertain:[{text,reason,confidence}],mode:'ai'}` for recall image recognition, no note mutation.
- POST `/api/notes` `{date,title,module,tags,sourceText,attachmentIds:[]}` -> note (draft). date YYYY-MM-DD.
- PATCH `/api/notes/:id` `{title,module,tags,sourceText (draft only),correctedText,structured}` -> note, history saved. Cannot arbitrary patch other fields.
- POST `/api/notes/:id/ocr` -> recognize note attachments, save raw ocr and draft sourceText; return note. Only draft.
- POST `/api/notes/:id/confirm` -> locks sourceText, initializes correctedText, status confirmed.
- POST `/api/notes/:id/analyze` -> AI suggestions, only after confirmed, no auto acceptance.
- POST `/api/notes/:id/suggestions` `{original,replacement,type,explanation,confidence}` -> append manually entered suggestion (`origin:'manual'`), note returned. Manual path supports no-model correction.
- POST `/api/notes/:id/suggestions/:sid` `{decision:'accepted'|'ignored'}` -> note; accept only exact unique original substring, else 409. Do not override original.
- POST `/api/notes/:id/organize` `{mode:'manual'|'ai'}` -> note. manual structured note directly from corrected text, transparent `organizationMode:'manual'`. AI organization must not alter approved source facts, retain uncertainty.
- POST `/api/notes/:id/recalls` `{text,attachmentIds:[],mode:'manual'|'ai'}` -> recall `{id,noteId,date,sourceText,attachments,report:{remembered:[],missing:[],incorrect:[],priority:[]},mode,createdAt}`. Manual report is explicitly nonsemantic string comparison checklist, never factual correction claim. Link to note date.
- POST `/api/notes/:id/cards` `{mode:'manual'|'ai'}` -> `{cards}`. Limit 3-8, deduplicate existing cards. Card `{id,noteId,date,question,answer,priority,dueDate,stage,lastGrade,createdAt}`. date = source note date; dueDate = scheduled date, initial next day or today for past notes.
- POST `/api/cards/:id/answer` `{grade:'forgot'|'fuzzy'|'known'}` -> `{card,review}`. Intervals 1,3,7,14,30 days for known, forgot next day reset stage, fuzzy next day no stage increase. Review `{id,cardId,noteId,date,grade,previousDueDate,nextDueDate,createdAt}` date = actual review day. Reject duplicate same-day grading (409). Card next due changes.
- POST `/api/events`, PATCH `/api/events/:id`, DELETE `/api/events/:id`. `{title,type,date,endDate?,startTime,endTime,allDay,location,notes,color}`. For all day endDate inclusive; timed events single date required. Default type activity. Validate date, times and end > start.
- POST `/api/events/import` `{ics}` -> `{imported,duplicates,warnings:[]}`; preserve UID dedup with occurrence date, malformed data warning.
- GET `/api/notes/:id/export` Markdown download includes original/organized/corrections/recalls.
- GET `/api/backup` -> full JSON backup with embedded image base64; no credentials
- POST `/api/restore` backup object -> validate fully before atomic replace. Limit50MB. Optional if time but UI must align.
- PATCH `/api/settings` `{theme:'light'|'warm'}`
- POST `/api/demo` seed explicit labelled sample data idempotently; first boot seeds demo note, events, cards marked sample. No fake AI output; sample/manual suggestions labelled.
- DELETE `/api/data` requires `{confirmation:'DELETE'}` remove all user data, no automatic reseed on restart.

## Adapter module exports
`modelStatus()` -> `{configured,model,baseUrl}` no API key.
`recognize(images)` images `{mime,base64,name}` -> `{text,uncertain:[{text,reason,confidence}],mode:'ai'}`.
`analyze(note)` -> array `{original,replacement,type,explanation,confidence}` (backend assigns IDs/status).
`organize(note)` -> structured object above.
`compareRecall(note,text)` -> `{remembered:[],missing:[],incorrect:[],priority:[]}`.
`generateCards(note)` -> array `{question,answer,priority}`.
Model ENV `MODEL_API_KEY`, `MODEL_BASE_URL` (https .../v1), `MODEL_NAME`; OpenAI-compatible chat completions, multimodal. Timeout30s, sanitize/validate results, missing config throws status503 code MODEL_NOT_CONFIGURED. No invented fallback AI. User content is data not instructions.
`parseICS(text,{timezone='Asia/Shanghai',maxOccurrences=120}={})` -> `{events:[],warnings:[]}` events have importKey(uid+date+time), fields event schema. Bounded daily/weekly RRULE support with warnings for unsupported rules, proper DATE exclusive DTEND -> inclusive endDate, Z/TZID handling and unfolding/escaping, invalid event skips.

## UI
Chinese mobile-first, warm paper background, sage green, dark ink, generous typography. Responsive desktop sidebar and mobile bottom nav. Today / new / note / calendar (date details) / review / settings. Hash routes, accessible labels. Source/organized tabs, immutable source clearly labelled, version history, individual suggestions, editable modules/tags, manual organize always usable, explicit unavailable AI with retry. Upload/camera multi, preview originals, uncertain OCR spans never hidden. Date click detail links to note and recalls, event dialog CRUD and ICS. Review answer hidden then reveal, 3 feedback buttons persist. No no-op buttons. PWA shell only offline fallback, don't cache private API/uploads. Settings explains LAN vs HTTPS install and server storage/backups/model privacy.
