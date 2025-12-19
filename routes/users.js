const express = require('express');
let  pool  = require('../db.js');
const router = express.Router();

/**
 * Create user if not exiclests (wallet-based)
 */
router.post('/', async (req, res) => {
  const { sui_address, email } = req.body;

  const result = await pool.query(
    `
    insert into users (sui_address, email)
    values ($1, $2)
    on conflict (sui_address)
    do update set email = excluded.email
    returning *
    `,
    [sui_address, email || null]
  );

  res.json(result.rows[0]);
});

/**
 * Get all circles user belongs to
 */
router.get('/:userId/circles', async (req, res) => {
  const result = await pool.query(
    `
    select c.*, m.role, m.joined_at
    from memberships m
    join circles c on c.id = m.circle_id
    where m.user_id = $1
    `,
    [req.params.userId]
  );

  res.json(result.rows);
});

module.exports = router;
