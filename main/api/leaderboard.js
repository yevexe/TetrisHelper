import { createClient } from '@libsql/client';

const client = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN,
});

// Jstris names can contain emoji and other symbols, so only whitespace, control characters and slashes are rejected.
// The u flag makes {1,40} count an emoji as one character.
const USERNAME_PATTERN = /^[^\s\p{Cc}/\\]{1,40}$/u;

// Jstris identifies games and their variants by number. The numbers are only used to build Jstris requests,
// everywhere else (database, frontend) a variant is called by its label.
const JSTRIS_MODES = {
  sprint:   { game: 1, types: { '40L': 1, '20L': 2, '100L': 3, '1000L': 4 } },
  cheese:   { game: 3, types: { '10L': 1, '18L': 2, '100L': 3 } },
  survival: { game: 4, types: { standard: 1 } },
  ultra:    { game: 5, types: { standard: 1 } },
};

// Sprint and cheese are races, so the lowest time is best. Survival and ultra are won by the highest result
const BEST_FIRST = { sprint: 'min ASC', cheese: 'min ASC', survival: 'max DESC', ultra: 'max DESC' };

// A player saved less than this many seconds ago is served from the database without asking Jstris
const FRESH_SECONDS = 60;
const JSTRIS_TIMEOUT_MS = 8000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Returns the username in lowercase, or null if it can't be a Jstris username
function normalizeUsername(raw) {
  const username = String(raw ?? '').trim().toLowerCase();
  return USERNAME_PATTERN.test(username) ? username : null;
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

// Jstris counts "days" back from today, so the date of the first game never goes stale once it's stored
function daysAgoToDate(days) {
  return days > 0 ? new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10) : null;
}

function daysSince(date) {
  return date ? Math.floor((Date.now() - Date.parse(date)) / DAY_MS) : null;
}

// Asks Jstris for every variant of every mode at once (9 requests).
// Returns null when Jstris doesn't know the player, throws when Jstris can't be reached.
async function fetchFromJstris(name) {
  const results = await Promise.all(Object.entries(JSTRIS_MODES).flatMap(([mode, { game, types }]) =>
    Object.entries(types).map(async ([type, number]) => {
      const res = await fetch(
        `https://jstris.jezevec10.com/api/u/${encodeURIComponent(name)}/records/${game}?mode=${number}`,
        { signal: AbortSignal.timeout(JSTRIS_TIMEOUT_MS) }
      );
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Jstris answered ${res.status}`);
      const data = await res.json();
      return data.error ? null : { mode, type, data };
    })
  ));
  if (results.includes(null)) return null;

  return {
    displayName: results[0].data.name || name,
    // Variants the player never played are not stored: no record means no data
    records: results
      .filter(({ data }) => data.games > 0)
      .map(({ mode, type, data }) => ({
        mode,
        type,
        min: data.min,
        max: data.max,
        avg: data.avg,
        games: data.games,
        first_played: daysAgoToDate(data.days),
      })),
  };
}

// Returns the saved player with all their records, or null if they were never saved
async function loadSavedPlayer(username) {
  const [player, records] = await client.batch([
    { sql: 'SELECT display_name, updated_at FROM players WHERE username = ?', args: [username] },
    { sql: 'SELECT mode, type, min, max, avg, games, first_played FROM records WHERE username = ?', args: [username] },
  ], 'read');
  if (player.rows.length === 0) return null;

  return {
    displayName: player.rows[0].display_name,
    updatedAt: player.rows[0].updated_at,
    records: records.rows.map(row => ({
      mode: row.mode,
      type: row.type,
      min: row.min,
      max: row.max,
      avg: row.avg,
      games: row.games,
      first_played: row.first_played,
    })),
  };
}

// Replaces everything stored about the player in one transaction, so a failure can't leave half of it updated
async function savePlayer(username, player, updatedAt) {
  await client.batch([
    {
      sql:  `INSERT INTO players (username, display_name, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(username) DO UPDATE SET display_name = excluded.display_name, updated_at = excluded.updated_at`,
      args: [username, player.displayName, updatedAt],
    },
    { sql: 'DELETE FROM records WHERE username = ?', args: [username] },
    ...player.records.map(record => ({
      sql:  'INSERT INTO records (username, mode, type, min, max, avg, games, first_played) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      args: [username, record.mode, record.type, record.min, record.max, record.avg, record.games, record.first_played],
    })),
  ], 'write');
}

// What the frontend gets for one player. "days" (Playing For) is counted at answer time, so it is never stale
function playerResponse(username, player, updatedAt, warning) {
  return {
    username,
    displayName: player.displayName,
    updatedAt,
    records: player.records.map(({ first_played, ...record }) => ({ ...record, days: daysSince(first_played) })),
    ...(warning && { warning }),
  };
}

// GET ?mode=sprint&type=40L — every player with their result in that variant, best first
async function getLeaderboard(req, res) {
  const { mode, type } = req.query;
  // Object.hasOwn only sees the map's own keys, so names like "toString" or "__proto__" are rejected
  if (!Object.hasOwn(JSTRIS_MODES, mode) || !Object.hasOwn(JSTRIS_MODES[mode].types, type)) {
    return res.status(400).json({ error: 'Unknown mode or type' });
  }

  // LEFT JOIN keeps players who never played this variant, "r.username IS NULL" lists them last.
  // BEST_FIRST comes from the map above, never from the request, so it is safe to put into the SQL text
  const result = await client.execute({
    sql:  `SELECT p.username, p.display_name, p.updated_at, r.min, r.max, r.avg, r.games,
                  CAST(julianday('now') - julianday(r.first_played) AS INTEGER) AS days
           FROM players p
           LEFT JOIN records r ON r.username = p.username AND r.mode = ? AND r.type = ?
           ORDER BY r.username IS NULL, r.${BEST_FIRST[mode]}, p.display_name`,
    args: [mode, type],
  });
  return res.json(result.rows.map(row => ({
    username: row.username,
    display_name: row.display_name,
    updated_at: row.updated_at,
    min: row.min,
    max: row.max,
    avg: row.avg,
    games: row.games,
    days: row.days,
  })));
}

// POST { username } — adds a player or refreshes one whose data is older than FRESH_SECONDS.
// The stats always come from Jstris, never from the request
async function addPlayer(req, res) {
  const name = String(req.body?.username ?? '').trim();
  const username = normalizeUsername(name);
  if (!username) return res.status(400).json({ error: 'Invalid username' });

  const saved = await loadSavedPlayer(username);
  if (saved && saved.updatedAt !== null && nowSeconds() - saved.updatedAt < FRESH_SECONDS) {
    return res.json(playerResponse(username, saved, saved.updatedAt));
  }

  let fresh;
  try {
    // Jstris is asked with the spelling it uses itself, so the display name keeps its capital letters
    fresh = await fetchFromJstris(saved ? saved.displayName : name);
  } catch (err) {
    console.error('Jstris request failed:', err);
    return res.status(502).json({ error: 'Jstris is not responding, please try again later' });
  }

  if (!fresh) {
    if (!saved) return res.status(404).json({ error: 'Player not found' });
    // A saved player Jstris no longer finds (renamed or deleted) keeps the old data
    return res.json(playerResponse(username, saved, saved.updatedAt, `Couldn't refresh ${saved.displayName}: player not found on Jstris`));
  }
  if (fresh.records.length === 0) {
    return res.status(422).json({ error: "This player hasn't played any of these modes yet" });
  }

  const updatedAt = nowSeconds();
  await savePlayer(username, fresh, updatedAt);
  return res.json(playerResponse(username, fresh, updatedAt));
}

// DELETE ?username=westl — removes the player and all their records in one transaction
async function deletePlayer(req, res) {
  const username = normalizeUsername(req.query.username);
  if (!username) return res.status(400).json({ error: 'Invalid username' });

  const [, deleted] = await client.batch([
    { sql: 'DELETE FROM records WHERE username = ?', args: [username] },
    { sql: 'DELETE FROM players WHERE username = ?', args: [username] },
  ], 'write');
  if (deleted.rowsAffected === 0) {
    return res.status(404).json({ error: 'User not found' });
  }
  return res.json({ message: 'User deleted successfully' });
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') return await getLeaderboard(req, res);
    if (req.method === 'POST') return await addPlayer(req, res);
    if (req.method === 'DELETE') return await deletePlayer(req, res);
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('Leaderboard API error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
