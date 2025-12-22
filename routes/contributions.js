const express = require('express');
let  pool  = require('../db.js');
const router = express.Router();
const {upsertUser} = require('../utils/getUserByAddress.js');

router.post('/sync', async (req, res) => {
  const {
    sui_object_id,
    user_address,
    tx_digest,
    round_number,
    payout_executed,
  } = req.body;

  if (!sui_object_id || !user_address || !tx_digest || !round_number) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    /* 1️⃣ User */
    const user = await upsertUser(client, user_address);

    /* 2️⃣ Circle (LOCKED) */
    const circleRes = await client.query(
      `
      SELECT id, current_round, total_rounds, contribution_amount
      FROM circles
      WHERE sui_object_id = $1
      FOR UPDATE
      `,
      [sui_object_id]
    );

    if (!circleRes.rows.length) {
      throw new Error('Circle not found');
    }

    const circle = circleRes.rows[0];

    /* 3️⃣ Prevent double contribution */
    const existing = await client.query(
      `
      SELECT id FROM contributions
      WHERE circle_id = $1
        AND user_id = $2
        AND round_number = $3
      `,
      [circle.id, user.id, round_number]
    );

    if (existing.rows.length) {
      throw new Error('Contribution already recorded');
    }

    /* 4️⃣ Insert contribution */
    await client.query(
      `
      INSERT INTO contributions (
        circle_id,
        user_id,
        sui_tx_id,
        round_number,
        created_at
      )
      VALUES ($1,$2,$3,$4,NOW())
      `,
      [circle.id, user.id, tx_digest, round_number]
    );

    /* 5️⃣ Handle payout */
    if (payout_executed === true) {
      // 5a️⃣ Find payout recipient
      const recipientRes = await client.query(
        `
        SELECT user_id
        FROM memberships
        WHERE circle_id = $1
          AND payout_position = $2
        `,
        [circle.id, round_number]
      );

      if (!recipientRes.rows.length) {
        throw new Error('Payout recipient not found');
      }

      // 5b️⃣ Calculate payout amount
      const membersCountRes = await client.query(
        `SELECT COUNT(*) FROM memberships WHERE circle_id = $1`,
        [circle.id]
      );

      const membersCount = Number(membersCountRes.rows[0].count);
      const payoutAmount =
        Number(circle.contribution_amount) * membersCount;

      // 5c️⃣ Insert payout (idempotent)
      await client.query(
        `
        INSERT INTO payouts (
          circle_id,
          user_id,
          round_number,
          amount,
          tx_digest,
          created_at
        )
        VALUES ($1,$2,$3,$4,$5,NOW())
        ON CONFLICT (circle_id, round_number) DO NOTHING
        `,
        [
          circle.id,
          recipientRes.rows[0].user_id,
          round_number,
          payoutAmount,
          tx_digest,
        ]
      );

      // 5d️⃣ Advance round
      const nextRound = circle.current_round + 1;
      const completed = nextRound > circle.total_rounds;

      await client.query(
        `
        UPDATE circles
        SET current_round = $1,
            active = $2
        WHERE id = $3
        `,
        [
          completed ? circle.current_round : nextRound,
          !completed,
          circle.id,
        ]
      );
    }

    await client.query('COMMIT');

    res.json({ success: true, payout_executed });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Contribution sync error:', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

module.exports = router;