// Self-service personal accounts. Email is a label, not a verified identity.
const enc=new TextEncoder();
const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(s))),v=>v.toString(16).padStart(2,'0')).join('');
const random=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');
const uploadKey=async k=>'u1_'+await hash('bazerbd-account-upload:'+k);
const stmt=(env,s,...v)=>v.length?env.DB.prepare(s).bind(...v):env.DB.prepare(s);
const headers={'Cache-Control':'no-store','Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"};
const json=(v,status=200)=>Response.json(v,{status,headers});
const html=(v,status=200,extra={})=>new Response(v,{status,headers:{...headers,...extra,'Content-Type':'text/html; charset=utf-8'}});
const fail=(status,message)=>{throw Object.assign(new Error(message),{status})};
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const methods=['bkash','nagad','rocket'];
const legacyPattern=/^t1_[0-9a-f]{64}$/;
const keyPattern=/^(?:t1_[0-9a-f]{64}|d1_[0-9a-f]{32})$/;
const newDeviceKey=()=> 'd1_'+random().slice(0,32);
const uploadPattern=/^u1_[0-9a-f]{64}$/;
const botPattern=/^b1_[0-9a-f]{64}$/;
const normalizeEmail=v=>{const s=String(v??'').trim().toLowerCase();if(s.length>254||!/^[-a-z0-9._+]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(s))fail(422,'Invalid email');return s;};
const normalizeMethod=v=>{const m=String(v??'').toLowerCase().trim();if(!methods.includes(m))fail(422,'Invalid payment method');return m;};
const txid=v=>{const s=String(v??'').trim().toUpperCase();if(!/^[A-Z0-9-]{4,64}$/.test(s))fail(422,'Invalid TXID');return s;};
const amount=v=>{const s=String(v??'').trim();if(!/^\d{1,8}(\.\d{1,2})?$/.test(s))fail(422,'Invalid amount');const [a,b='']=s.split('.');const p=Number(a)*100+Number(b.padEnd(2,'0'));if(p<1||p>1000000000)fail(422,'Invalid amount');return p;};
export const schema=[
 "CREATE TABLE IF NOT EXISTS self_accounts(id TEXT PRIMARY KEY,email TEXT NOT NULL,key_hash TEXT NOT NULL UNIQUE,upload_hash TEXT NOT NULL UNIQUE,enabled INTEGER NOT NULL DEFAULT 1,created_at TEXT DEFAULT CURRENT_TIMESTAMP,last_seen TEXT)",
 "CREATE TABLE IF NOT EXISTS self_payments(account_id TEXT NOT NULL REFERENCES self_accounts(id),method TEXT NOT NULL,txid TEXT NOT NULL,amount_paisa INTEGER NOT NULL CHECK(amount_paisa>0),status TEXT NOT NULL DEFAULT 'pending_review',reported_at TEXT DEFAULT CURRENT_TIMESTAMP,reference TEXT,reviewed_at TEXT,PRIMARY KEY(account_id,method,txid))",
 "CREATE INDEX IF NOT EXISTS self_payments_time ON self_payments(account_id,reported_at DESC)",
 "CREATE TABLE IF NOT EXISTS self_methods(account_id TEXT NOT NULL REFERENCES self_accounts(id),method TEXT NOT NULL,account_number TEXT NOT NULL DEFAULT '',account_type TEXT NOT NULL DEFAULT 'personal',enabled INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(account_id,method))",
 "CREATE TABLE IF NOT EXISTS self_signup_limits(bucket TEXT PRIMARY KEY,count INTEGER NOT NULL,day TEXT NOT NULL)",
 "CREATE TABLE IF NOT EXISTS self_bot_keys(account_id TEXT PRIMARY KEY REFERENCES self_accounts(id), key_hash TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL DEFAULT 0)",
 "CREATE TABLE IF NOT EXISTS self_bot_claims(account_id TEXT NOT NULL REFERENCES self_accounts(id), order_id TEXT NOT NULL, method TEXT NOT NULL, txid TEXT NOT NULL, amount_paisa INTEGER NOT NULL, claimed_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(account_id,order_id), UNIQUE(account_id,method,txid))",
 "CREATE TABLE IF NOT EXISTS self_auto_sms_claims(account_id TEXT NOT NULL REFERENCES self_accounts(id),order_id TEXT NOT NULL,user_ref TEXT NOT NULL,method TEXT NOT NULL,txid TEXT NOT NULL,amount_paisa INTEGER NOT NULL CHECK(amount_paisa>0),day TEXT NOT NULL,PRIMARY KEY(account_id,order_id),UNIQUE(method,txid))",
 "CREATE TABLE IF NOT EXISTS self_source_settlements(account_id TEXT NOT NULL REFERENCES self_accounts(id),order_id TEXT NOT NULL,method TEXT NOT NULL,txid TEXT NOT NULL,amount_paisa INTEGER NOT NULL,reference TEXT NOT NULL,PRIMARY KEY(method,txid),UNIQUE(account_id,order_id))",
 "CREATE TABLE IF NOT EXISTS self_web_sessions(token_hash TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES self_accounts(id),expires INTEGER NOT NULL)",
 "CREATE TABLE IF NOT EXISTS self_web_passwords(email TEXT PRIMARY KEY,account_id TEXT NOT NULL UNIQUE REFERENCES self_accounts(id),salt TEXT NOT NULL,digest TEXT NOT NULL)",
 "CREATE TABLE IF NOT EXISTS self_login_limits(bucket TEXT PRIMARY KEY,count INTEGER NOT NULL,expires INTEGER NOT NULL)",
 "CREATE TABLE IF NOT EXISTS self_named_passwords(email TEXT NOT NULL,account_name TEXT NOT NULL,account_id TEXT NOT NULL UNIQUE REFERENCES self_accounts(id),salt TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(email,account_name))",
 "CREATE TABLE IF NOT EXISTS self_saved_keys(account_id TEXT NOT NULL REFERENCES self_accounts(id),kind TEXT NOT NULL,iv TEXT NOT NULL,cipher TEXT NOT NULL,PRIMARY KEY(account_id,kind))",
 "CREATE TABLE IF NOT EXISTS self_key_notices(session_hash TEXT NOT NULL,kind TEXT NOT NULL,account_id TEXT NOT NULL,iv TEXT NOT NULL,cipher TEXT NOT NULL,expires INTEGER NOT NULL,PRIMARY KEY(session_hash,kind))"
];
async function setup(env){await env.DB.batch(schema.map(s=>stmt(env,s)));}
async function data(req){if(!req.body)fail(400,'Missing body');const reader=req.body.getReader();let n=0;const chunks=[];while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>8192){await reader.cancel();fail(413,'Request too large')}chunks.push(value)}const b=new Uint8Array(n);let i=0;for(const c of chunks){b.set(c,i);i+=c.length;}const text=new TextDecoder().decode(b);if((req.headers.get('Content-Type')||'').startsWith('application/json')){let x;try{x=JSON.parse(text)}catch{fail(400,'Invalid JSON')}if(!x||typeof x!=='object'||Array.isArray(x))fail(400,'Invalid JSON');return x;}return Object.fromEntries(new URLSearchParams(text));}
async function signup(req,env){
 if(env.SELF_SIGNUP!=='enabled')fail(503,'Account registration is not enabled yet');
 if(typeof env.ADMIN_KEY!=='string'||env.ADMIN_KEY.length<32)fail(503,'Account service not configured');
 const d=await data(req),email=normalizeEmail(d.email),key=String(d.key||'');
 if(!keyPattern.test(key))fail(422,'Invalid generated account key');
 const kh=await hash(key),uh=await hash(await uploadKey(key));
 await setup(env);
 const existing=await stmt(env,'SELECT id,email,enabled FROM self_accounts WHERE key_hash=?',kh).first();
 if(existing){if(existing.email!==email||existing.enabled!==1)fail(403,'Account unavailable');await (await saveKeyStatement(env,existing.id,'device',key)).run();return json({ok:true,email,device_key:key,upload_key:await uploadKey(key)});}
 if(await stmt(env,'SELECT id FROM self_accounts WHERE email=? COLLATE NOCASE',email).first())fail(409,'This email is already registered. Sign in or use a different email.');
 const ip=req.headers.get('CF-Connecting-IP');if(!ip)fail(503,'Signup unavailable outside Cloudflare');
 const day=new Date().toISOString().slice(0,10),bucket='ip:'+await hash(env.ADMIN_KEY+':'+day+':'+ip),global='global:'+day;
 // Retain only recent rate limit records; keep new account volume bounded.
 const result=await env.DB.batch([
 stmt(env,"DELETE FROM self_signup_limits WHERE day < date('now','-2 days')"),
 stmt(env,'INSERT INTO self_signup_limits(bucket,count,day) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=count+1 WHERE count<5',bucket,day),
 stmt(env,'INSERT INTO self_signup_limits(bucket,count,day) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=count+1 WHERE count<50',global,day)
 ]);
 if(result[1].meta.changes!==1||result[2].meta.changes!==1)fail(429,'Daily registration limit reached');
 const id=crypto.randomUUID();
 const inserted=await stmt(env,'INSERT INTO self_accounts(id,email,key_hash,upload_hash) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM self_accounts)<500 AND NOT EXISTS(SELECT 1 FROM self_accounts WHERE email=? COLLATE NOCASE) ON CONFLICT(key_hash) DO NOTHING',id,email,kh,uh,email).run();
 const account=await stmt(env,'SELECT id,email,enabled FROM self_accounts WHERE key_hash=?',kh).first();
 if(!account){if(await stmt(env,'SELECT id FROM self_accounts WHERE email=? COLLATE NOCASE',email).first())fail(409,'This email is already registered. Sign in or use a different email.');fail(429,'Account capacity reached');}
 if(account.email!==email||account.enabled!==1)fail(403,'Account unavailable');
 await (await saveKeyStatement(env,account.id,'device',key)).run();
 return json({ok:true,email,device_key:key,upload_key:await uploadKey(key)},inserted.meta.changes?201:200);
}
function creds(req,web=false){if(web){try{const a=req.headers.get('Authorization')||'';if(!a.startsWith('Basic ')||a.length>2048)return [];const s=atob(a.slice(6)),i=s.indexOf(':');if(i<1)return [];return [s.slice(0,i),s.slice(i+1)]}catch{return []}}return [req.headers.get('x-login-email'),req.headers.get('x-device-key')];}
async function auth(req,env,web=false){
 const [raw,k]=creds(req,web);if(!keyPattern.test(k||''))fail(401,'Account email and Device Key required');
 const e=normalizeEmail(raw);
 const a=await stmt(env,'SELECT id,email,key_hash FROM self_accounts WHERE key_hash=? AND email=? AND enabled=1',await hash(k),e).first();
 if(!a)fail(401,'Invalid account credentials');return {...a,key:k};
}
async function uploader(req,env){
 const k=req.headers.get('x-device-key')||'';if(!uploadPattern.test(k))fail(401,'Invalid upload key');
 const a=await stmt(env,'SELECT id FROM self_accounts WHERE upload_hash=? AND enabled=1',await hash(k)).first();
 if(!a)fail(401,'Invalid upload key');
 await stmt(env,'UPDATE self_accounts SET last_seen=CURRENT_TIMESTAMP WHERE id=?',a.id).run();return a;
}
async function snapshot(env,a,u){
 const range=['today','7d','30d','all'].includes(u.searchParams.get('range'))?u.searchParams.get('range'):'today';
 const period={today:"date(reported_at,'+6 hours')=date('now','+6 hours')",'7d':"date(reported_at,'+6 hours')>=date('now','+6 hours','-6 days')",'30d':"date(reported_at,'+6 hours')>=date('now','+6 hours','-29 days')",all:'1=1'}[range];
 const page=Number(u.searchParams.get('page')||0);if(!Number.isSafeInteger(page)||page<0||page>2000)fail(422,'Invalid page');
 const q=(u.searchParams.get('q')||'').trim().toUpperCase().slice(0,64);
 const totals=await stmt(env,"SELECT COUNT(*) AS total,COALESCE(SUM(CASE WHEN status='verified' THEN amount_paisa ELSE 0 END),0) AS volume,COALESCE(SUM(CASE WHEN status='verified' THEN 1 ELSE 0 END),0) AS verified,COALESCE(SUM(CASE WHEN status='pending_review' THEN 1 ELSE 0 END),0) AS pending FROM self_payments WHERE account_id=? AND "+period,a.id).first();
 const p=await stmt(env,'SELECT method,txid,amount_paisa,status,reported_at FROM self_payments WHERE account_id=? AND '+period+(q?' AND txid=?':'')+' ORDER BY reported_at DESC,method,txid LIMIT 51 OFFSET ?',...(q?[a.id,q,page*50]:[a.id,page*50])).all();
 const m=await stmt(env,'SELECT method,account_number,account_type,enabled FROM self_methods WHERE account_id=?',a.id).all();
 const bot=await stmt(env,'SELECT enabled FROM self_bot_keys WHERE account_id=?',a.id).first();
 const daily=await stmt(env,"SELECT date(reported_at,'+6 hours') AS day, COUNT(*) AS total, SUM(CASE WHEN status='verified' THEN amount_paisa ELSE 0 END) AS volume, SUM(CASE WHEN status='verified' THEN 1 ELSE 0 END) AS verified, SUM(CASE WHEN status='pending_review' THEN 1 ELSE 0 END) AS pending FROM self_payments WHERE account_id=? AND date(reported_at,'+6 hours')>=date('now','+6 hours','-6 days') GROUP BY day ORDER BY day",a.id).all();
 const deviceInfo=await stmt(env,'SELECT last_seen,created_at FROM self_accounts WHERE id=?',a.id).first();
 const keyDetails=a.key&&u.searchParams.get('keys')==='1'?{bot_key:await readSavedKey(env,a,'bot'),bot_key_exists:!!bot}:{};
 return {ok:true,...keyDetails,bot_enabled:bot?.enabled===1,account_type:'personal_account',email:a.email,account_id:a.id,daily:daily.results,device:deviceInfo,...(a.key?{upload_key:await uploadKey(a.key)}:{}),totals,payments:p.results.slice(0,50),has_more:p.results.length>50,page,range,methods:methods.map(method=>m.results.find(x=>x.method===method)||{method,account_number:'',account_type:'personal',enabled:0})};
}
async function settings(env,a,d){const m=normalizeMethod(d.method),num=String(d.account_number||'').trim(),type=d.account_type,enabled=String(d.enabled)==='1'?1:0;if(!['personal','merchant'].includes(type))fail(422,'Invalid account type');const pattern=m==='rocket'?/^01[0-9]{9,10}$/:/^01[0-9]{9}$/;if((num&&!pattern.test(num))||(enabled&&!num))fail(422,'Enter valid account number');await stmt(env,'INSERT INTO self_methods(account_id,method,account_number,account_type,enabled) VALUES(?,?,?,?,?) ON CONFLICT(account_id,method) DO UPDATE SET account_number=excluded.account_number,account_type=excluded.account_type,enabled=excluded.enabled',a.id,m,num,type,enabled).run();}
async function review(env,a,d){const m=normalizeMethod(d.method),t=txid(d.txid),decision=d.decision,ref=String(d.reference||'').trim();if(!['verified','rejected'].includes(decision)||d.confirmed!=='yes'||ref.length<3||ref.length>160)fail(422,'Confirm comparison with official payment record');const r=await stmt(env,"UPDATE self_payments SET status=?,reference=?,reviewed_at=CURRENT_TIMESTAMP WHERE account_id=? AND method=? AND txid=? AND status='pending_review'",decision,ref,a.id,m,t).run();if(r.meta.changes!==1)fail(409,'Report missing or already reviewed');}
async function sms(req,env){
 const a=await uploader(req,env),d=await data(req),m=normalizeMethod(d.method),t=txid(d.txid),p=amount(d.amount);
 // SMS reports remain pending until independently verified.
 const r=await env.DB.batch([
  stmt(env,'INSERT OR IGNORE INTO self_payments(account_id,method,txid,amount_paisa) VALUES(?,?,?,?)',a.id,m,t,p),
  stmt(env,'SELECT amount_paisa,status FROM self_payments WHERE account_id=? AND method=? AND txid=?',a.id,m,t)
 ]);
 const row=r[1].results[0];
 if(!row||row.amount_paisa!==p)fail(409,'Conflicting payment report');
 return json({ok:true,success:true,duplicate:r[0].meta.changes===0,payment_status:row.status});
}
async function botSettings(env,a,d){
 await setup(env);
 if(d.action==='disable'){await stmt(env,'UPDATE self_bot_keys SET enabled=0 WHERE account_id=?',a.id).run();return {ok:true,bot_enabled:false};}
 if(!['create','rotate','enable'].includes(d.action))fail(422,'Invalid bot action');
 const key='b1_'+random();
 await env.DB.batch([stmt(env,'INSERT INTO self_bot_keys(account_id,key_hash,enabled) VALUES(?,?,1) ON CONFLICT(account_id) DO UPDATE SET enabled=1',a.id,await hash(key)),await saveKeyStatement(env,a.id,'bot',key)]);
 const saved=await readSavedKey(env,a,'bot');
 return {ok:true,bot_enabled:true,...(saved?{bot_key:saved}:{key_already_exists:true})};
}
async function botAuth(req,env){
 const k=req.headers.get('x-bot-key')||'';if(!botPattern.test(k))fail(401,'Invalid bot key');
 const a=await stmt(env,'SELECT b.account_id AS id FROM self_bot_keys b JOIN self_accounts a ON a.id=b.account_id WHERE b.key_hash=? AND b.enabled=1 AND a.enabled=1',await hash(k)).first();
 if(!a)fail(401,'Invalid bot key');return a;
}
// Optional authoritative settlement adapter, configured only by the server operator.
 // SMS reports and bot credentials cannot certify a settlement.
 async function sourceConfirmedClaim(env,a,m,t,p,order){
  if(env.SETTLEMENT_VERIFIER_ACCOUNT_ID!==a.id||typeof env.SETTLEMENT_VERIFIER_SECRET!=='string'||env.SETTLEMENT_VERIFIER_SECRET.length<32||!env.SETTLEMENT_VERIFIER_URL)return null;
  let endpoint;try{endpoint=new URL(env.SETTLEMENT_VERIFIER_URL);if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password)return null;}catch{return null;}
  const match=await stmt(env,"SELECT m.account_number FROM self_payments p JOIN self_methods m ON p.account_id=m.account_id AND p.method=m.method WHERE p.account_id=? AND p.method=? AND p.txid=? AND p.amount_paisa=? AND p.status='pending_review' AND m.enabled=1 AND m.account_number<>''",a.id,m,t,p).first();
  if(!match)return null;
  let evidence;
  try{
   const response=await fetch(endpoint.toString(),{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),headers:{'Content-Type':'application/json','Authorization':'Bearer '+env.SETTLEMENT_VERIFIER_SECRET},body:JSON.stringify({account_id:a.id,method:m,txid:t,amount_paisa:p,currency:'BDT',recipient:match.account_number,order_id:order})});
   if(!response.ok)return null;
   evidence=await data(response);
  }catch{return null;}
  // The upstream must retrieve a final, independently recorded settlement and
  // establish the actual order binding, not echo the submitted request.
  if(evidence.status!=='settled'||evidence.currency!=='BDT'||evidence.account_id!==a.id||evidence.method!==m||evidence.txid!==t||evidence.amount_paisa!==p||evidence.recipient!==match.account_number||evidence.order_id!==order||typeof evidence.reference!=='string'||!/^[A-Za-z0-9_.:-]{3,100}$/.test(evidence.reference))return null;
  const results=await env.DB.batch([
   stmt(env,"INSERT OR IGNORE INTO self_source_settlements(account_id,order_id,method,txid,amount_paisa,reference) SELECT p.account_id,?,p.method,p.txid,p.amount_paisa,? FROM self_payments p JOIN self_methods m ON p.account_id=m.account_id AND p.method=m.method WHERE p.account_id=? AND p.method=? AND p.txid=? AND p.amount_paisa=? AND p.status='pending_review' AND m.enabled=1 AND m.account_number=? AND NOT EXISTS(SELECT 1 FROM self_bot_claims c WHERE c.account_id=p.account_id AND (c.order_id=? OR (c.method=p.method AND c.txid=p.txid)))",order,evidence.reference,a.id,m,t,p,match.account_number,order),
   stmt(env,"INSERT OR IGNORE INTO self_bot_claims(account_id,order_id,method,txid,amount_paisa) SELECT account_id,order_id,method,txid,amount_paisa FROM self_source_settlements WHERE account_id=? AND order_id=? AND method=? AND txid=? AND amount_paisa=?",a.id,order,m,t,p),
   stmt(env,"UPDATE self_payments SET status='verified',reference=?,reviewed_at=CURRENT_TIMESTAMP WHERE account_id=? AND method=? AND txid=? AND amount_paisa=? AND status='pending_review' AND EXISTS(SELECT 1 FROM self_source_settlements s JOIN self_bot_claims c ON c.account_id=s.account_id AND c.order_id=s.order_id AND c.method=s.method AND c.txid=s.txid AND c.amount_paisa=s.amount_paisa WHERE s.account_id=? AND s.order_id=? AND s.method=? AND s.txid=? AND s.amount_paisa=?)",'source:'+evidence.reference,a.id,m,t,p,a.id,order,m,t,p),
   stmt(env,'SELECT order_id,method,txid,amount_paisa,claimed_at FROM self_bot_claims WHERE account_id=? AND order_id=?',a.id,order)
  ]);
  const row=results[3].results[0];
  return row?{row,duplicate:results[1].meta.changes===0}:null;
 }
 // Read-only account-scoped diagnostics. This does not certify any payment.
// Read-only SMS matching for non-spendable sandbox balances, never a claim.
async function botTestMatch(req,env,a){
 const d=await data(req),m=normalizeMethod(d.method),t=txid(d.txid),p=amount(d.amount);
 if(p>10000)fail(422,'Sandbox test limit is BDT 100');
 const row=await stmt(env,"SELECT p.status FROM self_payments p JOIN self_methods m ON p.account_id=m.account_id AND p.method=m.method WHERE p.account_id=? AND p.method=? AND p.txid=? AND p.amount_paisa=? AND p.status IN ('pending_review','verified') AND p.reported_at>=datetime('now','-15 minutes') AND m.enabled=1",a.id,m,t,p).first();
 return json({ok:true,test_only:true,matched:!!row,method:m,txid:t,amount_paisa:p,settlement_confirmed:false});
}
// Read-only reconciliation lookup: an SMS match does not authorize credit.
async function botLookup(req,env,a){
 const d=await data(req),m=normalizeMethod(d.method),t=txid(d.txid);
 const row=await stmt(env,"SELECT p.amount_paisa,p.status FROM self_payments p JOIN self_methods m ON p.account_id=m.account_id AND p.method=m.method WHERE p.account_id=? AND p.method=? AND p.txid=? AND p.status IN ('pending_review','verified') AND m.enabled=1 AND NOT EXISTS(SELECT 1 FROM self_bot_claims c WHERE c.account_id=p.account_id AND c.method=p.method AND c.txid=p.txid)",a.id,m,t).first();
 if(!row)fail(404,'No unclaimed payment report for this TXID');
 return json({ok:true,method:m,txid:t,amount_paisa:row.amount_paisa,report_status:row.status,spendable:false,notice:'Informational only. Credit requires a successful independently verified claim.'});
}
// Owner opt-in SMS matching. This is not independent settlement confirmation.
function autoSmsConfig(env,a){
 if(!a||env.AUTO_SMS_VERIFY_ACCOUNT_ID!==a.id)return null;
 const num=(v,d,lo,hi)=>{const n=Number(v);return Number.isSafeInteger(n)&&n>=lo&&n<=hi?n:d;};
 return {max:num(env.AUTO_SMS_MAX_PAISA,100000,100,100000),daily:num(env.AUTO_SMS_DAILY_PAISA,300000,100,300000),total:num(env.AUTO_SMS_ACCOUNT_DAILY_PAISA,1000000,100,1000000),window:1800};
}
async function botAutoClaim(req,env,a){
 const cfg=autoSmsConfig(env,a);if(!cfg)fail(403,'Automatic SMS matching is disabled');
 const d=await data(req),m=normalizeMethod(d.method),t=txid(d.txid),p=amount(d.amount),order=String(d.order_id||'').trim(),user=String(d.user_ref||'').trim();
 if(!/^[a-zA-Z0-9_.:-]{1,100}$/.test(order)||!/^[a-zA-Z0-9_.:-]{1,64}$/.test(user))fail(422,'Invalid order or user reference');
 const existing=await stmt(env,"SELECT c.order_id,c.method,c.txid,c.amount_paisa,c.claimed_at,s.user_ref FROM self_bot_claims c JOIN self_auto_sms_claims s ON c.account_id=s.account_id AND c.order_id=s.order_id AND c.method=s.method AND c.txid=s.txid AND c.amount_paisa=s.amount_paisa WHERE c.account_id=? AND c.order_id=?",a.id,order).first();
 if(existing){if(existing.user_ref!==user||existing.method!==m||existing.txid!==t||existing.amount_paisa!==p)fail(409,'Order already bound');const {user_ref,...row}=existing;return json({ok:true,claim:row,duplicate:true,verification:'sms_auto',settlement_confirmed:false});}
 const created=Number(d.order_created_at),now=Math.floor(Date.now()/1000);
 if(!Number.isSafeInteger(created)||created>now||now-created>cfg.window||p>cfg.max)fail(409,'Order age or amount exceeds automatic limit');
 const rs=await env.DB.batch([
 stmt(env,"INSERT OR IGNORE INTO self_auto_sms_claims(account_id,order_id,user_ref,method,txid,amount_paisa,day) SELECT p.account_id,?,?,p.method,p.txid,p.amount_paisa,date('now','+6 hours') FROM self_payments p JOIN self_methods m ON m.account_id=p.account_id AND m.method=p.method WHERE p.account_id=? AND p.method=? AND p.txid=? AND p.amount_paisa=? AND p.status='pending_review' AND p.reported_at>=datetime(?,'unixepoch') AND m.enabled=1 AND m.account_number<>'' AND NOT EXISTS(SELECT 1 FROM self_bot_claims c WHERE (c.account_id=p.account_id AND c.order_id=?) OR (c.method=p.method AND c.txid=p.txid)) AND (SELECT COALESCE(SUM(amount_paisa),0) FROM self_auto_sms_claims WHERE account_id=? AND user_ref=? AND day=date('now','+6 hours'))+?<=? AND (SELECT COALESCE(SUM(amount_paisa),0) FROM self_auto_sms_claims WHERE account_id=? AND day=date('now','+6 hours'))+?<=?",order,user,a.id,m,t,p,created,order,a.id,user,p,cfg.daily,a.id,p,cfg.total),
 stmt(env,"INSERT OR IGNORE INTO self_bot_claims(account_id,order_id,method,txid,amount_paisa) SELECT account_id,order_id,method,txid,amount_paisa FROM self_auto_sms_claims WHERE account_id=? AND order_id=? AND user_ref=? AND method=? AND txid=? AND amount_paisa=?",a.id,order,user,m,t,p),
 stmt(env,"UPDATE self_payments SET status='sms_matched',reference=?,reviewed_at=CURRENT_TIMESTAMP WHERE account_id=? AND method=? AND txid=? AND amount_paisa=? AND status='pending_review' AND EXISTS(SELECT 1 FROM self_auto_sms_claims s JOIN self_bot_claims c ON c.account_id=s.account_id AND c.order_id=s.order_id AND c.method=s.method AND c.txid=s.txid AND c.amount_paisa=s.amount_paisa WHERE s.account_id=? AND s.order_id=? AND s.user_ref=? AND s.method=? AND s.txid=? AND s.amount_paisa=?)",'auto-sms:'+order,a.id,m,t,p,a.id,order,user,m,t,p),
 stmt(env,"SELECT c.order_id,c.method,c.txid,c.amount_paisa,c.claimed_at FROM self_bot_claims c JOIN self_auto_sms_claims s ON c.account_id=s.account_id AND c.order_id=s.order_id AND c.method=s.method AND c.txid=s.txid AND c.amount_paisa=s.amount_paisa WHERE c.account_id=? AND c.order_id=? AND s.user_ref=? AND c.method=? AND c.txid=? AND c.amount_paisa=?",a.id,order,user,m,t,p)
 ]);
 const row=rs[3].results[0];if(!row)fail(409,'SMS match unavailable, mismatched, used, or over limit');
 return json({ok:true,claim:row,duplicate:rs[1].meta.changes===0,verification:'sms_auto',settlement_confirmed:false});
}
async function botGatewayStatus(env,a){
 const device=await stmt(env,'SELECT last_seen FROM self_accounts WHERE id=?',a.id).first();
 const counts=await stmt(env,"SELECT status,COUNT(*) AS count FROM self_payments WHERE account_id=? GROUP BY status",a.id).all();
 const enabled=await stmt(env,'SELECT method FROM self_methods WHERE account_id=? AND enabled=1 ORDER BY method',a.id).all();
 let configured=false;
 try{const u=new URL(env.SETTLEMENT_VERIFIER_URL);configured=env.SETTLEMENT_VERIFIER_ACCOUNT_ID===a.id&&typeof env.SETTLEMENT_VERIFIER_SECRET==='string'&&env.SETTLEMENT_VERIFIER_SECRET.length>=32&&u.protocol==='https:'&&!u.username&&!u.password;}catch{}
 const states=Object.fromEntries(counts.results.map(r=>[r.status,r.count]));
 const auto=autoSmsConfig(env,a);return json({ok:true,account_id:a.id,auto_sms:auto?{enabled:true,max_paisa:auto.max,daily_paisa_per_user:auto.daily,daily_paisa_account:auto.total,window_seconds:auto.window}:{enabled:false},sms_matched:states.sms_matched||0,verification_mode:configured?'independent_source_configured':auto?'sms_auto_with_limits':'independent_review_required',source_configured:configured,source_health:'not_tested',last_gateway_contact:device?.last_seen||null,enabled_methods:enabled.results.map(r=>r.method),reports:{pending_review:states.pending_review||0,verified:states.verified||0,rejected:states.rejected||0}});
}
async function botClaim(req,env,a){
 const d=await data(req),m=normalizeMethod(d.method),t=txid(d.txid),p=amount(d.amount),order=String(d.order_id||'').trim();
 if(!/^[a-zA-Z0-9_.:-]{1,100}$/.test(order))fail(422,'Invalid order ID');
 // Atomic claim only for an independently reviewed report and exact amount.
 // Retrying same order returns the same claim; a second order cannot consume it.
 const results=await env.DB.batch([
 stmt(env,"INSERT OR IGNORE INTO self_bot_claims(account_id,order_id,method,txid,amount_paisa) SELECT account_id,?,method,txid,amount_paisa FROM self_payments WHERE account_id=? AND method=? AND txid=? AND amount_paisa=? AND status='verified'",order,a.id,m,t,p),
 stmt(env,'SELECT order_id,method,txid,amount_paisa,claimed_at FROM self_bot_claims WHERE account_id=? AND order_id=?',a.id,order)
 ]);
 let row=results[1].results[0],duplicate=results[0].meta.changes===0;
 if(!row){
  const confirmed=await sourceConfirmedClaim(env,a,m,t,p,order);
  if(confirmed){row=confirmed.row;duplicate=confirmed.duplicate;}
 }
 if(!row)fail(409,'Payment not independently verified, amount mismatch, or already claimed');
 if(row.method!==m||row.txid!==t||row.amount_paisa!==p)fail(409,'Order already bound to another payment');
 const source=await stmt(env,'SELECT reference FROM self_source_settlements WHERE account_id=? AND order_id=? AND method=? AND txid=? AND amount_paisa=?',a.id,order,m,t,p).first();
 const payment=await stmt(env,'SELECT status FROM self_payments WHERE account_id=? AND method=? AND txid=?',a.id,m,t).first();if(payment?.status==='sms_matched')fail(409,'Use auto-claim with the original user reference for SMS-matched orders');
 return json({ok:true,claim:row,duplicate,verification:source?'source_confirmed':'independent_review',notice:'Apply credit idempotently in your bot database only after confirming the order belongs to the intended user.'});
}
async function csrf(env,a){return hash(env.ADMIN_KEY+':self-form:'+a.key_hash);}
function webPage(s,token){
 const money=v=>'৳'+(Number(v||0)/100).toFixed(2);
 const cards=[['Verified volume',money(s.totals.volume)],['Verified',s.totals.verified],['Pending',s.totals.pending],['SMS reports',s.totals.total]].map(([l,v])=>'<article><small>'+esc(l)+'</small><h2>'+esc(v)+'</h2></article>').join('');
 const hidden='<input type="hidden" name="csrf" value="'+esc(token)+'">';
 const settings=s.methods.map(m=>'<form method="post" action="/account/settings">'+hidden+'<input type="hidden" name="method" value="'+esc(m.method)+'"><h3>'+esc(m.method.toUpperCase())+'</h3><input name="account_number" value="'+esc(m.account_number)+'" placeholder="Receiving number"><select name="account_type"><option value="personal" '+(m.account_type==='personal'?'selected':'')+'>Personal</option><option value="merchant" '+(m.account_type==='merchant'?'selected':'')+'>Merchant</option></select><select name="enabled"><option value="0" '+(!m.enabled?'selected':'')+'>OFF</option><option value="1" '+(m.enabled?'selected':'')+'>ON</option></select><button>Save</button></form>').join('');
 const reports=s.payments.map(p=>'<article><b>'+esc(p.method.toUpperCase())+' · '+money(p.amount_paisa)+'</b><p>TXID: '+esc(p.txid)+' · '+esc(p.status)+'</p><small>'+esc(p.reported_at)+' UTC</small>'+(p.status==='pending_review'?'<details><summary>Review official record</summary><form method="post" action="/account/review">'+hidden+'<input type="hidden" name="method" value="'+esc(p.method)+'"><input type="hidden" name="txid" value="'+esc(p.txid)+'"><input name="reference" required placeholder="Official record reference"><label><input type="checkbox" name="confirmed" value="yes" required> Checked official record</label><select name="decision"><option value="verified">Verified</option><option value="rejected">Rejected</option></select><button>Save review</button></form></details>':'')+'</article>').join('');
 return '<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BazerBD Pay Account</title><style>body{font:15px system-ui;background:#f5f6f8;color:#263140;margin:0}header,main{max-width:900px;margin:auto;padding:16px}header{font-size:24px;font-weight:700;background:white}article,form{background:white;border:1px solid #eadaca;border-radius:10px;padding:14px;margin:10px 0}input,select,button{font:inherit;border:1px solid #ccc;border-radius:6px;padding:9px;max-width:100%;box-sizing:border-box;margin:4px}button{background:#b95412;color:white;border:none}h2{margin:4px 0}small{color:#637080}a{color:#aa4d11}</style><header>BazerBD Pay · My account</header><main><p>'+esc(s.email)+' (email not verified)</p><p>Private account — only your own transaction reports.</p>'+cards+'<h2>Payment Settings</h2>'+settings+'<h2>Transaction History</h2><form method="get" action="/account"><select name="range">'+['today','7d','30d','all'].map(x=>'<option '+(x===s.range?'selected':'')+'>'+x+'</option>').join('')+'</select><input name="q" placeholder="Exact TXID"><button>Search</button></form>'+ (reports||'<p>No payment reports.</p>')+'<p>Page '+(s.page+1)+'</p>'+(s.page>0?'<a href="/account?range='+esc(s.range)+'&amp;page='+(s.page-1)+'">Previous</a> ':'')+(s.has_more?'<a href="/account?range='+esc(s.range)+'&amp;page='+(s.page+1)+'">Next</a>':'')+'<p>SMS is not proof of settlement. No automatic balance credit.</p></main></html>';
}
function passwordInput(v){const p=String(v??'');if(p.length<12||p.length>128||enc.encode(p).length>512)fail(422,'Choose a BazerBD password of 12 to 128 characters');if(keyPattern.test(p))fail(422,'Choose a password different from your device key');return p;}
async function passwordDigest(env,password,salt){
 if(typeof env.ADMIN_KEY!=='string'||env.ADMIN_KEY.length<32)fail(503,'Password service not configured');
 const pepper=await crypto.subtle.importKey('raw',enc.encode(env.ADMIN_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const secret=await crypto.subtle.sign('HMAC',pepper,enc.encode('bazerbd-web-password-v1:'+password));
 const k=await crypto.subtle.importKey('raw',secret,'PBKDF2',false,['deriveBits']);
 const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:enc.encode(salt),iterations:100000},k,256);
 return Array.from(new Uint8Array(bits),x=>x.toString(16).padStart(2,'0')).join('');
}
function equal(a,b){if(a.length!==b.length)return false;let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0;}
async function limitPassword(req,env){
 const ip=req.headers.get('CF-Connecting-IP');if(!ip)fail(503,'Login service unavailable');
 const bucket=Math.floor(Date.now()/600000),id=await hash(env.ADMIN_KEY+':login:'+bucket+':'+ip);
 const r=await env.DB.batch([stmt(env,'DELETE FROM self_login_limits WHERE expires<?',bucket),stmt(env,'INSERT INTO self_login_limits(bucket,count,expires) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=count+1 WHERE count<10',id,bucket+1)]);
 if(r[1].meta.changes!==1)fail(429,'Too many attempts. Try again later.');
}
function accountName(v){const n=String(v||'').trim().toLowerCase();if(n&&!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(n))fail(422,'Account name must be 2–32 letters, digits, hyphens or underscores');return n;}
async function signupPassword(req,env,e,p){
 if(env.SELF_SIGNUP!=='enabled')fail(503,'Account registration is not enabled yet');
 await limitPassword(req,env);
 if(await stmt(env,'SELECT id FROM self_accounts WHERE email=? COLLATE NOCASE',e).first())fail(409,'This email is already registered. Sign in or use a different email.');
 const salt=random().slice(0,32),digest=await passwordDigest(env,p,salt),key=newDeviceKey(),id=crypto.randomUUID(),kh=await hash(key),uh=await hash(await uploadKey(key));
 const ip=req.headers.get('CF-Connecting-IP'),day=new Date().toISOString().slice(0,10),bucket='ip:'+await hash(env.ADMIN_KEY+':'+day+':'+ip),global='global:'+day;
 const limits=await env.DB.batch([stmt(env,"DELETE FROM self_signup_limits WHERE day < date('now','-2 days')"),stmt(env,'INSERT INTO self_signup_limits(bucket,count,day) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=count+1 WHERE count<5',bucket,day),stmt(env,'INSERT INTO self_signup_limits(bucket,count,day) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=count+1 WHERE count<50',global,day)]);
 if(limits[1].meta.changes!==1||limits[2].meta.changes!==1)fail(429,'Daily registration limit reached');
 try{
 await env.DB.batch([stmt(env,'INSERT INTO self_accounts(id,email,key_hash,upload_hash) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM self_accounts)<500 AND NOT EXISTS(SELECT 1 FROM self_accounts WHERE email=? COLLATE NOCASE)',id,e,kh,uh,e),stmt(env,'INSERT INTO self_web_passwords(email,account_id,salt,digest) VALUES(?,?,?,?)',e,id,salt,digest),await saveKeyStatement(env,id,'device',key)]);
 }catch{fail(409,'Account exists or registration capacity reached');}
 return {a:{id,email:e,key_hash:kh},key};
}
async function loginPassword(req,env,e,p,name=''){
 await limitPassword(req,env);
 const row=name?await stmt(env,'SELECT a.id,a.email,a.key_hash,w.salt,w.digest FROM self_named_passwords w JOIN self_accounts a ON a.id=w.account_id WHERE w.email=? AND w.account_name=? AND a.enabled=1',e,name).first():await stmt(env,'SELECT a.id,a.email,a.key_hash,w.salt,w.digest FROM self_web_passwords w JOIN self_accounts a ON a.id=w.account_id WHERE w.email=? AND a.enabled=1',e).first();
 if(!name&&legacyPattern.test(p)){
  const old=await stmt(env,'SELECT a.id,a.email,a.key_hash FROM self_accounts a LEFT JOIN self_web_passwords w ON a.id=w.account_id WHERE a.key_hash=? AND a.email=? AND a.enabled=1 AND w.account_id IS NULL',await hash(p),e).first();
  if(old)return old;
 }
 const guess=await passwordDigest(env,p,row?.salt||'0'.repeat(32));
 if(!row||!equal(guess,row.digest))fail(401,'Invalid email or website password');
 return row;
}
async function setWebsitePassword(env,a,d){
 const p=passwordInput(d.password);if(p!==d.confirm_password)fail(422,'Passwords do not match');
 if(await stmt(env,'SELECT account_id FROM self_web_passwords WHERE account_id=? UNION ALL SELECT account_id FROM self_named_passwords WHERE account_id=?',a.id,a.id).first())fail(409,'Website password is already set');
 const salt=random().slice(0,32),digest=await passwordDigest(env,p,salt);
 try{await stmt(env,'INSERT INTO self_web_passwords(email,account_id,salt,digest) VALUES(?,?,?,?)',a.email,a.id,salt,digest).run()}catch{fail(409,'Email already has a website password account');}
}
const cookieName='__Host-bazerbd';
const sessionToken=req=>{const v=(req.headers.get('Cookie')||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1)||'';return /^[a-f0-9]{64}$/.test(v)?v:'';};
async function session(req,env){
 const token=sessionToken(req);if(!token)return null;
 const a=await stmt(env,'SELECT a.id,a.email,a.key_hash FROM self_web_sessions s JOIN self_accounts a ON a.id=s.account_id WHERE s.token_hash=? AND s.expires>? AND a.enabled=1',await hash(token),Math.floor(Date.now()/1000)).first();
 return a?{...a,session:token}:null;
}
async function startSession(env,a,req){
 const token=random(),old=sessionToken(req),now=Math.floor(Date.now()/1000);
 await setup(env);
 const work=[stmt(env,'DELETE FROM self_web_sessions WHERE expires<=?',now),stmt(env,'DELETE FROM self_key_notices WHERE expires<=?',now)];
 if(old){const oldHash=await hash(old);work.push(stmt(env,'DELETE FROM self_web_sessions WHERE token_hash=?',oldHash),stmt(env,'DELETE FROM self_key_notices WHERE session_hash=?',oldHash));}
 work.push(stmt(env,'INSERT INTO self_web_sessions(token_hash,account_id,expires) VALUES(?,?,?)',await hash(token),a.id,now+43200));
 await env.DB.batch(work);
 return {cookie:cookieName+'='+token+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=43200',account:{...a,session:token}};
}
const unhex=s=>Uint8Array.from(s.match(/../g)||[],x=>parseInt(x,16));
const tohex=a=>Array.from(new Uint8Array(a),x=>x.toString(16).padStart(2,'0')).join('');
async function noticeKey(env){return crypto.subtle.importKey('raw',unhex(await hash('bazerbd-key-notice-v7:'+env.ADMIN_KEY)),{name:'AES-GCM'},false,['encrypt','decrypt']);}
async function saveKeyStatement(env,id,kind,key,replace=false){
 const iv=crypto.getRandomValues(new Uint8Array(12)),additionalData=enc.encode('saved:'+id+':'+kind);
 const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},await noticeKey(env),enc.encode(key));
 const kh=await hash(key);
 const table=kind==='device'?'self_accounts':'self_bot_keys',column=kind==='device'?'id':'account_id';
 return stmt(env,'INSERT INTO self_saved_keys(account_id,kind,iv,cipher) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM '+table+' WHERE '+column+'=? AND key_hash=?) ON CONFLICT(account_id,kind) '+(replace?'DO UPDATE SET iv=excluded.iv,cipher=excluded.cipher':'DO NOTHING'),id,kind,tohex(iv),tohex(cipher),id,kh);
}
async function readSavedKey(env,a,kind){
 const row=await stmt(env,'SELECT iv,cipher FROM self_saved_keys WHERE account_id=? AND kind=?',a.id,kind).first();
 if(!row)return '';
 try{
 const key=new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(row.iv),additionalData:enc.encode('saved:'+a.id+':'+kind)},await noticeKey(env),unhex(row.cipher)));
 const active=kind==='device'?await stmt(env,'SELECT key_hash FROM self_accounts WHERE id=? AND enabled=1',a.id).first():await stmt(env,'SELECT key_hash FROM self_bot_keys WHERE account_id=?',a.id).first();
 return active&&equal(await hash(key),active.key_hash)?key:'';
 }catch{return '';}
}
async function rotationToken(env,a,kind,current){return hash(env.ADMIN_KEY+':explicit-rotation:'+a.session+':'+a.id+':'+kind+':'+current);}
async function rotateOwnKey(req,env,a,d,kind){
 if(d.confirm!=='yes')fail(422,'Confirm key replacement');
 const password=String(d.current_password||'');
 if(!password||password.length>128||enc.encode(password).length>512)fail(422,'Enter your current website password');
 await limitPassword(req,env);
 const credentials=await stmt(env,'SELECT salt,digest FROM self_web_passwords WHERE account_id=? UNION ALL SELECT salt,digest FROM self_named_passwords WHERE account_id=?',a.id,a.id).first();
 if(!credentials||!equal(await passwordDigest(env,password,credentials.salt),credentials.digest))fail(403,'Incorrect website password or password not set');
 const table=kind==='device'?'self_accounts':'self_bot_keys',column=kind==='device'?'id':'account_id';
 const row=await stmt(env,'SELECT key_hash FROM '+table+' WHERE '+column+'=?',a.id).first();
 if(!row)fail(409,'Create your key first');
 if(!equal(String(d.rotation_token||''),await rotationToken(env,a,kind,row.key_hash)))fail(409,'Key changed already. Refresh the page.');
 const key=kind==='device'?newDeviceKey():'b1_'+random(),kh=await hash(key);
 const update=kind==='device'?stmt(env,'UPDATE self_accounts SET key_hash=?,upload_hash=? WHERE id=? AND key_hash=? AND enabled=1',kh,await hash(await uploadKey(key)),a.id,row.key_hash):stmt(env,'UPDATE self_bot_keys SET key_hash=? WHERE account_id=? AND key_hash=?',kh,a.id,row.key_hash);
 const results=await env.DB.batch([update,await saveKeyStatement(env,a.id,kind,key,true)]);
 if(results[0].meta.changes!==1)fail(409,'Key changed already. Refresh the page.');
}
const redirectPage=(location,extra={})=>new Response(null,{status:303,headers:{...headers,...extra,Location:location}});
const formOrigin=(req,u)=>{if(req.headers.get('Origin')!==u.origin)fail(403,'Invalid form origin');};
async function webCsrf(env,a){return hash(env.ADMIN_KEY+':web-session:'+a.session);}
const css=`*{box-sizing:border-box}body{margin:0;font:15px system-ui,sans-serif;color:#25364a;background:#f5f7fb}a{color:#1476bb;text-decoration:none}button,input,select{font:inherit;border-radius:9px}button,.button{display:inline-flex;justify-content:center;align-items:center;background:#e86e20;color:white;border:0;padding:12px 17px;font-weight:650;cursor:pointer}input:not([type=checkbox]),select{width:100%;padding:12px;border:1px solid #dce2ea;background:#fff;color:#25364a;margin:6px 0 12px}label{font-size:13px;font-weight:550}small,.muted{color:#64748b}h1,h2,h3,p{margin:0 0 12px}h1{font-size:25px}h2{font-size:19px}h3{font-size:16px}.auth{min-height:100vh;display:grid;place-items:center;padding:20px;background:radial-gradient(ellipse at 0% 0%,#284b62,transparent 65%),radial-gradient(ellipse at 100% 100%,#5a301d,transparent 60%),#101b2a}.login{width:100%;max-width:420px;background:#fff;padding:26px;border-radius:24px;box-shadow:0 25px 80px #0005}.login button,.login .button{width:100%}.brand{display:flex;gap:10px;align-items:center;font-weight:800;font-size:21px;margin-bottom:24px}.brand i{display:grid;place-items:center;width:38px;height:38px;background:#e86e20;color:white;border-radius:12px;font-style:normal}.brand span{color:#e86e20}.error{border:1px solid #f4c5b7;background:#fff1ec;color:#a33a21;padding:10px;border-radius:8px;margin-bottom:12px}.secret{display:block;overflow-wrap:anywhere;padding:12px;background:#fff1e7;border:1px dashed #dc9f6e;border-radius:9px;user-select:all;font:14px monospace;color:#59351c}.shell{display:grid;grid-template-columns:235px minmax(0,1fr);min-height:100vh}aside{background:white;border-right:1px solid #e3e9f0;padding:22px;position:sticky;top:0;height:100vh}nav{display:grid;gap:6px}nav a{padding:12px;border-radius:9px;color:#334155}nav a.active{background:#fff0e5;color:#b95112;font-weight:700}main{padding:24px;max-width:1200px;width:100%;margin:auto}header{display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;gap:8px;flex-wrap:wrap}.welcome{padding:20px;border-radius:16px;background:linear-gradient(110deg,#fff0e5,#fffaf6);border:1px solid #f0d7c3;margin-bottom:16px}.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:16px 0}.metric,.card{background:white;border:1px solid #e4e9ef;border-radius:15px;padding:17px;margin:0 0 12px;overflow:hidden}.metric{border-top:3px solid var(--accent);min-width:0}.metric b{display:block;font-size:23px;overflow-wrap:anywhere;margin:7px 0}.metric small{font-size:12px}.barrow{display:grid;grid-template-columns:70px 1fr 36px;gap:10px;align-items:center;margin:12px 0}.track{height:9px;background:#edf1f5;border-radius:8px;overflow:hidden}.fill{height:100%;border-radius:8px}.wallets{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}.badge{font-size:12px;background:#e7f6ef;color:#08714b;border-radius:20px;padding:5px 9px}.off{background:#f0f1f3;color:#596579}.filters{display:flex;gap:8px;align-items:end;flex-wrap:wrap}.filters label{flex:1;min-width:110px}.filters input,.filters select{margin-bottom:0}.report{border-top:1px solid #e8ecf0;padding:14px 0}.reporthead{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}.report p{overflow-wrap:anywhere}.bottom{display:none}.note{font-size:12px;color:#68768a;margin-top:12px}.inline{display:inline-flex;align-items:center;gap:6px}.secondary{background:#eff3f7;color:#34465b}.linkbutton{border:1px solid #dce2ea;background:white;color:#1476bb}.navlogout{margin-top:18px}.navlogout button{width:100%}@media(max-width:800px){.shell{display:block}aside{display:none}main{padding:16px 12px 85px}.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.wallets{grid-template-columns:1fr}.bottom{display:flex;position:fixed;bottom:0;left:0;right:0;background:white;border-top:1px solid #e2e8f0;justify-content:space-around;padding:10px 3px;z-index:2}.bottom a{font-size:12px;color:#526579;text-align:center;padding:5px}.bottom a.active{color:#e86e20;font-weight:700}.bottom span{display:block;font-size:19px}.metric b{font-size:20px}.metric{padding:12px}.login{padding:22px}.welcome{padding:15px}}`;
const uiCss=`.keycopy .secret{flex:1;min-width:0;cursor:pointer;margin:0}.keycopy button{flex:none;align-self:center;padding:10px 14px}.keycopy [role=status]{display:block;min-height:16px;margin:4px 0 8px}.keycopy button:focus-visible{outline:2px solid #1675c1;outline-offset:2px}.auth{background:radial-gradient(ellipse at 20% 20%,#1b4665 0,transparent 55%),radial-gradient(ellipse at 90% 85%,#77421b 0,transparent 65%),#111b2a;min-height:100dvh}.login{background:#182838ed;color:#f8fafc;border:1px solid #ffffff24;border-radius:18px;max-width:390px;padding:25px}.login .muted,.login .note{color:#bdccd9}.login label{display:block;color:#e9f0f5;margin-top:9px}.login input:not([type=checkbox]){background:#ffffff0d;color:white;border-color:#ffffff30}.login input::placeholder{color:#b0bfce}.login a{color:#ffae72}.login .brand{justify-content:center}.login h1,.login>p{text-align:center}.login button{margin-top:8px}.shell{grid-template-columns:244px minmax(0,1fr)}aside{padding:16px;overflow:auto}.sidebar-profile{padding:14px 6px 18px;text-align:center;border-bottom:1px solid #e8ecf0;margin-bottom:12px;overflow-wrap:anywhere}.avatar{display:grid;place-items:center;width:48px;height:48px;border-radius:50%;background:#e4effc;color:#1675c1;font-size:20px;font-weight:800;margin:0 auto 10px}.navlabel{padding:14px 12px 4px;color:#8390a1;font-size:10px;letter-spacing:1px;font-weight:700}.sidebar-profile small{display:block;margin-top:6px}.sidebar-profile b{font-size:13px}.shell main{margin:0 auto;max-width:1100px;padding-top:18px}.topbar{position:sticky;top:0;background:#fff;z-index:4;padding:12px 16px;border-bottom:1px solid #e2e8f0;display:flex;align-items:center;gap:10px}.topbar b{flex:1}.topbar a{font-size:13px}.drawer{display:none}.desktop-title{display:none}.welcome{background:#fff;border-color:#e4e9ef}.metrics{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.metric{border-top:1px solid #e4e9ef;border-left:3px solid var(--accent);padding:12px 15px;margin:0;background:linear-gradient(120deg,#fff,var(--tint));}.metric-head{display:flex;align-items:center;gap:10px}.metric-icon{display:grid;place-items:center;flex:none;width:34px;height:34px;background:var(--tint);color:var(--accent);border-radius:10px;font-size:19px}.metric b{font-size:23px;margin:4px 0}.spark{width:100%;height:42px;display:block;margin-top:5px}.spark-note{font-size:10px;color:#718096}.wallet-heading{display:flex;align-items:center;gap:9px}.wallet-icon{font-weight:800;display:grid;place-items:center;width:34px;height:34px;border-radius:9px;color:#fff}.setup-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px}.setup-row a{padding:9px 12px;font-size:13px;border-radius:8px;background:#fff4e9;color:#a94b14}.statusline{display:flex;align-items:center;justify-content:space-between;gap:8px}.statusline span{font-size:12px}.notice{background:#fff8ee;border:1px solid #f5debd;border-radius:10px;padding:12px;font-size:12px;color:#80511d}.apicode{overflow-wrap:anywhere;font:12px monospace;padding:10px;background:#f4f7fb;border-radius:8px;display:block}.mobile-nav{display:none}.sectionhead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}.filterperiod{display:flex;gap:5px;flex-wrap:wrap}.filterperiod a{padding:6px 10px;border-radius:7px;background:white;border:1px solid #e3e9f0;font-size:12px}.filterperiod a.active{color:#b95112;background:#fff0e5}.empty{padding:30px 12px;text-align:center;color:#758396}.empty b{display:block;margin:7px}.report{margin-top:12px}.reporthead p{margin:0}.topbar .brand{margin:0;font-size:17px}.topbar .brand i{width:30px;height:30px;border-radius:8px}.navlogout button{font-size:13px}.secret{font-size:13px}.mainwrap{min-width:0}@media(max-width:800px){.shell{display:block}.shell>aside{display:none}.topbar{padding:10px 12px}.drawer{display:block}.drawer>summary{list-style:none;cursor:pointer;font-size:24px;padding:4px 7px;color:#526579}.drawer>summary::-webkit-details-marker{display:none}.drawer[open]>summary:after{content:'';position:fixed;inset:0;background:#1422358a;z-index:9}.drawer[open] .drawer-panel{position:fixed;display:block;inset:0 auto 0 0;width:min(82vw,280px);background:#fff;z-index:10;padding:18px;overflow:auto;box-shadow:8px 0 35px #0003}.drawer-panel{display:none}.drawer-panel .brand{margin-bottom:10px}.drawer-panel nav{display:grid}.drawer-panel .navlogout button{width:100%}.shell main{padding:14px 10px 24px}.metrics{grid-template-columns:1fr;gap:8px;margin:10px 0}.metric{padding:10px 12px}.metric b{font-size:20px}.spark{height:30px}.metric-head{gap:8px}.metric-icon{width:30px;height:30px}.card{padding:13px}.welcome{padding:14px}.wallets{grid-template-columns:1fr}.bottom{display:none}.login{padding:22px}.sectionhead h1{font-size:21px}.topbar a{font-size:12px}}`;
const copyScript="document.addEventListener('click',async function(event){\n const target=event.target.closest('.keycopy button,.keycopy .secret');\n if(!target)return;\n const row=target.closest('.keycopy'),value=row.querySelector('.secret'),status=row.querySelector('[role=\"status\"]');\n try{\n  await navigator.clipboard.writeText(value.textContent);\n  status.textContent='Copied. Keep this key private.';\n }catch{\n  const range=document.createRange();range.selectNodeContents(value);\n  const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);\n  status.textContent='Key selected. Use your browser Copy option.';\n }\n});";
function keyCopy(key){return '<div class="keycopy"><div style="display:flex;align-items:stretch;gap:8px"><span class="secret">'+esc(key)+'</span><button type="button" aria-label="Copy key">Copy</button></div><small role="status" aria-live="polite"></small></div>';}
function page(content,title='BazerBD Pay'){return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(title)+'</title><style>'+css+uiCss+'</style>'+content+'<script defer src="/account/copy.js"></script></html>';}
const brand='<div class="brand"><i>৳</i><div>Bazer<span>BD</span> Pay</div></div>';
function authPage(register=false,error=''){
 return page('<div class="auth"><section class="login">'+brand+'<h1>'+(register?'Create your account':'Welcome back')+'</h1><p class="muted">'+(register?'Create your own website password. Connect your phone from Profile.':'Sign in to your payment account.')+'</p>'+(error?'<div class="error">'+esc(error)+'</div>':'')+'<form method="post" action="/account/'+(register?'register':'login')+'"><label>Account Email<input name="email" type="email" required maxlength="254" autocomplete="email" placeholder="you@gmail.com"></label>'+(register?'<p class="note">One account per email address.</p>':'<details><summary>Previously created named account?</summary><label>Existing Account Name<input name="account_name" maxlength="32" placeholder="Only for older named accounts"></label></details>')+'<label>Password<input name="password" type="password" required '+(register?'minlength="12" autocomplete="new-password"':'autocomplete="current-password"')+' maxlength="128" placeholder="'+(register?'Choose a strong password':'Enter your BazerBD password')+'"></label>'+(register?'<label>Confirm Password<input name="confirm_password" type="password" required minlength="12" maxlength="128" autocomplete="new-password" placeholder="Repeat password"></label><p class="note">Use at least 12 characters. Do not use your Gmail password. Email ownership is not verified; email recovery is not available.</p>':'<p class="note">Existing key-only account? Your old t1_ key still works until you set a separate website password in Profile.</p>')+'<button>'+(register?'Create Account':'Sign In')+'</button></form><p class="note">'+(register?'Already registered? <a href="/account/login">Sign in</a>':'New user? <a href="/account/register">Create an account</a>')+'</p><p class="note"><a href="/downloads/bazerbd-pay-accounts.apk">Download Android app</a></p></section></div>');
}
function userPage(s,token,u,newBotKey='',newDevice='',hasPassword=false){
 const allowed=['home','wallets','analytics','transactions','devices','api','profile'];
 const view=allowed.includes(u.searchParams.get('view'))?u.searchParams.get('view'):'home';
 const range=s.range;
 const links=[['home','⌂','Dashboard'],['transactions','↔','Transactions'],['analytics','▥','Analytics'],['wallets','▣','Payment methods'],['devices','▤','Manage devices'],['api','⚙','Developer API'],['profile','●','My profile']];
 const nav=links.map(([id,i,label],index)=>(index===0?'<div class="navlabel">WORKSPACE</div>':index===3?'<div class="navlabel">PAYMENT GATEWAY</div>':index===6?'<div class="navlabel">ACCOUNT</div>':'')+'<a class="'+(id===view?'active':'')+'" href="/account?view='+id+'"><span>'+i+'</span> &nbsp;'+label+'</a>').join('');
 const hidden='<input type="hidden" name="csrf" value="'+esc(token)+'">';
 const logout='<form method="post" action="/account/logout" class="navlogout">'+hidden+'<button class="secondary">Sign out</button></form>';
 const money=v=>'৳'+(Number(v||0)/100).toFixed(2);
 const total=Number(s.totals.total||0),verified=Number(s.totals.verified||0),pending=Number(s.totals.pending||0),other=Math.max(0,total-verified-pending);
 const daily=new Map((s.daily||[]).map(x=>[x.day,x]));
 const today=new Date(Date.now()+21600000);
 const days=Array.from({length:7},(_,i)=>new Date(today.getTime()-(6-i)*86400000).toISOString().slice(0,10));
 const spark=(field,color)=>{const series=days.map(day=>{const row=daily.get(day)||{};return field==='other'?Math.max(0,Number(row.total||0)-Number(row.verified||0)-Number(row.pending||0)):Math.max(0,Number(row[field]||0));});const max=Math.max(1,...series);const pts=series.map((v,i)=>(i*50)+','+(39-32*v/max).toFixed(2));return '<svg class="spark" viewBox="0 0 300 44" preserveAspectRatio="none" aria-label="Last 7 days, daily totals" role="img"><polygon points="0,44 '+pts.join(' ')+' 300,44" fill="'+color+'" opacity=".09"/><polyline points="'+pts.join(' ')+'" stroke="'+color+'" stroke-width="1.5" fill="none" vector-effect="non-scaling-stroke"/></svg><span class="spark-note">Last 7 days · daily totals</span>';};
 const specs=[['Verified payment volume',money(s.totals.volume),'#e86e20','#fff2e7','৳','volume'],['Successful TXN',verified,'#159475','#eaf8f2','✓','verified'],['Pending review',pending,'#d99524','#fff6e7','◷','pending'],['SMS reports',total,'#8057bc','#f3eeff','▤','total'],['Other reports',other,'#1697bb','#eaf7fb','↔','other']];
 const metrics=specs.map(([l,v,c,t,i,k])=>'<article class="metric" style="--accent:'+c+';--tint:'+t+'"><div class="metric-head"><span class="metric-icon">'+i+'</span><div><small>'+esc(l)+'</small><b>'+esc(v)+'</b></div></div>'+spark(k,c)+'</article>').join('');
 const filter='<div class="filterperiod">'+[['today','Today'],['7d','7 days'],['30d','30 days'],['all','All']].map(([id,l])=>'<a class="'+(range===id?'active':'')+'" href="/account?view='+view+'&amp;range='+id+'">'+l+'</a>').join('')+'</div>';
 const methodsEnabled=s.methods.filter(m=>m.enabled).length;
 const state=s.device?.last_seen?'Last contact: '+esc(s.device.last_seen)+' UTC':'Not connected yet';
 const wallets=s.methods.map(m=>{const color={bkash:'#e2136e',nagad:'#ed781d',rocket:'#8e3698'}[m.method]||'#64748b';const label={bkash:'bKash',nagad:'Nagad',rocket:'Rocket'}[m.method]||m.method;return '<form class="card" method="post" action="/account/settings">'+hidden+'<input type="hidden" name="method" value="'+esc(m.method)+'"><div class="reporthead"><div class="wallet-heading"><span class="wallet-icon" style="background:'+color+'">'+esc(label[0])+'</span><h3>'+esc(label)+'</h3></div><span class="badge '+(m.enabled?'':'off')+'">'+(m.enabled?'Active':'Inactive')+'</span></div><label>Receiving account number<input name="account_number" inputmode="numeric" maxlength="12" value="'+esc(m.account_number)+'" placeholder="01XXXXXXXXX"></label><label>Account type<select name="account_type"><option value="personal" '+(m.account_type==='personal'?'selected':'')+'>Personal</option><option value="merchant" '+(m.account_type==='merchant'?'selected':'')+'>Merchant</option></select></label><label>Status<select name="enabled"><option value="0" '+(!m.enabled?'selected':'')+'>Inactive</option><option value="1" '+(m.enabled?'selected':'')+'>Active</option></select></label><button>Save changes</button></form>';}).join('');
 const reports=s.payments.map(p=>'<div class="report"><div class="reporthead"><b>'+esc(p.method.toUpperCase())+' · '+money(p.amount_paisa)+'</b><span class="badge '+(p.status==='verified'?'':'off')+'">'+esc(p.status)+'</span></div><p>TXID: '+esc(p.txid)+'</p><small>'+esc(p.reported_at)+' UTC</small>'+(p.status==='pending_review'?'<details><summary>Review official record</summary><form method="post" action="/account/review">'+hidden+'<input type="hidden" name="method" value="'+esc(p.method)+'"><input type="hidden" name="txid" value="'+esc(p.txid)+'"><input name="reference" required maxlength="160" placeholder="Official record reference"><label class="inline"><input type="checkbox" name="confirmed" value="yes" required> Checked official record</label><select name="decision"><option value="verified">Verified</option><option value="rejected">Rejected</option></select><button>Save review</button></form></details>':'')+'</div>').join('');
 const q=esc((u.searchParams.get('q')||'').slice(0,64));
 const href='/account?view='+view+'&amp;range='+range+'&amp;q='+encodeURIComponent(u.searchParams.get('q')||'')+'&amp;page=';
 const history='<section class="card"><div class="sectionhead"><h2>'+(view==='home'?'Recent Transactions':'Transactions')+'</h2><a href="/account?view=transactions&amp;range=all">View all</a></div><form class="filters" method="get" action="/account"><input type="hidden" name="view" value="'+view+'"><label>Period<select name="range">'+['today','7d','30d','all'].map(x=>'<option '+(x===range?'selected':'')+'>'+x+'</option>').join('')+'</select></label><label>TXID<input name="q" maxlength="64" value="'+q+'" placeholder="Search TXID"></label><button>Search</button></form>'+(reports||'<div class="empty">▤<b>No transactions recorded</b>Reports appear after your Android gateway syncs.</div>')+'<p class="note">Page '+(s.page+1)+' '+(s.page>0?'<a href="'+href+(s.page-1)+'">Previous</a> ':'')+(s.has_more?'<a href="'+href+(s.page+1)+'">Next</a>':'')+'</p></section>';
 const rotateForm=(kind,proof)=>proof?'<details class="card"><summary>Change '+(kind==='device'?'Device Key':'Bot API Key')+'</summary><p class="note">'+(kind==='device'?'Old app access will stop. Sync pending reports first, then sign in using the new key.':'Old bot API key will stop working. Update your bot configuration.')+'</p><form method="post" action="/account/'+kind+'">'+hidden+'<input type="hidden" name="action" value="replace"><input type="hidden" name="rotation_token" value="'+esc(proof)+'"><label>Current website password<input type="password" name="current_password" autocomplete="current-password" required></label><label class="inline"><input type="checkbox" name="confirm" value="yes" required> I understand the old key will stop working.</label><p><button>Confirm change</button></p></form></details>':'';
 const device='<section class="card"><h2>Device Authorization</h2><p class="muted">'+state+'</p><p>Sign in to the Android app with your account email and a separate device key.</p>'+(newDevice?'<p>Your Device Key. Refresh and login will not change it.</p>'+keyCopy(newDevice):'')+'<form method="post" action="/account/device">'+hidden+'<p class="note">Your Device Key stays the same unless you confirm a change. If an older key is not displayed, enter your previously saved key to restore its display without changing it.</p><input name="existing_key" type="password" placeholder="Previously saved Device Key" autocomplete="off"><p><button>Show / save existing key</button></p></form><a class="button secondary" href="/downloads/bazerbd-pay-accounts.apk">↓ Download Android APK</a></section>'+rotateForm('device',s.device_rotation);
 const profile='<section class="card"><h2>My profile</h2><p>'+esc(s.email)+'</p><p class="note">Email ownership is not verified. Website password and app key are separate. Email recovery is unavailable.</p>'+logout+'</section>'+(!hasPassword?'<section class="card"><h2>Set website password</h2><form method="post" action="/account/password">'+hidden+'<input name="password" type="password" required minlength="12" maxlength="128" placeholder="New website password" autocomplete="new-password"><input name="confirm_password" type="password" required minlength="12" maxlength="128" placeholder="Confirm password" autocomplete="new-password"><button>Save password</button></form></section>':'')+device;
 const api='<section class="card"><div class="sectionhead"><h2>Bot API</h2><span class="badge '+(s.bot_enabled?'':'off')+'">'+(s.bot_enabled?'Enabled':'Disabled')+'</span></div>'+(newBotKey?'<p>Your Bot API Key. It changes only when you confirm replacement.</p>'+keyCopy(newBotKey):'')+'<form method="post" action="/account/bot">'+hidden+'<button name="action" value="create">Create / enable API key</button> <button class="secondary" name="action" value="disable">Disable</button></form><form method="post" action="/account/bot">'+hidden+'<p class="note">Existing key not visible? Enter your saved Bot API Key to restore its display.</p><input type="password" name="existing_key" autocomplete="off" placeholder="Previously saved Bot API Key"><button class="secondary">Save existing key</button></form></section><section class="card"><h2>Developer API</h2><p>Use your Bot API key in the <code>x-bot-key</code> request header.</p><small>List enabled payment methods</small><span class="apicode">GET '+esc(u.origin)+'/api/self/bot/methods</span><small>Claim a reviewed payment for an order</small><span class="apicode">POST '+esc(u.origin)+'/api/self/bot/claim</span><p class="note">JSON fields: order_id, method, txid, amount (BDT). The same reviewed payment cannot be claimed for two orders. Integrate these endpoints once into your bot. Credit orders idempotently.</p><div class="notice">SMS alone is not proof of payment. Claims require independent review of official records.</div></section>'+rotateForm('bot',s.bot_rotation);
 const heading='<div class="sectionhead"><h1>'+({home:'Dashboard',wallets:'Payment methods',analytics:'Analytics',transactions:'Transaction history',devices:'Manage devices',api:'Developer API',profile:'My profile'}[view])+'</h1>'+(['home','analytics','transactions'].includes(view)?filter:'')+'</div>';
 const welcome='<section class="welcome"><h2>Welcome to BazerBD Pay</h2><p class="muted">Your payment workspace</p><div class="statusline"><b>Payment methods</b><span>'+methodsEnabled+' / 3 active</span></div><p class="note">'+state+'</p><div class="setup-row"><a href="/account?view=wallets">Payment settings</a><a href="/account?view=devices">Connect Android</a><a href="/account?view=api">Bot API</a></div></section>';
 const content=heading+(view==='wallets'?'<div class="wallets">'+wallets+'</div>':view==='devices'?device:view==='api'?api:view==='profile'?profile:view==='transactions'?history:(view==='home'?welcome:'')+'<div class="metrics">'+metrics+'</div>'+history);
 const side=brand+'<div class="sidebar-profile"><div class="avatar">'+esc(s.email.slice(0,1).toUpperCase())+'</div><b>'+esc(s.email)+'</b><small>'+esc(s.account_name||'Original account')+'</small></div><nav>'+nav+'</nav>'+logout;
 return page('<div class="shell"><aside>'+side+'</aside><div class="mainwrap"><div class="topbar"><details class="drawer"><summary aria-label="Open navigation">☰</summary><div class="drawer-panel">'+side+'</div></details><b>Bazer<span style="color:#e86e20">BD</span> Pay</b><a href="/account?view='+view+'&amp;range='+range+'">↻ Refresh</a><a href="/account?view=profile">● Account</a></div><main>'+content+'<p class="note">BazerBD Pay · Personal payment reports. SMS is not proof of settlement.</p></main></div></div>');
}
async function webRoute(req,env,u){
 const p=u.pathname,v=req.method;
 if(p==='/account/login'||p==='/account/register'){
  const reg=p.endsWith('/register');
  if(v==='GET')return html(authPage(reg));
  if(v!=='POST')fail(405,'Method not allowed');
  formOrigin(req,u);
  try{
   const d=await data(req),e=normalizeEmail(d.email),password=String(d.password??d.key??''),name=reg?'':accountName(d.account_name);
   if(!password||password.length>128||enc.encode(password).length>512)fail(422,'Enter your BazerBD password');
   await setup(env);
   let a,newKey='';
   if(reg){const pw=passwordInput(password);if(pw!==d.confirm_password)fail(422,'Passwords do not match');const created=await signupPassword(req,env,e,pw);a=created.a;newKey=created.key;}
   else a=await loginPassword(req,env,e,password,name);
   const se=await startSession(env,a,req);
   if(reg){return redirectPage('/account?view=devices',{'Set-Cookie':se.cookie});}
   return new Response(null,{status:303,headers:{...headers,'Set-Cookie':se.cookie,Location:'/account'}});
  }catch(e){return html(authPage(reg,e.status?e.message:'Account service unavailable'),e.status||503);}
 }
 const a=await session(req,env);
 if(!a)return new Response(null,{status:303,headers:{...headers,Location:'/account/login'}});
 await setup(env);
 const hasPassword=!!await stmt(env,'SELECT account_id FROM self_web_passwords WHERE account_id=? UNION ALL SELECT account_id FROM self_named_passwords WHERE account_id=?',a.id,a.id).first();
 const named=await stmt(env,'SELECT account_name FROM self_named_passwords WHERE account_id=?',a.id).first();
 if(p==='/account'&&v==='GET'){
  const view=u.searchParams.get('view'),s=await snapshot(env,a,u);s.account_name=named?.account_name||'';
  if(hasPassword){s.device_rotation=await rotationToken(env,a,'device',a.key_hash);const b=await stmt(env,'SELECT key_hash FROM self_bot_keys WHERE account_id=?',a.id).first();if(b)s.bot_rotation=await rotationToken(env,a,'bot',b.key_hash);}
  return html(userPage(s,await webCsrf(env,a),u,view==='api'?await readSavedKey(env,a,'bot'):'',['devices','profile'].includes(view)?await readSavedKey(env,a,'device'):'',hasPassword));
 }
 if(v!=='POST')fail(405,'Method not allowed');
 formOrigin(req,u);const d=await data(req);if(d.csrf!==await webCsrf(env,a))fail(403,'Invalid form token');
 if(p==='/account/logout'){
  await env.DB.batch([stmt(env,'DELETE FROM self_web_sessions WHERE token_hash=?',await hash(a.session)),stmt(env,'DELETE FROM self_key_notices WHERE session_hash=?',await hash(a.session))]);
  return new Response(null,{status:303,headers:{...headers,'Set-Cookie':cookieName+'=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0',Location:'/account/login'}});
 }
 if(p==='/account/settings'){await settings(env,a,d);return new Response(null,{status:303,headers:{...headers,Location:'/account?view=wallets'}});}
 if(p==='/account/review'){await review(env,a,d);return new Response(null,{status:303,headers:{...headers,Location:'/account?view=analytics'}});}
 if(p==='/account/password'){await setWebsitePassword(env,a,d);return new Response(null,{status:303,headers:{...headers,Location:'/account?view=profile'}});}
 if(p==='/account/device'){
  if(d.action==='replace'){await rotateOwnKey(req,env,a,d,'device');return redirectPage('/account?view=devices');}
  if(d.existing_key){
   const key=String(d.existing_key);
   if(!keyPattern.test(key)||!equal(await hash(key),a.key_hash))fail(403,'Key does not match your existing device');
   await (await saveKeyStatement(env,a.id,'device',key)).run();
  }
  return redirectPage('/account?view=devices');
 }
 if(p==='/account/bot'){
  if(d.action==='replace'){await rotateOwnKey(req,env,a,d,'bot');return redirectPage('/account?view=api');}
  if(d.existing_key){
   const key=String(d.existing_key),old=await stmt(env,'SELECT key_hash FROM self_bot_keys WHERE account_id=?',a.id).first();
   if(!old||!botPattern.test(key)||!equal(await hash(key),old.key_hash))fail(403,'Key does not match your existing bot key');
   await (await saveKeyStatement(env,a.id,'bot',key)).run();
  }else await botSettings(env,a,d);
  return redirectPage('/account?view=api');
 }
 fail(404,'Not found');
}
export async function accountRoute(req,env){
 const u=new URL(req.url),p=u.pathname,v=req.method,k=req.headers.get('x-device-key')||'';
 if(!p.startsWith('/api/self/')&&!p.startsWith('/account')&&!(p==='/api/mobile/dashboard'&&(k.startsWith('t1_')||k.startsWith('d1_')))&&!((p==='/health'||p==='/api/sms')&&k.startsWith('u1_')))return null;
 try{
  if(p==='/account/copy.js'&&v==='GET')return new Response(copyScript,{headers:{...headers,'Content-Type':'application/javascript; charset=utf-8'}});
  if(p==='/api/self/status'&&v==='GET')return json({ok:true,registration_enabled:env.SELF_SIGNUP==='enabled',service:'BazerBD Pay Accounts',version:'5'});
  if(p==='/api/self/signup'&&v==='POST')return await signup(req,env);
  if(p==='/health'&&v==='GET'){await uploader(req,env);return json({ok:true,success:true,status:'online',database:'connected'});}
  if(p==='/api/sms'&&v==='POST')return await sms(req,env);
  if(p==='/api/mobile/dashboard'&&v==='GET'){const a=await auth(req,env);return json(await snapshot(env,a,u));}
  if(p==='/api/self/bot/settings'&&v==='POST'){const a=await auth(req,env);return json(await botSettings(env,a,await data(req)));}
  if(p==='/api/self/bot/methods'&&v==='POST'){const a=await botAuth(req,env);const r=await stmt(env,"SELECT method,account_number,account_type FROM self_methods WHERE account_id=? AND enabled=1 AND account_number<>'' ORDER BY method",a.id).all();return json({ok:true,methods:r.results.map(x=>{const pay=x.account_type==='merchant';return {name:x.method,active_payments:{personal:!pay,agent:false,payment:pay},personal:pay?'':x.account_number,agent:'',payment:pay?x.account_number:''};})});}
  if(p==='/api/self/bot/methods'&&v==='GET'){const a=await botAuth(req,env);const m=await stmt(env,'SELECT method,account_number,account_type FROM self_methods WHERE account_id=? AND enabled=1 ORDER BY method',a.id).all();return json({ok:true,methods:m.results});}
  if(p==='/api/self/bot/test-match'&&v==='POST'){const a=await botAuth(req,env);return await botTestMatch(req,env,a);}
  if(p==='/api/self/bot/lookup'&&v==='POST'){const a=await botAuth(req,env);return await botLookup(req,env,a);}
  if(p==='/api/self/bot/auto-claim'&&v==='POST'){const a=await botAuth(req,env);return await botAutoClaim(req,env,a);}
  if(p==='/api/self/bot/status'&&v==='GET'){const a=await botAuth(req,env);return await botGatewayStatus(env,a);}
  if(p==='/api/self/bot/claim'&&v==='POST'){const a=await botAuth(req,env);return await botClaim(req,env,a);}
  if(p==='/api/self/settings'&&v==='POST'){const a=await auth(req,env);await settings(env,a,await data(req));return json({ok:true});}
  if(p==='/api/self/review'&&v==='POST'){const a=await auth(req,env);await review(env,a,await data(req));return json({ok:true});}
  if(['/account','/account/login','/account/register','/account/logout','/account/settings','/account/review','/account/bot','/account/device','/account/password'].includes(p))return await webRoute(req,env,u);
  fail(404,'Not found');
 }catch(e){return json({ok:false,success:false,error:e.status?e.message:'Account service unavailable'},e.status||503);}
}
