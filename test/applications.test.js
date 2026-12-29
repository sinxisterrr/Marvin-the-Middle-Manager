import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/database.js';
import { Applications } from '../src/applications.js';
import { SafeSpace } from '../src/safe-space.js';

function setup(t) {
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const roles=new Set(['applicant']);
  const posts=[], dms=[];
  const desk={id:'staff',permissionsFor:()=>({has:()=>true}),send:async payload=>{posts.push(payload);return {id:String(posts.length)};},
    messages:{delete:async()=>{},edit:async()=>{}}};
  const guild={id:'g',name:'test',roles:{fetch:async()=>new Map(['listener','access'].map(id=>[id,{editable:true,permissions:{has:()=>false}}]))},
    channels:{fetch:async()=>desk}};
  const m={id:'u',guild,user:{bot:false},send:async p=>{dms.push(p); return true;},
    roles:{cache:roles,add:async id=>roles.add(id),remove:async id=>roles.delete(id)}};
  guild.members={fetch:async({user})=>user==='u'?m:{id:user,user:{bot:false},roles:{cache:new Set([user])},permissions:{has:()=>user==='admin'}}};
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
test('setup catches existing applicants once and respects manually granted Listener',async t=>{
  const {app,m,dms,roles}=setup(t);
  m.guild.members.list=async()=>new Map([[m.id,m]]);
  const c=app.config('g');
  roles.add('listener');
  await app.catchUp(m.guild,c);
  assert.equal(dms.length,0);
  roles.delete('listener');
  await app.catchUp(m.guild,c);
  await app.catchUp(m.guild,c);
  await app.sync(m);
  assert.equal(dms.length,1);
});

test('failed delivery can be retried privately without replacing a draft',async t=>{
  const {app,m,db,get,click,dms}=setup(t);
  const send=m.send;
  m.send=async()=>{throw Error('closed');};
  await app.sync(m);
  const id=get().id;
  const pin=await click('apply:g:open');
  const retry=pin.components[0].components[1].custom_id;
  assert.match((await click(retry)).embeds[0].description,/wait a minute/);
  db.exec('UPDATE listener_delivery SET attempted=0');
  m.send=send;
  assert.match((await click(retry)).embeds[0].description,/Invitation sent/);
  assert.equal(get().id,id);
  assert.equal(dms[0].components[0].components[0].custom_id,'apply:'+id+':resume');
  await click(retry);
  assert.equal(dms.length,1);
});

test('manual Listener assignment supersedes a pending review and preserves availability',async t=>{
  const {db,app,m,roles,get,click,submit}=setup(t);
  const key=await submit();
  roles.add('listener');
  await app.sync(m);
  assert.equal(get(),undefined);
  assert.deepEqual([...roles],['listener']);
  assert.ok(db.prepare('SELECT 1 FROM safe_available').get());
  assert.match((await click(key+'approve','admin')).embeds[0].description,/no longer/);
  roles.delete('listener');
  await app.sync(m);
  assert.equal(get(),undefined);
});
test('private follow-up, admin-only approval and availability reset',async t=>{
  const {app,db,roles,posts,dms,get,click,submit}=setup(t);
  const key=await submit();
  assert.equal(get().state,'pending');
  assert.equal(dms.length,1);
  assert.match(dms[0].embeds[0].title,/lend an ear/);
  assert.equal(dms[0].embeds[0].fields.length,3);
  assert.match(posts[0].embeds[0].description,/Pending review/);
  assert.equal(posts[0].content,undefined);
  assert.doesNotMatch(JSON.stringify(posts),/private reply/);
  assert.ok((await click(key+'view','mod')).embeds.length);
  assert.match((await click(key+'approve','mod')).embeds[0].description,/Administrator/);
  await click((await click(key+'ask','mod')).custom_id,'mod');
  assert.equal(get().state,'follow');
  assert.match(app.directory('g',0).embeds[0].description,/Awaiting applicant reply/);
  assert.match(dms.at(-1).embeds[0].title,/question/);
  await click((await click(key+'answer')).custom_id);
  assert.equal(get().state,'pending');
  assert.match(posts.at(-1).embeds[0].description,/Follow-up received/);
  assert.match(posts.at(-1).content,/^<@mod>/);
  assert.deepEqual(posts.at(-1).allowedMentions,{parse:[],users:['mod']});
  assert.doesNotMatch(JSON.stringify(posts),/private reply/);
  const decision=await click(key+'approve','admin');
  let edited;
  const desk=await app.safe.staffChannel();
  desk.messages.edit=async (id,payload)=>{edited={id,payload};};
  await click(decision.components[0].components[0].custom_id,'admin');
  assert.equal(edited.id,'2');
  assert.match(edited.payload.embeds[0].description,/Approved/);
  assert.deepEqual(edited.payload.components,[]);
  assert.equal(edited.payload.content,null);
  assert.doesNotMatch(JSON.stringify(edited),/private reply/);
  assert.equal(app.pending('g').length,0);
  assert.equal(get(),undefined);
  assert.deepEqual([...roles],['access','listener']);
  assert.match(dms.at(-1).embeds[0].title,/approved/);
  assert.equal(db.prepare('SELECT 1 FROM safe_available').get(),undefined);
});
test('empty review queue shows aggregate invitation progress without private details', t=>{
  const {app,db}=setup(t);
  const insert=db.prepare("INSERT INTO listener_forms VALUES (?,?,?,'draft',?,?)");
  const delivery=db.prepare('INSERT INTO listener_delivery VALUES (?,?,?)');
  for (const id of ['sent','saved','failed','foreign','expired']) {
    insert.run(id,id==='foreign'?'other':'g','private-'+id,id==='saved'?'{"0":"secret reply"}':'{}',id==='expired'?1:Date.now());
    delivery.run(id,Date.now(),id==='failed'?0:1);
  }
  const result=app.directory('g',0);
  const text=result.embeds[0].description;
  assert.match(text,/Invited · 1 .*In progress · 1/);
  assert.match(text,/Submitted · 0 .*DM unconfirmed · 1/);
  assert.doesNotMatch(JSON.stringify(result),/private-|secret reply/);
});

test('moderator application directory hides drafts, expired and foreign forms and rechecks access', async t=>{
  const {app,db,submit}=setup(t);
  await submit();
  const safe=new SafeSpace(app.client,db);
  safe.applications=app;
  const c=app.config('g');
  const insert=db.prepare("INSERT INTO listener_forms VALUES (?,?,?,?,'{}',?)");
  for(let n=1;n<=5;n++) insert.run('id'+n,'g','u'+n,'pending',Date.now()+n);
  insert.run('x','g','draft','draft',Date.now());
  insert.run('y','other','foreign','pending',Date.now());
  insert.run('z','g','expired','pending',1);
  const actor={id:'mod',roles:{cache:new Set(['mod'])}};
  assert.match(JSON.stringify(safe.tools(c,actor,true)),/Listener Applications \(6\)/);
  actor.roles.cache=new Set(['listener']);
  assert.doesNotMatch(JSON.stringify(safe.tools(c,actor,false)),/Listener Applications/);
  const list=async user=>{
    let result;
    await safe.handle({customId:'safe:applications:1',guildId:'g',guild:app.client.guilds.cache.get('g'),
      inGuild:()=>true,user:{id:user},channelId:'desk',async deferReply(){this.deferred=true;},editReply:async p=>{result=p;}});
    return result;
  };
  assert.match((await list('mod')).embeds[0].description,/Page 2 of 2/);
  assert.match((await list('listener')).content,/Only configured moderators/);
});

test('existing application pin upgrades once and keeps its application button',async t=>{
  const {app}=setup(t);
  const edits=[];
  const pin={author:{id:'marvin'},embeds:[],edit:async payload=>{edits.push(payload);pin.embeds=payload.embeds;}};
  app.client.user={id:'marvin'};
  app.client.channels.fetch=async()=>({messages:{fetch:async()=>pin}});
  await app.refreshPins();
  await app.refreshPins();
  assert.equal(edits.length,1);
  assert.equal(edits[0].content,null);
  assert.equal(edits[0].components[0].components[0].custom_id,'apply:g:open');
});

test('new applications ping configured roles only for all mode in this staff channel',async t=>{
  for (const [mode,channel] of [['off','staff'],['help','staff'],['all','old'],['all','staff']]) {
    const {db,submit,posts,click}=setup(t);
    db.exec("UPDATE safe_config SET moderator='mod,second'");
    db.prepare("INSERT INTO safe_ping_panel VALUES ('g',?,'pin',?)").run(channel,mode);
    const key=await submit();
    assert.equal(posts.length,1);
    if (mode==='all' && channel==='staff') {
      assert.deepEqual(posts[0].allowedMentions,{parse:[],roles:['mod','second']});
      assert.match(posts[0].content,/^<@&mod> <@&second>/);
      await click((await click(key+'ask','mod')).custom_id,'mod');
      await click((await click(key+'answer')).custom_id);
      assert.deepEqual(posts[1].allowedMentions,{parse:[],users:['mod']});
    } else assert.deepEqual(posts[0].allowedMentions,{parse:[]});
  }
});

test('a reviewer losing their role does not get pinged or block delivery',async t=>{
  const {app,posts,click,submit,get}=setup(t);
  const key=await submit();
  await click((await click(key+'ask','mod')).custom_id,'mod');
  app.db.exec("UPDATE safe_config SET moderator='replacement'");
  await click((await click(key+'answer')).custom_id);
  assert.equal(get().state,'pending');
  assert.equal(posts.at(-1).content,undefined);
  assert.deepEqual(posts.at(-1).allowedMentions,{parse:[]});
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
