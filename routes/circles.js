const express = require("express");
let pool = require("../db.js");

const router = express.Router();

/**
 * Create circle after Sui tx
 */

// let { getUserByAddress, upsertUser } = require("../utils/getUserByAddress.js");

async function upsertUser(client, wallet) {
  // 1️⃣ Try to insert the user
  const insertResult = await client.query(
    `
    INSERT INTO users (sui_address, created_at)
    VALUES ($1, NOW())
    ON CONFLICT (sui_address) DO NOTHING
    RETURNING *
    `,
    [wallet]
  );

  // 2️⃣ If inserted, return it
  if (insertResult.rows[0]) return insertResult.rows[0];

  // 3️⃣ If already exists, fetch and return
  const existingResult = await client.query(
    `SELECT * FROM users WHERE sui_address = $1`,
    [wallet]
  );
  return existingResult.rows[0];
}

// /sync endpoint
router.post('/sync', async (req, res) => {
  const {
    sui_object_id,
    creator_address,
    members,
    contribution_amount,
    current_round,
    total_rounds,
    active,
    name,
    description,
    escrow_object_id,
    payout_order,
  } = req.body;

  if (!sui_object_id || !creator_address || !members?.length || !payout_order?.length) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1️⃣ Upsert creator
    const creator = await upsertUser(client, creator_address);

    // 2️⃣ Ensure creator is included in members and payout_order
    if (!members.includes(creator_address)) members.push(creator_address);
    if (!payout_order.includes(creator_address)) payout_order.push(creator_address);

    // 3️⃣ Upsert all members
    const memberUsers = [];
    for (const wallet of members) {
      const user = await upsertUser(client, wallet);
      memberUsers.push({ wallet, id: user.id });
    }

    // 4️⃣ Insert or update circle
    const circleResult = await client.query(
      `
      INSERT INTO circles (
        sui_object_id, creator_id, name, current_round, total_rounds, contribution_amount, active, escrow_object_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (sui_object_id) DO UPDATE
      SET current_round = excluded.current_round,
          total_rounds = excluded.total_rounds,
          contribution_amount = excluded.contribution_amount,
          active = excluded.active,
          escrow_object_id = excluded.escrow_object_id
      RETURNING id
      `,
      [
        sui_object_id,
        creator.id,
        name || `Circle ${sui_object_id.slice(0, 6)}`,
        current_round ?? 1,
        total_rounds ?? 4,
        contribution_amount ?? 0,
        active ?? true,
        escrow_object_id ?? null,
      ]
    );

    const circleId = circleResult.rows[0].id;

    // 5️⃣ Insert memberships with 1-based payout_position
    for (let i = 0; i < payout_order.length; i++) {
      const wallet = payout_order[i];
      const user = memberUsers.find(u => u.wallet === wallet);
      if (!user) continue;

      await client.query(
        `
        INSERT INTO memberships (user_id, circle_id, role, joined_at, payout_position)
        VALUES ($1, $2, $3, NOW(), $4)
        ON CONFLICT (user_id, circle_id) DO UPDATE
        SET payout_position = excluded.payout_position
        `,
        [user.id, circleId, 'member', i + 1]
      );
    }

    await client.query('COMMIT');
    res.json({ success: true, circleId });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Sync circle error:', err);
    res.status(500).json({ error: 'Internal server error' });
  } finally {
    client.release();
  }
});


module.exports = router;
