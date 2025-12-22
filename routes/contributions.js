const express = require('express');
let  pool  = require('../db.js');
const router = express.Router();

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
router.post('/contribute/sync', async (req, res) => {
  const {
    sui_object_id,
    user_address,
    tx_digest,
    round_number,
    payout_executed, // true if on-chain payout happened
  } = req.body;

  if (!sui_object_id || !user_address || !tx_digest || !round_number) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // 1️⃣ Get user
    const user = await upsertUser(client, user_address);

    // 2️⃣ Get circle
    const circleRes = await client.query(
      `SELECT id, current_round, total_rounds
       FROM circles
       WHERE sui_object_id = $1
       FOR UPDATE`,
      [sui_object_id]
    );

    if (!circleRes.rows.length) {
      throw new Error('Circle not found');
    }

    const circle = circleRes.rows[0];

    // 3️⃣ Prevent double contribution
    const existing = await client.query(
      `SELECT id FROM contributions
       WHERE circle_id = $1
         AND user_id = $2
         AND round_number = $3`,
      [circle.id, user.id, round_number]
    );

    if (existing.rows.length) {
      throw new Error('Contribution already recorded');
    }

    // 4️⃣ Insert contribution
    await client.query(
      `
      INSERT INTO contributions (
        circle_id,
        user_id,
        sui_tx_id,
        round_number,
        created_at
      ) VALUES ($1, $2, $3, $4, NOW())
      `,
      [circle.id, user.id, tx_digest, round_number]
    );

    // 5️⃣ If payout happened, advance round
    if (payout_executed === true) {
      const nextRound = circle.current_round + 1;
      const isCompleted = nextRound > circle.total_rounds;

      await client.query(
        `
        UPDATE circles
        SET
          current_round = $1,
          active = $2
        WHERE id = $3
        `,
        [
          isCompleted ? circle.current_round : nextRound,
          !isCompleted,
          circle.id,
        ]
      );
      
    }

    await client.query('COMMIT');

    res.json({
      success: true,
      payout_executed,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Contribution sync error:', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

module.exports = router;