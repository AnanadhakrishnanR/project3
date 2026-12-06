const express = require('express');
const { Pool } = require('pg');
const { createClient } = require('redis');

const app = express();
app.use(express.json());

// Database settings come from PG* environment variables
const db = new Pool({ connectionTimeoutMillis: 3000 });
db.on('error', (err) => console.error('DB error:', err.message));

const cache = createClient({
  url: process.env.REDIS_URL,
  disableOfflineQueue: true,
});
cache.on('error', (err) => console.error('Redis error:', err.message));
cache.connect().catch((err) => console.error(err.message));

app.get('/', (req, res) => res.send('Project 3 is running'));

app.get('/health', async (req, res) => {
  try {
    await db.query('SELECT 1');
    await cache.ping();
    res.json({ status: 'ok' });
  } catch (err) {
    res.status(503).json({ status: 'error', message: err.message });
  }
});

app.get('/visits', async (req, res) => {
  res.json({ visits: await cache.incr('visits') });
});

app.get('/notes', async (req, res) => {
  const saved = await cache.get('notes');
  if (saved) return res.json(JSON.parse(saved));
  const result = await db.query('SELECT id, text FROM notes ORDER BY id');
  await cache.set('notes', JSON.stringify(result.rows), { EX: 30 });
  res.json(result.rows);
});

app.post('/notes', async (req, res) => {
  const text = req.body?.text;
  if (!text) return res.status(400).json({ error: 'text is required' });
  const result = await db.query(
    'INSERT INTO notes (text) VALUES ($1) RETURNING id, text', [text]);
  await cache.del('notes');
  res.status(201).json(result.rows[0]);
});

process.on('SIGTERM', () => process.exit(0));
app.listen(3000, () => console.log('Listening on 3000'));
