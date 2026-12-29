import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/database.js';
import { Applications } from '../src/applications.js';

function setup(t) {
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const roles=new Set(['applicant']);
  const posts=[], dms=[];
  const desk={id:'staff',send:async payload=>{posts.push(payload);return {id:String(posts.length)};},
    messages:{delete:async()=>{},edit:async()=>{}}};
  const guild={id:'g',name:'test',roles:{fetch:async()=>new Map(['listener','access'].map(id=>[id,{editable:true,permissions:{has:()=>false}}]))},
    channels:{fetch:async()=>desk}};
  const m={id:'u',guild,user:{bot:false},send:async p=>{dms.push(p); return true;},
    roles:{cache:roles,add:async id=>roles.add(id),remove:async id=>roles.delete(id)}};
  guild.members={fetch:async({user})=>user==='u'?m:{id:user,roles:{cache:new Set([user])},permissions:{has:()=>user==='admin'}}};
  const client={guilds:{cache:new Map([['g',guild]])},channels:guild.channels};
  const app=new Applications(client,db,{staffChannel:async()=>desk});
  db.exec("INSERT INTO safe_config VALUES ('g','access','listener','mod','parent','desk','panel','msg'); INSERT INTO listener_settings VALUES ('g','applicant','panel','pin'); INSERT INTO safe_alerts VALUES ('g','staff'); INSERT INTO safe_available VALUES ('g','u')");
  const get=()=>db.prepare('SELECT * FROM listener_forms').get();
  const click=async(customId,user='u')=>{
    let result;
    const save=p=>{result=p;};
    const i={customId,user:{id:user},guild,guildId:user==='u' && customId!=='apply:g:open'?null:'g',
      message:{id:'pin'},channelId:'panel',fields:{getTextInputValue:()=> 'private reply'},
      deferReply:async()=>{i.deferred=true;},editReply:save,reply:save,showModal:save};
    await app.handle(i);
    return result;
  };
  async function submit(){
    await app.sync(m);
    const key='apply:'+get().id+':';
    for(const step of ['first','second']) await click((await click(key+step)).custom_id);
    await click(key+'submit');
    return key;
  }
  return {db,app,m,roles,posts,dms,get,click,submit};
}
test('manual Listener assignment supersedes a pending review and preserves availability',async t=>{
  const {db,app,m,roles,get,click,submit}=setup(t);
  const key=await submit();
  roles.add('listener');
  await app.sync(m);
  assert.equal(get(),undefined);
  assert.deepEqual([...roles],['listener']);
  assert.ok(db.prepare('SELECT 1 FROM safe_available').get());
  assert.match((await click(key+'approve','admin')).content,/no longer/);
  roles.delete('listener');
  await app.sync(m);
  assert.equal(get(),undefined);
});
test('private follow-up, admin-only approval and availability reset',async t=>{
  const {db,roles,posts,dms,get,click,submit}=setup(t);
  const key=await submit();
  assert.equal(get().state,'pending');
  assert.equal(dms.length,1);
  assert.doesNotMatch(JSON.stringify(posts),/private reply/);
  assert.ok((await click(key+'view','mod')).embeds.length);
  assert.match((await click(key+'approve','mod')).content,/Administrator/);
  await click((await click(key+'ask','mod')).custom_id,'mod');
  assert.equal(get().state,'follow');
  await click((await click(key+'answer')).custom_id);
  assert.equal(get().state,'pending');
  const decision=await click(key+'approve','admin');
  await click(decision.components[0].components[0].custom_id,'admin');
  assert.equal(get(),undefined);
  assert.deepEqual([...roles],['access','listener']);
  assert.equal(db.prepare('SELECT 1 FROM safe_available').get(),undefined);
});
test('closed DMs allow fallback, no duplicate draft, and withdrawal clears data',async t=>{
  const {m,app,get,click,roles}=setup(t);
  m.send=async()=>{throw Error();};
  await app.sync(m);
  const key='apply:'+get().id+':';
  await app.sync(m);
  assert.equal((await click('apply:g:open')).components[0].components[0].custom_id,key+'resume');
  await click(key+'cancel');
  assert.equal(get(),undefined);
  assert.equal(roles.size,0);
});
test('decline preserves Safe Space, expired drafts purge',async t=>{
  const {db,app,m,get,roles,click,submit}=setup(t);
  roles.add('access');
  const key=await submit();
  await click((await click(key+'decline','admin')).custom_id,'admin');
  assert.deepEqual([...roles],['access']);
  assert.equal(get(),undefined);
  roles.add('applicant');
  await app.sync(m);
  db.exec('UPDATE listener_forms SET updated=0');
  app.purge();
  assert.equal(get(),undefined);
});
