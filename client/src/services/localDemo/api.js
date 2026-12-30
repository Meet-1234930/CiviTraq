import { withState } from './store.js';
import { ACTIVE_STATUSES, ASSIGNABLE_FROM, CATEGORIES, CITIES, DEFAULT_SLA_HOURS, PUBLIC_MIN_GROUP, REOPENABLE_FROM, TRANSITIONS, nearestPlace } from './constants.js';
import { ruleCategory, ruleSummary, scorePriority } from './rules.js';

export class DemoError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new DemoError(status, message); };
const assert = (condition, message, status = 400) => { if (!condition) fail(status, message); };
const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();
const hex = (bytes) => Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, '0')).join('');
const encoder = new TextEncoder();
const sha = async (v) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(v)));
const safe = ({ passwordHash: _hash, salt: _salt, ...u }) => u;
const isActive = (c) => ACTIVE_STATUSES.includes(c.status);
const isResolved = (c) => ['resolved', 'closed'].includes(c.status);
const isOverdue = (c) => isActive(c) && c.sla?.dueAt && Date.parse(c.sla.dueAt) < Date.now();
const ref = () => 'CIV-' + now().slice(2, 10).replaceAll('-', '') + '-' + hex(crypto.getRandomValues(new Uint8Array(4))).toUpperCase();
const group = (rows, key) => rows.reduce((m, c) => { const k = typeof key === 'function' ? key(c) : c[key]; if (k) m[k] = (m[k] || 0) + 1; return m; }, {});
const ratio = (n, d) => d ? Math.round(n / d * 100) : 0;
const median = (values) => { const a = values.filter(Number.isFinite).sort((x, y) => x - y); return a.length ? Math.round((a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) * 5) / 10 : null; };
const average = (values) => values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length * 10) / 10 : null;
const resolutionHours = (c) => (Date.parse(c.resolution?.resolvedAt) - Date.parse(c.createdAt)) / 36e5;
const cities = Object.entries(CITIES).map(([name, c]) => ({ name, center: c.center, wards: Object.entries(c.wards).map(([name, p]) => ({ name, ...p })) }));
const DEPTS = [['PWD','Public Works (Roads)',['road']],['SAN','Sanitation',['garbage']],['JAL','Water Supply',['water']],['ELE','Electrical (Streetlights)',['streetlight']],['DRN','Drainage & Sewerage',['drainage','other']]];
const data = (value, meta) => ({ value: { data: value, meta }, write: false });
const changed = (value) => ({ value: { data: value }, write: true });

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(salt), iterations: 120000 }, key, 256));
}
async function setPassword(user, password) {
  user.salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  user.passwordHash = await passwordHash(password, user.salt);
}
function userRecord(name, email, role, extras = {}) {
  return { id: id(), name, email, role, isActive: true, createdAt: now(), ...extras };
}

async function seed() {
  const departments = cities.flatMap(({ name: city }) => DEPTS.map(([code, name, categories]) => ({ _id: id(), code, name, categories, city, isActive: true, slaHours: { ...DEFAULT_SLA_HOURS } })));
  const users = [
    userRecord('Demo Administrator', 'admin@civitraq.local', 'admin'),
    ...departments.map((d) => userRecord(d.city + ' ' + d.code + ' Officer', (d.city === 'Noida' ? 'noida.' : '') + d.code.toLowerCase() + '.officer@civitraq.local', 'officer', { city: d.city, departmentId: d._id, department: d.name })),
    userRecord('Demo Citizen One', 'citizen1@civitraq.local', 'citizen'),
    userRecord('Demo Citizen Two', 'citizen2@civitraq.local', 'citizen'),
  ];
  await Promise.all(users.map((u) => setPassword(u, 'Demo@12345')));
  return { users, departments, cases: [], history: [], notifications: [], sessions: {}, votes: [], feedback: [] };
}
function auth(s, token, roles) {
  const session = token && s.sessions[token];
  const user = session && Date.parse(session.expiresAt) > Date.now() && s.users.find((u) => u.id === session.userId && u.isActive);
  assert(user, 'Sign in to continue', 401);
  assert(!roles || roles.includes(user.role), 'Your role cannot perform this action', 403);
  return user;
}
function session(s, u) {
  const token = 'demo-' + id() + id();
  s.sessions[token] = { userId: u.id, expiresAt: new Date(Date.now() + 7 * 864e5).toISOString() };
  return changed({ token, user: safe(u) });
}
function canSee(u, c) {
  return u.role === 'admin' || (u.role === 'citizen' ? c.reportedBy === u.id : c.assignedTo === u.id || (u.departmentId && c.departmentId === u.departmentId));
}
function populated(s, c) {
  const owner = s.users.find((u) => u.id === c.reportedBy);
  const officer = s.users.find((u) => u.id === c.assignedTo);
  const dept = s.departments.find((d) => d._id === c.departmentId);
  const { idempotencyKey: _key, ...copy } = c;
  return { ...copy, reportedBy: owner ? { _id: owner.id, name: owner.name } : null, assignedTo: officer ? { _id: officer.id, name: officer.name } : null, departmentId: dept ? { _id: dept._id, name: dept.name, code: dept.code, city: dept.city } : null };
}
const point = (c, precise = false) => ({ id: c._id, lat: Number(c.location.coordinates[1].toFixed(precise ? 6 : 3)), lng: Number(c.location.coordinates[0].toFixed(precise ? 6 : 3)), category: c.category, priority: c.priority, status: c.status });
const publicCase = (c) => ({ id: c._id, referenceId: c.referenceId, title: c.title, category: c.category, priority: c.priority, status: c.status, city: c.city, ward: c.ward, createdAt: c.createdAt, upvotes: c.upvotes, image: c.images[0] });
const reportSummary = (c) => ({ ...publicCase(c), ...point(c, true) });

function historyFor(s, c) { return s.history.filter((h) => h.complaintId === c._id); }
async function history(s, c, u, action, extras = {}) {
  const previous = historyFor(s, c).at(-1)?.hash || 'GENESIS';
  const entry = { _id: id(), complaintId: c._id, actorId: u?.id || null, actorRole: u?.role || 'system', action, internal: false, createdAt: now(), ...extras };
  entry.hash = await sha(previous + '|' + JSON.stringify(entry));
  s.history.push(entry);
}
async function integrity(s, c) {
  let previous = 'GENESIS';
  const entries = historyFor(s, c);
  for (const e of entries) {
    const { hash, ...row } = e;
    if (hash !== await sha(previous + '|' + JSON.stringify(row))) return { intact: false, entries: entries.length };
    previous = hash;
  }
  return { intact: true, entries: entries.length };
}
function notify(s, c, ids, type, title, message = '') {
  for (const userId of new Set(ids.filter(Boolean))) s.notifications.push({ _id: id(), userId, complaintId: c._id, type, title, message, createdAt: now(), readAt: null });
}
function files(form, field) { return form instanceof FormData ? form.getAll(field).filter((f) => f instanceof Blob && f.size) : []; }
async function media(form, field, limit, types) {
  const items = files(form, field);
  assert(items.length <= limit, 'Too many files');
  assert(items.every((f) => types.includes(f.type) && f.size <= 4 * 1024 * 1024), 'Unsupported media type or file too large');
  return Promise.all(items.map(async (f) => {
    const bytes = new Uint8Array(await f.arrayBuffer());
    // No HTML/SVG or executable uploads; only allowed raster image/video types.
    let binary = '';
    for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return 'data:' + f.type + ';base64,' + btoa(binary);
  }));
}
const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
const videoTypes = ['video/mp4', 'video/webm', 'video/quicktime'];

function nearby(s, q) {
  const lat = Number(q.lat), lng = Number(q.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
  const text = String(q.text || '').toLowerCase();
  const cat = CATEGORIES.includes(q.category) ? q.category : ruleCategory(text).category;
  return s.cases.filter((c) => isActive(c) && c.category === cat && Date.now() - Date.parse(c.createdAt) < 30 * 864e5 &&
    111000 * Math.hypot(c.location.coordinates[1] - lat, (c.location.coordinates[0] - lng) * Math.cos(lat * Math.PI / 180)) < 300)
    .slice(0, 5).map((c) => ({ id: c._id, complaintId: c._id, referenceId: c.referenceId, title: c.title, category: c.category, status: c.status, score: 0.8, signals: ['same category', 'nearby location'] }));
}
async function createCase(s, u, b, form, key) {
  const prior = key && s.cases.find((c) => c.reportedBy === u.id && c.idempotencyKey === key);
  if (prior) return data(populated(s, prior));
  const title = String(b.title || '').trim(), description = String(b.description || '').trim();
  assert(title.length >= 5 && title.length <= 120 && description.length >= 10 && description.length <= 2000, 'Enter a title (5–120 characters) and description (10–2000 characters).');
  const lat = Number(b.lat), lng = Number(b.lng);
  assert(b.lat != null && b.lng != null && Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180, 'Select a valid location on the map.');
  const place = nearestPlace(lat, lng);
  const city = Object.hasOwn(CITIES, b.city) ? b.city : place.city;
  const ward = Object.hasOwn(CITIES[city].wards, b.ward) ? b.ward : place.city === city && place.km <= 5 ? place.ward : '';
  const guess = ruleCategory(title + ' ' + description);
  const category = CATEGORIES.includes(b.category) ? b.category : guess.category;
  const duplicateCandidates = nearby(s, { lat, lng, text: title + ' ' + description, category });
  const priorityScore = scorePriority({ text: title + ' ' + description, category, duplicateCount: duplicateCandidates.length });
  const images = await media(form, 'images', 3, imageTypes);
  const videos = await media(form, 'videos', 1, videoTypes);
  assert([...files(form,'images'), ...files(form,'videos')].reduce((n,f) => n+f.size,0) <= 4*1024*1024, 'Media together must be under 4 MB.');
  const dept = s.departments.find((d) => d.city === city && d.categories.includes(category));
  const c = { _id: id(), referenceId: ref(), title, description, category, status: 'submitted', priority: priorityScore.priority, priorityConfirmed: false, priorityScore, duplicateCandidates, upvotes: 0, images, videos, city, ward, address: String(b.address || '').slice(0, 250), pincode: String(b.pincode || '').slice(0,6), source: ['web','chat','voice'].includes(b.source) ? b.source : 'web', locationSource: b.locationSource || 'map', location: { type: 'Point', coordinates: [lng, lat] }, reportedBy: u.id, createdAt: now(), updatedAt: now(), reopenCount: 0, idempotencyKey: key,
    aiAnalysis: { status:'fallback', engine:'rules', model:'Local keyword rules', category: guess.category, priority:priorityScore.priority, confidence:guess.confidence, summary:ruleSummary(title,description), reasons:guess.reasons }, routing:{ suggestedDepartmentId: dept?._id, reason: dept ? 'Suggested: ' + dept.name : 'Manual review required' } };
  s.cases.push(c);
  await history(s,c,u,'created',{toStatus:'submitted'});
  if (dept && guess.confidence >= 0.7 && category === guess.category) {
    const officers = s.users.filter((x) => x.role === 'officer' && x.departmentId === dept._id && x.isActive);
    const load = (x) => s.cases.filter((z) => z.assignedTo === x.id && isActive(z)).length;
    const officer = officers.sort((a,b) => load(a)-load(b))[0];
    c.departmentId = dept._id; c.assignedTo = officer?.id; c.status = 'assigned'; c.sla = { dueAt: new Date(Date.now()+dept.slaHours[c.priority]*36e5).toISOString() };
    c.routing = { ...c.routing, method:'auto', reason:'Local rules match ' + dept.name, at: now() };
    await history(s,c,null,'assigned',{fromStatus:'submitted',toStatus:'assigned',metadata:{department:dept.name,dueAt:c.sla.dueAt}});
    notify(s,c,[u.id,officer?.id],'assigned',c.referenceId + ': assigned to ' + dept.name,c.title);
  } else notify(s,c,s.users.filter((x)=>x.role==='admin').map((x)=>x.id),'new','New local report ' + c.referenceId,c.title);
  return changed(populated(s,c));
}
function filterCases(rows, q) {
  const near = q.near?.split(',').map(Number);
  return rows.filter((c) => ['status','category','priority','ward','city','departmentId'].every((k)=>!q[k]||q[k]===c[k]) &&
    (!q.q || (c.title + ' ' + c.referenceId).toLowerCase().includes(String(q.q).toLowerCase())) &&
    (q.overdue !== 'true' || isOverdue(c)) &&
    (!q.from || c.createdAt.slice(0,10)>=q.from) && (!q.to || c.createdAt.slice(0,10)<=q.to) &&
    (!near || 111*Math.hypot(c.location.coordinates[1]-near[0],(c.location.coordinates[0]-near[1])*Math.cos(near[0]*Math.PI/180)) <= 3));
}
function listCases(s,u,q,mine=false) {
  const rows = filterCases(s.cases.filter((c) => mine ? c.reportedBy===u.id : u.role==='citizen'||canSee(u,c)),q)
    .sort((a,b) => (q.sort==='top'?b.upvotes-a.upvotes:0) || b.createdAt.localeCompare(a.createdAt));
  const page = Math.max(1,Number(q.page)||1), limit = Math.min(100,Math.max(1,Number(q.limit)||20));
  const view = (c) => u.role==='citizen'&&!mine ? {...publicCase(c),isMine:c.reportedBy===u.id,hasVoted:s.votes.some((v)=>v.caseId===c._id&&v.userId===u.id)} : populated(s,c);
  return data(rows.slice((page-1)*limit,page*limit).map(view),{page,limit,total:rows.length});
}
function hotspots(rows) {
  const groups = new Map();
  for (const c of rows.filter((c)=>Date.now()-Date.parse(c.createdAt)<=90*864e5)) {
    const p=point(c); const k=[p.lat,p.lng,c.category].join('|'); const old=groups.get(k)||{lat:p.lat,lng:p.lng,category:c.category,ward:c.ward,city:c.city,count:0,open:0,lastReportedAt:c.createdAt};
    old.count++; old.open+=Number(isActive(c)); if(c.createdAt>old.lastReportedAt) old.lastReportedAt=c.createdAt; groups.set(k,old);
  }
  return [...groups.values()].filter((x)=>x.count>=3).sort((a,b)=>b.count-a.count);
}
function scorecard(s,q) {
  const rows=filterCases(s.cases,q);
  return {minGroupSize:PUBLIC_MIN_GROUP,generatedAt:now(),byCategory:group(rows,'category'),points:rows.map((c)=>point(c)),hotspots:hotspots(rows),wards:Object.entries(group(rows,'ward')).map(([ward,total])=>{
    const w=rows.filter((c)=>c.ward===ward); return total<PUBLIC_MIN_GROUP?{ward,suppressed:true}:{ward,total,suppressed:false,resolvedPct:ratio(w.filter(isResolved).length,total),overduePct:ratio(w.filter(isOverdue).length,total),medianResolutionHours:median(w.map(resolutionHours))}; })};
}
function analytics(s,u,q) {
  const rows=filterCases(s.cases.filter((c)=>canSee(u,c)),q);
  const ids=new Set(rows.map((c)=>c._id)); const ratings=s.feedback.filter((f)=>ids.has(f.caseId)).map((f)=>f.rating);
  const daily=Array.from({length:30},(_,i)=> {const date=new Date(Date.now()-(29-i)*864e5).toISOString().slice(0,10);return {date,count:rows.filter((c)=>c.createdAt.startsWith(date)).length};});
  return {total:rows.length,overdue:rows.filter(isOverdue).length,medianResolutionHours:median(rows.map(resolutionHours)),reopenRate:ratio(rows.filter((c)=>c.reopenCount).length,rows.length),autoRouted:rows.filter((c)=>c.routing?.method==='auto').length,avgRating:average(ratings),ratingsCount:ratings.length,
    definitions:{overdue:'Open and past SLA target',reopenRate:'Share of cases reopened'},byStatus:group(rows,'status'),byCategory:group(rows,'category'),daily,byWard:Object.entries(group(rows,'ward')).map(([ward,count])=>({ward,count})),bySource:group(rows,'source'),
    workload:s.users.filter((x)=>x.role==='officer'&&(u.role==='admin'||x.departmentId===u.departmentId)).map((x)=>({officer:x.name,active:rows.filter((c)=>c.assignedTo===x.id&&isActive(c)).length,overdue:rows.filter((c)=>c.assignedTo===x.id&&isOverdue(c)).length})),points:rows.map((c)=>point(c,true)),hotspots:hotspots(rows),aiStatus:group(rows,(c)=>c.aiAnalysis?.status),verification:group(rows,(c)=>c.resolution?.verification?.status)};
}
function monthly(dates) {
  const n=new Date(); return Array.from({length:6},(_,i)=> {const dt=new Date(n.getFullYear(),n.getMonth()-5+i,1);const key=dt.getFullYear()+'-'+String(dt.getMonth()+1).padStart(2,'0');return {key,label:dt.toLocaleString('en',{month:'short'}),count:dates.filter((d)=>d?.startsWith(key)).length};});
}
function profile(s,u) {
  const rows=s.cases.filter((c)=>u.role==='citizen'?c.reportedBy===u.id:u.role==='admin'||c.assignedTo===u.id);
  const actions=s.history.filter((h)=>h.actorId===u.id);
  const activity=actions.slice(-40).reverse().map((h)=>{const c=s.cases.find((x)=>x._id===h.complaintId);return {at:h.createdAt,action:h.action,fromStatus:h.fromStatus,toStatus:h.toStatus,note:h.internal?undefined:h.note,complaint:reportSummary(c)};});
  const resolved=rows.filter(isResolved),active=rows.filter(isActive);
  if(u.role!=='citizen') {
    const mine=rows.filter((c)=>c.resolution?.resolvedBy===u.id), ratings=s.feedback.filter((f)=>mine.some((c)=>c._id===f.caseId));
    const cnt=(a)=>actions.filter((h)=>h.action===a).length;
    return {user:safe(u),activity,stats:{active:active.length,overdue:active.filter(isOverdue).length,resolvedByMe:mine.length,medianResolutionHours:median(mine.map(resolutionHours)),avgCitizenRating:average(ratings.map((f)=>f.rating)),ratings:ratings.length,assignmentsMade:cnt('assigned'),reviews:cnt('reviewed'),statusUpdates:cnt('status_change'),notes:cnt('note')},monthly:monthly(mine.map((c)=>c.resolution.resolvedAt)),reports:active.slice(0,50).map(reportSummary)};
  }
  const votes=s.votes.filter((v)=>v.userId===u.id).length, ratings=s.feedback.filter((f)=>f.citizenId===u.id), photos=rows.filter((c)=>c.images.length).length, support=rows.reduce((a,c)=>a+c.upvotes,0), wards=new Set(rows.map((c)=>c.ward).filter(Boolean)).size;
  const pointsRules={report:10,reportWithPhoto:5,resolved:5,vote:2,feedback:3};
  const points=rows.length*10+photos*5+resolved.length*5+votes*2+ratings.length*3;
  const levels=[['Newcomer',0],['Active Citizen',30],['Neighbourhood Watch',80],['Civic Champion',160],['City Guardian',300]];
  const i=levels.findLastIndex((l)=>points>=l[1]), next=levels[i+1];
  const badges=[['first','First report',rows.length>=1,'File your first report'],['photo','Photo evidence',photos>=1,'Attach a photo'],['fixed','Got it fixed',resolved.length>=1,'Resolve a report'],['voice','Community voice',votes>=5,'Support 5 reports'],['rater','Fair reviewer',ratings.length>=3,'Rate 3 fixes'],['explorer','Ward explorer',wards>=3,'Report in 3 wards'],['trusted','Trusted reporter',support>=5,'Get 5 votes'],['regular','Regular',rows.length>=10,'File 10 reports']].map(([id,name,earned,hint])=>({id,name,earned,hint}));
  return {user:safe(u),activity,stats:{reports:rows.length,open:active.length,resolved:resolved.length,resolutionRate:ratio(resolved.length,rows.length),medianResolutionHours:median(resolved.map(resolutionHours)),votesGiven:votes,supportReceived:support,ratingsGiven:ratings.length,avgRatingGiven:average(ratings.map((f)=>f.rating)),wards},pointsRules,level:{name:levels[i][0],index:i,points,nextName:next?.[0],nextAt:next?.[1],progress:next?(points-levels[i][1])/(next[1]-levels[i][1]):1},badges,byCategory:group(rows,'category'),monthly:monthly(rows.map((c)=>c.createdAt)),reports:rows.slice(0,50).map(reportSummary)};
}

function publicTrack(s,c) {
  const dept=s.departments.find((d)=>d._id===c.departmentId);
  return {referenceId:c.referenceId,category:c.category,status:c.status,city:c.city,ward:c.ward,department:dept?.name||null,reportedAt:c.createdAt,updatedAt:c.updatedAt,targetDate:c.sla?.dueAt||null,resolvedAt:c.resolution?.resolvedAt||null,evidenceCheck:c.resolution?.verification?.status||null,supporters:c.upvotes,timeline:historyFor(s,c).filter((h)=>!h.internal&&h.toStatus).map((h)=>({status:h.toStatus,at:h.createdAt}))};
}

async function route(s,path,{method,body,query:q,headers,token}) {
  const b=body instanceof FormData?Object.fromEntries(body.entries()):body||{};
  if(path==='/cities') return data(cities);
  if(path==='/departments') return data(s.departments.filter((d)=>!q.city||d.city===q.city));
  if(path==='/public/scorecard') return data(scorecard(s,q));
  if(path==='/public/risk-alerts') {
    const rows=filterCases(s.cases,q);
    return data({weatherAvailable:false,method:'Local 90-day recurrence only; no live weather forecast',alerts:hotspots(rows).map((h)=>({ward:h.ward,city:h.city,type:'recurring',level:h.count>=5?'high':'medium',reason:h.count+' local reports in this area'}))});
  }
  if(path==='/public/open-data.json') return data(filterCases(s.cases,q).map((c)=>({referenceId:c.referenceId,city:c.city,ward:c.ward,category:c.category,status:c.status,priority:c.priority,createdAt:c.createdAt,lat:point(c).lat,lng:point(c).lng,upvotes:c.upvotes})));
  if(path.startsWith('/public/track/')) {
    const ref=decodeURIComponent(path.slice('/public/track/'.length)).toUpperCase();
    const c=s.cases.find((x)=>x.referenceId===ref);
    assert(c,'No local report with this reference. Local demo references only work in this browser.',404);
    return data(publicTrack(s,c));
  }
  if(path==='/geo/search') {
    const term=String(q.q||'').trim().toLowerCase();
    const places=cities.flatMap((c)=>[{label:c.name,...c.center},...c.wards.map((w)=>({label:w.name+', '+c.name,lat:w.lat,lng:w.lng}))]);
    return data(places.filter((p)=>term&&p.label.toLowerCase().includes(term)));
  }
  if(path==='/geo/reverse') {
    const p=nearestPlace(Number(q.lat),Number(q.lng));
    return data(p.km<5?{address:p.ward+', '+p.city}:null);
  }
  if(path.startsWith('/geo/pincode/')) fail(404,'Live India Post lookup requires the API. Use the map or select a ward manually.');
  if(path==='/assistant/chat'&&method==='POST') {
    const text=String(b.messages?.at(-1)?.content||'').trim();
    const match=text.match(/CIV-\d{6}-[0-9A-F]{8}/i);
    if(match) {
      const c=s.cases.find((x)=>x.referenceId===match[0].toUpperCase());
      return data({reply:c?'Local report '+c.referenceId+': '+c.status.replaceAll('_',' ')+'.':'This reference is not saved in this browser.'});
    }
    const guess=ruleCategory(text);
    return data(guess.category!=='other'?{reply:'I can prepare a local report draft. Check the category, add a location and submit it yourself. No report is sent to government services.',draft:{title:text.slice(0,80),description:text,category:guess.category}}:{reply:'Describe a road, waste, water, streetlight or drainage issue and I can prepare a draft. Enter a local CIV reference to check status. This is a rules-based local assistant.'});
  }
  if(path==='/auth/register'&&method==='POST') {
    const name=String(b.name||'').trim(),email=String(b.email||'').trim().toLowerCase(),password=String(b.password||'');
    assert(name.length>=2&&name.length<=80&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)&&password.length>=8&&password.length<=128,'Use a name, valid email and password of 8–128 characters.');
    assert(!s.users.some((u)=>u.email===email),'Email already registered on this browser',409);
    const u=userRecord(name,email,'citizen'); await setPassword(u,password);s.users.push(u);return session(s,u);
  }
  if(path==='/auth/login'&&method==='POST') {
    const u=s.users.find((x)=>x.email===String(b.email||'').trim().toLowerCase()&&x.isActive);
    assert(u&&await passwordHash(String(b.password||''),u.salt)===u.passwordHash,'Incorrect email or password',401);
    return session(s,u);
  }
  const u=auth(s,token);
  if(path==='/auth/me') return data({user:safe(u)});
  if(path==='/auth/logout'&&method==='POST') {delete s.sessions[token];return changed({loggedOut:true});}
  if(path==='/profile'&&method==='GET') return data(profile(s,u));
  if(path==='/profile'&&method==='PATCH') {
    const name=String(b.name||'').trim(),phone=String(b.phone||'').trim();
    assert(name.length>=2&&name.length<=80&&phone.length<=30,'Enter a valid name and phone.');
    Object.assign(u,{name,phone});return changed({user:safe(u)});
  }
  if(path==='/profile/password'&&method==='POST') {
    assert(await passwordHash(String(b.currentPassword||''),u.salt)===u.passwordHash,'Current password is incorrect');
    assert(typeof b.newPassword==='string'&&b.newPassword.length>=8&&b.newPassword.length<=128&&b.newPassword!==b.currentPassword,'Choose a different password with 8–128 characters.');
    await setPassword(u,b.newPassword);return changed({changed:true});
  }
  if(path==='/notifications'&&method==='GET') {
    const rows=s.notifications.filter((n)=>n.userId===u.id).slice().reverse();
    return data(rows.slice(0,50),{unread:rows.filter((n)=>!n.readAt).length});
  }
  if(path==='/notifications/read-all'&&method==='POST') {s.notifications.filter((n)=>n.userId===u.id&&!n.readAt).forEach((n)=>{n.readAt=now();});return changed({read:true});}
  if(/^\/notifications\/[^/]+\/read$/.test(path)&&method==='PATCH') {
    const n=s.notifications.find((n)=>n._id===path.split('/')[2]&&n.userId===u.id); assert(n,'Notification not found',404);n.readAt=now();return changed({read:true});
  }
  if(path==='/admin/users'&&method==='GET') {auth(s,token,['admin']);return data(s.users.filter((x)=>!q.role||x.role===q.role).map(safe));}
  if(path==='/admin/analytics') {auth(s,token,['admin','officer']);return data(analytics(s,u,q));}
  if(path==='/admin/workload') {auth(s,token,['admin']);return data(s.departments.map((d)=>({department:d.name,city:d.city,officers:analytics(s,u,{departmentId:d._id}).workload})));}
  if(path==='/complaints'&&method==='POST') {auth(s,token,['citizen']);return createCase(s,u,b,body,headers['Idempotency-Key']);}
  if(path==='/complaints/mine') return listCases(s,u,q,true);
  if(path==='/complaints/nearby') return data(nearby(s,q));
  if(path==='/complaints'&&method==='GET') return listCases(s,u,q);
  const match=path.match(/^\/complaints\/([^/]+)(?:\/([^/]+))?$/);
  assert(match,'This endpoint is not available in the local demo',404);
  const [,caseId,action]=match;
  const c=s.cases.find((x)=>x._id===caseId);
  assert(c,'Report not found',404);
  if(action==='upvote'&&['POST','DELETE'].includes(method)) {
    auth(s,token,['citizen']);assert(c.reportedBy!==u.id,'You cannot upvote your own report.');
    s.votes=s.votes.filter((v)=>!(v.caseId===c._id&&v.userId===u.id));
    if(method==='POST') s.votes.push({caseId:c._id,userId:u.id});
    c.upvotes=s.votes.filter((v)=>v.caseId===c._id).length;
    c.priorityScore=scorePriority({text:c.title+' '+c.description,category:c.category,duplicateCount:c.duplicateCandidates.length,upvotes:c.upvotes});
    if(!c.priorityConfirmed)c.priority=c.priorityScore.priority;
    return changed({upvotes:c.upvotes,hasVoted:method==='POST',priority:c.priority});
  }
  assert(canSee(u,c),'Report not found or not assigned to your role',u.role==='citizen'?404:403);
  const allowedTransitions=Object.entries(TRANSITIONS[c.status]||{}).filter(([,roles])=>roles.includes(u.role)).map(([to])=>to);
  if(!action&&method==='GET') {
    const staff=u.role!=='citizen', feedback=s.feedback.find((f)=>f.caseId===c._id)||null;
    const rows=historyFor(s,c).filter((h)=>staff||!h.internal).map((h)=>({...h,actorId:h.actorId?{name:s.users.find((x)=>x.id===h.actorId)?.name,role:h.actorRole}:null}));
    return data({complaint:populated(s,c),history:rows,feedback,integrity:await integrity(s,c),allowedTransitions,canAssign:u.role==='admin'&&ASSIGNABLE_FROM.includes(c.status),canReopen:!staff&&REOPENABLE_FROM.includes(c.status)&&(!c.resolution?.resolvedAt||Date.now()-Date.parse(c.resolution.resolvedAt)<=30*864e5),canFeedback:!staff&&c.status==='resolved'&&!feedback});
  }
  if(action==='integrity'&&method==='GET') return data(await integrity(s,c));
  let note=String(b.note||'').trim();
  if(!action&&method==='PATCH') {
    auth(s,token,['admin']);
    assert(CATEGORIES.includes(b.category)&&['low','medium','high','critical'].includes(b.priority),'Choose valid category and priority.');
    c.category=b.category;c.priority=b.priority;c.priorityConfirmed=true;
    await history(s,c,u,'reviewed',{note,internal:true});
  } else if(action==='assign'&&method==='PATCH') {
    auth(s,token,['admin']);
    assert(ASSIGNABLE_FROM.includes(c.status),'This status cannot be assigned.');
    const dept=s.departments.find((d)=>d._id===b.departmentId&&d.city===c.city);
    assert(dept,'Choose a department in the report city.');
    if(b.assignedTo)assert(s.users.some((x)=>x.id===b.assignedTo&&x.role==='officer'&&x.departmentId===dept._id&&x.isActive),'Choose an officer in the selected department.');
    if(b.dueAt)assert(Number.isFinite(Date.parse(b.dueAt)),'Invalid due date');
    const fromStatus=c.status;c.status='assigned';c.departmentId=dept._id;c.assignedTo=b.assignedTo||null;c.sla={dueAt:b.dueAt||new Date(Date.now()+dept.slaHours[c.priority]*36e5).toISOString()};
    c.routing={method:'manual',suggestedDepartmentId:dept._id,reason:'Assigned by '+u.name,at:now()};
    await history(s,c,u,'assigned',{fromStatus,toStatus:'assigned',note,metadata:{department:dept.name,dueAt:c.sla.dueAt}});
    notify(s,c,[c.reportedBy,c.assignedTo],'assigned',c.referenceId+': Assigned',dept.name);
  } else if(action==='status'&&method==='PATCH') {
    auth(s,token,['officer','admin']);assert(allowedTransitions.includes(b.to),'This status transition is not permitted',403);
    if(['rejected','blocked','needs_info','resolved'].includes(b.to))assert(note,'A reason is required.');
    const fromStatus=c.status;
    let evidence=[];
    if(b.to==='resolved') {
      evidence=await media(body,'evidence',3,imageTypes);assert(evidence.length,'At least one after-photo is required.');
      assert(!evidence.some((e)=>c.images.includes(e)||c.resolution?.evidence?.includes(e)),'Use a new after-photo, not an earlier image.');
      c.resolution={note,evidence,resolvedAt:now(),resolvedBy:u.id,verification:{status:'needs_review',checks:[{name:'Local evidence',ok:null,detail:'Photo saved locally; no server or AI verification.'}]}};
    }
    c.status=b.to;await history(s,c,u,'status_change',{fromStatus,toStatus:c.status,note,...(evidence.length?{metadata:{evidence}}:{})});
    notify(s,c,[c.reportedBy],'status',c.referenceId+': '+c.status.replaceAll('_',' '),note);
  } else if(action==='notes'&&method==='POST') {
    auth(s,token,['officer','admin']);assert(note,'Enter an update.');
    await history(s,c,u,'note',{note,internal:Boolean(b.internal)});
    if(!b.internal)notify(s,c,[c.reportedBy],'note','Update on '+c.referenceId,note);
  } else if(action==='feedback'&&method==='POST') {
    auth(s,token,['citizen']);assert(c.status==='resolved','Only resolved reports can receive feedback.');
    assert(!s.feedback.some((f)=>f.caseId===c._id),'Feedback already submitted',409);
    assert(Number.isInteger(b.rating)&&b.rating>=1&&b.rating<=5,'Select a rating from 1 to 5.');
    s.feedback.push({caseId:c._id,citizenId:u.id,rating:b.rating,comment:String(b.comment||'').slice(0,500)});
    c.status='closed';await history(s,c,u,'feedback',{fromStatus:'resolved',toStatus:'closed',note:b.comment,metadata:{rating:b.rating}});
  } else if(action==='reopen'&&method==='POST') {
    auth(s,token,['citizen']);assert(REOPENABLE_FROM.includes(c.status),'Only resolved or closed reports can reopen.');
    assert(!c.resolution?.resolvedAt||Date.now()-Date.parse(c.resolution.resolvedAt)<=30*864e5,'The reopen window is 30 days.');
    const reason=String(b.reason||'').trim();assert(reason.length>=5,'Explain why the report needs reopening.');
    const fromStatus=c.status;c.status='reopened';c.reopenCount++;
    await history(s,c,u,'reopened',{fromStatus,toStatus:'reopened',note:reason});
    notify(s,c,[c.assignedTo,...s.users.filter((x)=>x.role==='admin').map((x)=>x.id)],'reopened',c.referenceId+': Reopened',reason);
  } else fail(404,'This action is not available in the local demo');
  c.updatedAt=now();return changed(populated(s,c));
}

export async function localDemoApi(path,{method='GET',body,query={},headers={},token=null}={}) {
  try { return await withState(seed,(s)=>route(s,path,{method,body,query,headers,token})); }
  catch(err) {
    if(err instanceof DemoError) throw err;
    throw new DemoError(400,'Unable to save or read local data. Check browser storage permission and available space.');
  }
}
