import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits as P } from 'discord.js';
import { openDatabase } from '../src/database.js';
import { registeredCommands, commands } from '../src/commands.js';
import { Office, stepsFor } from '../src/office.js';
import { Manager } from '../src/manager.js';
import { MovieNight } from '../src/movie-night.js';

function fixture(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const movie = new MovieNight({},db);
  const office = new Office(db, { manager:new Manager({},db), 'movie-admin':movie });
  const call = (customId, fields, admin = true) => office.handle({
    customId, fields, guildId:'g', user:{id:'u'}, inGuild:()=>true,
    memberPermissions:{has:p=>p===P.ManageGuild || admin},
    reply:x=>x, showModal:x=>x, update:x=>x,
  });
  return {db,movie,office,call};
}

test('office replaces admin menu and checks administrator on every Safe Space step', async t => {
  const {call} = fixture(t);
  assert.deepEqual(registeredCommands.map(c=>c.name).sort(),['marvin','movie','passport','pet','safe-space','treat']);
  assert.equal((await call(undefined,null,false)).components.flatMap(r=>r.components).length,3);
  const modal = await call('office:start:safe-space-admin:moderators');
  assert.equal(modal.components[0].component.max_values,4);
  assert.match((await call(modal.custom_id,null,false)).content,/administrators/);
  for (const c of commands.filter(c=>!registeredCommands.includes(c))) {
    for (const sub of c.options) {
      const steps = stepsFor(c.name,sub.name);
      for (const [index,fields] of steps.entries()) {
        const result = await new OfficeStub().show(c.name,sub.name,steps,index);
        assert.ok(fields.length <= 5);
        for (const field of result.components) assert.ok(field.label.length <= 45);
      }
    }
  }
});
class OfficeStub extends Office {
  show(dept,sub,steps,index) {
    return this.form({showModal:x=>x},{dept,sub,steps,index,values:{}},'key');
  }
}

test('announcement preview has no side effects; confirmation stores one job with both roles', async t => {
  const {db,call} = fixture(t);
  db.exec("INSERT INTO manager_config (guild_id,timezone) VALUES ('g','America/Regina')");
  const form = await call('office:start:manager:announce');
  const next = await call(form.custom_id, {
    getSelectedChannels:()=>[{id:'updates'}], getSelectedRoles:()=>[{id:'a'},{id:'b'}],
    getTextInputValue:()=> 'tomorrow 9am', getStringSelectValues:()=>['weekly'],
  });
  const body = await call(next.components[0].components[0].custom_id);
  const preview = await call(body.custom_id,{getTextInputValue:()=> '# Hello'});
  assert.equal(preview.embeds[1].description,'# Hello');
  const query = db.prepare('SELECT * FROM scheduled_jobs');
  assert.equal(query.all().length,0);
  const confirm = preview.components[0].components[0].custom_id;
  const first = await call(preview.components[0].components[1].custom_id);
  const revised = await call(first.custom_id, {
    getSelectedChannels:()=>[{id:'updates'}], getSelectedRoles:()=>[{id:'a'},{id:'b'}],
    getTextInputValue:()=> 'tomorrow 9am', getStringSelectValues:()=>['weekly'],
  });
  const edit = await call(revised.components[0].components[0].custom_id);
  const latest = await call(edit.custom_id,{getTextInputValue:()=> '# Revised'});
  await call(confirm);
  assert.equal(query.all().length,0);
  const save = latest.components[0].components[0].custom_id;
  await call(save);
  await call(save);
  assert.equal(JSON.parse(query.get().payload_json).body,'# Revised');
  assert.equal(query.all().length,1);
  assert.deepEqual(JSON.parse(query.get().payload_json).roleIds,['a','b']);
  assert.equal(query.get().recurrence,'weekly');
});

test('weekly buttons use current cycle and reject old suggestions', async t => {
  const {movie} = fixture(t);
  movie.activeCycle=()=>({id:42});
  const i={guildId:'g',customId:'cinema:suggest:42',showModal:x=>x,reply:x=>x};
  const modal = await movie.weekly(i);
  assert.equal(modal.custom_id,'cinema:submit:42');
  movie.suggest=(_,title)=>title;
  assert.equal(await movie.weekly({...i,customId:modal.custom_id,fields:{getTextInputValue:()=>'Arrival'}}),'Arrival');
  assert.match((await movie.weekly({...i,customId:'cinema:submit:41'})).content,/ended/);
  movie.status=()=> 'status';
  assert.equal(await movie.weekly({...i,customId:'cinema:status'}),'status');
});
