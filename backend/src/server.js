'use strict';
require('dotenv').config();
const crypto=require('crypto'), fs=require('fs'), path=require('path'), express=require('express');
const {Pool}=require('pg'); const {parseSms}=require('./parser');
const env=process.env, app=express(); app.disable('x-powered-by'); app.use(express.json({limit:'32kb'}));
const pool=new Pool({connectionString:env.DATABASE_URL,ssl:env.DATABASE_SSL==='true'?{rejectUnauthorized:false}:undefined});
const BOT_TOKEN=env.TELEGRAM_BOT_TOKEN||'', ADMINS=new Set(String(env.TELEGRAM_ADMIN_IDS||'').split(',').map(x=>x.trim()).filter(Boolean));
const DEVICE_KEY=env.DEVICE_API_KEY||'', TTL=Number(env.SESSION_TTL_MIN||30), GRACE=Number(env.PAYMENT_GRACE_MIN||10);
const eq=(a,b)=>{const x=Buffer.from(String(a||'')),y=Buffer.from(String(b||''));return x.length===y.length&&crypto.timingSafeEqual(x,y)};
async function setting(k, fallback=''){const r=await pool.query('SELECT value FROM app_settings WHERE key=$1',[k]);return r.rowCount?r.rows[0].value:fallback}
async function setSetting(k,v){await pool.query('INSERT INTO app_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value',[k,String(v)])}
async function tg(method,payload={}){if(!BOT_TOKEN)throw Error('Telegram token missing');const r=await fetch('https://api.telegram.org/bot'+BOT_TOKEN+'/'+method,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});const j=await r.json();if(!j.ok)throw Error(j.description||'Telegram API error');return j.result}
async function say(chat_id,text,extra={}){return tg('sendMessage',{chat_id,text,parse_mode:'HTML',...extra})}
const states=new Map();
async function startBot(){
 let offset=0;
 while(true){try{const updates=await tg('getUpdates',{offset,timeout:25,allowed_updates:['message','callback_query']});
 for(const u of updates){offset=u.update_id+1;try{if(u.callback_query){const c=u.callback_query;await tg('answerCallbackQuery',{callback_query_id:c.id});const id=String(c.from.id);const st=states.get(id);if(st&&c.data.startsWith('method:')){st.method=c.data.split(':')[1];st.step='txid';await say(c.message.chat.id, 'আপনার '+st.method.toUpperCase()+' পেমেন্টের TXID পাঠান।');}continue;}
 const m=u.message;if(!m||!m.from)continue;const id=String(m.from.id),chat=m.chat.id,txt=String(m.text||'').trim(),admin=ADMINS.has(id);
 await pool.query('INSERT INTO users(telegram_id,username) VALUES($1,$2) ON CONFLICT(telegram_id) DO UPDATE SET username=EXCLUDED.username',[id,m.from.username||'']);
 if(txt==='/start'){states.delete(id);const r=await pool.query('SELECT balance FROM users WHERE telegram_id=$1',[id]);await say(chat,'স্বাগতম! আপনার ব্যালেন্স: ৳'+Number(r.rows[0].balance).toFixed(2),{reply_markup:{keyboard:[[{text:'💳 Deposit'},{text:'👛 Balance'}]],resize_keyboard:true}});continue;}
 if(admin&&txt.startsWith('/setmin ')){const n=Number(txt.split(/\\s+/)[1]);if(n>0){await setSetting('min_deposit',n);await say(chat,'Minimum deposit set: ৳'+n)}else await say(chat,'সঠিক পরিমাণ দিন।');continue;}
 if(admin&&txt.startsWith('/setbkash ')){await setSetting('bkash',txt.split(/\\s+/)[1]);await say(chat,'bKash নম্বর আপডেট হয়েছে।');continue;}
 if(admin&&txt.startsWith('/setnagad ')){await setSetting('nagad',txt.split(/\\s+/)[1]);await say(chat,'Nagad নম্বর আপডেট হয়েছে।');continue;}
 if(admin&&txt==='/settings'){await say(chat,'Minimum: ৳'+await setting('min_deposit',env.MIN_DEPOSIT||'50')+'\\nbKash: '+await setting('bkash',env.BKASH_PERSONAL||'Not set')+'\\nNagad: '+await setting('nagad',env.NAGAD_PERSONAL||'Not set'));continue;}
 if(txt==='👛 Balance'||txt==='/balance'){const r=await pool.query('SELECT balance FROM users WHERE telegram_id=$1',[id]);await say(chat,'আপনার ব্যালেন্স: ৳'+Number(r.rows[0].balance).toFixed(2));continue;}
 if(txt==='💳 Deposit'||txt==='/deposit'){states.set(id,{step:'amount'});await say(chat,'কত টাকা ডিপোজিট করতে চান? শুধু Amount লিখুন।');continue;}
 const st=states.get(id);if(!st)continue;
 if(st.step==='amount'){const amount=Number(txt);const min=Number(await setting('min_deposit',env.MIN_DEPOSIT||'50'));if(!(amount>=min&&amount<=100000)){await say(chat,'সর্বনিম্ন ৳'+min+' এবং সর্বোচ্চ ৳100000 লিখুন।');continue;}st.amount=amount;st.step='method';await say(chat,'পেমেন্ট পদ্ধতি নির্বাচন করুন:',{reply_markup:{inline_keyboard:[[{text:'bKash',callback_data:'method:bkash'},{text:'Nagad',callback_data:'method:nagad'}]]}});continue;}
 if(st.step==='txid'){if(!/^[A-Za-z0-9]{6,32}$/.test(txt)){await say(chat,'সঠিক TXID দিন।');continue;}const wallet=await setting(st.method,env[st.method.toUpperCase()+'_PERSONAL']||'');if(!wallet){await say(chat,'এই পেমেন্ট পদ্ধতি এখন চালু নেই।');states.delete(id);continue;}
 const sid=crypto.randomBytes(12).toString('hex');await pool.query('INSERT INTO deposit_sessions(id,telegram_id,method,amount,expires_at) VALUES($1,$2,$3,$4,now()+($5||\' minutes\')::interval)',[sid,id,st.method,st.amount,String(TTL)]);
 const v=await pool.query(`SELECT * FROM payments WHERE method=$1 AND lower(txid)=lower($2) AND status='unused' AND amount=$3 AND received_at>=now()-($4||' minutes')::interval`,[st.method,txt,st.amount,String(TTL+GRACE)]);
 if(!v.rowCount){await say(chat,'TXID এখনো পাওয়া যায়নি অথবা Amount মেলেনি। পেমেন্ট SMS সিস্টেমে আসার পর আবার চেষ্টা করুন।');states.delete(id);continue;}
 const client=await pool.connect();try{await client.query('BEGIN');const p=await client.query(`SELECT * FROM payments WHERE id=$1 AND status='unused' FOR UPDATE`,[v.rows[0].id]);if(!p.rowCount||Number(p.rows[0].amount)!==st.amount)throw Error('duplicate_or_amount_mismatch');await client.query("UPDATE payments SET status='used',used_session=$2,used_at=now() WHERE id=$1",[p.rows[0].id,sid]);await client.query("UPDATE deposit_sessions SET status='paid' WHERE id=$1",[sid]);await client.query('UPDATE users SET balance=balance+$2 WHERE telegram_id=$1',[id,st.amount]);await client.query('INSERT INTO balance_ledger(telegram_id,amount,kind,reference) VALUES($1,$2,$3,$4)',[id,st.amount,'deposit',p.rows[0].method+':'+p.rows[0].txid.toLowerCase()]);await client.query('COMMIT');await say(chat,'✅ পেমেন্ট সফল! ৳'+st.amount+' আপনার ব্যালেন্সে যোগ হয়েছে।');}catch(e){await client.query('ROLLBACK');await say(chat,'TXID যাচাই করা যায়নি। এটি আগে ব্যবহৃত হতে পারে।');}finally{client.release();}states.delete(id);continue;}
 }catch(e){console.error('update error',e.message)}}}catch(e){console.error('telegram polling error',e.message);await new Promise(r=>setTimeout(r,3000));}}
}
app.get('/health',(_q,s)=>s.json({ok:true}));
app.post('/api/sms',async(req,res)=>{if(!eq(req.get('x-device-key'),DEVICE_KEY))return res.status(401).json({ok:false,error:'unauthorized'});const {sender,body,received_at}=req.body||{};const p=parseSms(sender,body);if(!p)return res.json({ok:true,parsed:false});try{const r=await pool.query('INSERT INTO payments(method,txid,amount,sender,raw_sms,received_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id',[p.method,p.txid,p.amount,p.sender,String(body).slice(0,2000),received_at&& !Number.isNaN(Date.parse(received_at))?new Date(received_at):new Date()]);res.json({ok:true,parsed:true,duplicate:!r.rowCount,...p});}catch(e){res.status(500).json({ok:false,error:'db'});}});
(async()=>{await pool.query(fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8'));await setSetting('min_deposit',await setting('min_deposit',env.MIN_DEPOSIT||'50'));await setSetting('bkash',await setting('bkash',env.BKASH_PERSONAL||''));await setSetting('nagad',await setting('nagad',env.NAGAD_PERSONAL||''));app.listen(Number(env.PORT||3000),()=>console.log('TXID Telegram backend listening'));if(BOT_TOKEN)startBot();else console.warn('TELEGRAM_BOT_TOKEN missing; API only');})().catch(e=>{console.error(e);process.exit(1)});
