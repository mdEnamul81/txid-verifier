import { accountRoute } from './accounts.js';
// BazerBD TXID Verifier — Cloudflare Worker, D1 binding DB.
// Secrets: ADMIN_KEY (required), BOT_API_KEY (optional). Never hard-code secrets.
const enc = new TextEncoder();
const hex = a => Array.from(new Uint8Array(a), x => x.toString(16).padStart(2,'0')).join('');
const hash = async s => hex(await crypto.subtle.digest('SHA-256',enc.encode(s)));
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const eq = async (a,b) => { const x=await hash(a), y=await hash(b); let d=0; for(let i=0;i<x.length;i++) d|=x.charCodeAt(i)^y.charCodeAt(i); return d===0; };
const headers = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"};
const json = (v,status=200,extra={}) => Response.json(v,{status,headers:{...headers,...extra}});
const html = (s,status=200) => new Response(s,{status,headers:{...headers,'Content-Type':'text/html; charset=utf-8'}});
const esc = s => String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fail = (status,message) => {throw Object.assign(new Error(message),{status});};
const stmt = (env,s,...v) => v.length?env.DB.prepare(s).bind(...v):env.DB.prepare(s);
const redirect = (location='/') => new Response(null,{status:303,headers:{...headers,Location:location}});
async function body(req){
  if(!req.body) fail(400,'Missing body');
  const reader=req.body.getReader(), chunks=[]; let n=0;
  while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>16384){await reader.cancel();fail(413,'Request too large');}chunks.push(value);}
  const bytes=new Uint8Array(n);let i=0;for(const c of chunks){bytes.set(c,i);i+=c.length;}
  return new TextDecoder().decode(bytes);
}
function identity(method,txid){
  const m=String(method??'').trim().toLowerCase(), t=String(txid??'').trim().toUpperCase();
  if(!['bkash','nagad','rocket'].includes(m)||!/^[A-Z0-9-]{4,64}$/.test(t))fail(422,'Invalid method or TXID');return [m,t];
}
function amountPaisa(v){const s=String(v??'').trim();if(!/^\d{1,8}(\.\d{1,2})?$/.test(s))fail(422,'Invalid amount');const [whole,frac='']=s.split('.');const p=Number(whole)*100+Number(frac.padEnd(2,'0'));if(p<=0||p>1000000000)fail(422,'Invalid amount');return p;}
async function admin(req,env){
  if(typeof env.ADMIN_KEY!=='string'||env.ADMIN_KEY.length<32)fail(503,'Set ADMIN_KEY to a private random secret (32+ characters)');
  let decoded='';const a=req.headers.get('Authorization')||'';
  try{if(a.startsWith('Basic ')&&a.length<2048)decoded=atob(a.slice(6));}catch{}
  return eq(decoded,'admin:'+env.ADMIN_KEY);
}
async function csrf(env){const k=await crypto.subtle.importKey('raw',enc.encode(env.ADMIN_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign']);return hex(await crypto.subtle.sign('HMAC',k,enc.encode('txid-admin-form-v1')));}
async function device(req,env){
  const k=req.headers.get('x-device-key')||'';if(k.length<32||k.length>256)fail(401,'Invalid device key');
  const r=await stmt(env,'SELECT id FROM devices WHERE key_hash=? AND enabled=1',await hash(k)).first();
  if(!r)fail(401,'Invalid or disabled device key');
  await stmt(env,'UPDATE devices SET last_seen=CURRENT_TIMESTAMP WHERE id=?',r.id).run();return r.id;
}
const paymentLabels = {bkash:'bKash',nagad:'Nagad',rocket:'Rocket'};
async function bot(req,env){
  if(typeof env.BOT_API_KEY!=='string'||env.BOT_API_KEY.length<32||env.BOT_API_KEY===env.ADMIN_KEY)fail(503,'Bot API is not configured');
  if(!await eq(req.headers.get('x-bot-key')||'',env.BOT_API_KEY))fail(401,'Invalid bot key');
}
async function ensureMobileAccess(env){
 await stmt(env,"CREATE TABLE IF NOT EXISTS mobile_access (device_id TEXT PRIMARY KEY REFERENCES devices(id), email TEXT NOT NULL)").run();
}
function mobileEmail(value){const e=String(value||'').trim().toLowerCase();if(e.length>254||!/^[-a-z0-9.!#$%&'*+/=?^_`{|}~]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(e))fail(422,'Enter a valid email');return e;}
async function mobileDashboard(req,env,u){
 const did=await device(req,env),email=mobileEmail(req.headers.get('x-login-email'));
 const access=await stmt(env,'SELECT email FROM mobile_access WHERE device_id=?',did).first();
 if(!access||!await eq(access.email,email))fail(403,'Dashboard access not granted for this email and device');
 const range=['today','7d','30d','all'].includes(u.searchParams.get('range'))?u.searchParams.get('range'):'today';
 const conditions={today:"date(reported_at,'+6 hours')=date('now','+6 hours')",'7d':"date(reported_at,'+6 hours')>=date('now','+6 hours','-6 days')",'30d':"date(reported_at,'+6 hours')>=date('now','+6 hours','-29 days')",all:'1=1'};
 const filter=conditions[range],q=(u.searchParams.get('q')||'').trim().toUpperCase().slice(0,64);
 const page=Number(u.searchParams.get('page')||0);if(!Number.isSafeInteger(page)||page<0||page>2000)fail(422,'Invalid page');
 const totals=await stmt(env,"SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN status='verified' THEN amount_paisa ELSE 0 END),0) AS volume, COALESCE(SUM(CASE WHEN status='verified' THEN 1 ELSE 0 END),0) AS verified, COALESCE(SUM(CASE WHEN status='pending_review' THEN 1 ELSE 0 END),0) AS pending FROM payments WHERE "+filter).first();
 const {results}=await stmt(env,'SELECT method,txid,amount_paisa,status,reported_at FROM payments WHERE '+filter+(q?' AND txid=?':'')+' ORDER BY reported_at DESC,method,txid LIMIT 51 OFFSET ?',...(q?[q,page*50]:[page*50])).all();
 return json({ok:true,totals,payments:results.slice(0,50),has_more:results.length>50,page,range});
}
async function dashboard(env,newKey='',options=new URLSearchParams()){
  const view=['dashboard','transactions','settings','devices','api'].includes(options.get('view'))?options.get('view'):'dashboard';
  const selected=Object.hasOwn(paymentLabels,options.get('method')||'')?options.get('method'):'bkash';
  const range=['today','7d','30d','all'].includes(options.get('range'))?options.get('range'):'today';
  const period={today:"WHERE date(reported_at,'+6 hours')=date('now','+6 hours')",'7d':"WHERE date(reported_at,'+6 hours')>=date('now','+6 hours','-6 days')",'30d':"WHERE date(reported_at,'+6 hours')>=date('now','+6 hours','-29 days')",all:''}[range];
  const totals=await stmt(env,"SELECT COUNT(*) AS total, SUM(CASE WHEN status='pending_review' THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN status='verified' THEN 1 ELSE 0 END) AS verified, SUM(CASE WHEN status='verified' THEN amount_paisa ELSE 0 END) AS volume FROM payments "+period).first();
  const {results:devices}=await stmt(env,'SELECT id,name,enabled,last_seen FROM devices ORDER BY created_at DESC LIMIT 100').all();
  let mobileAccess={};if(view==='devices'){await ensureMobileAccess(env);const a=await stmt(env,'SELECT device_id,email FROM mobile_access').all();mobileAccess=Object.fromEntries(a.results.map(x=>[x.device_id,x.email]));}
  const q=(options.get('q')||'').trim().toUpperCase().slice(0,64);
  const searchClause=q?(period?' AND ':' WHERE ')+'txid=?':'';
  const {results:payments}=await stmt(env,'SELECT method,txid,amount_paisa,status,reported_at FROM payments '+period+searchClause+' ORDER BY reported_at DESC LIMIT 100',...(q?[q]:[])).all();
  const {results:methods}=await stmt(env,"SELECT method,account_number,account_type,enabled FROM payment_methods ORDER BY CASE method WHEN 'bkash' THEN 1 WHEN 'nagad' THEN 2 ELSE 3 END").all();
  const token=await csrf(env),hidden=`<input type="hidden" name="csrf" value="${token}">`;
  const money=p=>'৳'+(Number(p||0)/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const colors={bkash:'#e2136e',nagad:'#ef7621',rocket:'#8b3999'};
  const nav=[['dashboard','▦ Dashboard'],['transactions','⇄ Transactions'],['settings','⚙ Payment Settings'],['devices','▣ Manage Devices'],['api','‹› Developer API']];
  const navLinks=nav.map(([id,label])=>`<a class="${view===id?'active':''}" href="/?view=${id}">${label}</a>`).join('')+'<a href="/downloads/txid-verifier.apk" download="TXID-Verifier.apk">↓ Download Mobile APK</a>';
  const rangeForm=`<form class="filters" method="get" action="/"><input type="hidden" name="view" value="${view}"><label>Period <select name="range">${[['today','Today'],['7d','Last 7 days'],['30d','Last 30 days'],['all','All time']].map(([id,label])=>`<option value="${id}" ${id===range?'selected':''}>${label}</option>`).join('')}</select></label><label>TXID <input name="q" value="${esc(q)}" maxlength="64" placeholder="Exact transaction ID"></label><button>Apply</button></form>`;
  const txTable=`<section><div class="sectionhead"><h2>⇄ Recent Transactions</h2><small>Bangladesh time (UTC+6)</small></div>${rangeForm}<div class="tablewrap"><table><thead><tr><th>Gateway</th><th>Amount</th><th>Status</th><th>Reported at (UTC+6)</th><th>Transaction ID</th><th>Review</th></tr></thead><tbody>${payments.map(p=>`<tr><td><b style="color:${colors[p.method]||'#344054'}">${esc(paymentLabels[p.method]||p.method)}</b></td><td><b>${money(p.amount_paisa)}</b></td><td><span class="pill ${p.status==='verified'?'good':p.status==='rejected'?'bad':'pending'}">${esc(p.status)}</span></td><td>${esc(new Date(p.reported_at.replace(' ','T')+'Z').toLocaleString('en-GB',{timeZone:'Asia/Dhaka'}))}</td><td class="txid">${esc(p.txid)}</td><td>${p.status==='pending_review'?`<details><summary>Review</summary><form method="post" action="/payments/review">${hidden}<input type="hidden" name="method" value="${esc(p.method)}"><input type="hidden" name="txid" value="${esc(p.txid)}"><input name="reference" required minlength="3" maxlength="160" placeholder="Official record reference"><label><input type="checkbox" required name="confirmed" value="yes"> Checked official record</label><select name="decision"><option value="verified">Verified</option><option value="rejected">Rejected</option></select><button>Save review</button></form></details>`:'—'}</td></tr>`).join('')||'<tr><td colspan="6" class="empty">No payment reports for this filter.</td></tr>'}</tbody></table></div><small>Latest 100 matching reports. Verify amount and TXID against the official payment record.</small></section>`;
  const card=(label,value,desc,color,icon)=>`<article class="metric" style="--accent:${color}"><div class="metricicon">${icon}</div><div><small>${label}</small><strong>${value}</strong><span>${desc}</span></div></article>`;
  const activeCount=methods.filter(m=>m.enabled).length;
  const cards=`<div class="metrics">${card('VERIFIED PAYMENT VOLUME',money(totals.volume),'Confirmed payment records','#8850bf','৳')}${card('SUCCESSFUL TXN',totals.verified||0,'Verified transactions','#159475','✓')}${card('PENDING REVIEW',totals.pending||0,'Awaiting independent review','#ea801f','◷')}${card('SMS REPORTS',totals.total||0,'Received payment reports','#1697bb','▤')}${card('REGISTERED DEVICES',devices.length,'Enabled: '+devices.filter(d=>d.enabled).length,'#ea801f','▣')}${card('PAYMENT METHODS',activeCount+' / 3','Enabled gateways','#159475','⇄')}</div>`;
  const tabs=`<div class="tabs">${Object.entries(paymentLabels).map(([id,label])=>`<a class="${selected===id?'selected':''}" style="color:${colors[id]}" href="/?view=settings&method=${id}">${label}</a>`).join('')}</div>`;
  const m=methods.find(x=>x.method===selected);
  const settings=m?`<section><div class="sectionhead"><h2 style="color:${colors[selected]}">${esc(paymentLabels[selected])} <span class="brand">BAZER BD</span></h2><span class="pill ${m.enabled?'good':'pending'}">${m.enabled?'Active':'Inactive'}</span></div><form method="post" action="/settings/payment">${hidden}<input type="hidden" name="method" value="${esc(selected)}"><label class="field">Status <select name="enabled"><option value="1" ${m.enabled?'selected':''}>Active</option><option value="0" ${!m.enabled?'selected':''}>Inactive</option></select></label><label class="field">Active Payment Type <select name="account_type"><option value="personal" ${m.account_type==='personal'?'selected':''}>Personal</option><option value="merchant" ${m.account_type==='merchant'?'selected':''}>Merchant</option></select></label><label class="field">${esc(paymentLabels[selected])} receiving account number <input name="account_number" inputmode="numeric" maxlength="12" value="${esc(m.account_number)}" placeholder="Account number"></label><div class="save"><button>Save ${esc(paymentLabels[selected])} Setting</button></div></form><p class="note">Inactive methods are hidden from the bot's payment-method API. Existing reports remain in the database.</p></section>`:'<section>Payment settings table not initialized. Run schema.sql first.</section>';
  const devicePanel=`<section><h2>Manage Devices</h2><p><a href="/downloads/txid-verifier.apk" download="TXID-Verifier.apk" style="display:inline-block;background:#e66b19;color:white;padding:10px 14px;border-radius:7px;text-decoration:none;font-weight:600">Download Mobile APK</a></p>${newKey?`<p><b>New Device Key — copy now; it will not be shown again.</b></p><div class="key">${esc(newKey)}</div>`:''}<form method="post" action="/devices/create">${hidden}<label class="field">Device name<input name="name" maxlength="60" required placeholder="My phone"></label><button>Create Device Key</button></form><p class="note">To allow a device to view all payment reports in the app, assign its authorized email below. This does not grant admin editing permissions.</p>${devices.map(d=>`<div class="record"><b>${esc(d.name)}</b> · <span class="pill ${d.enabled?'good':'pending'}">${d.enabled?'Enabled':'Disabled'}</span><br><small>Last seen (UTC): ${esc(d.last_seen||'Never')}</small>${d.enabled?`<form method="post" action="/devices/mobile-access">${hidden}<input type="hidden" name="id" value="${esc(d.id)}"><label class="field">Mobile dashboard email (blank to revoke)<input type="email" name="email" maxlength="254" value="${esc(mobileAccess[d.id]||'')}" placeholder="Your email address"></label><button>Save Mobile Access</button></form><form method="post" action="/devices/disable">${hidden}<input type="hidden" name="id" value="${esc(d.id)}"><button class="secondary">Revoke key</button></form>`:''}</div>`).join('')||'<p>No devices yet.</p>'}</section>`;
  const apiPanel=`<section><h2>Developer API</h2><p><b>Server URL</b></p><div class="key"><input aria-label="Server URL" readonly value="https://txid-verifier.mdenamulhaquemonir10.workers.dev" style="width:100%;font-family:monospace"></div><p><a href="/health" target="_blank" rel="noopener">Test Server Connection (/health)</a></p><p>Copy the entire Server URL above, including .workers.dev, into the APK.</p><p>GET /health — connectivity</p><p>POST /api/sms — authenticated device reports (x-device-key)</p><p>GET /api/payment-methods — enabled methods (x-bot-key)</p><p>GET /api/payment?method=…&amp;txid=… — payment status (x-bot-key)</p><p class="note">Set BOT_API_KEY as a separate private Worker secret before using bot routes. No automatic balance credit is implemented.</p></section>`;
  const content=view==='settings'?`<h1>Payment Settings</h1>${tabs}<div class="brandbar">● BAZER BD</div>${settings}`:view==='devices'?devicePanel:view==='api'?apiPanel:view==='transactions'?`<h1>Transactions</h1>${txTable}`:`<h1>Welcome, Admin</h1><p class="muted">BazerBD payment management · ${range==='today'?'Today':range==='all'?'All time':range==='7d'?'Last 7 days':'Last 30 days'}</p>${cards}${txTable}`;
  return html(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BazerBD Pay</title><style>*{box-sizing:border-box}body{margin:0;background:#f5f6f8;color:#263140;font:14px system-ui,sans-serif}header{background:#fff;border-bottom:1px solid #e6e6e6;padding:12px 16px;display:flex;align-items:center;gap:14px;position:sticky;top:0;z-index:5}header b{font-size:20px}header b span{color:#f07822}.menu{position:relative}.menu summary{list-style:none;cursor:pointer;font-size:22px}.menu summary::-webkit-details-marker{display:none}.menu nav{position:absolute;top:34px;left:-8px;width:220px;background:white;box-shadow:0 8px 32px #26314026;border:1px solid #ddd;border-radius:10px;padding:8px;z-index:9}nav a{display:block;padding:13px 10px;text-decoration:none;color:#344054;border-radius:6px}nav a.active{color:#c95813;background:#fff2e8;font-weight:700}.desktopnav{display:none}main{max-width:1150px;margin:auto;padding:16px}h1{font-size:23px;margin:8px 0}h2{font-size:17px;margin:0 0 10px}.muted,small,.note{color:#65717f}section,.brandbar,.tabs{background:white;border:1px solid #e9dfd6;border-radius:12px;padding:16px;margin:12px 0}.sectionhead{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}.metrics{display:grid;gap:10px;grid-template-columns:repeat(2,minmax(0,1fr))}.metric{background:#fff;border:1px solid #efdfd2;border-bottom:3px solid var(--accent);border-radius:12px;padding:14px;display:flex;align-items:center;gap:10px;min-width:0}.metricicon{color:var(--accent);font-size:21px;background:#f7f6f4;border-radius:10px;padding:9px}.metric small,.metric strong,.metric span{display:block}.metric small{font-size:10px;letter-spacing:.4px}.metric strong{font-size:21px;margin:3px 0;overflow-wrap:anywhere}.metric span{font-size:11px;color:#65717f}input,select,button{font:inherit;border:1px solid #d8dce1;border-radius:7px;padding:10px;background:#fafbfc;max-width:100%;color:inherit}button{background:#e66b19;color:white;border:0;cursor:pointer;font-weight:600}.secondary{background:#586675}.field{display:block;margin:14px 0;color:#46515e}.field input,.field select{display:block;width:100%;margin-top:6px}.save{text-align:right}.tabs{display:flex;gap:8px;flex-wrap:wrap;padding:10px}.tabs a{font-weight:700;text-decoration:none;border:1px solid #e1e4e7;border-radius:8px;background:#fafafa;padding:11px 16px}.tabs a.selected{border:2px solid #f07822;background:#fff2e8}.brandbar,.brand{color:#b96020;font-weight:600}.brand{font-size:11px;margin-left:8px}.filters{display:flex;gap:8px;align-items:end;flex-wrap:wrap;margin:10px 0}.filters label{display:flex;flex-direction:column;gap:5px;font-size:12px}.tablewrap{overflow:auto;margin:12px 0}table{width:100%;border-collapse:collapse;min-width:680px;text-align:left}th,td{padding:11px 10px;border-bottom:1px solid #eceef1;vertical-align:top}th{background:#f6f7f8;color:#647080;font-size:11px;text-transform:uppercase}.pill{display:inline-block;padding:4px 8px;border-radius:14px;font-size:11px;white-space:nowrap}.good{background:#e5f7ed;color:#08714b}.bad{background:#fde8e7;color:#b12a25}.pending{background:#fff0da;color:#94520c}.txid{font-family:monospace}.empty{text-align:center;padding:24px;color:#65717f}.record{border-top:1px solid #eee;padding:14px 0;margin-top:14px}.key{background:#fff5e8;padding:12px;border-radius:8px;overflow-wrap:anywhere;user-select:all}details form{display:grid;gap:8px;min-width:180px;margin-top:8px}a:focus-visible,button:focus-visible,summary:focus-visible{outline:3px solid #1264c6;outline-offset:2px}@media(max-width:480px){.metrics{grid-template-columns:1fr}.metric{padding:13px}.metric strong{font-size:22px}main{padding:12px}section{padding:12px}}@media(min-width:1050px){.desktopnav{display:flex;gap:4px}.menu{display:none}.metrics{grid-template-columns:repeat(3,minmax(0,1fr))}}</style><header><details class="menu"><summary aria-label="Open navigation">☰</summary><nav>${navLinks}</nav></details><b>Bazer<span>BD</span> Pay</b><nav class="desktopnav">${navLinks}</nav></header><main>${content}<p class="note">Personal TXID verification · SMS reports are not proof of settlement.</p></main></html>`);
}
export default {
 async fetch(req,env){try{
  const accountResponse=await accountRoute(req,env);if(accountResponse)return accountResponse;
  const u=new URL(req.url), path=u.pathname, verb=req.method;
  if(path==='/downloads/bazerbd-pay-accounts.apk'&&(verb==='GET'||verb==='HEAD')){
   const asset=await env.APK_ASSETS.fetch(new Request(u.origin+path,{method:verb}));
   if(!asset.ok)return json({error:'New APK not yet published'},503);
   const h=new Headers(asset.headers);
   h.set('Content-Type','application/vnd.android.package-archive');
   h.set('Content-Disposition','attachment; filename="BazerBD-Pay.apk"');
   h.set('X-Content-Type-Options','nosniff');
   h.set('Cache-Control','public, max-age=300');
   return new Response(verb==='HEAD'?null:asset.body,{status:asset.status,headers:h});
  }
  if(path==='/downloads/txid-verifier.apk'&&(verb==='GET'||verb==='HEAD')){
   if(!await admin(req,env))return json({error:'Admin login required'},401,{'WWW-Authenticate':'Basic realm="BazerBD TXID", charset="UTF-8"'});
   const asset=await env.APK_ASSETS.fetch(new Request(u.origin+path,{method:verb}));
   if(!asset.ok)return json({error:'APK publication not ready'},503);
   const h=new Headers(asset.headers);
   h.set('Content-Type','application/vnd.android.package-archive');
   h.set('Content-Disposition','attachment; filename="TXID-Verifier.apk"');
   h.set('Cache-Control','private, no-store');
   h.set('X-Content-Type-Options','nosniff');
   return new Response(verb==='HEAD'?null:asset.body,{status:asset.status,headers:h});
  }
  if(path==='/health'&&verb==='GET'){
   const r=await stmt(env,"SELECT COUNT(*) AS total FROM sqlite_master WHERE type='table' AND name IN ('devices','payments','audit','payment_methods')").first();
   const ready=r.total===4;if(req.headers.has('x-device-key'))await device(req,env);
   return json({ok:ready,success:ready,service:'BazerBD TXID Verifier',status:ready?'online':'setup_required',database:'connected',tables_ready:ready},ready?200:503);
  }
  if(path==='/api/mobile/dashboard'&&verb==='GET')return await mobileDashboard(req,env,u);
  if(path==='/api/sms'&&verb==='POST'){
   const did=await device(req,env);let d;try{d=JSON.parse(await body(req));}catch(e){if(e.status)throw e;fail(400,'Invalid JSON');}
   if(!d||typeof d!=='object'||Array.isArray(d))fail(400,'Expected JSON object');
   const [m,t]=identity(d.method,d.txid),p=amountPaisa(d.amount);
   const results=await env.DB.batch([stmt(env,'INSERT OR IGNORE INTO payments(method,txid,amount_paisa,device_id) VALUES(?,?,?,?)',m,t,p,did),stmt(env,'SELECT amount_paisa,status FROM payments WHERE method=? AND txid=?',m,t)]);
   const row=results[1].results[0];if(!row||row.amount_paisa!==p)fail(409,'Conflicting transaction report');
   return json({ok:true,success:true,duplicate:results[0].meta.changes===0,payment_status:row.status});
  }
  if(path==='/api/payment-methods'&&verb==='GET'){
   await bot(req,env);
   const {results}=await stmt(env,"SELECT method,account_number,account_type FROM payment_methods WHERE enabled=1 ORDER BY method").all();
   return json({ok:true,methods:results});
  }
  if(path==='/api/payment'&&verb==='GET'){
   await bot(req,env);
   const [m,t]=identity(u.searchParams.get('method'),u.searchParams.get('txid'));
   const r=await stmt(env,'SELECT method,txid,amount_paisa,reported_at,status FROM payments WHERE method=? AND txid=?',m,t).first();if(!r)fail(404,'No report found');return json(r);
  }
  if(!['/','/user/dashboard','/devices/create','/devices/disable','/devices/mobile-access','/payments/review','/settings/payment'].includes(path))fail(404,'Not found');
  if(!await admin(req,env))return json({error:'Admin login required'},401,{'WWW-Authenticate':'Basic realm="BazerBD TXID", charset="UTF-8"'});
  if((path==='/'||path==='/user/dashboard')&&verb==='GET')return dashboard(env,'',u.searchParams);
  if(verb!=='POST')fail(405,'Method not allowed');
  if(req.headers.get('Origin')!==u.origin)fail(403,'Invalid origin');
  const f=new URLSearchParams(await body(req));if(!await eq(f.get('csrf')||'',await csrf(env)))fail(403,'Invalid form token');
  if(path==='/settings/payment'){
   const m=f.get('method'),number=(f.get('account_number')||'').trim(),type=f.get('account_type'),enabled=f.get('enabled')==='1'?1:0;
   if(!Object.hasOwn(paymentLabels,m)||!['personal','merchant'].includes(type))fail(422,'Invalid payment settings');
   const pattern=m==='rocket'?/^01[0-9]{9,10}$/:/^01[0-9]{9}$/;
   if((number&&!pattern.test(number))||(enabled&&!number))fail(422,'Enter a valid receiving account number before enabling');
   await env.DB.batch([stmt(env,'UPDATE payment_methods SET account_number=?,account_type=?,enabled=?,updated_at=CURRENT_TIMESTAMP WHERE method=?',number,type,enabled,m),stmt(env,'INSERT INTO audit(action,subject) VALUES(?,?)',enabled?'payment_method_enabled':'payment_method_disabled',m)]);
   return redirect('/?view=settings&method='+m);
  }
  if(path==='/devices/create'){
   const name=(f.get('name')||'').trim();if(!name||name.length>60)fail(422,'Invalid name');const key=random(),id=crypto.randomUUID();
   await env.DB.batch([stmt(env,'INSERT INTO devices(id,name,key_hash) VALUES(?,?,?)',id,name,await hash(key)),stmt(env,'INSERT INTO audit(action,subject) VALUES(?,?)','device_created',id)]);return dashboard(env,key,new URLSearchParams('view=devices'));
  }
  if(path==='/devices/mobile-access'){
   const id=f.get('id')||'',raw=(f.get('email')||'').trim();
   if(!await stmt(env,'SELECT id FROM devices WHERE id=? AND enabled=1',id).first())fail(404,'Device not found or disabled');
   await ensureMobileAccess(env);
   const change=raw?stmt(env,'INSERT INTO mobile_access(device_id,email) VALUES(?,?) ON CONFLICT(device_id) DO UPDATE SET email=excluded.email',id,mobileEmail(raw)):stmt(env,'DELETE FROM mobile_access WHERE device_id=?',id);
   await env.DB.batch([change,stmt(env,'INSERT INTO audit(action,subject) VALUES(?,?)',raw?'mobile_access_granted':'mobile_access_revoked',id)]);
   return redirect('/?view=devices');
  }
  if(path==='/devices/disable'){
   const id=f.get('id')||'';await env.DB.batch([stmt(env,'UPDATE devices SET enabled=0 WHERE id=?',id),stmt(env,'INSERT INTO audit(action,subject) VALUES(?,?)','device_revoked',id)]);return redirect('/?view=devices');
  }
  if(path==='/payments/review'){
   const [m,t]=identity(f.get('method'),f.get('txid'));const d=f.get('decision'),ref=(f.get('reference')||'').trim();
   if(!['verified','rejected'].includes(d)||f.get('confirmed')!=='yes'||ref.length<3||ref.length>160)fail(422,'Confirm official record review');
   const results=await env.DB.batch([stmt(env,"UPDATE payments SET status=?,reference=?,reviewed_at=CURRENT_TIMESTAMP WHERE method=? AND txid=? AND status='pending_review'",d,ref,m,t),stmt(env,'INSERT INTO audit(action,subject) SELECT ?,? WHERE changes()=1',d,m+':'+t)]);if(results[0].meta.changes!==1)fail(409,'Already reviewed or missing');return redirect('/?view=transactions&range=all');
  }
  fail(404,'Not found');
 }catch(e){const status=e.status||503;return json({ok:false,success:false,error:e.status?e.message:'Server or database unavailable'},status);}}
};
