# TetrisHelper

**Live site:** [tetris-helper.vercel.app](https://tetris-helper.vercel.app) · **Version:** 2.0.0

[Jstris](https://jstris.jezevec10.com) is a fast-paced, browser-based Tetris game with a public API for player statistics. TetrisHelper turns that data into a leaderboard and a side-by-side comparison of any two players.

## Features

- **Player comparison.** Enter two Jstris usernames to compare them in Sprint (40L, 20L, 100L, 1000L), Cheese (10L, 18L, 100L), Survival and Ultra: best, worst and average result, games played, and how long they have played the mode. The better value in each row is highlighted.
- **Leaderboard.** Every player that has been searched appears in a shared leaderboard for each mode and variant, best result first. Any column can be sorted by clicking its header.
- **Refresh.** One click updates every player from Jstris and shows the progress. Next to the button, "(Updated … ago)" shows how old the oldest data in the table is.
- **Clear feedback.** Unknown names, players with no games, rate limits and server problems each get their own message.

## How it works

```mermaid
flowchart LR
    B[Browser<br>index.html + APIscripts.js] -->|"GET a leaderboard,<br>POST or DELETE a username<br>[JSON over HTTPS]"| F[Vercel function<br>api/leaderboard.js]
    F -->|"GET a player's records,<br>9 requests at once<br>[JSON over HTTPS]"| J[Jstris API]
    F -->|"Read and save players,<br>records and limits<br>[SQL]"| T[(Turso<br>libSQL / SQLite)]
```

- The frontend is plain HTML, CSS and JavaScript. It never talks to Jstris and never sends statistics, only usernames.
- One Vercel serverless function, `api/leaderboard.js`, does everything else. When a player is searched, it asks Jstris for all nine variants at once, keeps only the ones the player has played, and saves the player and their records in a single transaction.
- Data younger than one minute is served from the database instead of asking Jstris again.
- Jstris identifies games and variants by number. Those numbers live in one map (`JSTRIS_MODES`) on the server; everywhere else a variant is called by its label, such as `40L` or `10L`.

## API

All requests go to `/api/leaderboard`.

| Request | What it does |
|---|---|
| `GET ?mode=sprint&type=40L` | Every player with their result in that variant, best first. Players who never played it come last. |
| `POST` with `{ "username": "WestL" }` | Adds or refreshes a player. The server gets the stats from Jstris itself and returns the player with all their records. |
| `DELETE ?username=westl` | Removes a player and all their records. |

| Status | Meaning |
|---|---|
| 200 | Done. A `warning` field means saved data was returned instead of fresh data (the player is gone from Jstris, or the refresh limit was reached). |
| 400 | Invalid username, mode or variant. |
| 404 | Jstris doesn't know this player, or the player to delete doesn't exist. |
| 422 | The player exists but has never played any of these modes, so nothing is saved. |
| 429 | Too many additions or deletions from this address this hour. |
| 502 | Jstris is not responding. |
| 500 | Something went wrong on the server. Details go to the Vercel logs only. |

## Database

```mermaid
erDiagram
    players ||--o{ records : "has"
    players {
        TEXT username PK "lowercase nickname"
        TEXT display_name "spelling used by Jstris"
        INTEGER updated_at "seconds; NULL = never refreshed"
    }
    records {
        TEXT username PK, FK
        TEXT mode PK "sprint, cheese, survival, ultra"
        TEXT type PK "40L, 10L, standard..."
        REAL min
        REAL max
        REAL avg
        INTEGER games
        TEXT first_played "YYYY-MM-DD"
    }
    rate_limits {
        TEXT ip_hash PK
        TEXT action PK "add, refresh, delete"
        INTEGER window_start
        INTEGER count
    }
```

- Facts about a player (name, last refresh) are stored once in `players`; results are stored per mode and variant in `records`. A variant the player never played has no row.
- `first_played` is a date rather than "days played", so "Playing For (days)" is calculated when it's shown and never goes stale.
- `rate_limits` is unrelated to players: it counts actions per hashed IP address.

## Protecting the site and Jstris

- **Statistics only come from Jstris.** The browser can't send or change them.
- **Input is checked on the server.** Usernames may contain emoji and symbols but not spaces, slashes or control characters. Every SQL value is passed as a parameter, never pasted into the query text.
- **Hourly limits per IP address:** 10 new players, 60 refreshes and 5 deletions. Answers served from the one-minute cache don't count.
- **Privacy.** Only an HMAC-SHA-256 of the IP address is stored, made with a secret key kept in Vercel's environment variables. Counters older than 24 hours are deleted the next time someone adds, refreshes or deletes a player.

## Project structure

```
TetrisHelper/
├── main/                 the folder Vercel serves
│   ├── index.html        page structure
│   ├── style.css         styles
│   ├── APIscripts.js     everything the browser does
│   ├── api/
│   │   └── leaderboard.js    the server: Jstris, database, limits
│   └── images/
└── package.json          one dependency: @libsql/client
```

## Running your own copy

1. Create a [Turso](https://turso.tech) database and run this SQL in its console:

   ```sql
   CREATE TABLE players (
     username     TEXT PRIMARY KEY,
     display_name TEXT NOT NULL,
     updated_at   INTEGER
   );
   CREATE TABLE records (
     username     TEXT NOT NULL,
     mode         TEXT NOT NULL,
     type         TEXT NOT NULL,
     min          REAL NOT NULL,
     max          REAL NOT NULL,
     avg          REAL NOT NULL,
     games        INTEGER NOT NULL,
     first_played TEXT,
     PRIMARY KEY (username, mode, type)
   );
   CREATE TABLE rate_limits (
     ip_hash      TEXT NOT NULL,
     action       TEXT NOT NULL,
     window_start INTEGER NOT NULL,
     count        INTEGER NOT NULL,
     PRIMARY KEY (ip_hash, action)
   );
   ```

2. Import the repository into [Vercel](https://vercel.com) with `main` as the root directory.
3. Add these environment variables to the Vercel project:

   | Name | Value |
   |---|---|
   | `TURSO_DATABASE_URL` | The database URL from Turso (`libsql://…`) |
   | `TURSO_AUTH_TOKEN` | A token for that database |
   | `IP_HASH_SALT` | A long random string, e.g. from `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |

4. Deploy. To run it locally, use `npm install` and then `vercel dev` with the same variables.

## Ideas for later

- Trends over time: personal-best progression, attacks per minute, daily activity.
- Caching the leaderboard on Vercel's CDN if traffic grows.
- A scheduled job (Vercel Cron) to refresh players and clean up old counters without waiting for a visitor.

## Team

**IdeaForge** — [Yevgeniy](https://github.com/yevexe) and [Daniel](https://github.com/AtomicRecall). We designed and built the frontend, the backend and the database together.

Player data comes from the public [Jstris](https://jstris.jezevec10.com) API by jezevec10.
