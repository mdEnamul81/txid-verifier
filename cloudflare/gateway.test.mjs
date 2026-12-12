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
[s,j]=await call('/api/self/bot/claim','POST',B,{order_id:'o1',method:'bkash',txid:'XY99ZZ11AA',amount:'250'});ok(s===409,'unreviewed SMS cannot credit');
[s,j]=await call('/api/self/review','POST',{'x-device-key':key,'x-login-email':'a@b.com'},{method:'bkash',txid:'XY99ZZ11AA',decision:'verified',reference:'official-test-record',confirmed:'yes'});ok(s===200,'independent review accepted');
[s,j]=await call('/api/self/bot/claim','POST',B,{order_id:'o1',method:'bkash',txid:'XY99ZZ11AA',amount:'250'});ok(s===200&&j.claim&&!j.duplicate,'claim ok '+JSON.stringify(j));
[s,j]=await call('/api/self/bot/claim','POST',B,{order_id:'o2',method:'bkash',txid:'XY99ZZ11AA',amount:'250'});ok(s===409,'same TXID, new order rejected');
[s,j]=await call('/api/self/bot/claim','POST',B,{order_id:'o1',method:'bkash',txid:'XY99ZZ11AA',amount:'250'});ok(s===200&&j.duplicate===true,'same order retry flagged duplicate');
[s,j]=await call('/api/self/bot/claim','POST',B,{order_id:'o3',method:'bkash',txid:'AB12CD34EF',amount:'100'});ok(s===409,'pending (pre-enable) report not claimable');
[s,j]=await call('/api/self/bot/claim','POST',B,{order_id:'o4',method:'bkash',txid:'NOPE000000',amount:'10'});ok(s===409,'unknown txid rejected');
[s,j]=await call('/api/self/bot/status','GET',B);ok(s===200&&j.last_gateway_contact,'status shows contact');
console.log('ALL',n,'PASSED');
