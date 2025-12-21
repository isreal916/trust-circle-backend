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

router.get("/activity/:wallet", async (req, res) => {
  const { wallet } = req.params;
  const client = await pool.connect();

  try {
    /* ---------- 1️⃣ Get user ---------- */
    const userResult = await client.query(
      `
      SELECT id FROM users WHERE sui_address = $1
      `,
      [wallet]
    );

    if (userResult.rows.length === 0) {
      return res.json({ activity: [] });
    }

    const userId = userResult.rows[0].id;

    /* ---------- 2️⃣ Contributions ---------- */
    const contributions = await client.query(
      `
      SELECT
        'contribution' AS type,
        c.circle_id,
        cir.name AS circle_name,
        c.round_number AS round,
        c.amount,
        c.created_at
      FROM contributions c
      JOIN circles cir ON cir.id = c.circle_id
      WHERE c.user_id = $1
      `,
      [userId]
    );

    /* ---------- 3️⃣ Payouts ---------- */
    const payouts = await client.query(
      `
      SELECT
        'payout' AS type,
        p.circle_id,
        cir.name AS circle_name,
        p.round_number AS round,
        p.amount,
        p.created_at
      FROM payouts p
      JOIN circles cir ON cir.id = p.circle_id
      WHERE p.user_id = $1
      `,
      [userId]
    );

    /* ---------- 4️⃣ Merge & sort ---------- */
    const activity = [...contributions.rows, ...payouts.rows].sort(
      (a, b) => new Date(b.created_at) - new Date(a.created_at)
    );

    res.json({ activity });
  } catch (err) {
    console.error("Wallet activity error:", err);
    res.status(500).json({ error: "Internal server error" });
  } finally {
    client.release();
  }
});



module.exports = router;
