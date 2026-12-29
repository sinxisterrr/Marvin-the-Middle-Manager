import { randomUUID } from 'node:crypto';
import { GatewayIntentBits, PermissionFlagsBits as P } from 'discord.js';

const quiet = { parse: [] };
const row = (...components) => ({ type: 1, components });
const button = (key, action, label, style = 2) => ({ type: 2, custom_id: 'apply:' + key + ':' + action, label, style });
const questions = [
  ['Why would you like to be a Listener?', 'What draws you to volunteering?'],
  ['What makes someone a good listener?', 'What helps someone feel heard?'],
  ['How do you maintain your own boundaries?', 'How would you communicate your limits?'],
  ['Any topics you’d rather avoid?', 'Optional. No need to explain why.'],
  ['Someone wants listening, not advice', 'How would you respond?'],
  ['You’re concerned for their immediate safety', 'What would you do?'],
  ['The conversation becomes overwhelming', 'How would you handle it?'],
];
const purple = 0x9574bd, mint = 0x469a89, amber = 0xd5a14b;
const card = (title, description, color = purple, fields = []) => ({
  title, description, color, fields, footer: { text: 'Safe Space  •  Listener applications' },
});
const intro = card('💜 So, you’d like to lend an ear?',
  'Thank you for offering to listen. You don’t need perfect answers. Take your time, and share only what you’re comfortable sharing.', purple, [
    { name: 'What we ask', value: 'Listen without judgment, respect privacy, communicate your limits and involve staff when needed. You’re a volunteer, not a therapist. You never have to be on call.' },
    { name: 'Two short steps', value: '**01** · Getting to know you\n**02** · Three scenarios\nYou can review and edit your answers before submitting.' },
    { name: 'Your privacy', value: 'Moderators and administrators can review submitted answers. Leave out personal histories and identifying details. Marvin deletes saved answers on closure or after 30 days of inactivity. Discord messages are separate.' },
  ]);
const privateData = (body, components = []) => ({
  embeds: [typeof body === 'string' ? card('💜 Listener application', body) : body], components, allowedMentions: quiet,
});
const fallbackCard = guild => privateData(card('💜 Listener applications',
  'Chose **I’d like to lend an ear** in Channels & Roles? Start here or pick up where you left off.\n\nYour answers stay off this channel. No DMs required.'),
  [row(button(guild,'open','My application',1))]);
const reviewCard = (user, status, color) => card('📋 Listener application', '**Applicant** · <@' + user + '>\n**Status** · ' + status, color);
const denied = 'This application is no longer active or you don’t have access.';
const has = (m, role) => m.roles.cache.has(role);
const fetchMember = (guild, user) => guild.members.fetch({ user, force: true });
const lifetime = 30 * 86400000;
const retryDelay = 60000;

export class Applications {
  constructor(client, db, safe) {
    this.client = client;
    this.db = db;
    this.safe = safe;
    this.busy = new Set();
    this.sending = new Set();
    db.exec(`
      CREATE TABLE IF NOT EXISTS listener_settings (
        guild TEXT PRIMARY KEY, applicant TEXT, fallback TEXT, message TEXT
      );
      CREATE TABLE IF NOT EXISTS listener_forms (
        id TEXT PRIMARY KEY, guild TEXT, user TEXT, state TEXT, data TEXT, updated INTEGER,
        UNIQUE(guild,user)
      );
      CREATE TABLE IF NOT EXISTS listener_delivery (
        id TEXT PRIMARY KEY REFERENCES listener_forms(id) ON DELETE CASCADE,
        attempted INTEGER NOT NULL, delivered INTEGER NOT NULL
      );
    `);
  }

  async refreshPins() {
    for (const c of this.db.prepare('SELECT * FROM listener_settings').all()) {
      try {
        const channel = await this.client.channels.fetch(c.fallback);
        const msg = await channel.messages.fetch(c.message);
        if (msg.author.id === this.client.user.id && !msg.embeds.length)
          await msg.edit({ content: null, ...fallbackCard(c.guild) });
      } catch { console.warn('Could not refresh Listener application pin for guild', c.guild); }
    }
  }

  config(guild) {
    return this.db.prepare('SELECT * FROM safe_config JOIN listener_settings USING(guild) WHERE guild=?').get(guild);
  }
  pending(guild) {
    return this.db.prepare(`SELECT id,user,state,updated FROM listener_forms WHERE guild=?
      AND state IN ('pending','follow') AND updated>? ORDER BY updated,id`).all(guild,Date.now()-lifetime);
  }

  directory(guild, page) {
    const all = this.pending(guild);
    // Count saved progress without returning applicant identities or answers.
    const counts = this.db.prepare(`SELECT
      COUNT(*) FILTER (WHERE data <> '{}') AS started,
      COUNT(*) FILTER (WHERE data = '{}' AND delivered = 1) AS invited,
      COUNT(*) FILTER (WHERE data = '{}' AND delivered IS NOT 1) AS unconfirmed
      FROM listener_forms LEFT JOIN listener_delivery USING(id)
      WHERE guild=? AND state='draft' AND updated>?`).get(guild,Date.now()-lifetime);
    const overview = [
      '**Application overview**',
      '💌 Invited · ' + counts.invited + '  •  📝 In progress · ' + counts.started,
      '📬 Submitted · ' + all.length + '  •  📨 DM unconfirmed · ' + counts.unconfirmed,
      'Progress starts at the first save. Submitted includes follow-ups.',
      counts.unconfirmed ? 'Applicants can also use **My application** in the server.' : null,
    ].filter(Boolean).join('\n');
    const last = Math.max(0,Math.ceil(all.length/5)-1);
    const current = Math.min(last,Math.max(0,Number.parseInt(page,10)||0));
    const entries = all.slice(current*5,current*5+5);
    const lines = entries.map((f,n) => '**' + (n+1) + '.** <@' + f.user + '> · ' +
      (f.state === 'follow' ? 'Awaiting applicant reply' : 'Ready for review') + ' · <t:' + Math.floor(f.updated/1000) + ':R>');
    const nav = (n,label) => ({ type:2, style:2, label, custom_id:'safe:applications:' + n });
    const buttons = [nav(current,'Refresh')];
    if (current) buttons.unshift(nav(current-1,'Previous'));
    if (current < last) buttons.push(nav(current+1,'Next'));
    const components = [];
    if (entries.length) components.push(row(...entries.map((f,n)=>button(f.id,'view','View ' + (n+1),1))));
    components.push(row(...buttons));
    return privateData(card('📋 Listener Applications (' + all.length + ')',
      overview + '\n\n**Review queue**\n' + (lines.length ? lines.join('\n') + '\n\nPage ' + (current+1) + ' of ' + (last+1) : 'No pending applications.')), components);
  }

  clear(guild, user) {
    const saved = this.db.prepare('SELECT data FROM listener_forms WHERE guild=? AND user=?').get(guild,user);
    if (saved) this.retire(JSON.parse(saved.data));
    this.db.prepare('DELETE FROM listener_forms WHERE guild=? AND user=?').run(guild,user);
  }
  retire(data) {
    if (data.notice) void this.client.channels.fetch(data.channel).then(ch => ch.messages.delete(data.notice)).catch(()=>{});
  }
  purge() {
    for (const item of this.db.prepare('SELECT guild,user FROM listener_forms WHERE updated<=?').all(Date.now()-lifetime))
      this.clear(item.guild,item.user);
  }
  async staff(guild,c) {
    const alert = this.db.prepare('SELECT channel FROM safe_alerts WHERE guild=?').get(c.guild);
    if (!alert) throw Error('Staff alerts required');
    return this.safe.staffChannel(guild,c,alert.channel);
  }
  async configure(i,c) {
    const old = this.config(c.guild);
    const enabled = i.options.getBoolean('enabled',true);
    if (!enabled) {
      this.db.prepare('DELETE FROM listener_settings WHERE guild=?').run(c.guild);
      for (const item of this.db.prepare('SELECT user FROM listener_forms WHERE guild=?').all(c.guild)) this.clear(c.guild,item.user);
    } else {
      const applicant = i.options.getRole('applicant',true).id;
      const fallback = i.options.getChannel('fallback',true).id;
      if (old && old.applicant !== applicant && this.db.prepare('SELECT 1 FROM listener_forms WHERE guild=?').get(c.guild))
        return 'Finish open applications before changing the applicant role.';
      if (!this.client.options.intents.has(GatewayIntentBits.GuildMembers))
        return 'Enable Server Members Intent in Discord and set LISTENER_ROLE_TRACKING=true before restarting Marvin.';
      try { await this.staff(i.guild,c); } catch { return 'Configure a private Staff alerts channel first.'; }
      const roles = await i.guild.roles.fetch();
      const role = roles.get(applicant);
      if ([c.guild,c.listener,c.access,...c.moderator.split(',')].includes(applicant) ||
          !role?.editable || role.permissions.has(P.Administrator) || !roles.get(c.listener)?.editable || !roles.get(c.access)?.editable)
        return 'Choose a separate, non-admin Applicant role. Marvin needs Manage Roles and must be above Applicant, Listener and Safe Space.';
      const channel = await i.guild.channels.fetch(fallback);
      if ([c.parent,c.notices].includes(fallback) || !channel.permissionsFor(role)?.has([P.ViewChannel,P.ReadMessageHistory]))
        return 'Choose a text channel applicants can read, such as safe-space-info. Give the Applicant role View Channel and Read Message History there.';
      if (!channel.permissionsFor(i.guild.members.me)?.has(P.EmbedLinks)) return 'Give Marvin Embed Links in the fallback channel.';
      const msg = await channel.send(fallbackCard(c.guild));
      try { await msg.pin(); } catch {
        await msg.delete().catch(() => {});
        return 'Could not pin the application button. Check Pin Messages in the fallback channel.';
      }
      this.db.prepare('INSERT OR REPLACE INTO listener_settings VALUES (?,?,?,?)').run(c.guild,applicant,fallback,msg.id);
    }
    if (old) await i.guild.channels.fetch(old.fallback).then(ch => ch.messages.delete(old.message)).catch(() => {});
    if (!enabled) return 'Applications disabled and saved answers cleared.';
    const current = this.config(c.guild);
    const result = await this.catchUp(i.guild,current).catch(() => 'Could not check existing applicants. Check Server Members Intent.');
    return 'Applications enabled. ' + result + ' Applicants can start privately or request a DM via My application in <#' + current.fallback + '>.';
  }

  async catchUp(guild,c) {
    let after, sent = 0, failed = 0;
    do {
      const page = await guild.members.list({limit:1000, after, cache:false});
      for (const m of page.values()) {
        if (m.user.bot || !has(m,c.applicant) || has(m,c.listener)) continue;
        const existing = this.db.prepare('SELECT f.id, f.state, d.delivered, d.attempted FROM listener_forms f LEFT JOIN listener_delivery d USING(id) WHERE f.guild=? AND f.user=?').get(c.guild,m.id);
        if (existing && (existing.state !== 'draft' || existing.delivered !== 0 || Date.now()-existing.attempted < retryDelay)) continue;
        const id = existing?.id ?? this.create(c,m.id);
        if (await this.invite(m,id,!!existing)) sent++; else failed++;
      }
      if (page.size < 1000) break;
      after = page.lastKey();
    } while (after);
    return 'Existing applicants: ' + sent + ' invitations sent, ' + failed + ' undelivered.';
  }

  create(c, user) {
    const id = randomUUID();
    this.db.prepare("INSERT INTO listener_forms VALUES (?,?,?,'draft','{}',?)").run(id,c.guild,user,Date.now());
    return id;
  }
  async sync(m) {
    const c = this.config(m.guild.id);
    if (!c || m.user.bot) return;
    if (this.busy.has(c.guild) || this.safe.busy?.has(c.guild)) {
      setTimeout(() => fetchMember(m.guild,m.id).then(current=>this.sync(current)).catch(()=>{}),2000).unref();
      return;
    }
    if (has(m,c.listener) || !has(m,c.applicant)) {
      this.clear(c.guild,m.id);
      if (has(m,c.listener) && has(m,c.applicant) && c.applicant !== c.listener)
        await m.roles.remove(c.applicant);
      return;
    }
    const existing = this.db.prepare('SELECT * FROM listener_forms WHERE guild=? AND user=?').get(c.guild,m.id);
    if (existing) return;
    await this.invite(m,this.create(c,m.id));
  }

  async invite(m,id,resume=false) {
    if (this.sending.has(id)) return false;
    this.sending.add(id);
    this.db.prepare('INSERT OR REPLACE INTO listener_delivery VALUES (?,?,0)').run(id,Date.now());
    try {
      await m.send(privateData({...intro, author: { name: m.guild.name }}, [
        row(button(id,resume?'resume':'first',resume?'Open application':'Start application',1),
          button(id,'info','What’s expected?'),button(id,'later','Maybe later'))]));
      this.db.prepare('UPDATE listener_delivery SET delivered=1 WHERE id=?').run(id);
      return true;
    } catch (error) {
      console.warn('Listener invitation DM failed; Discord code:', Number(error.code) || 'unknown');
      return false;
    } finally { this.sending.delete(id); }
  }

  async handle(i) {
    const [,key,action] = i.customId.split(':');
    const modal = ['first','second','ask','answer','decline'].includes(action);
    const reply = (content, components = [], embeds = []) => {
      const payload = privateData(embeds.length ? {...embeds[0], description:content} : content,components);
      return i.deferred ? i.editReply(payload) : i.reply({...payload,flags:64});
    };
    try {
      if (!modal) await i.deferReply({flags:64});
      const open = action === 'open';
      const form = this.db.prepare('SELECT * FROM listener_forms WHERE id=? AND updated>?').get(key,Date.now()-lifetime);
      const c = this.config(open ? key : form?.guild ?? '');
      if (!c || (i.guildId && i.guildId !== c.guild)) return await reply(denied);
      const guild = this.client.guilds.cache.get(c.guild);
      const user = open ? i.user.id : form.user;
      const staffAction = ['view','ask','askSave','approve','confirm','decline','declineSave'].includes(action);
      if (!staffAction && user !== i.user.id) return await reply(denied);
      if (staffAction) {
        if (user === i.user.id || i.guildId !== c.guild || !['pending','follow'].includes(form.state)) return await reply(denied);
        const actor = await fetchMember(guild,i.user.id);
        const admin = actor.permissions.has(P.Administrator);
        if (!admin && (!c.moderator.split(',').some(id=>has(actor,id)) || ['approve','confirm','decline','declineSave'].includes(action)))
          return await reply('Only authorized reviewers can do that. Final decisions require Administrator.');
        if (['approve','confirm','decline','declineSave','ask','askSave'].includes(action) && form.state !== 'pending')
          return await reply('Wait for the applicant to respond to the follow-up first.');
        if (action === 'approve') return await reply('Approve <@' + user + '> and grant Listener and Safe Space?',
          [row(button(key,'confirm:' + form.updated,'Confirm approval',3))]);
      }
      const m = await fetchMember(guild,user);
      if (has(m,c.listener) || !has(m,c.applicant)) {
        this.clear(c.guild,user);
        return await reply(has(m,c.listener) ? 'Listener access already granted. No application needed.' : 'The Listener Applicant role is required.');
      }
      if (this.config(c.guild)?.applicant !== c.applicant) return await reply(denied);
      if (open) {
        if (i.message.id !== c.message || i.channelId !== c.fallback) return await reply(denied);
        this.purge();
        const existing = this.db.prepare('SELECT id FROM listener_forms WHERE guild=? AND user=?').get(c.guild,user);
        const id = existing?.id ?? this.create(c,user);
        return await reply(intro,[row(button(id,'resume','Open application',1),button(id,'resend','Send me the DM'))]);
      }
      if (action === 'resend') {
        const last = this.db.prepare('SELECT * FROM listener_delivery WHERE id=?').get(key);
        const go = [row(button(key,'resume','Open application',1))];
        if (this.sending.has(key) || (last && Date.now()-last.attempted < retryDelay))
          return await reply(last?.delivered ? 'Marvin just sent your invitation. Check your DMs or open it here.' :
            'Please wait a minute before retrying. You can open your application here instead.',go);
        const sent = await this.invite(m,key,true);
        return await reply(sent ? 'Invitation sent. Check your DMs or message requests.' :
          'I couldn’t deliver the DM. Check your server DM settings or open the application privately here.',go);
      }
      const latest = this.db.prepare('SELECT * FROM listener_forms WHERE id=?').get(key);
      if (!latest || latest.updated !== form.updated || this.busy.has(c.guild) || this.safe.busy?.has(c.guild)) return await reply('The application changed or Marvin is busy. Please reopen it.');
      const data = JSON.parse(form.data);
      const draft = form.state === 'draft';
      const save = state => this.db.prepare('UPDATE listener_forms SET state=?,data=?,updated=? WHERE id=?')
        .run(state,JSON.stringify(data),Math.max(Date.now(),form.updated+1),key);
      const b = (a,label,style) => button(key,a,label,style);
      const withdraw = b('withdraw','Withdraw',4);
      const fields = questions.map(([name],n)=>({name,value:data[n] || '—'}));
      if (data.question) fields.push({name:'Follow-up',value:data.question},{name:'Answer',value:data.answer || 'Awaiting reply'});
      const review = [card(draft ? '📝 Review your answers' : '💜 Listener application', '', purple, fields)];
      if (action === 'view') {
        const controls = form.state === 'follow' ? [] : [row(b('ask','Ask follow-up'),b('approve','Approve',3),b('decline','Decline',4))];
        return await reply('Applicant: <@' + user + '>' + (form.state === 'follow' ? ' · Awaiting reply' : ''),controls,review);
      }
      if (action === 'later' || action === 'info') return await reply(intro,[row(b('resume','Resume'),withdraw)]);
      if (action === 'withdraw') return await reply('Delete your answers and remove Listener Applicant?', [row(b('cancel','Confirm withdrawal',4))]);
      if (action === 'resume' && !draft) return await reply('Your application is with staff.',
        [row(...(form.state === 'follow' ? [b('answer','Reply to follow-up',1)] : []),withdraw)],review);
      if (action === 'resume' && !data[0]) return await reply(intro,[row(b('first','Start',1),withdraw)]);
      if (modal) {
        if ((['first','second'].includes(action) && !draft) || (action === 'answer' && form.state !== 'follow') ||
          (action === 'ask' && form.state !== 'pending')) return await reply(denied);
        const single = {ask:'Your follow-up question',answer:'Your reply',decline:'Private message to applicant'};
        const indices = action === 'first' ? [0,1,2,3] : action === 'second' ? [4,5,6] : ['note'];
        return await i.showModal({custom_id:'apply:' + key + ':' + action + 'Save:' + form.updated,
          title:single[action] ?? (action === 'first' ? 'Getting to know you' : 'Three scenarios'),
          components:indices.map(n=>({type:18,label:single[action] ?? questions[n][0],component:{
            type:4,style:2,custom_id:String(n),required:n!==3,max_length:550,
            placeholder:questions[n]?.[1],value:data[n] || undefined,
          }}))});
      }
      const input = name => i.fields.getTextInputValue(String(name)).trim();
      if ((action.endsWith('Save') || action === 'confirm') && i.customId.split(':')[3] !== String(form.updated)) return await reply('This form changed. Reopen it before continuing.');
      if (draft && ['firstSave','secondSave'].includes(action)) {
        for (const n of action === 'firstSave' ? [0,1,2,3] : [4,5,6]) {
          data[n] = input(n);
          if (!data[n] && n !== 3) return await reply('Please complete each required answer.');
        }
        save('draft');
      }
      if (draft && ['resume','firstSave','secondSave'].includes(action)) {
        if (!data[4]) return await reply(card('💜 Step 1 of 2 · Saved', 'Your answers are saved privately. Next up: three short scenarios. You can come back later.'),[row(b('second','Continue to scenarios',1),b('first','Edit'),withdraw)]);
        return await reply('By submitting, I agree to respect privacy, communicate boundaries and involve staff when needed. I understand that I’m a volunteer, not a therapist. Staff will see these answers.',
          [row(b('submit','Agree & submit',3),b('first','Edit part one'),b('second','Edit scenarios'),withdraw)],review);
      }
      this.busy.add(c.guild);
      this.safe.busy?.add(c.guild);
      try {
        if (action === 'cancel') {
          await m.roles.remove(c.applicant);
          this.clear(c.guild,user);
          return await reply('Application withdrawn. Saved answers deleted.');
        }
        if ((action === 'submit' && draft && questions.every((_,n)=>n===3 || data[n])) ||
            (action === 'answerSave' && form.state === 'follow')) {
          if (action === 'answerSave') data.answer = input('note');
          const desk = await this.staff(guild,c);
          const notice = privateData(reviewCard(user,draft ? 'Pending review' : 'Follow-up received',draft ? amber : mint),
            [row(b('view','View privately',1),b('ask','Ask follow-up'),b('approve','Approve',3),b('decline','Decline',4))]);
          if (draft && this.db.prepare("SELECT 1 FROM safe_ping_panel WHERE guild=? AND channel=? AND mode='all'").get(c.guild,desk.id)) {
            const roles = c.moderator.split(',');
            notice.content = roles.map(id => '<@&' + id + '>').join(' ') + ' A new Listener application is ready for review.';
            notice.allowedMentions = { parse: [], roles };
          }
          if (!draft && data.reviewer && data.reviewer !== user) {
            const reviewer = await fetchMember(guild,data.reviewer).catch(()=>null);
            if (reviewer && (reviewer.permissions.has(P.Administrator) || c.moderator.split(',').some(id=>has(reviewer,id))) &&
                desk.permissionsFor(reviewer)?.has([P.ViewChannel,P.ReadMessageHistory])) {
              notice.content = '<@' + data.reviewer + '> Your follow-up has a reply.';
              notice.allowedMentions = { parse: [], users: [data.reviewer] };
            }
          }
          const message = await desk.send(notice);
          this.retire(data);
          data.notice = message.id;
          data.channel = desk.id;
          save('pending');
          return await reply(card('✅ Delivered to management', 'Your application is with the team.\n\n*I have resisted the urge to purchase a laminator.*',mint),[row(b('resume','View status'),withdraw)]);
        }
        if (action === 'askSave' && form.state === 'pending') {
          data.question = input('note');
          data.reviewer = i.user.id;
          data.answer = null;
          save('follow');
          await i.guild.channels.fetch(data.channel).then(ch=>ch.messages.edit(data.notice, {content:null,embeds:[reviewCard(user,'Awaiting reply',purple)],allowedMentions:quiet})).catch(()=>{});
          const sent = await m.send(privateData(card('💬 A question from the team',data.question,amber),[row(b('answer','Reply',1),withdraw)])).catch(()=>null);
          return await reply(sent ? 'Question sent.' : 'DM failed. The question is available via My application.');
        }
        if (action === 'confirm' || action === 'declineSave') {
          const approved = action === 'confirm';
          if (approved) {
            const roles = await guild.roles.fetch();
            if (![c.listener,c.access].every(id=>roles.get(id)?.editable && !roles.get(id).permissions.has(P.Administrator) && !c.moderator.split(',').includes(id)))
              return await reply('Check role hierarchy and permissions before approving.');
            this.db.prepare('DELETE FROM safe_available WHERE guild=? AND user=?').run(c.guild,user);
            await m.roles.add(c.access);
            await m.roles.add(c.listener);
          }
          await m.roles.remove(c.applicant);
          let cardFailed = false;
          if (approved) {
            this.db.prepare('DELETE FROM listener_forms WHERE id=?').run(key);
            try {
              const channel = await this.safe.staffChannel(guild,c,data.channel);
              await channel.messages.edit(data.notice, {content:null, components:[], allowedMentions:quiet,
                embeds:[reviewCard(user,'✅ Approved',mint)]});
            } catch { cardFailed = true; }
          } else this.clear(c.guild,user);
          const note = approved ? '💜 Welcome to the Listener team! You start unavailable. Open <#' + c.notices + '> → My Tools to opt in when ready.'
            : 'Thank you for offering to listen. We’re not moving forward with this application.\n' + input('note');
          const sent = await m.send(privateData(card(approved ? '🌱 Application approved' : '💜 A note from the team',note,approved ? mint : purple))).catch(()=>null);
          return await reply((approved ? 'Approved.' : 'Declined.') + (sent ? ' Applicant notified.' : ' DM failed; please follow up privately.') +
            (cardFailed ? ' Could not update the original staff post. Its controls are inactive.' : ''));
        }
        return await reply(denied);
      } finally { this.busy.delete(c.guild); this.safe.busy?.delete(c.guild); }
    } catch {
      await reply('Marvin could not finish this step. Check roles, staff alerts and channel permissions before retrying.').catch(()=>{});
    }
  }
}
