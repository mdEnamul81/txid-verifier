'use strict';
function parseSms(address, body) {
  const text=String(body||'').replace(/\\r/g,'').trim(), a=String(address||'').toLowerCase(), b=text.toLowerCase();
  const method=a.includes('bkash')?'bkash':(a.includes('nagad')?'nagad':null);
  if(!method || !/(you have received|money received|received money|received tk|has been received)/i.test(text)) return null;
  const am=text.match(/(?:received|amount)[^0-9]{0,15}(?:tk\\.?|bdt|৳)?\\s*([0-9][0-9,]*(?:\\.[0-9]{1,2})?)/i)||text.match(/(?:tk\\.?|bdt|৳)\\s*([0-9][0-9,]*(?:\\.[0-9]{1,2})?)/i);
  const tm=text.match(/(?:trx\\s*id|txn\\s*id|transaction\\s*id|trxid|txnid)\\s*[:\\-]?\\s*([A-Za-z0-9]{6,32})/i);
  const sm=text.match(/(?:from|sender)\\s*[:\\-]?\\s*(?:[A-Za-z]+\\s+)?(01[0-9X]{9})/i)||text.match(/(01[0-9]{9})/);
  if(!am||!tm) return null; const amount=Number(am[1].replace(/,/g,'')); if(!(amount>0)) return null;
  return {method,txid:tm[1].toUpperCase(),amount,sender:sm?sm[1].toUpperCase():null};
}
module.exports={parseSms};
