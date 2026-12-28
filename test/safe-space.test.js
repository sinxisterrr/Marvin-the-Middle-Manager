import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, PermissionFlagsBits as P } from 'discord.js';
import { openDatabase } from '../src/database.js';
import { SafeSpace } from '../src/safe-space.js';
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
  channels.set('thread', thread);
  const guild = { id: 'g', roles: { fetch: async () => roles }, channels: { fetch: async id => channels.get(id) },
    members: { fetchMe: async () => ({ id: 'bot' }), fetch: async ({ user }) => ({
      id: user, user: { bot: false }, roles: { cache: new Set(user === 'outsider' ? [] : ['listener']) },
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
