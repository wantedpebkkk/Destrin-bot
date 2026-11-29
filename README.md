# Destrin

Destrin is planned as a Discord moderation, security, and ticket bot. This repository is an initial foundation, not a feature-complete bot: the referenced `DESTRIN_MASTER_PROMPT.md` and `docs/` requirements were not present when this scaffold was created. See [`docs/ROADMAP.md`](docs/ROADMAP.md) for what remains before feature work can be considered complete.

## Requirements

- Node.js 22 or newer
- A Discord application and bot token
- Message Content Intent enabled for the application and bot

## Setup

1. Install dependencies with `npm install`.
2. Set `DISCORD_TOKEN` in the process environment. Never commit the token.
3. Optionally set `COMMAND_PREFIX` (defaults to `?`) and `DATABASE_PATH` (defaults to `data/destrin.sqlite`).
4. Run `npm start`.

Run the foundation tests with `npm test`.

Only `?help` and `?ping` are currently registered. Help output is generated from registered commands; moderation, security, ticketing, and community features are not implemented yet.

## Project documents

- [Architecture](docs/ARCHITECTURE.md)
- [Implementation roadmap](docs/ROADMAP.md)
- [Database design](docs/DATABASE_DESIGN.md)
