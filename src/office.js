import { randomUUID } from 'node:crypto';
import { PermissionFlagsBits as P } from 'discord.js';
import { commands } from './commands.js';
import { parseScheduledTime, parsePollAnswers } from './manager.js';

const departments = {
  manager: ['📋 Scheduling', 0x5778cd, {
    announce: 'Announcement', poll: 'Poll', forum: 'Forum post', list: 'Upcoming', show: 'Inspect job', cancel: 'Cancel job',
    'response-add': 'Teach Marvin', 'response-list': 'Responses', 'response-remove': 'Remove response', setup: 'Timezone',
  }],
  'passport-admin': ['🛂 Passport office', 0xd5a14b, {
    'event-add': 'Register event', 'event-list': 'Events', grant: 'Grant stamp', 'event-remove': 'Retire event',
  }],
  'movie-admin': ['🍿 Movie night', 0xc8647a, { setup: 'Movie settings', pause: 'Pause', resume: 'Resume' }],
  'safe-space-admin': ['💜 Safe Space', 0x9574bd, { setup: 'Full setup', moderators: 'Moderator roles', alerts: 'Staff alerts', applications: 'Listener applications' }],
};
const row = (...components) => ({ type: 1, components });
const btn = (path, label, style = 2) => ({ type: 2, custom_id: 'office:' + path, label, style });
const wrap = (label, component) => ({ type: 18, label, component });
const text = (name, description, max_length, required = true) => ({ name, description, max_length, required, type: 3, paragraph: true });
const extra = {
  announce: [text('body', 'Announcement Markdown', 2000)],
  poll: [text('question', 'Poll question', 300), text('answers', 'Answers · one per line, emoji | text', 1200)],
  forum: [text('title', 'Post title', 100), text('tags', 'Existing tags, separated by commas', 300, false), text('body', 'Opening post Markdown', 2000)],
  'response-add': [text('response', 'New response', 1900)],
};
const names = {
  parent: 'Listening room', notices: 'Listener desk', panel: 'Safe Space info', community: 'Community chat (optional)',
  role1: 'Moderator roles · replaces existing list', moderator: 'Moderator roles', listener: 'Listener role', access: 'Safe Space access role',
  'attachment-1': 'Attachments · cover first', stamp: 'Stamp artwork · PNG or WebP', backfill: 'Award to current role holders? Default: yes',
  channel: 'Channel', name: 'Event name', when: 'Local date and time', duration: 'Poll duration', multiple: 'Allow multiple answers?', recurring: 'Repeat (optional)',
  timezone: 'Time zone', time: 'Local time · 24 hour', location: 'Where to watch', weekday: 'Watch party day', kind: 'Response type', member: 'Member',
};
const privateMessage = { ephemeral: true, allowedMentions: { parse: [] } };

export function stepsFor(dept, sub) {
  const schema = commands.find(c => c.name === dept).options.find(s => s.name === sub);
  const fields = [];
  for (const opt of schema.options ?? []) {
    const previous = fields.at(-1);
    if (previous && [8,11].includes(opt.type) && opt.type === previous.type &&
      opt.name.replace(/-?\d+$/, '') === previous.name.replace(/-?\d+$/, '')) {
      previous.keys.push(opt.name);
    } else fields.push({ ...opt, keys: [opt.name] });
  }
  const steps = [];
  while (fields.length) steps.push(fields.splice(0, 5));
  if (extra[sub]) steps.push(extra[sub]);
  return steps;
}

function field(f, values, sub) {
  const keys = f.keys ?? [f.name];
  const base = { custom_id: f.name, required: !!f.required };
  const selected = keys.map(k => values[k]).filter(v => v != null);
  let label = names[f.name] ?? f.description.slice(0,45);
  if (f.name === 'role' && keys.length > 1) label = 'Roles to ping · up to five';
  if (f.name === 'channel' && sub === 'alerts') label = 'Staff channel · leave blank to disable';
  if (f.name === 'id') label = sub.startsWith('response') ? 'Response number' : 'Scheduled job number';
  const select = { ...base, min_values: f.required ? 1 : 0, max_values: keys.length };
  if ([6,7,8,11].includes(f.type)) {
    const type = {6:5,7:8,8:6,11:19}[f.type];
    const component = { ...select, type };
    if (f.channel_types) component.channel_types = f.channel_types;
    if (selected.length && type !== 19) component.default_values = selected.map(v => ({ id:v.id, type:{5:'user',6:'role',8:'channel'}[type] }));
    return wrap(label, component);
  }
  const choices = f.type === 5 ? [{name:'Yes',value:true},{name:'No',value:false}] : f.choices;
  if (choices) return wrap(label, { ...select, type:3, options:choices.map(c => ({
    label:c.name, value:String(c.value), default:selected[0] === c.value,
  })) });
  return wrap(label, { ...base, type:4, style:f.paragraph ? 2 : 1, max_length:f.max_length ?? 100,
    placeholder:f.description.slice(0,100), ...(selected.length ? {value:String(selected[0])} : {}) });
}

function read(f, fields, values) {
  const method = {6:'getSelectedUsers',7:'getSelectedChannels',8:'getSelectedRoles',11:'getUploadedFiles'}[f.type];
  if (method) {
    const selected = [...(fields[method](f.name, !!f.required)?.values() ?? [])];
    if (f.required && !selected.length) throw Error('A required selection is missing.');
    f.keys.forEach((key,n) => { values[key] = selected[n] ?? null; });
    return;
  }
  const value = f.choices || f.type === 5 ? fields.getStringSelectValues(f.name)?.[0] : fields.getTextInputValue(f.name);
  if (!value?.trim()) {
    if (f.required) throw Error('Please fill in ' + f.name + '.');
    values[f.name] = null;
  } else if (f.type === 4) {
    if (!Number.isSafeInteger(Number(value)) || Number(value) < 1) throw Error('Enter a positive number.');
    values[f.name] = Number(value);
  } else values[f.name] = f.type === 5 ? value === 'true' : value;
}

// Adapt form selections to the existing, permission-checked command handlers.
function request(i, dept, sub, values) {
  const options = { getSubcommand: () => sub };
  for (const kind of ['Role','Channel','String','Attachment','Integer','Boolean','User'])
    options['get' + kind] = key => values[key] ?? null;
  const overrides = { commandName:dept, customId:undefined, options, isChatInputCommand:() => true,
    fields:{ getTextInputValue:key => values[key] ?? '' } };
  return new Proxy(i, { get(target,key) {
    if (Object.hasOwn(overrides,key)) return overrides[key];
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}

export class Office {
  constructor(db, handlers) {
    this.db = db;
    this.handlers = handlers;
    this.drafts = new Map();
  }

  dashboard(i, dept) {
    const admin = i.memberPermissions.has(P.Administrator);
    const movie = this.handlers['movie-admin'].config(i.guildId);
    const cards = [];
    let title = '🗂️ Marvin’s office', color = 0x986ac5, description = 'Another meeting that could have been an email.\n\nChoose a department. Only you can see this desk.';
    if (!dept) {
      for (const [key,[name]] of Object.entries(departments))
        if (admin || key !== 'safe-space-admin') cards.push(btn('desk:' + key,name,1));
    } else {
      [title,color] = departments[dept];
      if (dept === 'manager') {
        const count = this.db.prepare("SELECT count(*) AS n FROM scheduled_jobs WHERE guild_id=? AND status='pending'").get(i.guildId).n;
        description = '**' + count + ' scheduled** · ' + (this.handlers.manager.getTimezone(i.guildId) ?? 'Set your timezone first');
      } else if (dept === 'movie-admin') {
        description = movie ? (movie.paused ? 'Paused' : 'Active') + ' · <#' + movie.channel_id + '> · ' + ['','Mon','Tue','Wed','Thu','Fri','Sat','Sun'][movie.event_weekday] + ' ' + movie.event_time + ' · ' + movie.timezone + '\n' + movie.location : 'Set up your first watch party.';
      } else if (dept === 'safe-space-admin') {
        description = 'Update roles or staff alerts without closing spaces. Full setup replaces the public panel.';
      } else description = 'Manage event stamps. Retiring an event preserves earned stamps.';
      for (const [sub,label] of Object.entries(departments[dept][2])) {
        if (['pause','resume'].includes(sub) && (!movie || (movie.paused ? 'resume' : 'pause') !== sub)) continue;
        cards.push(btn('start:' + dept + ':' + sub,label, sub === 'resume' ? 3 : sub === 'pause' ? 4 : 2));
      }
    }
    const components = [];
    while (cards.length) components.push(row(...cards.splice(0,dept ? 3 : 2)));
    if (dept) components.push(row(btn('desk','← Office')));
    const data = { embeds:[{title,color,description}], components, allowedMentions:{parse:[]} };
    return i.customId ? i.update(data) : i.reply({...data, ephemeral:true});
  }

  async handle(i) {
    const [, action = 'desk', key, arg] = (i.customId ?? '').split(':');
    const fail = content => i.reply({ ...privateMessage, content });
    if (!i.inGuild() || !i.memberPermissions?.has(P.ManageGuild)) return fail('You need Manage Server to enter the office.');
    const draft = this.drafts.get(key);
    const dept = ['desk','start'].includes(action) ? key : draft?.dept;
    if (dept === 'safe-space-admin' && !i.memberPermissions.has(P.Administrator)) return fail('Only administrators can configure Safe Space.');
    if (action === 'desk') return this.dashboard(i, dept);
    if (action === 'start') {
      if (!Object.hasOwn(departments, dept) || !Object.hasOwn(departments[dept][2],arg)) return fail('Open /marvin again.');
      const steps = stepsFor(dept,arg);
      if (dept === 'passport-admin' && ['grant','event-remove'].includes(arg)) {
        const events = this.db.prepare('SELECT role_id, name FROM passport_events WHERE guild_id=? AND active=1 ORDER BY id DESC').all(i.guildId);
        if (!events.length) return fail('Register an event before selecting a stamp.');
        if (events.length <= 25) {
          const role = steps[0].find(f => f.name === 'role');
          role.type = 3;
          role.choices = events.map(e => ({name:e.name.slice(0,100),value:e.role_id}));
        }
      }
      if (!steps.length) return this.handlers[dept].handle(request(i,dept,arg,{}));
      const token = randomUUID();
      const values = {};
      if (dept === 'movie-admin' && arg === 'setup') {
        const movie = this.handlers[dept].config(i.guildId);
        if (movie) Object.assign(values,{channel:{id:movie.channel_id}, timezone:movie.timezone, weekday:movie.event_weekday,
          time:movie.event_time, location:movie.location, role:movie.role_id ? {id:movie.role_id} : null});
      }
      const d = { dept, sub:arg, steps, values, user:i.user.id, guild:i.guildId, index:0 };
      this.drafts.set(token,d);
      setTimeout(() => this.drafts.delete(token), 600000).unref();
      return this.form(i,d,token);
    }
    if (!draft || draft.user !== i.user.id || draft.guild !== i.guildId)
      return fail('This private draft expired or was already used. Start again from /marvin.');
    const { sub, steps, values } = draft;
    if (action === 'discard') {
      this.drafts.delete(key);
      return i.update({content:'Draft discarded. Nothing changed.',embeds:[],components:[]});
    }
    if (action === 'edit' || action === 'next') {
      draft.index = action === 'edit' ? 0 : draft.index;
      draft.ready = false;
      return this.form(i,draft,key);
    }
    if (action === 'submit' && Number(arg) === draft.index && !draft.ready) {
      try {
        for (const f of steps[draft.index]) read(f,i.fields,values);
        if (typeof values.role === 'string') values.role = { id: values.role, name: steps[0].find(f => f.name === 'role').choices.find(c => c.value === values.role).name };
        if (draft.index + 1 < steps.length) {
          draft.index++;
          return i.reply({...privateMessage, content:'Step saved privately. Continue to finish your draft.',
            components:[row(btn('next:' + key,'Continue →',1),btn('edit:' + key,'Start over'),btn('discard:' + key,'Discard'))]});
        }
        if (['show','response-list'].includes(sub)) {
          this.drafts.delete(key);
          return await this.handlers[dept].handle(request(i,dept,sub,values));
        }
        let time = '';
        if (values.when) {
          const zone = this.handlers.manager.getTimezone(i.guildId);
          if (!zone) throw Error('Set your scheduling timezone first.');
          const date = parseScheduledTime(values.when, zone);
          draft.runAt = date.toUTC().toISO();
          time = ' · <t:' + Math.floor(date.toSeconds()) + ':F>';
          if (sub === 'poll') parsePollAnswers(values.answers);
        }
        const summary = [];
        for (const f of steps.flat()) {
          const items = (f.keys ?? [f.name]).map(k => values[k]).filter(v => v != null);
          if (!items.length || ['body','answers','response'].includes(f.name)) continue;
          const display = items.map(v => f.choices?.find(c => c.value === (v.id ?? v))?.name ??
            ({6:'<@' + v.id + '>',7:'<#' + v.id + '>',8:'<@&' + v.id + '>',11:v.name})[f.type] ?? String(v));
          summary.push('**' + f.name + ':** ' + display.join(', '));
        }
        if (sub === 'alerts' && !values.channel) summary.push('Disable staff notifications.');
        if (sub === 'moderators') summary.push('This replaces the moderator role list.');
        if (sub === 'applications' && !values.enabled) summary.push('Disable applications and delete all saved answers.');
        if (sub === 'event-add' && values.backfill == null) summary.push('Existing role holders will receive stamps.');
        const body = values.body ?? values.answers ?? values.response;
        draft.ready = randomUUID();
        return i.reply({...privateMessage, embeds:[{ title:'Review · ' + departments[dept][2][sub],
          color:departments[dept][1], description:(summary.join('\n') + time).slice(0,3800) || 'Check your settings.',
          footer:{text:'Not saved yet · Draft expires after 10 minutes'} },
          ...(body ? [{title:'Preview',description:body,color:departments[dept][1]}] : [])],
          components:[row(btn('save:' + key + ':' + draft.ready,'Confirm',3),btn('edit:' + key,'Edit'),btn('discard:' + key,'Discard'))]});
      } catch (error) {
        return i.reply({...privateMessage,content:error.message.slice(0,1000),components:[row(btn('edit:' + key,'Edit draft'))]});
      }
    }
    if (action !== 'save' || !draft.ready || arg !== draft.ready) return fail('Use Confirm on the latest review of your draft.');
    this.drafts.delete(key);
    const handler = this.handlers[dept];
    const input = request(i,dept,sub,values);
    if (!extra[sub]) return handler.handle(input);
    try {
      if (sub === 'response-add') return await handler.saveResponse(input,{kind:values.kind});
      const job = handler.baseDraft(input);
      if (job.runAt !== draft.runAt) throw Error('The scheduled time changed. Please start again and review the new time.');
      job.roleIds = steps.flat().find(f => f.name === 'role').keys.map(k => values[k]?.id).filter(id => id && id !== i.guildId);
      if (sub === 'poll') return await handler.savePoll(input,{...job,duration:values.duration,multiple:values.multiple ?? false});
      if (sub === 'forum') {
        const attachments = steps.flat().find(f => f.type === 11).keys.map(k => values[k]).filter(Boolean);
        if (attachments.some(a => a.size > 20 * 1024 * 1024)) throw Error('Files must be 20 MB or smaller.');
        return await handler.saveForum(input,{...job,attachments});
      }
      return await handler.saveAnnouncement(input,job);
    } catch (error) { return handler.replyError(input,error); }
  }

  form(i,draft,key) {
    const {steps,index,dept,sub,values} = draft;
    return i.showModal({ custom_id:'office:submit:' + key + ':' + index,
      title:departments[dept][2][sub] + ' · ' + (index+1) + '/' + steps.length,
      components:steps[index].map(f => field(f,values,sub)) });
  }
}
