import { randomUUID } from 'node:crypto';
import { ChannelType, MessageFlags, PermissionFlagsBits as P } from 'discord.js';

const privateReply = { flags: MessageFlags.Ephemeral };
const quiet = { parse: [] };
const button = (action, label, style = 2) => ({ type: 2, custom_id: 'safe:' + action, label, style });
const row = (...components) => ({ type: 1, components });
function panel(community) {
  const components = [
    { type: 10, content: '## 🫂 A space for you\nYou don’t need to explain what happened. Choose what feels right today.\n\n**Private space** — Marvin invites you into a private thread. Administrators and people with Manage Threads can also see it. Archiving doesn’t delete it.\n\nFor an open request, everyone in the Listener channel can see your support choice and optional warning labels, but not your name. A specific invitation goes by DM. Moderator-only details stay in the staff queue.' },
    { type: 14, divider: true, spacing: 1 },
    row(button('request', '🔒 Request a private space', 1)),
  ];
  if (community) components.push(row(button('community:' + community, '💬 Start a community discussion')));
  return { flags: MessageFlags.IsComponentsV2, allowedMentions: quiet,
    components: [{ type: 17, accent_color: 0x9574bd, components }] };
}
const support = ['Just listening', 'Advice welcome', 'Comfort or reassurance', 'Unsure'];
const preferences = ['Any available Listener', 'A specific Listener', 'Moderation team only'];
const select = (custom_id, labels) => ({ type: 3, custom_id, options: labels.map(label => ({ label, value: label })) });
const field = (label, component) => ({ type: 18, label, component });
const form = {
  custom_id: 'safe:submit', title: 'Request a private space',
  components: [
    field('What kind of support would you like?', select('support', support)),
    field('Who would you like to invite?', select('preference', preferences)),
    field('Only for a specific Listener', { type: 5, custom_id: 'target', required: false, min_values: 0, max_values: 1 }),
    field('Optional warnings — labels only, no details', { type: 3, custom_id: 'warnings', required: false, min_values: 0, max_values: 5,
      options: ['Grief', 'Family', 'Relationships', 'Violence', 'Abuse', 'Mental health', 'Self-harm', 'Substance use', 'Discrimination', 'Other'].map(label => ({ label, value: label })) }),
  ],
};
const controls = {
  allowedMentions: quiet,
  content: '## Welcome to your Safe Space\nShare only what you choose. Listeners are volunteers, not professionals. Please keep this conversation private. Administrators and people with Manage Threads can see it. Closing locks and archives it, **not** deletes it. Anyone who joins can read earlier messages.\nRequester: invite one more Listener, remove someone or close. Listeners: leave or ask for moderator help. Moderators can remove participants, lock or close. If the thread goes inactive, reopen it before using the controls.',
  components: [
    row(button('another', 'Request another Listener'), button('remove', 'Remove a Listener'), button('close', 'Close Safe Space', 4)),
    row(button('leave', 'Leave Safe Space'), button('help', 'Request moderator assistance'), button('lock', 'Lock thread')),
  ],
};
const check = (ok, message = 'This control is unavailable to you or the request has changed.') => {
  if (!ok) throw new SafeError(message);
};
class SafeError extends Error {}
const can = (channel, member, ...permissions) => channel.permissionsFor(member)?.has(permissions);
const has = (member, id) => member.roles.cache.has(id);
const member = (g, user) => g.members.fetch({ user, force: true });
const read = [P.ViewChannel, P.ReadMessageHistory];
const speak = [...read, P.SendMessagesInThreads];

export async function validate(g, c) {
  const [parent, notices, board] = await Promise.all([c.parent, c.notices, c.panel].map(id => g.channels.fetch(id, { force: true })));
  check(new Set([c.parent, c.notices, c.panel]).size === 3 &&
    [parent, notices, board].every(ch => ch?.guildId === g.id && ch.type === ChannelType.GuildText),
    'Choose three distinct regular text channels in this server.');
  const roles = await g.roles.fetch();
  const ids = [c.access, c.listener, c.moderator];
  check(new Set(ids).size === 3 && ids.every(id => id !== g.id && roles.has(id)), 'Choose three distinct non-everyone roles.');
  const me = await g.members.fetchMe({ force: true });
  check(can(parent, me, ...speak, P.CreatePrivateThreads, P.ManageThreads, P.SendMessages) &&
    [notices, board].every(ch => can(ch, me, ...read, P.SendMessages)),
    'Marvin needs View Channel, Read Message History and Send Messages in all three channels, plus Create Private Threads, Manage Threads and Send Messages in Threads on the parent.');
  check(can(board, roles.get(c.access), ...read) && ids.every(id => can(parent, roles.get(id), ...speak)),
    'Give access members panel access and all three roles View Channel, Read Message History and Send Messages in Threads on the parent.');
  check(can(notices, roles.get(c.listener), ...read) && can(notices, roles.get(c.moderator), ...read),
    'Give Listeners and moderators access to the notices channel.');
  // Audit only category roles. Each child channel can have different visibility.
  for (const channel of [notices, parent]) {
    const category = channel.parent;
    check(category, 'Place <#' + channel.id + '> in the Safe Space category first.');
    for (const overwrite of category.permissionOverwrites.cache.values()) {
      if (overwrite.type !== 0) continue;
      const role = roles.get(overwrite.id);
      if (!role || role.tags?.botId === me.id || role.permissions.has(P.Administrator)) continue;
      if (!can(channel, role, P.ViewChannel)) continue;
      const label = role.id === g.id ? '@everyone' : '<@&' + role.id + '>';
      if (channel === notices) {
        check(role.id === c.listener || role.id === c.moderator,
          label + ' can view <#' + channel.id + '>. Only Listeners and moderators should see notices.');
      } else {
        check(role.id === c.moderator || !can(channel, role, P.ManageThreads),
          label + ' can view <#' + channel.id + '> and manage its private threads.');
      }
    }
  }
  return { parent, notices, board };
}

export class SafeSpace {
  constructor(client, db) {
    this.db = db;
    this.busy = new Set();
  }

  async restoreDesks(client) {
    for (const c of this.db.prepare('SELECT * FROM safe_config').all()) {
      const guild = client.guilds.cache.get(c.guild);
      if (guild) await this.pinDesk(guild, c).catch(() => console.warn('Check Listener desk pin permissions for guild', c.guild));
    }
  }

  async pinDesk(guild, c) {
    const desk = await guild.channels.fetch(c.notices);
    const old = this.db.prepare('SELECT * FROM safe_desk WHERE guild=?').get(c.guild);
    let msg;
    if (old?.channel === desk.id) {
      try { msg = await desk.messages.fetch({ message: old.message, force: true }); }
      catch (error) { if (error.code !== 10008) throw error; }
    }
    if (!msg) {
      msg = await desk.send({
        content: '## 💜 Listener settings\nChoose **Available** to accept new requests, then press **Join Request** on a notice when you’re ready. **Unavailable** pauses new requests without leaving current spaces. Your status reply is private.',
        components: [row(button('desk:on', 'Available', 3), button('desk:off', 'Unavailable'), button('desk:status', 'My status'))],
        allowedMentions: quiet,
      });
      this.db.prepare('INSERT OR REPLACE INTO safe_desk VALUES (?,?,?)').run(c.guild, desk.id, msg.id);
    }
    if (!msg.pinned) await msg.pin();
  }

  async handle(i) {
    try {
      check(i.inGuild(), 'Use Safe Space inside your server.');
      const guild = i.guildId;
      const user = i.user.id;
      let [, action, id, version] = (i.customId ?? '').split(':');
      const config = this.db.prepare('SELECT * FROM safe_config WHERE guild = ?').get(guild);
      if (action === 'request' || action === 'community') {
        check(config && i.channelId === config.panel && i.message?.id === config.message, 'This panel is outdated. Use the latest pinned Safe Space panel.');
        check(has(i.member, config.access), 'You need the Safe Space access role. Ask staff how to opt in.');
        if (action === 'request') return await i.showModal(form);
        await i.deferReply(privateReply);
        const channel = await i.guild.channels.fetch(id, { force: true });
        check(channel?.guildId === guild && channel.type === ChannelType.GuildText &&
          ![config.parent, config.notices, config.panel].includes(id) &&
          can(channel, i.member, ...read, P.SendMessages), 'Ask staff to check community channel access.');
        return await i.editReply({ content: 'This is a **shared channel**. Everyone with access can read your message and see your name. Nothing has been posted. Open the channel and start a conversation there when you’re ready.',
          components: [row({ type: 2, style: 5, label: 'Open community chat', url: channel.url })] });
      }
      await i.deferReply(privateReply);
      // One process owns this SQLite connection. Serialize configuration, consent and Discord writes per guild.
      check(!this.busy.has(guild), 'Another Safe Space change is in progress. Please try again shortly.');
      this.busy.add(guild);
      try {
        const actor = await member(i.guild, user);
        check(!actor.user.bot, 'Bot accounts cannot use Safe Space.');
        const reply = content => i.editReply({ content, allowedMentions: quiet });
        if (i.commandName === 'safe-space-admin') {
          check(actor.permissions.has(P.Administrator), 'Only administrators can configure Safe Space.');
          check(!this.db.prepare('SELECT 1 FROM safe_requests WHERE guild=? AND closed IS NULL').get(guild),
            'Close active spaces before changing configuration.');
          const c = { guild };
          for (const key of ['access', 'listener', 'moderator']) c[key] = i.options.getRole(key, true).id;
          for (const key of ['parent', 'notices', 'panel']) c[key] = i.options.getChannel(key, true).id;
          const { board } = await validate(i.guild, c);
          const community = i.options.getChannel('community');
          check(can(board, i.guild.members.me, P.PinMessages), 'Give Marvin Pin Messages in the panel channel.');
          if (community) check(community.guildId === guild && community.type === ChannelType.GuildText &&
            ![c.parent, c.notices, c.panel].includes(community.id) &&
            can(community, i.guild.roles.cache.get(c.access), ...read, P.SendMessages),
            'Choose a separate community text channel where the access role can read and post.');
          const msg = await board.send(panel(community?.id));
          try { await msg.pin(); } catch {
            await msg.delete().catch(() => {});
            throw new SafeError('Could not pin the panel. Check Pin Messages and the channel pin limit.');
          }
          this.db.prepare('INSERT OR REPLACE INTO safe_config VALUES (?,?,?,?,?,?,?,?)')
            .run(guild, c.access, c.listener, c.moderator, c.parent, c.notices, c.panel, msg.id);
          if (config?.listener !== c.listener) this.db.prepare('DELETE FROM safe_available WHERE guild=?').run(guild);
          if (config) await i.guild.channels.fetch(config.panel).then(ch => ch.messages.unpin(config.message)).catch(() => {});
          try { await this.pinDesk(i.guild, c); } catch {
            return await reply('Safe Space panel pinned. Could not pin Listener settings. Check Pin Messages in the notices channel and restart Marvin.');
          }
          return await reply('Safe Space and Listener settings pinned. Moderators: check /safe-space queue for private requests.');
        }
        check(config, 'Ask an administrator to configure Safe Space first.');
        const mod = has(actor, config.moderator);
        if (action === 'desk' || (i.commandName === 'safe-space' && i.options.getSubcommand() === 'availability')) {
          check(has(actor, config.listener), 'The Listener role is required.');
          if (action === 'desk') {
            check(i.channelId === config.notices && ['on','off','status'].includes(id) &&
              this.db.prepare('SELECT 1 FROM safe_desk WHERE guild=? AND channel=? AND message=?').get(guild, i.channelId, i.message.id), 'These settings are outdated. Use the pinned Listener settings in the current Listener desk.');
            if (id === 'status') return await reply(this.db.prepare('SELECT 1 FROM safe_available WHERE guild=? AND user=?').get(guild, user)
              ? 'You’re available for new requests.' : 'You’re unavailable for new requests.');
          }
          const on = action === 'desk' ? id === 'on' : i.options.getBoolean('available', true);
          this.db.prepare(on ? 'INSERT OR IGNORE INTO safe_available VALUES (?,?)' : 'DELETE FROM safe_available WHERE guild=? AND user=?').run(guild, user);
          return await reply(on ? 'Available for new requests.' : 'Unavailable. Existing spaces are unchanged.');
        }
        if (action === 'submit') {
          check(config && i.channelId === config.panel && i.message?.id === config.message, 'This panel is outdated. Use the latest pinned Safe Space panel.');
          check(has(actor, config.access), 'You need the Safe Space access role. Ask staff how to opt in.');
          return await this.create(i, config, actor);
        }
        if (i.commandName === 'safe-space' && i.options.getSubcommand() === 'accept') {
          action = 'join';
          id = i.options.getString('id', true).trim();
        } else if (i.commandName === 'safe-space') {
          check(mod, 'Only the configured moderators can open the queue.');
          const jobs = this.db.prepare("SELECT * FROM safe_requests WHERE guild=? AND (preference='mods' OR assistance=1) AND status='open' LIMIT 20").all(guild);
          return await i.editReply({ content: 'Private moderator queue (up to 20).',
            components: jobs.length ? [row({ type: 3, custom_id: 'safe:moderate', options: jobs.map(j => ({
              label: j.id + (j.assistance ? ' • Assistance' : ' • Moderators only'), value: j.id,
              description: [j.support, j.warning].filter(Boolean).join(' • ').slice(0, 100),
            })) })] : [] });
        }
        const j = this.db.prepare('SELECT * FROM safe_requests WHERE guild=? AND ' +
          (action === 'moderate' ? 'id=?' : action === 'join' ? 'id=?' : 'thread=?'))
          .get(guild, action === 'moderate' ? i.values[0] : action === 'join' ? id : i.channelId);
        const inviteError = i.commandName === 'safe-space'
          ? 'No active invitation matches your account and this ID. Check the ID and server in your DM.'
          : 'This invitation is no longer active. Check the Listener desk for a current request.';
        check(j && !j.closed && j.thread, action === 'join' ? inviteError : 'This space is closed or no longer exists. Use the pinned panel to request a new space.');
        if (action === 'join') {
          check(j.requester !== user, 'You can’t join your own request as a Listener.');
          check(!JSON.parse(j.participants).includes(user), 'You already joined this space. Open it in the listening room.');
          check(j.preference === 'any'
            ? String(j.generation) === version && i.channelId === config.notices && i.message?.id === j.notice
            : j.preference === user && i.commandName === 'safe-space', inviteError);
        }
        if (action === 'moderate') check(mod, 'Only configured moderators can respond to the queue.');
        const owner = j.requester === user;
        const people = JSON.parse(j.participants);
        check(owner || mod || people.includes(user) || action === 'join', 'Only participants and moderators can use these controls.');
        const thread = await i.guild.channels.fetch(j.thread, { force: true });
        check(thread?.type === ChannelType.PrivateThread && thread.parentId === config.parent && thread.guildId === guild && thread.invitable === false,
          'Check the private thread parent and disable member invitations.');
        if (action === 'close' || action === 'lock' || j.status === 'closing') {
          check((owner && action === 'close') || (mod && ['close','lock'].includes(action)),
            j.status === 'closing' ? 'This space is closing.' : action === 'lock' ? 'Only moderators can lock a space.' : 'Only the requester or a moderator can close this space.');
          this.update(j, "status='closing', preference=NULL, warning=NULL, support=NULL, assistance=0");
          await thread.edit({ locked: true, archived: true });
          if (j.notice) await i.guild.channels.fetch(config.notices).then(ch => ch.messages.delete(j.notice)).catch(() => {});
          this.update(j, "status='closed', closed=?, participants='[]', notice=NULL", new Date().toISOString());
          return await reply('Locked and archived, not deleted.');
        }
        check(!thread.locked, 'This space is locked. Ask a moderator for help.');
        check(j.status === 'open' || (j.status === 'joining' && ['remove','drop'].includes(action)), 'A Listener is joining. Try again shortly.');
        if (action === 'moderate') {
          check(!owner, 'You can’t respond to your own request as a moderator.');
          check(j.preference === 'mods' || j.assistance, 'This request is no longer in the queue. Refresh with /safe-space queue.');
          check(can(thread, actor, ...speak), 'You need access to read and post in this thread. Ask an administrator.');
          await thread.members.add(user);
          this.update(j, "assistance=0, preference=CASE WHEN preference='mods' THEN NULL ELSE preference END, warning=CASE WHEN preference='mods' THEN NULL ELSE warning END, support=CASE WHEN preference='mods' THEN NULL ELSE support END");
          return await reply(thread.url);
        }
        if (action === 'join') {
          const { parent } = await validate(i.guild, config);
          check(has(actor, config.listener), 'You need the Listener role to join.');
          check(this.db.prepare('SELECT 1 FROM safe_available WHERE guild=? AND user=?').get(guild, user),
            'Choose Available in the pinned Listener settings, then press Join Request again.');
          check(can(parent, actor, P.ViewChannel), 'You can’t view the listening room. Ask staff for access.');
          check(can(parent, actor, P.ReadMessageHistory), 'You need Read Message History in the listening room. Ask staff for help.');
          check(can(parent, actor, P.SendMessagesInThreads), 'You need Send Messages in Threads in the listening room. Ask staff for help.');
          check(actor.guild?.ownerId === user || !can(parent, actor, P.ManageThreads), 'Your Manage Threads permission gives you access to all private threads. Only the server owner is exempt from this Listener restriction.');
          check(!thread.archived, 'Have a moderator reopen the inactive thread first.');
          const claim = this.db.prepare("UPDATE safe_requests SET status='joining',participants=? WHERE id=? AND status='open' AND generation=? AND preference IS NOT NULL")
            .run(JSON.stringify([...people, user]), j.id, j.generation);
          check(claim.changes, 'Another Listener claimed this invitation. Check the desk for other requests.');
          try {
            await thread.members.add(user);
          } catch (error) {
            // Never reopen an ambiguous claim until Discord confirms removal.
            await thread.members.remove(user).catch(e => { if (e.code !== 10007) throw e; });
            this.update(j, "status='open', participants=?", j.participants);
            throw error;
          }
          this.update(j, "status='open', preference=NULL, support=NULL, warning=NULL, notice=NULL");
          if (i.message) await i.message.edit({ content: 'Request ' + j.id + ' • Accepted', components: [] }).catch(() => {});
          return await reply(thread.url);
        }
        const pending = j.preference === 'mods' ? 'Your moderator request is pending. No Listener has been invited.'
          : j.preference === 'any' ? 'You’re already waiting for an available Listener. Once someone joins, you can request another.'
          : 'You’re waiting for the specific Listener you invited. No one else has been invited.';
        if (action === 'another') {
          check(owner, 'Only the person who opened this space can invite another Listener.');
          check(has(actor, config.access), 'You need the Safe Space access role. Ask staff to check your roles.');
          if (j.preference) return await reply(pending);
          check(people.length < 25, 'This space already has 25 Listeners.');
          const { notices } = await validate(i.guild, config);
          this.update(j, "generation=generation+1, preference='any', support=?, notice=NULL", 'Additional support');
          try { await this.notify(notices, this.get(j.id)); } catch (error) {
            this.update(j, 'preference=NULL, support=NULL');
            throw error;
          }
          return await reply('One additional Listener may join and see earlier messages.');
        }
        if (action === 'help') {
          check(people.includes(user), 'Only a Listener who joined this space can use this button. You can contact staff directly.');
          this.update(j, 'assistance=1');
          await i.guild.channels.fetch(config.notices).then(ch => ch.send({ content: 'Moderator assistance requested. Check /safe-space queue.', allowedMentions: quiet })).catch(() => {});
          return await reply('Flagged in /safe-space queue. Moderators must check the queue; this is not an emergency service.');
        }
        if (action === 'remove') {
          check(owner || mod, 'Only the requester or a moderator can remove a Listener.');
          check(people.length, 'No Listener has joined to remove.' + (owner && j.preference ? ' ' + pending : ''));
          return await i.editReply({ components: [row({ type: 3, custom_id: 'safe:drop', options: people.slice(0, 25).map(value => ({
            label: i.guild.members.cache.get(value)?.displayName ?? value, value,
          })) })] });
        }
        check(action === 'leave' || (action === 'drop' && (owner || mod)), 'Only the requester or a moderator can remove someone else.');
        const target = action === 'leave' ? user : i.values[0];
        check(people.includes(target), 'This Listener is not in the space. Only joined Listeners can leave; requesters can use Close Safe Space.');
        await thread.members.remove(target).catch(e => { if (e.code !== 10007) throw e; });
        if (j.notice) await i.guild.channels.fetch(config.notices).then(ch => ch.messages.delete(j.notice)).catch(() => {});
        this.update(j, "participants=?, status='open', preference=NULL, warning=NULL, support=NULL, notice=NULL", JSON.stringify(people.filter(x => x !== target)));
        return await reply('Listener removed. Prior messages remain in Discord.');
      } finally {
        this.busy.delete(guild);
      }
    } catch (error) {
      const content = error instanceof SafeError ? error.message :
        'Discord could not complete this step. Check channel access, Manage Threads, private thread creation, and thread sending permissions. Ask a moderator to check the thread before retrying.';
      if (i.deferred) await i.editReply({ content }).catch(() => {});
      else if (!i.replied) await i.reply({ content, ...privateReply }).catch(() => {});
    }
  }

  get(id) {
    return this.db.prepare('SELECT * FROM safe_requests WHERE id=?').get(id);
  }

  update(j, fields, ...args) {
    this.db.prepare('UPDATE safe_requests SET ' + fields + ' WHERE id=? AND guild=?').run(...args, j.id, j.guild);
  }

  eligible(person, c, parent) {
    return !person.user.bot && has(person, c.listener) && can(parent, person, ...speak) &&
      (person.guild?.ownerId === person.id || !can(parent, person, P.ManageThreads)) &&
      this.db.prepare('SELECT 1 FROM safe_available WHERE guild=? AND user=?').get(c.guild, person.id);
  }

  async notify(notices, j) {
    const message = await notices.send({
      content: ['Support request ' + j.id, j.support, j.warning && 'Warnings: ' + j.warning].filter(Boolean).join('\n'),
      components: [row(button('join:' + j.id + ':' + j.generation, 'Join Request', 1))],
      allowedMentions: quiet,
    });
    this.update(j, 'notice=?', message.id);
  }

  async create(i, c, actor) {
    const { parent, notices } = await validate(i.guild, c);
    check(can(parent, actor, ...speak), 'Ask staff for access to the Safe Space parent and permission to speak in threads.');
    const kind = i.fields.getStringSelectValues('support')[0];
    const choice = i.fields.getStringSelectValues('preference')[0];
    const warnings = i.fields.getStringSelectValues('warnings') ?? [];
    const labels = form.components[3].component.options.map(o => o.value);
    check(support.includes(kind) && preferences.includes(choice) && warnings.every(w => labels.includes(w)), 'This form has outdated choices. Open a new form from the pinned panel.');
    const target = i.fields.getSelectedUsers('target')?.first()?.id;
    const pref = choice === preferences[2] ? 'mods' : choice === preferences[0] ? 'any' : target;
    check(pref && pref !== actor.id, 'Select another Listener for a specific request.');
    if (pref !== 'any' && pref !== 'mods')
      check(this.eligible(await member(i.guild, pref), c, parent), 'That Listener is not available. Choose another or try again later.');
    const prior = this.db.prepare('SELECT thread FROM safe_requests WHERE guild=? AND requester=? AND closed IS NULL').get(c.guild, actor.id);
    if (prior) return i.editReply('You already have a space. Ask staff if you need help: https://discord.com/channels/' + c.guild + '/' + prior.thread);
    const id = randomUUID().slice(0, 12);
    const thread = await parent.threads.create({ name: 'Space ' + id, type: ChannelType.PrivateThread, invitable: false });
    try {
      check(thread.type === ChannelType.PrivateThread && thread.invitable === false);
      this.db.prepare(`INSERT INTO safe_requests (id,guild,thread,requester,status,created,preference,support,warning)
        VALUES (?,?,?,?,'open',?,?,?,?)`).run(id, c.guild, thread.id, actor.id, new Date().toISOString(), pref, kind, warnings.join(', '));
      await thread.send({ ...controls, content: controls.content + '\nRequested support: **' + kind + '**' });
      await thread.members.add(actor.id);
      const j = this.get(id);
      if (pref === 'any') await this.notify(notices, j);
      else if (pref === 'mods') await notices.send({ content: 'Moderator attention requested. Check /safe-space queue.', allowedMentions: quiet });
      else {
        const listener = await member(i.guild, pref);
        check(this.eligible(listener, c, parent), 'Listener no longer available.');
        await listener.send({ content: ['Private support request ' + id, kind, warnings.join(', '),
          'Accept in the server using /safe-space accept with ID ' + id].filter(Boolean).join('\n'), allowedMentions: quiet });

      }
    } catch (error) {
      await thread.edit({ locked: true, archived: true });
      this.db.prepare('DELETE FROM safe_requests WHERE guild=? AND id=?').run(c.guild, id);
      throw new SafeError('Could not invite or notify the selected people. Check permissions or closed DMs and try again. The empty space was archived.');
    }
    return i.editReply('Your private space: ' + thread.url + ' — please wait for someone to join.');
  }
}
