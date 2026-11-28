import { createClient } from '@libsql/client';

const client = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN,
});

// Jstris names can contain emoji and other symbols, so only whitespace, control characters and slashes are rejected.
// The u flag makes {1,40} count an emoji as one character.
const USERNAME_PATTERN = /^[^\s\p{Cc}/\\]{1,40}$/u;

let tableReady = false;

async function initDB() {
  await client.execute(`
    CREATE TABLE IF NOT EXISTS leaderboard (
      username TEXT PRIMARY KEY,
      sprint    TEXT NOT NULL,
      cheese    TEXT NOT NULL,
      survival  TEXT NOT NULL,
      ultra     TEXT NOT NULL
    )
  `);
}

function parseRow(row) {
  return {
    username: row.username,
    sprint:   JSON.parse(row.sprint),
    cheese:   JSON.parse(row.cheese),
    survival: JSON.parse(row.survival),
    ultra:    JSON.parse(row.ultra),
  };
}

// Returns the username in lowercase, or null if it can't be a Jstris username
function normalizeUsername(raw) {
  const username = String(raw ?? '').trim().toLowerCase();
  return USERNAME_PATTERN.test(username) ? username : null;
}

export default async function handler(req, res) {
  try {
    if (!tableReady) {
      await initDB();
      tableReady = true;
    }

    const endpoint = req.query.endpoint || '';

    if (endpoint === 'leaderboard') {
      // GET all leaderboard entries
      if (req.method === 'GET') {
        const result = await client.execute('SELECT * FROM leaderboard');
        return res.json(result.rows.map(parseRow));
      }

      // POST new leaderboard entry
      if (req.method === 'POST') {
        const username = normalizeUsername(req.body?.username);
        if (!username) return res.status(400).json({ error: 'Invalid username' });
        const { sprint, cheese, survival, ultra } = req.body;
        const existing = await client.execute({
          sql:  'SELECT username FROM leaderboard WHERE username = ?',
          args: [username],
        });
        if (existing.rows.length > 0) {
          return res.status(400).json({ error: 'Username already exists in leaderboard' });
        }
        await client.execute({
          sql:  'INSERT INTO leaderboard (username, sprint, cheese, survival, ultra) VALUES (?, ?, ?, ?, ?)',
          args: [username, JSON.stringify(sprint), JSON.stringify(cheese), JSON.stringify(survival), JSON.stringify(ultra)],
        });
        return res.json({ message: 'Created successfully' });
      }

      return res.status(405).json({ error: 'Method not allowed' });
    }

    // leaderboard/:username
    const userMatch = endpoint.match(/^leaderboard\/([^/]+)\/?$/);
    if (userMatch) {
      const username = normalizeUsername(userMatch[1]);
      if (!username) return res.status(400).json({ error: 'Invalid username' });

      // PUT updates a player's stats
      if (req.method === 'PUT') {
        const { sprint, cheese, survival, ultra } = req.body;
        const result = await client.execute({
          sql:  'UPDATE leaderboard SET sprint = ?, cheese = ?, survival = ?, ultra = ? WHERE username = ?',
          args: [JSON.stringify(sprint), JSON.stringify(cheese), JSON.stringify(survival), JSON.stringify(ultra), username],
        });
        if (result.rowsAffected === 0) {
          return res.status(404).json({ error: 'User not found' });
        }
        return res.json({ message: 'Updated successfully' });
      }

      // DELETE removes a player
      if (req.method === 'DELETE') {
        const result = await client.execute({
          sql:  'DELETE FROM leaderboard WHERE username = ?',
          args: [username],
        });
        if (result.rowsAffected === 0) {
          return res.status(404).json({ message: 'User not found' });
        }
        return res.status(200).json({ message: 'User deleted successfully' });
      }

      // GET returns one player
      if (req.method === 'GET') {
        const result = await client.execute({
          sql:  'SELECT * FROM leaderboard WHERE username = ?',
          args: [username],
        });
        if (result.rows.length === 0) {
          return res.status(404).json({ error: 'User not found' });
        }
        return res.json(parseRow(result.rows[0]));
      }

      return res.status(405).json({ error: 'Method not allowed' });
    }

    return res.status(400).json({ error: 'Unknown endpoint' });
  } catch (err) {
    console.error('Leaderboard API error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
