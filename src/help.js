import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
} from "discord.js";
import { getAuthorizedCommands } from "./permissions.js";

const colors = {
  primary: 0x151b2b,
  secondary: 0x303b63,
  accent: 0xa9b8f5,
};

function categoriesFor(commands) {
  return [...new Set(commands.map((command) => command.category))].sort((a, b) =>
    a.localeCompare(b),
  );
}

function categoryMenu(categories, selected) {
  if (!categories.length) {
    return [];
  }
  const menu = new StringSelectMenuBuilder()
    .setCustomId("destrin-help:category")
    .setPlaceholder("Choose an available category")
    .addOptions(
      categories.slice(0, 25).map((category) => ({
        label: category.slice(0, 100),
        value: category,
        default: category === selected,
      })),
    );
  return [new ActionRowBuilder().addComponents(menu)];
}

async function getFreshContext(context) {
  const original = context.message;
  if (!original.guild || original.author.id === context.ownerId) {
    return context;
  }
  try {
    const member = await original.guild.members.fetch({
      user: original.author.id,
      force: true,
    });
    return { ...context, message: { ...original, member } };
  } catch {
    return { ...context, message: { ...original, member: null } };
  }
}

async function render(context, category, page, home = false) {
  const freshContext = await getFreshContext(context);
  const authorized = await getAuthorizedCommands(context.registry, freshContext);
  const categories = categoriesFor(authorized);
  const currentCategory = categories.includes(category) ? category : categories[0];
  const embed = new EmbedBuilder()
    .setColor(colors.primary)
    .setAuthor({ name: "Destrin • Command Center" })
    .setFooter({ text: "Destrin • Midnight Indigo" });

  if (home || !currentCategory) {
    embed
      .setTitle("Welcome to Destrin")
      .setDescription(
        [
          "Browse the commands available to you using the category menu.",
          categories.length
            ? `**Available categories**\n${categories.map((name) => `• ${name}`).join("\n")}`
            : "No commands are currently available to you.",
          context.supportUrl ? `[Support](${context.supportUrl})` : "",
          context.client ? `[Invite Destrin](${context.client.generateInvite({ scopes: ["bot", "applications.commands"], permissions: [] })})` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      );
    return {
      embeds: [embed],
      components: categoryMenu(categories, undefined),
    };
  }

  const commands = authorized.filter((command) => command.category === currentCategory);
  const pageSize = 5;
  const pageCount = Math.max(1, Math.ceil(commands.length / pageSize));
  const currentPage = Math.min(Math.max(0, page), pageCount - 1);
  const pageCommands = commands.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const commandDetails = await Promise.all(
    pageCommands.map((command) =>
      typeof command.helpDetails === "function"
        ? command.helpDetails(freshContext)
        : command,
    ),
  );
  embed
    .setTitle(currentCategory)
    .setDescription(
      pageCommands
        .map((command, index) => {
          const details = commandDetails[index];
          const aliases = command.aliases?.length
            ? `\nAliases: ${command.aliases.map((alias) => `\`${context.prefix}${alias}\``).join(", ")}`
            : "";
          const usage = details.usage ? `\nUsage: \`${context.prefix}${details.usage}\`` : "";
          const example = details.example ? `\nExample: \`${context.prefix}${details.example}\`` : "";
          const status = command.availability === "unavailable" ? "\n**Unavailable**" : "";
          return `**${context.prefix}${command.name}** — ${details.description}${usage}${example}${aliases}${status}`;
        })
        .join("\n\n")
        .slice(0, 3900) || "No commands in this category.",
    )
    .setFooter({ text: `Page ${currentPage + 1} of ${pageCount} • Destrin` });

  const rows = categoryMenu(categories, currentCategory);
  rows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("destrin-help:back")
        .setLabel("Back")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(!context.previousCategory),
      new ButtonBuilder()
        .setCustomId("destrin-help:home")
        .setLabel("Home")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId("destrin-help:previous")
        .setLabel("Previous")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(currentPage === 0),
      new ButtonBuilder()
        .setCustomId("destrin-help:next")
        .setLabel("Next")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(currentPage >= pageCount - 1),
    ),
  );
  return { embeds: [embed], components: rows };
}

export async function showHelp(message, context) {
  let dm;
  try {
    dm = await message.author.send(await render(context, null, 0, true));
  } catch {
    await message.reply("I couldn't send your private help menu. Please enable direct messages from server members.");
    return;
  }

  let category = null;
  let previousCategory = null;
  let page = 0;
  let home = true;
  const collector = dm.createMessageComponentCollector({ time: 120_000 });
  collector.on("collect", async (interaction) => {
    if (interaction.user.id !== message.author.id) {
      await interaction.reply({ content: "This help menu belongs to another user.", ephemeral: true });
      return;
    }

    try {
      const freshContext = await getFreshContext(context);
      const available = await getAuthorizedCommands(context.registry, freshContext);
      const categories = categoriesFor(available);
      if (interaction.customId === "destrin-help:category" && interaction.isStringSelectMenu()) {
        previousCategory = category;
        category = categories.includes(interaction.values[0]) ? interaction.values[0] : null;
        page = 0;
        home = !category;
      } else if (interaction.customId === "destrin-help:back") {
        category = categories.includes(previousCategory) ? previousCategory : null;
        previousCategory = null;
        page = 0;
        home = !category;
      } else if (interaction.customId === "destrin-help:home") {
        category = null;
        previousCategory = null;
        page = 0;
        home = true;
      } else if (interaction.customId === "destrin-help:previous") {
        page = Math.max(0, page - 1);
        home = false;
      } else if (interaction.customId === "destrin-help:next") {
        page++;
        home = false;
      }

      if (category && !categories.includes(category)) {
        category = null;
        page = 0;
        home = true;
      }
      await interaction.update(
        await render({ ...context, previousCategory }, category, page, home),
      );
    } catch {
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({ content: "This help menu has expired. Run `?help` to open a new one.", ephemeral: true }).catch(() => {});
      }
    }
  });
  collector.on("end", () => {
    dm.edit({ components: [] }).catch(() => {});
  });
}

export const helpColors = colors;
