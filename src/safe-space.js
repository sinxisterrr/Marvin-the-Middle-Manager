import { randomUUID } from 'node:crypto';
import { ChannelType, MessageFlags, PermissionFlagsBits as P } from 'discord.js';

const privateReply = { flags: MessageFlags.Ephemeral };
const quiet = { parse: [] };
const handbook = {
  title: '📖 Listener Handbook', color: 0x9574bd,
  description: 'You’re here to listen, not to fix everything. A good first question is “Would you like me to just listen, or would ideas help?”',
  fields: [
    { name: '🌿 Before you join', value: 'Check the support request and content warnings. If you know the person and there’s tension, or you don’t have the energy today, it’s okay to pass.' },
    { name: '💜 Let them lead', value: 'Listen without judgment. Ask before giving advice. Don’t press for details, diagnose, or move the conversation into DMs.' },
    { name: '🔒 Respect their privacy', value: 'Don’t share screenshots or repeat their story. Don’t promise secrecy: new participants can read earlier messages, and administrators and people with Manage Threads can access the space.' },
    { name: '🛡️ When to ask for help', value: 'If someone discloses abuse, mentions self-harm, crosses a boundary or needs more help than you can give, tap **Request moderator assistance** in the thread. Share only what staff need to help.' },
    { name: 'If someone is in immediate danger', value: 'Encourage them to contact local emergency services and someone nearby they trust. Don’t wait for a Discord response. Moderators aren’t emergency responders.' },
    { name: '🫂 Stepping away', value: '“I need to step away now. Would you like help requesting another Listener?” Use **Leave Safe Space** to leave. Switching to **Unavailable** in **My Tools** only pauses new requests.' },
  ],
  footer: { text: 'Safe Space • Your boundaries matter, too.' },
};
const pingModes = new Map([['off','Off'], ['help','Assistance only'], ['all','All moderator requests']]);
function pingPanel(mode) {
  return { allowedMentions: quiet, embeds: [{ title: '🛡️ Moderator role pings', color: 0x9574bd,
    description: '**Current setting: ' + pingModes.get(mode) + '**\nStaff alerts always appear here. Administrators choose when to ping the configured moderator roles.\n\n**Assistance only** · Help requested inside a space.\n**All moderator requests** · Also includes new moderator-only spaces and new Listener applications.' }],
    components: [row(...Array.from(pingModes, ([key, label]) => button('pings:' + key, label, key === mode ? 3 : 2)))] };
}
const waiting = "FROM safe_requests WHERE guild=? AND closed IS NULL AND status='open' AND (preference='mods' OR assistance=1)";
const button = (action, label, style = 2) => ({ type: 2, custom_id: 'safe:' + action, label, style });
const row = (...components) => ({ type: 1, components });
// Older spaces store one DM target in preference. Keep its original button valid.
function invitations(j) {
  const invites = JSON.parse(j.invites);
  if (j.preference && !['any','mods'].includes(j.preference)) invites[j.preference] = String(j.generation);
  return invites;
}
function roster(j) {
  const lines = JSON.parse(j.participants).map(id => '🟢 <@' + id + '> · Joined');
  for (const id of Object.keys(invitations(j))) lines.push('🟡 <@' + id + '> · Invited');
  if (j.preference === 'any') lines.push('📬 Open request · Waiting for a volunteer');
  return { name: '💜 Listeners', value: lines.join('\n') || 'No Listeners joined or invited.' };
}
function panel(community) {
  const components = [
    { type: 10, content: '## 🫂 A space for you\nYou don’t need to explain what happened. Choose what feels right today.\n\n**Private space** — Marvin invites you into a private thread. Administrators and people with Manage Threads can also see it. Archiving doesn’t delete it.\n\n**Open requests show your name**, support choice and optional warning labels to everyone in the Listener desk before anyone joins. A specific invitation goes by DM. Moderator-only details stay in the staff queue.' },
    { type: 14, divider: true, spacing: 1 },
    row(button('request', '🔒 Request a private space', 1)),
  ];
  if (community) components.push(row(button('community:' + community, '💬 Start a community discussion')));
  return { flags: MessageFlags.IsComponentsV2, allowedMentions: quiet,
    components: [{ type: 17, accent_color: 0x9574bd, components }] };
}
const support = ['Just listening', 'Advice welcome', 'Comfort or reassurance', 'Unsure'];
const namedRequest = 'Any available Listener — show my name to everyone in the Listener desk';
const preferences = [namedRequest, 'A specific Listener', 'Moderation team only'];
const requestStyles = new Map([
  ['Just listening', ['🎧', 0x568bd4]], ['Advice welcome', ['💡', 0xe4a34d]],
  ['Comfort or reassurance', ['💜', 0x9873cd]], ['Unsure', ['🌱', 0x469a89]],
  ['Additional support', ['🫂', 0xd67999]],
]);
const select = (custom_id, labels) => ({ type: 3, custom_id, options: labels.map(label => ({ label, value: label })) });
const field = (label, component) => ({ type: 18, label, component });
const form = {
  custom_id: 'safe:submit', title: 'Request a private space',
  components: [
    field('What kind of support would you like?', select('support', support)),
    field('Who would you like to invite?', select('preference', preferences)),
    field('Optional warnings — labels only, no details', { type: 3, custom_id: 'warnings', required: false, min_values: 0, max_values: 5,
      options: ['Grief', 'Family', 'Relationships', 'Violence', 'Abuse', 'Mental health', 'Self-harm', 'Substance use', 'Discrimination', 'Other'].map(label => ({ label, value: label })) }),
  ],
};
const controls = {
  allowedMentions: quiet,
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
const isModerator = (person, config) => config.moderator.split(',').some(role => has(person, role));
const allowedThreadAccess = (person, config, parent) =>
  person.guild?.ownerId === person.id || isModerator(person, config) || !can(parent, person, P.ManageThreads);
const member = (g, user) => g.members.fetch({ user, force: true });
const read = [P.ViewChannel, P.ReadMessageHistory];
const speak = [...read, P.SendMessagesInThreads];

export async function validate(g, c) {
  const [parent, notices, board] = await Promise.all([c.parent, c.notices, c.panel].map(id => g.channels.fetch(id, { force: true })));
  check(new Set([c.parent, c.notices, c.panel]).size === 3 &&
    [parent, notices, board].every(ch => ch?.guildId === g.id && ch.type === ChannelType.GuildText),
    'Choose three distinct regular text channels in this server.');
  const roles = await g.roles.fetch();
  const mods = c.moderator.split(',');
  const ids = [c.access, c.listener, ...mods];
  check(new Set(ids).size === ids.length && ids.every(id => id !== g.id && roles.has(id)), 'Choose distinct roles. You cannot use @everyone.');
  const me = await g.members.fetchMe({ force: true });
  check(can(parent, me, ...speak, P.CreatePrivateThreads, P.ManageThreads, P.SendMessages) &&
    [notices, board].every(ch => can(ch, me, ...read, P.SendMessages)),
    'Marvin needs View Channel, Read Message History and Send Messages in all three channels, plus Create Private Threads, Manage Threads and Send Messages in Threads on the parent.');
  check(can(board, roles.get(c.access), ...read) && ids.every(id => can(parent, roles.get(id), ...speak)),
    'Give access members panel access and all three roles View Channel, Read Message History and Send Messages in Threads on the parent.');
  check(ids.slice(1).every(id => can(notices, roles.get(id), ...read)),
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
        check(role.id === c.listener || mods.includes(role.id),
          label + ' can view <#' + channel.id + '>. Only Listeners and moderators should see notices.');
      } else {
        check(mods.includes(role.id) || !can(channel, role, P.ManageThreads),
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
    this.pickers = new Map();
  }

  async staffChannel(guild, c, id) {
    check(![c.panel, c.parent, c.notices].includes(id), 'Choose a separate staff-only channel.');
    const ch = await guild.channels.fetch(id, { force: true });
    check(ch?.guildId === guild.id && ch.type === ChannelType.GuildText, 'Choose a staff-only text channel here.');
    const roles = await guild.roles.fetch();
    const me = await guild.members.fetchMe({ force: true });
    const mods = c.moderator.split(',');
    check(ch.permissionOverwrites.cache.get(guild.id)?.deny.has(P.ViewChannel), 'Set View Channel to Deny for @everyone in the staff channel.');
    for (const entry of ch.permissionOverwrites.cache.values()) {
      if (!entry.allow.has(P.ViewChannel)) continue;
      if (entry.type === 1) {
        check(entry.id === me.id, 'Use moderator roles instead of individual staff channel access grants.');
        continue;
      }
      const role = roles.get(entry.id);
      check(mods.includes(entry.id) || role?.permissions.has(P.Administrator) || role?.tags?.botId === me.id,
        'Only configured moderator roles and Marvin should have View Channel here. Check <@&' + entry.id + '>.');
    }
    check(mods.some(key => roles.has(key) && can(ch, roles.get(key), ...read)), 'Give a configured moderator role access to read this channel.');
    check(can(ch, me, P.ViewChannel, P.SendMessages), 'Marvin needs View Channel and Send Messages here.');
    return ch;
  }

  async pinStaff(guild, c) {
    const dest = this.db.prepare('SELECT channel FROM safe_alerts WHERE guild=?').get(c.guild);
    if (!dest) return;
    const ch = await this.staffChannel(guild, c, dest.channel);
    const old = this.db.prepare('SELECT * FROM safe_ping_panel WHERE guild=? AND channel=?').get(c.guild, dest.channel);
    let msg;
    if (old) {
      try { msg = await ch.messages.fetch({ message: old.message, force: true }); }
      catch (error) { if (error.code !== 10008) throw error; }
    }
    if (!msg) {
      const mode = old?.mode ?? 'off';
      msg = await ch.send(pingPanel(mode));
      this.db.prepare('INSERT OR REPLACE INTO safe_ping_panel VALUES (?,?,?,?)').run(c.guild, dest.channel, msg.id, mode);
    }
    if (old && msg.embeds?.[0]?.description?.endsWith('new moderator-only spaces.')) await msg.edit(pingPanel(old.mode));
    if (!msg.pinned) await msg.pin();
  }

  async alertStaff(guild, c, assistance = false) {
    const dest = this.db.prepare('SELECT channel FROM safe_alerts WHERE guild=?').get(c.guild);
    if (!dest) return 'Staff must check the queue; alerts are off.';
    try {
      const ch = await this.staffChannel(guild, c, dest.channel);
      const mode = this.db.prepare('SELECT mode FROM safe_ping_panel WHERE guild=? AND channel=?').get(c.guild, dest.channel)?.mode;
      const roles = mode === 'all' || (mode === 'help' && assistance) ? c.moderator.split(',') : [];
      await ch.send({ content: [...roles.map(id => '<@&' + id + '>'), '🛡️ **Safe Space** · A request is waiting for a moderator.'].join(' '),
        components: [row(button('staffQueue', 'Open Moderator Queue', 1))], allowedMentions: { parse: [], roles } });
      return 'An alert was posted in the staff channel.';
    } catch {
      console.warn('Safe Space alert failed; check staff channel permissions for guild', c.guild);
      return 'Staff alert not confirmed. Your request is still in the queue.';
    }
  }

  async threadDeleted(guild, thread) {
    const request = this.db.prepare('SELECT id, notice FROM safe_requests WHERE guild=? AND thread=? AND closed IS NULL').get(guild.id, thread);
    if (!request) return;
    this.db.prepare(`UPDATE safe_requests SET status='closed', closed=?, participants='[]',
      preference=NULL, invites='{}', support=NULL, warning=NULL, assistance=0, notice=NULL WHERE guild=? AND id=?`)
      .run(new Date().toISOString(), guild.id, request.id);
    const config = this.db.prepare('SELECT notices FROM safe_config WHERE guild=?').get(guild.id);
    if (request.notice && config) {
      await guild.channels.fetch(config.notices).then(ch => ch.messages.delete(request.notice)).catch(() => {});
    }
  }

  async stillExists(guild, thread) {
    try {
      await guild.channels.fetch(thread, { force: true });
      return true;
    } catch (error) {
      // Only Unknown Channel confirms deletion. Missing Access and outages do not.
      if (error.code !== 10003) return true;
      await this.threadDeleted(guild, thread);
      return false;
    }
  }

  async reconcile(guild) {
    const rows = this.db.prepare('SELECT thread FROM safe_requests WHERE guild=? AND closed IS NULL').all(guild.id);
    for (let n = 0; n < rows.length; n += 5)
      await Promise.all(rows.slice(n,n+5).map(r => this.stillExists(guild,r.thread)));
  }

  async restoreDesks(client) {
    for (const c of this.db.prepare('SELECT * FROM safe_config').all()) {
      const guild = client.guilds.cache.get(c.guild);
      if (guild) await this.reconcile(guild);
      if (guild) await this.pinStaff(guild, c).catch(() => console.warn('Check staff desk pin permissions for guild', c.guild));
      if (guild) await this.pinDesk(guild, c).catch(() => console.warn('Check Listener desk pin permissions for guild', c.guild));
      if (guild) await this.refreshPanel(guild, c).catch(() => console.warn('Could not refresh Safe Space panel for guild', c.guild));
    }
  }

  async refreshPanel(guild, c) {
    const board = await guild.channels.fetch(c.panel);
    const msg = await board.messages.fetch(c.message);
    const parts = msg.components[0]?.toJSON().components;
    if (!/but not your name|Your name stays off/.test(parts?.[0]?.content)) return;
    const community = parts.flatMap(part => part.components ?? [])
      .find(item => item.custom_id?.startsWith('safe:community:'))?.custom_id.split(':')[2];
    await msg.edit(panel(community));
  }

  async pinDesk(guild, c) {
    const desk = await guild.channels.fetch(c.notices);
    const old = this.db.prepare('SELECT * FROM safe_desk WHERE guild=?').get(c.guild);
    let msg;
    if (old?.channel === desk.id) {
      try { msg = await desk.messages.fetch({ message: old.message, force: true }); }
      catch (error) { if (error.code !== 10008) throw error; }
    }
    const settings = {
        embeds: [{
          title: '💜 Listener settings',
          color: 0x9574bd,
          description: 'Open **My Tools** below. Only you can see your controls.',
          fields: [
            { name: '🌿 Set your availability', value: 'Tap your status to switch between **Available** and **Unavailable**. Taking a break won’t remove you from existing spaces.' },
            { name: '💬 Answer a request', value: 'When you’re available, read the notice and tap **Join Request** if you feel comfortable helping.' },
            { name: '🛡️ Moderators', value: 'Open **My Tools** to check open spaces, the moderator queue and any Listener applications.' },
          ],
          footer: { text: 'Safe Space • It’s okay to take a break, too.' },
        }],
        components: [row(button('desk:tools', 'My Tools', 1), button('desk:handbook', '📖 Listener Handbook'))],
        allowedMentions: quiet,
    };
    if (!msg) {
      msg = await desk.send(settings);
      this.db.prepare('INSERT OR REPLACE INTO safe_desk VALUES (?,?,?)').run(c.guild, desk.id, msg.id);
    } else if (msg.edit && (msg.content || msg.embeds?.[0]?.title !== settings.embeds[0].title ||
        !msg.components?.[0]?.components?.some(b => (b.customId ?? b.custom_id) === 'safe:desk:handbook'))) {
      await msg.edit({ ...settings, content: null });
    }
    if (!msg.pinned) await msg.pin();
  }

  tools(c, actor, mod, showQueue = false, content = null) {
    const listener = has(actor, c.listener);
    const on = listener && this.db.prepare('SELECT 1 FROM safe_available WHERE guild=? AND user=?').get(c.guild, actor.id);
    const count = mod ? this.db.prepare('SELECT COUNT(*) AS n ' + waiting).get(c.guild).n : 0;
    const buttons = [];
    if (listener) buttons.push(on ? button('toggle:off', 'Available', 3) : button('toggle:on', 'Unavailable', 4));
    if (mod) buttons.push(button('spaces:0', 'Open spaces', 1), button('queue', 'Moderator Queue (' + count + ')', count ? 1 : 2));
    const components = [row(...buttons)];
    if (mod && this.applications?.config(c.guild)) {
      const total = this.applications.pending(c.guild).length;
      components.push(row(button('applications:0', 'Listener Applications (' + total + ')', total ? 1 : 2)));
    }
    const lines = [];
    if (listener) lines.push('**Listener availability**\nTap your current status to switch it. Going unavailable won’t remove you from existing spaces.');
    if (mod) lines.push('**Moderation**\nOpen spaces lists all active threads. Tap Moderator Queue to refresh waiting requests.');
    if (mod && showQueue) {
      lines.push(count ? 'Select a request below to join it. Oldest first, up to 20 at a time.' : 'No requests are waiting.');
      if (count) components.push(this.queueMenu(c.guild));
    }
    return { content, allowedMentions: quiet, components, embeds: [{ title: '💜 My Tools', description: lines.join('\n\n'),
      color: listener ? (on ? 0x469a89 : 0xc44955) : 0x9574bd }] };
  }

  queueMenu(guild) {
    const jobs = this.db.prepare('SELECT * ' + waiting + ' ORDER BY created, id LIMIT 20').all(guild);
    return row({ type: 3, custom_id: 'safe:moderate', placeholder: 'Choose a request to join', options: jobs.map(j => ({
      label: j.id + (j.assistance ? ' • Assistance' : ' • Moderators only'), value: j.id,
      description: [j.support, j.warning].filter(Boolean).join(' • ').slice(0, 100) || 'Moderator assistance requested',
    })) });
  }

  async handle(i) {
    try {
      const user = i.user.id;
      let [, action, id, version, inviteGeneration = '0'] = (i.customId ?? '').split(':');
      const direct = !i.inGuild() && ['acceptInvite', 'declineInvite'].includes(action);
      check(i.inGuild() || direct, 'Use Safe Space inside your server.');
      const decline = direct && action === 'declineInvite';
      const guild = direct ? version : i.guildId;
      if (direct) action = 'join';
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
      const updating = ['toggle','queue','moderate'].includes(action) && i.message?.flags?.has(MessageFlags.Ephemeral);
      if (updating) await i.deferUpdate();
      else await i.deferReply(privateReply);
      // One process owns this SQLite connection. Serialize configuration, consent and Discord writes per guild.
      check(!this.busy.has(guild), 'Another Safe Space change is in progress. Please try again shortly.');
      this.busy.add(guild);
      try {
        const server = direct ? await i.client.guilds.fetch(guild) : i.guild;
        const actor = await member(server, user);
        check(!actor.user.bot, 'Bot accounts cannot use Safe Space.');
        const reply = content => i.editReply({ content, allowedMentions: quiet });
        if (i.commandName === 'safe-space-admin') {
          check(actor.permissions.has(P.Administrator), 'Only administrators can configure Safe Space.');
          if (i.options.getSubcommand() === 'applications') {
            check(config, 'Configure Safe Space first.');
            return await reply(await this.applications.configure(i, config));
          }
          if (i.options.getSubcommand() === 'alerts') {
            check(config, 'Open /marvin → Safe Space → Full setup first.');
            const channel = i.options.getChannel('channel');
            if (!channel) {
              this.db.prepare('DELETE FROM safe_alerts WHERE guild=?').run(guild);
              this.db.prepare('DELETE FROM safe_ping_panel WHERE guild=?').run(guild);
              return await reply('Staff alerts disabled. The private moderator queue remains active.');
            }
            await this.staffChannel(i.guild, config, channel.id);
            this.db.prepare('INSERT OR REPLACE INTO safe_alerts VALUES (?,?)').run(guild, channel.id);
            try { await this.pinStaff(i.guild, config); } catch {
              return await reply('Staff alerts enabled. Check Pin Messages and Embed Links here, then open Staff alerts again to restore the settings pin.');
            }
            return await reply('New moderator requests will alert <#' + channel.id + '> without names or request details.');
          }
          if (i.options.getSubcommand() === 'moderators') {
            check(config, 'Open /marvin → Safe Space → Full setup first.');
            const roles = [1,2,3,4].map(n => i.options.getRole('role' + n)?.id).filter(Boolean);
            const moderator = roles.join(',');
            check(!roles.includes(this.applications?.config(guild)?.applicant), 'The Applicant role cannot be a moderator role.');
            await validate(i.guild, { ...config, moderator });
            const alert = this.db.prepare('SELECT channel FROM safe_alerts WHERE guild=?').get(guild);
            if (alert) await this.staffChannel(i.guild, { ...config, moderator }, alert.channel);
            this.db.prepare('UPDATE safe_config SET moderator=? WHERE guild=?').run(moderator, guild);
            return await reply('Safe Space moderator roles: ' + roles.map(id => '<@&' + id + '>').join(', '));
          }
          check(!this.db.prepare('SELECT 1 FROM safe_requests WHERE guild=? AND closed IS NULL').get(guild),
            'Close active spaces before changing configuration.');
          const c = { guild };
          for (const key of ['access', 'listener', 'moderator']) c[key] = i.options.getRole(key, true).id;
          c.moderator = [c.moderator, ...[2,3,4].map(n => i.options.getRole('moderator' + n)?.id)].filter(Boolean).join(',');
          check(![c.access,c.listener,...c.moderator.split(',')].includes(this.applications?.config(guild)?.applicant),
            'Keep the Applicant role separate from Safe Space, Listener and moderator roles.');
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
          return await reply('Safe Space and Listener settings pinned. Moderators: open My Tools → Moderator Queue for private requests.');
        }
        check(config, 'Ask an administrator to configure Safe Space first.');
        const mod = isModerator(actor, config);
        if (action === 'pings') {
          check(actor.permissions?.has(P.Administrator), 'Only administrators can change moderator role pings.');
          check(pingModes.has(id) && this.db.prepare('SELECT 1 FROM safe_ping_panel p JOIN safe_alerts a USING(guild,channel) WHERE guild=? AND channel=? AND message=?').get(guild, i.channelId, i.message.id),
            'Use the current staff settings pin.');
          const ch = await this.staffChannel(i.guild, config, i.channelId);
          if (id !== 'off') {
            const me = await i.guild.members.fetchMe({ force: true });
            check(can(ch, me, P.MentionEveryone) || config.moderator.split(',').every(key => i.guild.roles.cache.get(key)?.mentionable),
              'Marvin cannot mention all configured roles. Check his mention permission in the staff channel.');
          }
          await i.message.edit(pingPanel(id));
          this.db.prepare('UPDATE safe_ping_panel SET mode=? WHERE guild=?').run(id, guild);
          return await reply('Moderator role pings: ' + pingModes.get(id) + '.');
        }
        if (action === 'staffQueue') {
          check(mod && this.db.prepare('SELECT 1 FROM safe_alerts WHERE guild=? AND channel=?').get(guild, i.channelId),
            'Only configured moderators can open this queue from the current staff channel.');
          const menu = this.queueMenu(guild);
          const count = this.db.prepare('SELECT COUNT(*) AS n ' + waiting).get(guild).n;
          return await i.editReply({ content: count ? 'Moderator Queue (' + count + ') · Oldest 20 first' : 'No requests are waiting.',
            components: count ? [menu] : [] });
        }
        if (action === 'desk' && ['tools', 'handbook'].includes(id)) {
          check(i.channelId === config.notices && this.db.prepare('SELECT 1 FROM safe_desk WHERE guild=? AND channel=? AND message=?').get(guild, i.channelId, i.message.id),
            'Use the current pinned Listener settings.');
          const listener = has(actor, config.listener);
          check(listener || mod, 'These tools require a Listener or configured moderator role.');
          if (id === 'handbook') return await i.editReply({ embeds: [handbook], allowedMentions: quiet });
          return await i.editReply(this.tools(config, actor, mod));
        }
        if (action === 'toggle' || action === 'queue') {
          check(i.channelId === config.notices, 'Open My Tools from the current Listener desk.');
          if (action === 'toggle') {
            check(has(actor, config.listener) && ['on','off'].includes(id), 'The Listener role is required.');
            this.db.prepare(id === 'on' ? 'INSERT OR IGNORE INTO safe_available VALUES (?,?)' : 'DELETE FROM safe_available WHERE guild=? AND user=?').run(guild, user);
          } else check(mod, 'Only configured moderators can open the queue.');
          return await i.editReply(this.tools(config, actor, mod, action === 'queue'));
        }
        if (action === 'applications') {
          check(mod && i.channelId === config.notices && this.applications?.config(guild),
            'Only configured moderators can open applications in the current Listener desk.');
          return await i.editReply(this.applications.directory(guild,id));
        }
        if (action === 'spaces') {
          check(mod && i.channelId === config.notices, 'Only configured moderators can view open spaces from the Listener desk.');
          await this.reconcile(i.guild);
          const spaces = this.db.prepare("SELECT id, thread FROM safe_requests WHERE guild=? AND closed IS NULL AND status IN ('open','joining') ORDER BY created DESC, id").all(guild);
          const last = Math.max(0, Math.ceil(spaces.length / 12) - 1);
          const page = Math.min(last, Math.max(0, Number.parseInt(id, 10) || 0));
          const links = spaces.slice(page * 12, page * 12 + 12).map(s =>
            '[Space ' + s.id + '](https://discord.com/channels/' + guild + '/' + s.thread + ')');
          const buttons = [];
          if (page) buttons.push(button('spaces:' + (page - 1), 'Previous'));
          buttons.push(button('spaces:' + page, 'Refresh'));
          if (page < last) buttons.push(button('spaces:' + (page + 1), 'Next'));
          return await i.editReply({ content: links.length
            ? ['## Open spaces · ' + spaces.length, ...links, 'Page ' + (page + 1) + ' of ' + (last + 1)].join('\n')
            : 'No spaces are open right now.', components: [row(...buttons)], allowedMentions: quiet });
        }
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
        if (['submit','pick','page'].includes(action)) {
          check(i.channelId === config.panel && (action !== 'submit' || i.message?.id === config.message), 'This panel is outdated. Use the latest pinned Safe Space panel.');
          check(has(actor, config.access), 'You need the Safe Space access role. Ask staff how to opt in.');
          return await this.create(i, config, actor, action, id, version);
        }
        if (i.commandName === 'safe-space' && i.options.getSubcommand() === 'accept') {
          action = 'join';
          id = i.options.getString('id', true).trim();
        } else if (i.commandName === 'safe-space') {
          check(mod, 'Only the configured moderators can open the queue.');
          const jobs = this.db.prepare('SELECT 1 ' + waiting + ' LIMIT 1').get(guild);
          return await i.editReply({ content: 'Private moderator queue (up to 20).',
            components: jobs ? [this.queueMenu(guild)] : [] });
        }
        const j = this.db.prepare('SELECT * FROM safe_requests WHERE guild=? AND ' +
          (action === 'moderate' ? 'id=?' : action === 'join' ? 'id=?' : 'thread=?'))
          .get(guild, action === 'moderate' ? i.values[0] : action === 'join' ? id : i.channelId);
        const inviteError = i.commandName === 'safe-space'
          ? 'No active invitation matches your account and this ID. Check the ID and server in your DM.'
          : 'This invitation is no longer active. Check the Listener desk for a current request.';
        check(j && !j.closed && j.thread, action === 'join' ? inviteError : 'This space is closed or no longer exists. Use the pinned panel to request a new space.');
        const invites = invitations(j);
        const personal = direct || i.commandName === 'safe-space';
        const openDesk = j.preference === 'any';
        if (action === 'join') {
          check(j.requester !== user, 'You can’t join your own request as a Listener.');
          check(!JSON.parse(j.participants).includes(user), 'You already joined this space. Open it in the listening room.');
          check(personal
            ? Object.hasOwn(invites, user) && (!direct || invites[user] === inviteGeneration)
            : openDesk && String(j.generation) === version && i.channelId === config.notices && i.message?.id === j.notice, inviteError);
        }
        if (action === 'moderate') check(mod, 'Only configured moderators can respond to the queue.');
        const owner = j.requester === user;
        const people = JSON.parse(j.participants);
        check(owner || mod || people.includes(user) || action === 'join', 'Only participants and moderators can use these controls.');
        const thread = await server.channels.fetch(j.thread, { force: true });
        check(thread?.type === ChannelType.PrivateThread && thread.parentId === config.parent && thread.guildId === guild && thread.invitable === false,
          'Check the private thread parent and disable member invitations.');
        if (!j.welcome && i.channelId === thread.id && i.message?.id && i.message.author?.id === i.client?.user?.id &&
            i.message.embeds?.[0]?.title === '💜 Welcome to your Safe Space') {
          this.update(j, 'welcome=?', i.message.id);
          await this.refreshRoster(thread, j.id);
        }
        if (action === 'close' || action === 'lock' || j.status === 'closing') {
          check((owner && action === 'close') || (mod && ['close','lock'].includes(action)),
            j.status === 'closing' ? 'This space is closing.' : action === 'lock' ? 'Only moderators can lock a space.' : 'Only the requester or a moderator can close this space.');
          this.update(j, "status='closing', preference=NULL, invites='{}', warning=NULL, support=NULL, assistance=0");
          await thread.edit({ locked: true, archived: true });
          if (j.notice) await i.guild.channels.fetch(config.notices).then(ch => ch.messages.delete(j.notice)).catch(() => {});
          this.update(j, "status='closed', closed=?, participants='[]', notice=NULL", new Date().toISOString());
          return await reply('Locked and archived, not deleted.');
        }
        check(!thread.locked, 'This space is locked. Ask a moderator for help.');
        check(j.status === 'open' || (j.status === 'joining' && ['remove','drop'].includes(action)), 'A Listener is joining. Try again shortly.');
        if (action === 'moderate') {
          check(!owner, 'You can’t respond to your own request as a moderator.');
          check(j.preference === 'mods' || j.assistance, 'This request is no longer waiting. Open My Tools → Moderator Queue to refresh.');
          check(can(thread, actor, ...speak), 'You need access to read and post in this thread. Ask an administrator.');
          await thread.members.add(user);
          this.update(j, "assistance=0, preference=CASE WHEN preference='mods' THEN NULL ELSE preference END, warning=CASE WHEN preference='mods' THEN NULL ELSE warning END, support=CASE WHEN preference='mods' THEN NULL ELSE support END");
          if (updating && i.channelId === config.notices) return await i.editReply(this.tools(config, actor, mod, true, thread.url));
          return await i.editReply({ content: thread.url, components: [] });
        }
        if (action === 'join') {
          if (decline) {
            await thread.send({ content: '<@' + j.requester + '>', allowedMentions: { parse: [], users: [j.requester] }, embeds: [{ color: 0x9574bd,
              title: '💜 Your Listener can’t join right now',
              description: '<@' + user + '> declined. Other invitations are unchanged. You can still ask someone else.' }],
              components: [row(button('retry:' + user + ':' + j.generation, 'Request Another Listener', 1),
                button('another:' + j.id + ':' + j.generation, 'Request Any Listener'))] });
            delete invites[user];
            this.saveInvites(j, invites);
            await this.refreshRoster(thread, j.id);
            await i.message.edit({ embeds: [{ color: 0x9574bd, title: 'Invitation declined',
              description: 'The requester has been notified. Thank you for taking care of your boundaries.' }], components: [] }).catch(() => {});
            return await reply('Invitation declined. You haven’t been added to the space.');
          }
          const { parent } = await validate(server, config);
          check(has(actor, config.listener), 'You need the Listener role to join.');
          check(this.db.prepare('SELECT 1 FROM safe_available WHERE guild=? AND user=?').get(guild, user),
            'Open My Tools in the Listener desk. Tap Unavailable to switch to Available, then press Join Request again.');
          check(can(parent, actor, P.ViewChannel), 'You can’t view the listening room. Ask staff for access.');
          check(can(parent, actor, P.ReadMessageHistory), 'You need Read Message History in the listening room. Ask staff for help.');
          check(can(parent, actor, P.SendMessagesInThreads), 'You need Send Messages in Threads in the listening room. Ask staff for help.');
          check(allowedThreadAccess(actor, config, parent), 'Your Manage Threads permission gives you access to all private threads. Only the server owner and configured Safe Space moderators are exempt from this Listener restriction.');
          check(!thread.archived, 'Have a moderator reopen the inactive thread first.');
          check(people.length < 25, 'This space is full.');
          const claim = this.db.prepare("UPDATE safe_requests SET status='joining',participants=? WHERE id=? AND status='open' AND generation=?")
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
          delete invites[user];
          const keepDesk = personal && openDesk;
          this.update(j, "status='open', invites=?, preference=?, support=NULL, warning=NULL, notice=?",
            JSON.stringify(invites), keepDesk ? 'any' : null, keepDesk ? j.notice : null);
          await this.refreshRoster(thread, j.id);
          if (i.message) await i.message.edit({ content: null, embeds: [{ color: 0x469a89, title: '✓ Invitation accepted',
            description: '**Listeners at acceptance:** ' + (people.length + 1), footer: { text: 'Request ' + j.id } }],
            allowedMentions: quiet, components: [] }).catch(() => {});
          return await reply(thread.url);
        }
        const pending = j.preference === 'mods' ? 'Your moderator request is pending. No Listener has been invited.'
          : j.preference === 'any' ? 'You’re already waiting for a desk volunteer. You can still invite someone privately.'
          : 'You have pending private invitations. Open Request another Listener to manage them.';
        if (['another','confirmAnother','retry','retryPick','retryPage','cancelInvite'].includes(action)) {
          check(owner, 'Only the person who opened this space can invite another Listener.');
          if (action === 'cancelInvite') {
            const [target, token] = i.values[0].split(':');
            check(id === j.id && token, 'This menu is outdated.');
            if (target === 'any') {
              check(openDesk && token === String(j.generation), 'That desk request is no longer pending.');
              this.update(j, 'preference=NULL, notice=NULL, generation=generation+1');
              if (j.notice) await server.channels.fetch(config.notices).then(ch => ch.messages.delete(j.notice)).catch(() => {});
            } else {
              check(invites[target] === token, 'That invitation is no longer pending.');
              delete invites[target];
              this.saveInvites(j, invites);
            }
            await this.refreshRoster(thread, j.id);
            return await reply('Cancelled. Other invitations are unchanged.');
          }
          check(has(actor, config.access), 'You need the Safe Space access role. Ask staff to check your roles.');
          if (j.preference === 'mods') return await reply(pending);
          const targets = Object.keys(invites);
          if (action === 'another' && !id) {
            const options = targets.map(target => ({
              label: server.members.cache?.get(target)?.displayName || target,
              description: 'Listener ID: ' + target, value: target + ':' + invites[target],
            }));
            if (openDesk) options.push({ label: 'Open Listener desk request', value: 'any:' + j.generation });
            return await i.editReply({
              content: openDesk ? pending : null,
              embeds: [{ color: 0x9574bd, title: '💜 Request another Listener',
                description: 'Anyone who joins can read earlier messages. New invitations leave existing ones open.' +
                  (options.length ? ' Selecting a pending invitation below cancels it immediately.' : ''),
                fields: [roster(j)] }],
              components: [row(button('retry:none:' + j.generation, 'Request a Specific Listener', 1),
                { ...button('another:' + j.id + ':' + j.generation, 'Request Any Listener'), disabled: openDesk }),
                ...(options.length ? [row({ type: 3, custom_id: 'safe:cancelInvite:' + j.id, placeholder: 'Cancel a pending invitation', options })] : [])],
            });
          }
          check(people.length + targets.length + Number(openDesk) < 25, 'All 25 Listener spots are filled or reserved.');
          if (action.startsWith('retry')) {
            const draft = action === 'retry'
              ? { request: j.id, generation: version, exclude: id }
              : this.pickers.get(id);
            check(draft?.request === j.id && draft.generation === String(j.generation),
              'This selection expired. Use the latest invitation notice.');
            const { parent } = await validate(i.guild, config);
            draft.participants = [...people, ...targets];
            if (action !== 'retryPick') return await this.picker(i, config, actor, parent, draft,
              action === 'retry' ? null : id, action === 'retry' ? 0 : Number(version));
            const target = i.values[0];
            check(target && target !== user && target !== draft.exclude && !draft.participants.includes(target), 'That Listener is already invited, joined or unavailable.');
            const listener = await member(i.guild, target);
            check(this.eligible(listener, config, parent), 'That Listener is no longer available. Please choose another.');
            invites[target] = randomUUID();
            try { await this.invite(listener, i.guild, { ...j, generation: invites[target] }); }
            catch { return await reply('I couldn’t deliver that DM. No one else was contacted. Please choose another Listener.'); }
            this.saveInvites(j, invites);
            this.pickers.delete(id);
            await this.refreshRoster(thread, j.id);
            return await reply('💌 Private invitation sent to <@' + target + '>. They’ll appear here if they accept.');
          }
          if (openDesk) return await reply(pending);
          if (action === 'another' && id) check(id === j.id && version === String(j.generation), 'This invitation notice is outdated.');
          if (action === 'another') return await i.editReply({
            content: 'Everyone in the Listener desk will see your name before joining. One more Listener can join and read earlier messages. Nothing has been posted yet.',
            components: [row(button('confirmAnother:' + j.id + ':' + j.generation, 'Show my name and request a Listener', 1))],
          });
          check(id === j.id && version === String(j.generation), 'This confirmation expired. Press Request another Listener again.');
          const { notices } = await validate(i.guild, config);
          this.update(j, "generation=generation+1, invites=?, preference='any', support=?, warning=NULL, notice=NULL", JSON.stringify(invites), 'Additional support');
          try { await this.notify(notices, this.get(j.id)); } catch (error) {
            this.update(j, 'preference=NULL, support=NULL');
            throw error;
          }
          await this.refreshRoster(thread, j.id);
          return await reply('One additional Listener may join and see earlier messages.');
        }
        if (action === 'help') {
          check(owner || people.includes(user), 'Only the requester or a joined Listener can ask for help here.');
          if (j.assistance || j.preference === 'mods') return await reply('A moderator request is already waiting for this space.');
          this.update(j, 'assistance=1');
          return await reply('Added to the moderator queue. ' + await this.alertStaff(i.guild, config, true) + ' This is not an emergency service.');
        }
        if (action === 'remove') {
          check(owner || mod, 'Only the requester or a moderator can remove a Listener.');
          check(people.length, 'No Listener has joined to remove.' + (owner && (j.preference || Object.keys(invites).length) ? ' ' + pending : ''));
          return await i.editReply({ components: [row({ type: 3, custom_id: 'safe:drop', options: people.slice(0, 25).map(value => ({
            label: i.guild.members.cache.get(value)?.displayName ?? value, value,
          })) })] });
        }
        check(action === 'leave' || (action === 'drop' && (owner || mod)), 'Only the requester or a moderator can remove someone else.');
        const target = action === 'leave' ? user : i.values[0];
        check(people.includes(target), 'This Listener is not in the space. Only joined Listeners can leave; requesters can use Close Safe Space.');
        await thread.members.remove(target).catch(e => { if (e.code !== 10007) throw e; });
        this.update(j, "participants=?, status='open'", JSON.stringify(people.filter(x => x !== target)));
        await this.refreshRoster(thread, j.id);
        return await reply('Listener removed. Prior messages remain in Discord.');
      } finally {
        this.busy.delete(guild);
      }
    } catch (error) {
      const content = error instanceof SafeError ? error.message :
        'Discord could not complete this step. Check channel access, Manage Threads, private thread creation, and thread sending permissions. Ask a moderator to check the thread before retrying.';
      if (i.deferred) await i.editReply({ content, components: [], embeds: [] }).catch(() => {});
      else if (!i.replied) await i.reply({ content, ...privateReply }).catch(() => {});
    }
  }

  saveInvites(j, invites) {
    this.update(j, "invites=?, preference=CASE WHEN preference='any' THEN preference ELSE NULL END", JSON.stringify(invites));
  }

  async refreshRoster(thread, id) {
    const j = this.get(id);
    if (!j?.welcome || j.closed) return;
    try {
      const msg = await thread.messages.fetch(j.welcome);
      const embed = msg.embeds[0].toJSON();
      embed.fields = [...embed.fields.filter(f => f.name !== '💜 Listeners'), roster(j)];
      await msg.edit({ embeds: [embed], allowedMentions: quiet });
    } catch { console.warn('Could not refresh Safe Space welcome roster.'); }
  }

  get(id) {
    return this.db.prepare('SELECT * FROM safe_requests WHERE id=?').get(id);
  }

  update(j, fields, ...args) {
    this.db.prepare('UPDATE safe_requests SET ' + fields + ' WHERE id=? AND guild=?').run(...args, j.id, j.guild);
  }

  eligible(person, c, parent) {
    return !person.user.bot && has(person, c.listener) && can(parent, person, ...speak) &&
      allowedThreadAccess(person, c, parent) &&
      this.db.prepare('SELECT 1 FROM safe_available WHERE guild=? AND user=?').get(c.guild, person.id);
  }

  async notify(notices, j) {
    const [icon, color] = requestStyles.get(j.support) ?? ['🫂', 0x9574bd];
    const count = JSON.parse(j.participants).length;
    const message = await notices.send({
      embeds: [{ color, title: icon + '  ' + j.support,
        description: [
          '**Requested by:** <@' + j.requester + '>',
          '**Listeners already here:** ' + count,
          j.warning && '**Content warnings:** ' + j.warning,
          '\nOne Listener can join. Please check your capacity before accepting.',
        ].filter(Boolean).join('\n'), footer: { text: 'Request ' + j.id } }],
      components: [row(button('join:' + j.id + ':' + j.generation, 'Join Request', 1))],
      allowedMentions: quiet,
    });
    this.update(j, 'notice=?', message.id);
  }

  async invite(listener, guild, j) {
    const key = j.id + ':' + guild.id + ':' + j.generation;
    await listener.send({ allowedMentions: quiet, embeds: [{
      title: '💜 Private Listener invitation', color: 0x9574bd,
      description: '<@' + j.requester + '> invited you to listen in **' + guild.name + '**.',
      fields: [
        { name: '🌿 Requested support', value: j.support || 'Additional support' },
        { name: 'Content warnings', value: j.warning || 'None provided' },
        { name: 'Do you have space to listen?', value: 'Accept to join and see earlier messages. It’s okay to decline. Marvin will let them know you can’t join.' },
      ], footer: { text: 'Safe Space • Request ' + j.id },
    }], components: [row(button('acceptInvite:' + key, 'Accept Request', 3), button('declineInvite:' + key, 'Decline Request', 4))] });
  }

  async picker(i, c, actor, parent, draft, key, page) {
    const options = [];
    const candidates = this.db.prepare('SELECT user FROM safe_available WHERE guild=? AND user<>? ORDER BY user').all(c.guild, actor.id);
    for (const { user } of candidates) {
      if (user === draft.exclude || draft.participants?.includes(user)) continue;
      const person = await member(i.guild, user).catch(error => { if (error.code !== 10007) throw error; });
      if (person && this.eligible(person, c, parent))
        options.push({ label: person.displayName, description: '@' + person.user.username, value: person.id });
      if (options.length > (page + 1) * 25) break;
    }
    if (!options.length) return i.editReply(draft.request
      ? 'No other Listeners are available right now. Try again later or choose Request Any Listener. Nothing was sent.'
      : 'No other Listeners are available right now. No request was sent. Try again later or reopen the form to choose another option.');
    if (!key) {
      key = randomUUID();
      this.pickers.set(key, draft);
      setTimeout(() => this.pickers.delete(key), 300000).unref();
    }
    page = Math.min(page, Math.floor((options.length - 1) / 25));
    const pageId = (draft.request ? 'retryPage:' : 'page:') + key + ':';
    const components = [row({ type: 3, custom_id: (draft.request ? 'safe:retryPick:' : 'safe:pick:') + key, placeholder: 'Choose an available Listener',
      options: options.slice(page * 25, page * 25 + 25) })];
    const buttons = [];
    if (page > 0) buttons.push(button(pageId + (page - 1), 'Previous'));
    if (options.length > (page + 1) * 25) buttons.push(button(pageId + (page + 1), 'Next'));
    if (buttons.length) components.push(row(...buttons));
    return i.editReply({ content: draft.request
      ? 'Choose one Listener to privately receive your name, support preference and warnings. If they join, they can read earlier messages. This menu expires in five minutes.'
      : 'Choose one Listener to send a private invitation. This menu expires five minutes after opening. Nobody has been notified yet.', components });
  }

  async create(i, c, actor, action, key, version) {
    const { parent, notices } = await validate(i.guild, c);
    check(can(parent, actor, ...speak), 'Ask staff for access to the Safe Space parent and permission to speak in threads.');
    const draft = action === 'submit' ? {
      user: actor.id, panel: c.message, kind: i.fields.getStringSelectValues('support')[0],
      choice: i.fields.getStringSelectValues('preference')[0], warnings: i.fields.getStringSelectValues('warnings') ?? [],
    } : this.pickers.get(key);
    check(draft?.user === actor.id && draft.panel === c.message, 'This selection expired or is no longer active. Reopen the pinned request form.');
    const { kind, choice, warnings } = draft;
    const labels = form.components[2].component.options.map(o => o.value);
    check(support.includes(kind) && preferences.includes(choice) && warnings.every(w => labels.includes(w)), 'This form has outdated choices. Open a new form from the pinned panel.');
    if (choice === preferences[1] && action !== 'pick')
      return this.picker(i, c, actor, parent, draft, key, Number(version ?? 0));
    const target = action === 'pick' ? i.values[0] : undefined;
    if (action === 'pick') check(target && !['any','mods'].includes(target), 'Choose a Listener from the menu.');
    const pref = choice === preferences[2] ? 'mods' : choice === preferences[1] ? target : 'any';
    check(pref && pref !== actor.id, 'Select another Listener for a specific request.');
    if (pref !== 'any' && pref !== 'mods')
      check(this.eligible(await member(i.guild, pref), c, parent), 'That Listener is not available. Choose another or try again later.');
    const prior = this.db.prepare('SELECT thread FROM safe_requests WHERE guild=? AND requester=? AND closed IS NULL').get(c.guild, actor.id);
    if (prior && await this.stillExists(i.guild, prior.thread)) return i.editReply('You already have a space. Ask staff if you need help: https://discord.com/channels/' + c.guild + '/' + prior.thread);
    if (key) this.pickers.delete(key);
    const id = randomUUID().slice(0, 12);
    const thread = await parent.threads.create({ name: 'Space ' + id, type: ChannelType.PrivateThread, invitable: false });
    try {
      check(thread.type === ChannelType.PrivateThread && thread.invitable === false);
      this.db.prepare(`INSERT INTO safe_requests (id,guild,thread,requester,status,created,preference,support,warning)
        VALUES (?,?,?,?,'open',?,?,?,?)`).run(id, c.guild, thread.id, actor.id, new Date().toISOString(), pref, kind, warnings.join(', '));
      const welcome = await thread.send({ ...controls, embeds: [{
        color: 0x9574bd, title: '💜 Welcome to your Safe Space',
        description: 'Share only what you feel comfortable sharing. Listeners are volunteers, not professionals.',
        fields: [
          { name: '🌿 Requested support', value: kind },
          roster(this.get(id)),
          { name: '🔒 Who can read this?', value: 'Participants, administrators and anyone with Manage Threads. New participants can read earlier messages. Please keep this conversation private.' },
          { name: '🫂 Your choices', value: 'The requester can invite or remove a Listener, or close the space. Listeners can leave. Either can ask for moderator help.' },
          { name: '🛡️ Moderation', value: 'Moderators can remove participants, lock or close this space. Closing locks and archives the thread. It **doesn’t delete** the conversation.' },
        ],
        footer: { text: 'If this thread goes inactive, reopen it to use the buttons.' },
      }] });
      if (welcome?.id) this.update(this.get(id), 'welcome=?', welcome.id);
      await thread.members.add(actor.id);
      const j = this.get(id);
      if (pref === 'any') await this.notify(notices, j);
      else if (pref !== 'mods') {
        const listener = await member(i.guild, pref);
        check(this.eligible(listener, c, parent), 'Listener no longer available.');
        await this.invite(listener, i.guild, j);
        await thread.send({ allowedMentions: quiet, embeds: [{ color: 0x9574bd, title: '💌 Invitation sent',
          description: 'Marvin sent <@' + pref + '> a private invitation. They’ll appear here if they accept.' }] }).catch(() => {});

      }
    } catch (error) {
      await thread.edit({ locked: true, archived: true });
      this.db.prepare('DELETE FROM safe_requests WHERE guild=? AND id=?').run(c.guild, id);
      throw new SafeError('Could not invite or notify the selected people. Check permissions or closed DMs and try again. The empty space was archived.');
    }
    return i.editReply('Your private space: ' + thread.url + (pref === 'mods'
      ? ' — added to the private moderator queue. ' + await this.alertStaff(i.guild, c)
      : pref === 'any' ? ' — please wait for someone to join.' : ' — private invitation sent to <@' + pref + '>. Waiting for their response.'));
  }
}
