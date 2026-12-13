import {DatabaseSync} from 'node:sqlite';
import {accountRoute} from './accounts.js';
const db=new DatabaseSync(':memory:');
const prep=sql=>{const mk=(args=[])=>({bind:(...a)=>mk(a),run:async()=>{const r=db.prepare(sql).run(...args);return{meta:{changes:Number(r.changes)},results:[]}},all:async()=>({results:db.prepare(sql).all(...args)}),first:async()=>db.prepare(sql).get(...args)||null,_x:()=>({sql,args})});return mk();};
const env={SELF_SIGNUP:'enabled',ADMIN_KEY:'x'.repeat(40),DB:{prepare:prep,batch:async l=>{const o=[];db.exec('BEGIN');try{for(const s of l){const {sql,args}=s._x();const st=db.prepare(sql);if(/^\s*select/i.test(sql))o.push({results:st.all(...args),meta:{changes:0}});else o.push({results:[],meta:{changes:Number(st.run(...args).changes)}});}db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e}return o;}}};
let n=0;const ok=(c,m)=>{n++;if(!c){console.error('FAIL',m);process.exit(1)}console.log('ok',m)};
const call=async(path,method,headers={},body)=>{const r=await accountRoute(new Request('https://x'+path,{method,headers:{'content-type':'application/json','CF-Connecting-IP':'1.2.3.4',...headers},body:body?JSON.stringify(body):undefined}),env);return [r.status,await r.json()];};
const key='t1_'+'a'.repeat(64);
let [s,j]=await call('/api/self/signup','POST',{},{email:'a@b.com',key});ok(s<300&&j.upload_key,'signup '+s+JSON.stringify(j));
const up=j.upload_key,H={'x-device-key':up};
[s,j]=await call('/health','GET',H);ok(s===200,'heartbeat');
const last=db.prepare('select last_seen from self_accounts').get().last_seen;ok(!!last,'last_seen set by heartbeat');
// method not enabled -> stays pending
[s,j]=await call('/api/sms','POST',H,{method:'bkash',txid:'AB12CD34EF',amount:'100.00'});ok(s===200&&j.payment_status==='pending_review','pending when method disabled');
// enable method via dashboard settings
[s,j]=await call('/api/self/settings','POST',{'x-device-key':key,'x-login-email':'a@b.com'},{method:'bkash',account_number:'01712345678',account_type:'personal',enabled:'1'});ok(s===200,'settings '+s+JSON.stringify(j));
[s,j]=await call('/api/sms','POST',H,{method:'bkash',txid:'XY99ZZ11AA',amount:'250'});ok(s===200&&j.payment_status==='pending_review','SMS awaits independent review '+JSON.stringify(j));
[s,j]=await call('/api/sms','POST',H,{method:'bkash',txid:'XY99ZZ11AA',amount:'250'});ok(j.duplicate===true,'duplicate report idempotent');
[s,j]=await call('/api/sms','POST',H,{method:'bkash',txid:'XY99ZZ11AA',amount:'999'});ok(s===409,'conflicting amount rejected');
// bot
[s,j]=await call('/api/self/bot/settings','POST',{'x-device-key':key,'x-login-email':'a@b.com'},{action:'create'});ok(s===200&&j.bot_key,'bot key '+JSON.stringify(j));
const B={'x-bot-key':j.bot_key};
[s,j]=await call('/api/self/bot/lookup','POST',{}, {method:'bkash',txid:'XY99ZZ11AA'});
ok(s===401,'lookup requires bot authentication');
[s,j]=await call('/api/self/bot/lookup','POST',B,{method:'bkash',txid:'XY99ZZ11AA'});
ok(s===200&&j.amount_paisa===25000&&j.report_status==='pending_review'&&j.spendable===false,'lookup reports exact amount but never spendable');
[s,j]=await call('/api/self/bot/lookup','POST',B,{method:'bkash',txid:'NONEXISTENT'});
ok(s===404,'lookup rejects unknown TXID');

[s,j]=await call('/api/self/bot/claim','POST',B,{order_id:'o1',method:'bkash',txid:'XY99ZZ11AA',amount:'250'});ok(s===409,'unreviewed SMS cannot credit');
[s,j]=await call('/api/self/review','POST',{'x-device-key':key,'x-login-email':'a@b.com'},{method:'bkash',txid:'XY99ZZ11AA',decision:'verified',reference:'official-test-record',confirmed:'yes'});ok(s===200,'independent review accepted');
[s,j]=await call('/api/self/bot/claim','POST',B,{order_id:'o1',method:'bkash',txid:'XY99ZZ11AA',amount:'250'});ok(s===200&&j.claim&&!j.duplicate,'claim ok '+JSON.stringify(j));
[s,j]=await call('/api/self/bot/claim','POST',B,{order_id:'o2',method:'bkash',txid:'XY99ZZ11AA',amount:'250'});ok(s===409,'same TXID, new order rejected');
[s,j]=await call('/api/self/bot/claim','POST',B,{order_id:'o1',method:'bkash',txid:'XY99ZZ11AA',amount:'250'});ok(s===200&&j.duplicate===true,'same order retry flagged duplicate');
[s,j]=await call('/api/self/bot/claim','POST',B,{order_id:'o3',method:'bkash',txid:'AB12CD34EF',amount:'100'});ok(s===409,'pending (pre-enable) report not claimable');
[s,j]=await call('/api/self/bot/claim','POST',B,{order_id:'o4',method:'bkash',txid:'NOPE000000',amount:'10'});ok(s===409,'unknown txid rejected');
[s,j]=await call('/api/self/bot/status','GET',B);ok(s===200&&j.last_gateway_contact,'status shows contact');

 // Automatic settlement adapter integration: fixture only, no live provider calls.
 const accountId=db.prepare('SELECT id FROM self_accounts WHERE email=?').get('a@b.com').id;
 env.SETTLEMENT_VERIFIER_ACCOUNT_ID=accountId;
 env.SETTLEMENT_VERIFIER_URL='https://settlement.example.invalid/verify';
 env.SETTLEMENT_VERIFIER_SECRET='fixture-only-secret-'.repeat(3);
 const originalFetch=globalThis.fetch;
 let evidenceMode='wrong-order', requests=0;
 try {
   globalThis.fetch=async (url,options)=>{
     requests++;
     if(String(url)!==env.SETTLEMENT_VERIFIER_URL || options.headers.Authorization!=='Bearer '+env.SETTLEMENT_VERIFIER_SECRET) throw new Error('Unexpected verifier request');
     const d=JSON.parse(options.body);
     if(evidenceMode==='unavailable') return new Response('',{status:503});
     // A fixed simulated provider record; never used in production.
     return Response.json({status:'settled',currency:'BDT',account_id:accountId,method:'bkash',txid:'AUTOEXAMPLE01',amount_paisa:evidenceMode==='wrong-amount'?1001:1000,recipient:evidenceMode==='wrong-recipient'?'01812345678':'01712345678',order_id:evidenceMode==='wrong-order'?'different-order':'auto-order',reference:'fixture-settlement-01'});
   };
   [s,j]=await call('/api/self/bot/status','GET',B);
   ok(s===200&&j.source_configured===true,'automatic source configured');
   [s,j]=await call('/api/sms','POST',H,{method:'bkash',txid:'AUTOEXAMPLE01',amount:'10.00'});
   ok(s===200&&j.payment_status==='pending_review','automatic flow starts with pending SMS');
   const request={order_id:'auto-order',method:'bkash',txid:'AUTOEXAMPLE01',amount:'10.00'};
   for(const mode of ['wrong-order','wrong-amount','wrong-recipient','unavailable']){
     evidenceMode=mode;
     [s,j]=await call('/api/self/bot/claim','POST',B,request);
     ok(s===409,'automatic claim rejects '+mode);
   }
   ok(db.prepare("SELECT status FROM self_payments WHERE txid='AUTOEXAMPLE01'").get().status==='pending_review','failed verification does not modify payment');
   evidenceMode='valid';
   [s,j]=await call('/api/self/bot/claim','POST',B,request);
   ok(s===200&&j.verification==='source_confirmed'&&j.claim.amount_paisa===1000&&!j.duplicate,'automatic settlement claim succeeds without admin review');
   const callsAfterSuccess=requests;
   [s,j]=await call('/api/self/bot/claim','POST',B,request);
   ok(s===200&&j.duplicate===true&&requests===callsAfterSuccess,'automatic claim retry is idempotent');
   [s,j]=await call('/api/self/bot/claim','POST',B,{...request,order_id:'another-order'});
   ok(s===409,'automatic settlement cannot credit another order');
 } finally {globalThis.fetch=originalFetch;}


[s,j]=await call('/api/self/bot/methods','POST',B,{});
ok(s===200&&j.methods.some(x=>x.name==='bkash'&&x.personal==='01712345678'&&x.active_payments.personal===true),'own payment methods format');
[s,j]=await call('/api/self/bot/methods','POST',{},{});
ok(s===401,'own payment methods require bot authentication');
[s,j]=await call('/api/self/bot/methods','GET',B);
ok(s===200&&j.methods.some(x=>x.method==='bkash'&&x.account_number==='01712345678'),'legacy GET payment methods preserved');


const smsNow=Math.floor(Date.now()/1000)-5;
const smsRequest={method:'bkash',txid:'SMSMODE0001',amount:'10.00',order_id:'sms-order-1',user_ref:'user-1',order_created_at:smsNow};
const autoCall=(d,h=B)=>call('/api/self/bot/auto-claim','POST',h,d);
[s,j]=await call('/api/sms','POST',H,{method:'bkash',txid:smsRequest.txid,amount:smsRequest.amount});
ok(s===200,'SMS matching fixture stored');
[s,j]=await autoCall(smsRequest);ok(s===403,'SMS matching off by default');
env.AUTO_SMS_VERIFY_ACCOUNT_ID=accountId;
[s,j]=await autoCall(smsRequest,{});ok(s===401,'SMS matching requires bot key');
[s,j]=await autoCall({...smsRequest,amount:'11.00'});ok(s===409,'SMS amount mismatch rejected');
[s,j]=await autoCall({...smsRequest,order_created_at:smsNow-3600});ok(s===409,'SMS stale order rejected');
[s,j]=await autoCall(smsRequest);ok(s===200&&j.verification==='sms_auto'&&j.settlement_confirmed===false&&!j.duplicate,'opt-in SMS match not independent confirmation');
ok(db.prepare("SELECT status FROM self_payments WHERE txid='SMSMODE0001'").get().status==='sms_matched','SMS status distinct from verified settlement');
[s,j]=await autoCall({...smsRequest,order_created_at:smsNow-3600});ok(s===200&&j.duplicate===true,'same order retry remains idempotent');
[s,j]=await autoCall({...smsRequest,user_ref:'other-user'});ok(s===409,'different user retry rejected');
[s,j]=await autoCall({...smsRequest,order_id:'sms-other'});ok(s===409,'duplicate TXID rejected');
[s,j]=await call('/api/self/bot/claim','POST',B,smsRequest);ok(s===409,'SMS claim cannot masquerade as independent verification');
[s,j]=await call('/api/self/bot/status','GET',B);ok(s===200&&j.auto_sms.enabled&&j.sms_matched===1,'SMS mode status visible');
delete env.AUTO_SMS_VERIFY_ACCOUNT_ID;

console.log('ALL',n,'PASSED');
