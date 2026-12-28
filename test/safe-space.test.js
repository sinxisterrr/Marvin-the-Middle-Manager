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
  assert.match(await reason(interaction('c')), /Choose Available/);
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
