import 'dotenv/config';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { openDatabase } from './database.js';
import { MovieNight } from './movie-night.js';
import { Manager } from './manager.js';
import { Passport } from './passport.js';
import { SafeSpace } from './safe-space.js';
import { Office } from './office.js';
import { Applications } from './applications.js';

if (!process.env.DISCORD_TOKEN) throw new Error('Set DISCORD_TOKEN in .env.');
const db = openDatabase(process.env.DATABASE_PATH ?? './data/movie-night.sqlite');
const passportRoleTracking = process.env.PASSPORT_ROLE_TRACKING === 'true';
const intents = [GatewayIntentBits.Guilds];
if (passportRoleTracking || process.env.LISTENER_ROLE_TRACKING === 'true') intents.push(GatewayIntentBits.GuildMembers);
const client = new Client({ intents });
const movieNight = new MovieNight(client, db);
const manager = new Manager(client, db);
const passport = new Passport(client, db);
const safe = new SafeSpace(client, db);
const applications = new Applications(client, db, safe);
safe.applications = applications;
const office = new Office(db, { manager, 'movie-admin': movieNight, 'passport-admin': passport, 'safe-space-admin': safe });

client.once(Events.ClientReady, async (ready) => {
  console.log(`Ready as ${ready.user.tag}`);
  void safe.restoreDesks(ready).catch(() => console.warn('Could not restore Listener settings.'));
  applications.purge();
  void applications.refreshPins().catch(() => console.warn('Could not restore application pins.'));
  setInterval(() => applications.purge(), 3600000).unref();
  if (!passportRoleTracking) console.warn('Passport automatic role tracking is off. Set PASSPORT_ROLE_TRACKING=true after enabling Server Members Intent.');
  await movieNight.tick();
  await manager.tick();
  setInterval(() => movieNight.tick(), 60_000).unref();
  setInterval(() => manager.tick(), 10_000).unref();
});
client.on(Events.ThreadDelete, thread => {
  void safe.threadDeleted(thread.guild, thread.id).catch(() => console.warn('Could not reconcile deleted Safe Space.'));
});
client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.customId?.startsWith('apply:')) await applications.handle(interaction);
    else if (interaction.commandName === 'marvin' || interaction.customId?.startsWith('office:')) await office.handle(interaction);
    else if (interaction.customId?.startsWith('cinema:')) await movieNight.weekly(interaction);
    else if (interaction.commandName === 'safe-space' || interaction.commandName === 'safe-space-admin' ||
      interaction.customId?.startsWith('safe:')) await safe.handle(interaction);
    else if (interaction.isChatInputCommand() && interaction.commandName === 'manager') await manager.handle(interaction);
    else if (interaction.isChatInputCommand() && ['passport', 'passport-admin'].includes(interaction.commandName)) await passport.handle(interaction);
    else if (interaction.isModalSubmit() && interaction.customId.startsWith('manager:')) await manager.handleModal(interaction);
    else if (interaction.isChatInputCommand()) await movieNight.handle(interaction);
    else if (interaction.isMessageComponent()) await movieNight.handleComponent(interaction);
  } catch (error) {
    console.error('Unhandled interaction error', error);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: 'Marvin dropped the paperwork. Please try again.', ephemeral: true }).catch(() => {});
    }
  }
});
client.on(Events.GuildMemberUpdate, async (before, after) => {
  try {
    await passport.handleMemberUpdate(before, after);
  } catch (error) {
    console.error('Passport role-award error', error);
  }
});
const track = member => applications.sync(member).catch(() => console.warn('Listener application role sync failed.'));
client.on(Events.GuildMemberUpdate, (_, member) => track(member));
client.on(Events.GuildMemberAvailable, track);
client.on(Events.GuildMemberAdd, track);
client.on(Events.GuildMemberRemove, member => applications.clear(member.guild.id, member.id));
client.login(process.env.DISCORD_TOKEN);
