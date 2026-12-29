import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, PermissionFlagsBits as P } from 'discord.js';
import { openDatabase } from '../src/database.js';
import { SafeSpace, validate } from '../src/safe-space.js';
import { commands } from '../src/commands.js';

function fixture(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec(`INSERT INTO safe_config VALUES ('g','access','listener','mod','parent','notices','panel','panel-id');
    INSERT INTO safe_requests (id,guild,thread,requester,status,created,preference,notice)
      VALUES ('abc','g','thread','owner','open','now','any','msg');
    INSERT INTO safe_available VALUES ('g','a'),('g','b');`);
  const added = [];
  const roles = new Map(['g','access','listener','mod'].map(id => [id, { id, permissions: { has: () => false } }]));
  const thread = { type: ChannelType.PrivateThread, parentId: 'parent', guildId: 'g', invitable: false,
    members: { add: async user => added.push(user), remove: async () => {} }, edit: async opts => Object.assign(thread, opts) };
  const channels = new Map(['parent','panel','notices'].map(id => [id, { id, guildId: 'g', type: ChannelType.GuildText,
    permissionOverwrites: { cache: new Map() }, permissionsFor: who => ({ has: p => {
      if (who.id === 'bot') return true;
      if (id === 'notices') return ['listener','mod'].includes(who.id);
      return ![p].flat().includes(P.ManageThreads);
    } }) }]));
  channels.get('parent').permissionOverwrites.cache.set('g', { type: 0, id: 'g', deny: { has: p => p === P.ManageThreads } });
  const category = { permissionOverwrites: { cache: new Map([...roles.keys()].map(id => [id, { id, type: 0 }])) } };
  for (const channel of channels.values()) channel.parent = category;
  channels.set('thread', thread);
  const guild = { id: 'g', roles: { fetch: async () => roles }, channels: { fetch: async id => channels.get(id) },
    members: { fetchMe: async () => ({ id: 'bot' }), fetch: async ({ user }) => ({
      id: user, guild, user: { bot: false }, roles: { cache: new Set(user === 'outsider' ? [] : user === 'owner' ? ['access'] : ['listener']) },
    }) } };
  const interaction = (id, action = 'join:abc:0') => ({
    guild, guildId: 'g', user: { id }, inGuild: () => true, channelId: action.startsWith('join') ? 'notices' : 'thread',
    customId: 'safe:' + action, message: { id: 'msg', edit: async () => {} },
    deferReply: async function (opts) { assert.equal(opts.flags, 64); this.deferred = true; },
    editReply: async function (v) { this.result = v; },
  });
  return { db, thread, added, interaction, safe: new SafeSpace({}, db) };
}

test('available moderator Listeners with Manage Threads can be picked and join', async t => {
  const { safe, interaction, added, db } = fixture(t);
  const join = interaction('a');
  const parent = await join.guild.channels.fetch('parent');
  const permissions = parent.permissionsFor;
  parent.permissionsFor = person => person.id === 'a' ? { has: () => true } : permissions(person);
  const fetch = join.guild.members.fetch;
  const actor = await fetch({ user: 'a' });
  join.guild.members.fetch = async opts => opts.user === 'a' ? actor : fetch(opts);
  const config = db.prepare('SELECT * FROM safe_config').get();
  assert.ok(!safe.eligible(actor, config, parent));
  actor.roles.cache.add('mod');
  assert.ok(safe.eligible(actor, config, parent));
  actor.roles.cache.delete('listener');
  assert.ok(!safe.eligible(actor, config, parent));
  actor.roles.cache.add('listener');
  await safe.handle(join);
  assert.deepEqual(added, ['a']);
});

for (const specific of [true, false]) {
  test('decline offers a private replacement or confirmed desk request: specific=' + specific, async t => {
    const { safe, db, interaction, thread } = fixture(t);
    db.exec("UPDATE safe_requests SET preference='a', notice=NULL, warning='Grief'");
    const guild = interaction('owner').guild;
    const sent = [], desk = [];
    const fetch = guild.members.fetch;
    guild.members.fetch = async opts => Object.assign(await fetch(opts), {
      displayName: opts.user, send: async payload => sent.push([opts.user, payload]),
    });
    (await guild.channels.fetch('notices')).send = async payload => {
      desk.push(payload);
      return { id: 'new' };
    };
    let choices;
    thread.send = async payload => { choices = payload.components[0].components; };
    await safe.handle({ ...interaction('a', 'declineInvite:abc:g'), guild: null, guildId: null,
      inGuild: () => false, client: { guilds: { fetch: async () => guild } } });
    const click = async (customId, user = 'owner') => {
      const i = { ...interaction(user, 'another'), customId, values: ['b'] };
      await safe.handle(i);
      return i.result;
    };
    const button = choices[specific ? 0 : 1].custom_id;
    assert.match((await click(button, 'b')).content, /Only participants and moderators/);
    const next = (await click(button)).components[0].components[0];
    assert.equal(desk.length + sent.length, 0);
    if (specific) assert.deepEqual(next.options.map(o => o.value), ['b']);
    await click(next.custom_id);
    await click(next.custom_id);
    assert.equal(desk.length + sent.length, 1);
    assert.equal(safe.get('abc').preference, specific ? null : 'any');
    assert.deepEqual(Object.keys(JSON.parse(safe.get('abc').invites)), specific ? ['b'] : []);
    if (specific) {
      assert.equal(sent[0][0], 'b');
      assert.match(JSON.stringify(sent), /Grief/);
    } else assert.doesNotMatch(JSON.stringify(desk), /Grief/);
  });
}

for (const decision of ['acceptInvite', 'declineInvite']) {
  test('private invitation: ' + decision + ' only works once for the selected Listener', async t => {
    const { safe, db, interaction, added, thread } = fixture(t);
    db.exec("UPDATE safe_requests SET preference='a', notice=NULL");
    const guild = interaction('a').guild;
    const notices = [], edits = [];
    thread.send = async payload => notices.push(payload);
    const click = user => ({
      ...interaction(user, decision + ':abc:g'), inGuild: () => false, guild: null, guildId: null,
      client: { guilds: { fetch: async id => id === 'g' && guild } },
      message: { edit: async payload => edits.push(payload) },
    });
    await safe.handle(click('b'));
    assert.equal(safe.get('abc').preference, 'a');
    await safe.handle(click('a'));
    await safe.handle(click('a'));
    assert.equal(safe.get('abc').preference, null);
    assert.deepEqual(added, decision === 'acceptInvite' ? ['a'] : []);
    assert.equal(notices.length, decision === 'declineInvite' ? 1 : 0);
    if (decision === 'declineInvite') assert.deepEqual(notices[0].allowedMentions.users, ['owner']);
    assert.equal(edits.length, 1);
    assert.deepEqual(edits[0].components, []);
  });
}

test('specific picker filters roles, pages, and rechecks eligibility before creating a space', async t => {
  const { safe, db, interaction } = fixture(t);
  const make = action => ({ ...interaction('owner', action), channelId: 'panel', message: { id: 'panel-id' },
    fields: { getStringSelectValues: name => ({ support: ['Advice welcome'], preference: ['A specific Listener'], warnings: [] })[name] } });
  const { guild } = make('submit');
  const fetch = guild.members.fetch;
  let revoked = false;
  guild.members.fetch = async opts => {
    const p = await fetch(opts);
    p.displayName = p.user.username = opts.user;
    if (revoked || opts.user === 'owner') p.roles.cache.delete('listener');
    return p;
  };
  db.exec("DELETE FROM safe_requests; INSERT INTO safe_available VALUES ('g','outsider'),('g','owner')");
  const submit = make('submit');
  await safe.handle(submit);
  const menu = submit.result.components[0].components[0];
  assert.deepEqual(menu.options.map(o => o.value), ['a','b']);
  revoked = true;
  const pick = { ...make('pick'), customId: menu.custom_id, values: ['a'] };
  await safe.handle(pick);
  assert.match(pick.result.content, /not available/);
  const empty = make('submit');
  await safe.handle(empty);
  assert.match(empty.result, /No other Listeners/);
  revoked = false;
  for (let n = 0; n < 24; n++) db.prepare("INSERT INTO safe_available VALUES ('g',?)").run('z' + n);
  await safe.handle(submit);
  assert.equal(submit.result.components[0].components[0].options.length, 25);
  const next = { ...make('page'), customId: submit.result.components[1].components[0].custom_id };
  await safe.handle(next);
  assert.equal(next.result.components[0].components[0].options.length, 1);
});

test('admin can configure four moderator roles while a space is open', async t => {
  const { safe, interaction } = fixture(t);
  const i = interaction('admin');
  const roles = await i.guild.roles.fetch();
  const ids = ['mod','admin1','admin2','admin3'];
  for (const id of ids.slice(1)) roles.set(id, { id, permissions: { has: () => true } });
  const desk = await i.guild.channels.fetch('notices');
  const orig = desk.permissionsFor;
  desk.permissionsFor = who => ids.includes(who.id) ? { has: () => true } : orig(who);
  i.guild.members.fetch = async ({user}) => ({ user: { bot: false }, permissions: { has: () => user === 'admin' }, roles: { cache: new Set([user]) } });
  i.commandName = 'safe-space-admin';
  i.options = { getSubcommand: () => 'moderators', getRole: key => roles.get(ids[Number(key.at(-1))-1]) };
  await safe.handle(i);
  assert.match(i.result.content, /admin3/);
  for (const user of [...ids, 'outsider']) {
    const q = { ...interaction(user), customId: undefined, commandName: 'safe-space', options: { getSubcommand: () => 'queue' } };
    await safe.handle(q);
    assert.equal(q.result.content.startsWith('Private moderator queue'), ids.includes(user));
  }
});

test('open cards identify requester without pinging and clear details on acceptance', async t => {
  const { safe, interaction } = fixture(t);
  let card;
  const desk = { send: async body => { card = body; return { id: 'msg' }; } };
  const j = { ...safe.get('abc'), support: 'Advice welcome', warning: 'Grief', participants: '["b"]' };
  await safe.notify(desk, j);
  assert.match(card.embeds[0].description, /here:\*\* 1/);
  assert.match(card.embeds[0].description, /<@owner>/);
  assert.deepEqual(card.allowedMentions.parse, []);
  const accept = interaction('a');
  accept.message.edit = async body => { card = body; };
  await safe.handle(accept);
  assert.match(card.embeds[0].title, /accepted/);
  assert.doesNotMatch(JSON.stringify(card), /owner|Grief/);
});

test('additional open requests only identify the requester after confirmation', async t => {
  const { safe, interaction } = fixture(t);
  await safe.handle(interaction('a'));
  const ask = interaction('owner','another');
  const desk = await ask.guild.channels.fetch('notices');
  const posts = [];
  desk.send = async post => { posts.push(post); return { id: 'extra' }; };
  await safe.handle(ask);
  const choices = ask.result.components[0].components;
  assert.deepEqual(choices.map(b => b.label), ['Request a Specific Listener', 'Request Any Listener']);
  const any = { ...interaction('owner','another'), customId: choices[1].custom_id };
  await safe.handle(any);
  assert.match(any.result.content, /see your name/);
  assert.equal(posts.length, 0);
  const customId = any.result.components[0].components[0].custom_id;
  await safe.handle({ ...interaction('owner','another'), customId });
  assert.equal(posts.length, 1);
  assert.match(posts[0].embeds[0].description, /<@owner>/);
});

test('old anonymous forms cannot silently create a named notice', async t => {
  const { safe, interaction } = fixture(t);
  const i = { ...interaction('owner','submit'), channelId: 'panel', message: { id: 'panel-id' },
    fields: { getStringSelectValues: name => ({ support: ['Advice welcome'], preference: ['Any available Listener'], warnings: [] })[name] } };
  await safe.handle(i);
  assert.match(i.result.content, /outdated choices/);
});

test('Safe Space commands serialize and admin setup defaults to administrators', () => {
  assert.equal(commands.find(c => c.name === 'safe-space-admin').default_member_permissions, '8');
});

test('hidden everyone and bot roles never trigger a thread check or member scan', async t => {
  const { safe, interaction, added } = fixture(t);
  const i = interaction('a');
  const parent = await i.guild.channels.fetch('parent');
  parent.permissionOverwrites.cache.clear();
  (await i.guild.roles.fetch()).set('Todd', { id: 'Todd', tags: { botId: 'bot2' }, permissions: { has: () => false } });
  parent.parent.permissionOverwrites.cache.set('Todd', { type: 0, id: 'Todd' });
  const original = parent.permissionsFor;
  parent.permissionsFor = who => ['g','Todd'].includes(who.id)
    ? { has: flags => { assert.deepEqual(flags, [P.ViewChannel]); return false; } } : original(who);
  await safe.handle(i);
  assert.equal(added.length, 1);
});

test('only category roles are audited, not channel-only roles', async t => {
  const { safe, interaction, added } = fixture(t);
  const i = interaction('a');
  const parent = await i.guild.channels.fetch('parent');
  const entry = { type: 0, id: 'countess' };
  (await i.guild.roles.fetch()).set(entry.id, { id: entry.id, permissions: { has: () => false } });
  parent.permissionOverwrites.cache.set(entry.id, entry);
  parent.parent.permissionOverwrites.cache.set(entry.id, entry);
  const original = parent.permissionsFor;
  parent.permissionsFor = who => who.id === entry.id ? { has: () => true } : original(who);
  await safe.handle(i);
  assert.equal(added.length, 0);
  parent.parent.permissionOverwrites.cache.delete(entry.id);
  await safe.handle(interaction('a'));
  assert.equal(added.length, 1);
});

test('notice warning identifies the visible role and channel', async t => {
  const { guild } = fixture(t).interaction('a');
  const notices = await guild.channels.fetch('notices');
  const original = notices.permissionsFor;
  notices.permissionsFor = who => who.id === 'access' ? { has: () => true } : original(who);
  await assert.rejects(validate(guild, { access: 'access', listener: 'listener', moderator: 'mod',
    panel: 'panel', parent: 'parent', notices: 'notices' }), /<@&access> can view <#notices>/);
});

test('deleted thread closes once, clears private details and releases the requester', async t => {
  const { db, safe, interaction } = fixture(t);
  const { guild } = interaction('a');
  const deleted = [];
  (await guild.channels.fetch('notices')).messages = {delete: async id => deleted.push(id)};
  db.exec("UPDATE safe_requests SET warning='Grief', support='Advice', assistance=1");
  await safe.threadDeleted(guild,'unrelated');
  assert.equal(safe.get('abc').status,'open');
  await safe.threadDeleted(guild,'thread');
  await safe.threadDeleted(guild,'thread');
  const r = safe.get('abc');
  assert.ok(r.closed);
  assert.equal(r.status,'closed');
  assert.deepEqual([r.warning,r.support,r.preference,r.notice,r.assistance],[null,null,null,null,0]);
  assert.deepEqual(deleted,['msg']);
  db.exec("INSERT INTO safe_requests (id,guild,thread,requester,status,created) VALUES ('new','g','next','owner','open','now')");
});

test('open spaces refresh only drops confirmed missing threads', async t => {
  const { safe, interaction, thread } = fixture(t);
  const i = interaction('mod','spaces:0');
  i.channelId = 'notices';
  i.guild.members.fetch = async () => ({user:{bot:false},roles:{cache:new Set(['mod'])}});
  thread.archived = true;
  await safe.reconcile(i.guild);
  assert.equal(safe.get('abc').status,'open');
  for (const code of [50001, 503, 10003]) {
    i.guild.channels.fetch = async () => { throw Object.assign(new Error(), {code}); };
    await safe.handle(i);
    assert.equal(safe.get('abc').status, code === 10003 ? 'closed' : 'open');
  }
  assert.match(i.result.content,/No spaces are open/);
});

test('private desk tools restrict open spaces and every page to current moderator roles', async t => {
  const { db, interaction, safe } = fixture(t);
  db.exec("INSERT INTO safe_desk VALUES ('g','notices','settings'); UPDATE safe_config SET moderator='other,mod'");
  const guild = interaction('a').guild;
  let role = 'listener';
  guild.members.fetch = async ({ user }) => ({ id: user, user: { bot: false }, roles: { cache: new Set([role]) } });
  const click = async action => {
    const i = interaction('a', action);
    i.channelId = 'notices';
    i.message.id = 'settings';
    await safe.handle(i);
    assert.equal(i.deferred, true);
    return i.result;
  };
  const tools = await click('desk:tools');
  assert.match(tools.embeds[0].title, /My Tools/);
  assert.deepEqual(tools.components[0].components.map(b => b.label), ['Available']);
  assert.match((await click('queue')).content, /Only configured/);
  assert.match((await click('spaces:0')).content, /Only configured/);
  role = 'mod';
  assert.equal((await click('desk:tools')).components[0].components[0].label, 'Open spaces');
  assert.match((await click('spaces:0')).content, /channels\/g\/thread/);
  const insert = db.prepare("INSERT INTO safe_requests (id,guild,thread,requester,status,created) VALUES (?,?,?,?,?,?)");
  for (let n = 0; n < 12; n++) insert.run('s'+n,'g','t'+n,'u'+n,'open','now');
  insert.run('hidden','g','closed','x','closed','now');
  insert.run('foreign','other','foreign','y','open','now');
  assert.match((await click('spaces:0')).content, /Open spaces · 13/);
  assert.match((await click('spaces:1')).content, /Page 2 of 2/);
  role = 'listener';
  assert.match((await click('spaces:1')).content, /Only configured/);
});

test('handbook opens privately from the current pin for Listeners and moderators only', async t => {
  const { db, interaction, safe } = fixture(t);
  db.exec("INSERT INTO safe_desk VALUES ('g','notices','settings')");
  const click = async (role, pin = 'settings') => {
    const i = interaction('a', 'desk:handbook');
    i.guild.members.fetch = async () => ({ id: 'a', user: { bot: false }, roles: { cache: new Set([role]) } });
    i.channelId = 'notices';
    i.message.id = pin;
    await safe.handle(i);
    assert.equal(i.deferred, true);
    return i.result;
  };
  for (const role of ['listener','mod']) assert.match((await click(role)).embeds[0].title, /Listener Handbook/);
  assert.match((await click('access')).content, /require/);
  assert.match((await click('listener', 'old')).content, /current pinned/);
});

test('Listener desk upgrades the existing text pin once', async t => {
  const { db, interaction, safe } = fixture(t);
  const guild = interaction('a').guild;
  const desk = await guild.channels.fetch('notices');
  db.exec("INSERT INTO safe_desk VALUES ('g','notices','settings')");
  let edits = 0;
  const msg = { pinned: true, content: 'old', async edit(payload) {
    edits++;
    Object.assign(this, payload);
  } };
  desk.messages = { fetch: async () => msg };
  const config = { guild: 'g', notices: 'notices' };
  await safe.pinDesk(guild, config);
  await safe.pinDesk(guild, config);
  assert.equal(edits, 1);
  assert.equal(msg.content, null);
  assert.equal(msg.embeds[0].title, '💜 Listener settings');
  assert.match(msg.components[0].components[0].custom_id, /desk:tools$/);
  assert.equal(msg.components[0].components[1].custom_id, 'safe:desk:handbook');
  msg.components = [{ components: [{ customId: 'safe:desk:tools' }] }];
  await safe.pinDesk(guild, config);
  assert.equal(edits, 2);
  assert.equal(msg.components[0].components[1].custom_id, 'safe:desk:handbook');
});

test('desk survives restart, checks role and requires owner opt-in', async t => {
  const { safe, interaction, added } = fixture(t);
  const { guild } = interaction('sin');
  guild.ownerId = 'sin';
  const desk = await guild.channels.fetch('notices');
  let sends = 0;
  const msg = { id: 'settings', pin: async () => { msg.pinned = true; } };
  desk.send = async () => { sends++; return msg; };
  desk.messages = { fetch: async () => msg };
  const client = { guilds: { cache: new Map([['g', guild]]) } };
  await safe.restoreDesks(client);
  await safe.restoreDesks(client);
  assert.equal(sends, 1);
  assert.equal(msg.pinned, true);
  const click = async (action, user = 'sin') => {
    const i = interaction(user, 'desk:' + action);
    i.channelId = 'notices';
    i.message = msg;
    await safe.handle(i);
    return i.result.content;
  };
  assert.match(await click('on','outsider'), /Listener role/);
  const parent = await guild.channels.fetch('parent');
  const original = parent.permissionsFor;
  parent.permissionsFor = who => who.id === 'sin' ? { has: () => true } : original(who);
  await safe.handle(interaction('sin'));
  assert.equal(added.length, 0);
  await click('on');
  assert.match(await click('status'), /available for new/);
  await click('off');
  assert.match(await click('status'), /unavailable/);
  await click('on');
  await safe.handle(interaction('sin'));
  assert.deepEqual(added, ['sin']);
});

test('welcome private picker excludes assigned Listeners and invites only the selection', async t => {
  const { safe, interaction, added } = fixture(t);
  await safe.handle(interaction('a'));
  const ask = interaction('owner', 'another');
  const guild = ask.guild;
  const fetch = guild.members.fetch;
  const sent = [];
  guild.members.fetch = async opts => Object.assign(await fetch(opts), {
    displayName: opts.user, send: async payload => sent.push([opts.user, payload]),
  });
  await safe.handle(ask);
  const pick = { ...interaction('owner','another'), customId: ask.result.components[0].components[0].custom_id };
  await safe.handle(pick);
  const menu = pick.result.components[0].components[0];
  assert.deepEqual(menu.options.map(o => o.value), ['b']);
  assert.equal(sent.length, 0);
  await safe.handle({ ...interaction('owner','another'), customId: menu.custom_id, values: ['b'] });
  assert.deepEqual(sent.map(([user]) => user), ['b']);
  assert.deepEqual(added, ['a']);
  await safe.handle({ ...interaction('b'), customId: sent[0][1].components[0].components[0].custom_id,
    inGuild: () => false, guild: null, guildId: null, client: { guilds: { fetch: async () => guild } } });
  assert.deepEqual(added, ['a','b']);
});

test('concurrent invites survive restart, cancellation, replay, acceptance and leaving', async t => {
  const { safe, interaction, thread, db, added } = fixture(t);
  const guild = interaction('owner').guild;
  const fetch = guild.members.fetch;
  const sent = [], rosters = [];
  db.exec("UPDATE safe_requests SET welcome='welcome'; INSERT INTO safe_available VALUES ('g','c')");
  thread.messages = { fetch: async () => ({
    embeds: [{ toJSON: () => ({ fields: [] }) }],
    edit: async payload => rosters.push(payload.embeds[0].fields[0].value),
  }) };
  guild.members.fetch = async opts => Object.assign(await fetch(opts), {
    displayName: opts.user, send: async payload => sent.push(payload.components[0].components[0].custom_id),
  });
  const menu = async () => {
    const ask = interaction('owner', 'another');
    await safe.handle(ask);
    return ask.result.components;
  };
  const invite = async target => {
    const pick = { ...interaction('owner','another'), customId: (await menu())[0].components[0].custom_id };
    await safe.handle(pick);
    const select = pick.result.components[0].components[0];
    if (target === 'b') assert.deepEqual(select.options.map(o => o.value), ['b','c']);
    await safe.handle({ ...interaction('owner','another'), customId: select.custom_id, values: [target] });
  };
  await invite('a');
  await invite('b');
  assert.match(rosters.at(-1), /<@a>.*Invited.*\n.*<@b>.*Invited.*\n.*Open request/);
  const cancel = (await menu())[1].components[0];
  const click = user => ({ ...interaction(user,'another'), customId: cancel.custom_id, values: [cancel.options[0].value] });
  await safe.handle(click('b'));
  assert.equal(Object.keys(JSON.parse(safe.get('abc').invites)).length, 2);
  await safe.handle(click('owner'));
  assert.deepEqual(Object.keys(JSON.parse(safe.get('abc').invites)), ['b']);
  await invite('a');
  await safe.handle(click('owner'));
  const restarted = new SafeSpace({}, db);
  const accept = (user, n) => restarted.handle({ ...interaction(user), customId: sent[n], inGuild: () => false,
    guildId: null, guild: null, client: { guilds: { fetch: async () => guild } } });
  await accept('a', 0);
  assert.deepEqual(added, []);
  await accept('b', 1);
  assert.equal(safe.get('abc').notice, 'msg');
  await restarted.handle(interaction('b','leave'));
  await restarted.handle(interaction('c'));
  await accept('a', 2);
  assert.deepEqual(added, ['b','c','a']);
  assert.match(rosters.at(-1), /<@c>.*Joined.*\n.*<@a>.*Joined/);
  assert.doesNotMatch(rosters.at(-1), /Invited|Open request/);
});

test('pending invitation is explained without replacing it', async t => {
  const { safe, interaction } = fixture(t);
  const before = safe.get('abc');
  for (const action of ['another','remove']) {
    const i = interaction('owner', action);
    await safe.handle(i);
    assert.match(i.result.content, /already waiting/);
    assert.deepEqual(safe.get('abc'), before);
  }
});

test('denials explain the next step privately without exposing private invitations', async t => {
  const { safe, interaction, added, db } = fixture(t);
  const reason = async i => {
    await safe.handle(i);
    assert.equal(i.deferred, true);
    return i.result.content;
  };
  assert.match(await reason(interaction('outsider')), /Listener role/);
  assert.match(await reason(interaction('c')), /Tap Unavailable/);
  assert.match(await reason(interaction('owner')), /own request/);
  assert.match(await reason(interaction('owner', 'lock')), /Only moderators/);
  assert.match(await reason(interaction('a', 'join:abc:5')), /no longer active/);
  const parent = await interaction('a').guild.channels.fetch('parent');
  const original = parent.permissionsFor;
  parent.permissionsFor = who => who.id === 'a' ? { has: () => true } : original(who);
  assert.match(await reason(interaction('a')), /Manage Threads/);
  db.prepare("UPDATE safe_requests SET preference='b'").run();
  const accept = id => reason({ ...interaction('a'), customId: undefined, commandName: 'safe-space',
    options: { getSubcommand: () => 'accept', getString: () => id } });
  assert.equal(await accept('abc'), await accept('missing'));
  assert.match(await accept('abc'), /Check the ID/);
  assert.deepEqual(added, []);
});

test('one acceptance per consent, including replay after restart', async t => {
  const { db, safe, added, interaction } = fixture(t);
  await Promise.all(['a','b'].map(id => safe.handle(interaction(id))));
  assert.equal(added.length, 1);
  await new SafeSpace({}, db).handle(interaction('b'));
  assert.equal(added.length, 1);
  assert.equal(safe.get('abc').preference, null);
});

test('unavailable, wrong preference, stale control, wrong guild and outsiders fail closed', async t => {
  const { db, safe, added, interaction, thread } = fixture(t);
  await safe.handle(interaction('unavailable'));
  await safe.handle(interaction('outsider','close'));
  await safe.handle(interaction('a','join:abc:1'));
  await safe.handle({ ...interaction('a'), guildId: 'other' });
  for (const pref of ['b','mods']) {
    safe.update(safe.get('abc'), 'preference=?', pref);
    await safe.handle(interaction('a'));
  }
  assert.deepEqual(added, []);
  assert.equal(thread.locked, undefined);
  assert.equal(db.prepare('SELECT status FROM safe_requests').get().status,'open');
});

test('requester closes privately and clears routing fields without deleting Discord history', async t => {
  const { safe, interaction, thread } = fixture(t);
  await safe.handle(interaction('owner','close'));
  assert.ok(thread.locked && thread.archived);
  assert.equal(safe.get('abc').status, 'closed');
  assert.equal(safe.get('abc').preference, null);
});
test('staff pin defaults silent, persists, and only admins can select which alerts ping moderators', async t => {
  const { safe, interaction, db } = fixture(t);
  const guild = interaction('a').guild;
  db.exec("INSERT INTO safe_alerts VALUES ('g','staff'); UPDATE safe_config SET moderator='mod,admin'");
  const c = db.prepare('SELECT * FROM safe_config').get();
  const posts = [];
  const msg = { id: 'pin', pin: async () => { msg.pinned = true; }, edit: async body => { msg.body = body; } };
  const staff = { guildId: 'g', type: ChannelType.GuildText, messages: { fetch: async () => msg },
    permissionOverwrites: { cache: new Map([['g', { deny: { has: () => true }, allow: { has: () => false } }]]) },
    permissionsFor: () => ({ has: () => true }), send: async body => { posts.push(body); return msg; } };
  guild.channels.fetch = async () => staff;
  guild.members.fetch = async ({user}) => ({ user: { bot: false }, roles: { cache: new Set(['mod']) }, permissions: { has: () => user === 'admin' } });
  await safe.pinStaff(guild, c);
  await safe.pinStaff(guild, c);
  assert.equal(posts.length, 1);
  assert.equal(msg.pinned, true);
  const set = async (mode, user = 'admin') => {
    const i = { ...interaction(user,'pings:' + mode), message: msg, channelId: 'staff' };
    await safe.handle(i);
    return i.result.content;
  };
  const alert = async help => {
    await new SafeSpace({}, db).alertStaff(guild, c, help);
    return posts.at(-1).allowedMentions.roles;
  };
  assert.match(await set('all','mod'), /Only administrators/);
  assert.deepEqual(await alert(true), []);
  assert.match(await set('help'), /Assistance only/);
  assert.deepEqual(await alert(false), []);
  assert.deepEqual(await alert(true), ['mod','admin']);
  assert.match(posts.at(-1).content, /<@&mod> <@&admin>/);
  await set('all');
  assert.deepEqual(await alert(false), ['mod','admin']);
  await set('off');
  assert.deepEqual(await alert(true), []);
});

test('requester can alert staff once; queue is restricted and visibility changes stop delivery', async t => {
  const { safe, interaction, db } = fixture(t);
  const help = interaction('owner','help');
  const guild = help.guild;
  const posts = [];
  const cache = new Map([['g', { deny: { has: () => true }, allow: { has: () => false } }]]);
  const staff = { guildId: 'g', type: ChannelType.GuildText, permissionOverwrites: { cache },
    permissionsFor: who => ({ has: () => ['bot','mod'].includes(who.id) }), send: async msg => posts.push(msg) };
  const fetch = guild.channels.fetch;
  guild.channels.fetch = async id => id === 'staff' ? staff : fetch(id);
  db.exec("INSERT INTO safe_alerts VALUES ('g','staff')");
  await safe.handle(help);
  assert.equal(safe.get('abc').assistance, 1);
  assert.match(help.result.content, /alert was posted/);
  await safe.handle(interaction('owner','help'));
  assert.equal(posts.length, 1);
  assert.doesNotMatch(JSON.stringify(posts), /owner|abc|thread/);
  const click = () => ({ ...interaction('owner','staffQueue'), channelId: 'staff' });
  const denied = click();
  await safe.handle(denied);
  assert.match(denied.result.content, /Only configured/);
  guild.members.fetch = async () => ({ user: { bot: false }, roles: { cache: new Set(['mod']) } });
  const allowed = click();
  await safe.handle(allowed);
  assert.match(allowed.result.content, /Queue \(1\)/);
  cache.set('listener', { type: 0, id: 'listener', allow: { has: () => true } });
  const c = db.prepare('SELECT * FROM safe_config').get();
  assert.match(await safe.alertStaff(guild, c), /not confirmed/);
  assert.equal(posts.length, 1);
});

test('assistance and moderator-only requests enter the queue without posting to the desk', async t => {
  const { safe, db, interaction, thread } = fixture(t);
  await safe.handle(interaction('a'));
  const help = interaction('a', 'help');
  const desk = await help.guild.channels.fetch('notices');
  const posts = [];
  desk.send = async body => posts.push(body);
  await safe.handle(help);
  assert.equal(safe.get('abc').assistance, 1);
  const parent = await help.guild.channels.fetch('parent');
  parent.threads = { create: async () => ({ ...thread, id: 'second', url: 'private-link', send: async () => {} }) };
  db.prepare("UPDATE safe_requests SET requester='prior'").run();
  const submit = { ...interaction('owner','submit'), channelId: 'panel', message: { id: 'panel-id' },
    fields: { getStringSelectValues: name => ({ support: ['Advice welcome'], preference: ['Moderation team only'], warnings: [] })[name] } };
  await safe.handle(submit);
  assert.match(submit.result, /private moderator queue/);
  assert.equal(safe.queueMenu('g').components[0].options.length, 2);
  assert.deepEqual(posts, []);
});

test('personal toggle and moderator queue update in place and recount on acceptance', async t => {
  const { db, interaction, safe, thread } = fixture(t);
  db.exec("UPDATE safe_requests SET preference='mods'; INSERT INTO safe_requests (id,guild,thread,requester,status,created,assistance) VALUES ('help','g','other','z','open','now',1)");
  thread.permissionsFor = () => ({ has: () => true });
  thread.url = 'thread-link';
  const click = async action => {
    const i = interaction('a', action);
    i.guild.members.fetch = async () => ({ id: 'a', user: { bot: false }, roles: { cache: new Set(['listener','mod']) } });
    i.message.flags = { has: () => true };
    i.deferUpdate = async () => { i.updated = true; i.deferred = true; };
    i.channelId = 'notices';
    i.values = ['abc'];
    await safe.handle(i);
    assert.equal(i.updated, true);
    return i.result;
  };
  const off = (await click('toggle:off')).components[0].components[0];
  assert.deepEqual([off.label, off.style], ['Unavailable', 4]);
  assert.ok(db.prepare("SELECT 1 FROM safe_available WHERE user='b'").get());
  const on = (await click('toggle:on')).components[0].components[0];
  assert.deepEqual([on.label, on.style], ['Available', 3]);
  const queue = await click('queue');
  assert.equal(queue.components[0].components.at(-1).label, 'Moderator Queue (2)');
  assert.equal(queue.components[1].components[0].options.length, 2);
  const accepted = await click('moderate');
  assert.equal(accepted.content, thread.url);
  assert.equal(accepted.components[0].components.at(-1).label, 'Moderator Queue (1)');
});
