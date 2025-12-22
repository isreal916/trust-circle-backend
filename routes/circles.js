const express = require("express");
const pool = require("../db.js");
const  {upsertUser}  = require("../utils/getUserByAddress.js");
const router = express.Router();



 

/**
 * Sync circle after Sui transaction
 */
router.post("/sync", async (req, res) => {
  const {
    sui_object_id,
    creator_address,
    members, // [{ address, name }]
    payout_order,

    name,
    contribution_amount,
    current_round,
    total_rounds,
    active,
    escrow_object_id,

    payout_executed,
    tx_digest,
    round_number,
  } = req.body;

  if (!sui_object_id || !creator_address || !members?.length) {
    return res.status(400).json({ error: "Missing required fields" });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    /* ---------- 1️⃣ Upsert creator ---------- */
    const creator = await upsertUser(client, creator_address);

    /* ---------- 2️⃣ Normalize members ---------- */
    const normalizedMembers = [...members];

    if (!normalizedMembers.some(m => m.address === creator_address)) {
      normalizedMembers.push({
        address: creator_address,
        name: "Creator",
      });
    }

    /* ---------- 3️⃣ Upsert users ---------- */
    const userMap = new Map();

    for (const m of normalizedMembers) {
      const user = await upsertUser(client, m.address);
      userMap.set(m.address, user.id);
    }

    /* ---------- 4️⃣ Upsert circle ---------- */
    const circleRes = await client.query(
      `
      INSERT INTO circles (
        sui_object_id,
        creator_id,
        name,
        current_round,
        total_rounds,
        contribution_amount,
        active,
        escrow_object_id
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (sui_object_id)
      DO UPDATE SET
        current_round = EXCLUDED.current_round,
        total_rounds = EXCLUDED.total_rounds,
        contribution_amount = EXCLUDED.contribution_amount,
        active = EXCLUDED.active,
        escrow_object_id = EXCLUDED.escrow_object_id
      RETURNING id
      `,
      [
        sui_object_id,
        creator.id,
        name || `Circle ${sui_object_id.slice(0, 6)}`,
        current_round ?? 1,
        total_rounds ?? normalizedMembers.length,
        contribution_amount ?? 0,
        active ?? true,
        escrow_object_id ?? null,
      ]
    );

    const circleId = circleRes.rows[0].id;

    /* ---------- 5️⃣ Memberships (WITH NAME) ---------- */
    for (let i = 0; i < payout_order.length; i++) {
      const wallet = payout_order[i];
      const userId = userMap.get(wallet);
      const member = normalizedMembers.find(m => m.address === wallet);

      if (!userId) continue;

      await client.query(
        `
        INSERT INTO memberships (
          user_id,
          circle_id,
          display_name,
          role,
          payout_position,
          joined_at
        )
        VALUES ($1,$2,$3,'member',$4,NOW())
        ON CONFLICT (user_id, circle_id)
        DO UPDATE SET
          payout_position = EXCLUDED.payout_position,
          display_name = EXCLUDED.display_name
        `,
        [userId, circleId, member?.name || null, i + 1]
      );
    }

    /* ---------- 6️⃣ Record payout ---------- */
    if (payout_executed === true) {
      const recipientRes = await client.query(
        `
        SELECT user_id
        FROM memberships
        WHERE circle_id = $1
          AND payout_position = $2
        `,
        [circleId, current_round]
      );

      if (recipientRes.rows[0]) {
        const amount = Number(contribution_amount) * normalizedMembers.length;

        await client.query(
          `
          INSERT INTO payouts (
            circle_id,
            user_id,
            round_number,
            amount,
            tx_digest
          )
          VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (circle_id, round_number) DO NOTHING
          `,
          [
            circleId,
            recipientRes.rows[0].user_id,
            round_number,
            amount,
            tx_digest,
          ]
        );
      }
    }

    await client.query("COMMIT");

    res.json({ success: true, circle_id: circleId });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  } finally {
    client.release();
  }
});



router.get("/:circleId", async (req, res) => {
  const { circleId } = req.params;
  const client = await pool.connect();

  try {
    /* ---------- Circle ---------- */
    const circleRes = await client.query(
      `
      SELECT id, name, contribution_amount, current_round, total_rounds, active
      FROM circles
      WHERE id = $1
      `,
      [circleId]
    );

    if (!circleRes.rows[0]) {
      return res.status(404).json({ error: "Circle not found" });
    }

    const circle = circleRes.rows[0];

    /* ---------- Members ---------- */
    const membersRes = await client.query(
      `
      SELECT
        u.sui_address AS wallet,
        m.display_name AS name,
        m.payout_position,
        EXISTS (
          SELECT 1 FROM contributions c
          WHERE c.circle_id = m.circle_id
            AND c.user_id = m.user_id
            AND c.round_number = $2
        ) AS has_paid_current_round
      FROM memberships m
      JOIN users u ON u.id = m.user_id
      WHERE m.circle_id = $1
      ORDER BY m.payout_position
      `,
      [circleId, circle.current_round]
    );

    const members = membersRes.rows;
    const paid = members.filter(m => m.has_paid_current_round);
    const unpaid = members.filter(m => !m.has_paid_current_round);

    /* ---------- Contributions ---------- */
    const contributions = await client.query(
      `
      SELECT
        'contribution' AS type,
        m.display_name AS user,
        u.sui_address AS wallet,
        c.round_number AS round,
        c.amount,
        c.created_at
      FROM contributions c
      JOIN users u ON u.id = c.user_id
      JOIN memberships m
        ON m.user_id = u.id
       AND m.circle_id = c.circle_id
      WHERE c.circle_id = $1
      `
      ,[circleId]
    );

    /* ---------- Payouts ---------- */
    const payouts = await client.query(
      `
      SELECT
        'payout' AS type,
        m.display_name AS user,
        u.sui_address AS wallet,
        p.round_number AS round,
        p.amount,
        p.created_at
      FROM payouts p
      JOIN users u ON u.id = p.user_id
      JOIN memberships m
        ON m.user_id = u.id
       AND m.circle_id = p.circle_id
      WHERE p.circle_id = $1
      `,
      [circleId]
    );

    const activity = [...contributions.rows, ...payouts.rows]
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, 20);

    res.json({
      circle,
      members,
      round_status: { paid, unpaid },
      activity,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  } finally {
    client.release();
  }
});




module.exports = router;
