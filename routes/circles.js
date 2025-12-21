const express = require("express");
const pool = require("../db.js");

const router = express.Router();

/**
 * Upsert user (wallet + optional display name)
 * - Inserts if not exists
 * - Updates name only if empty
 */
async function upsertUser(client, wallet, displayName = null) {
  // Try insert
  const insertResult = await client.query(
    `
    INSERT INTO users (sui_address, display_name, created_at)
    VALUES ($1, $2, NOW())
    ON CONFLICT (sui_address) DO NOTHING
    RETURNING *
    `,
    [wallet, displayName]
  );

  if (insertResult.rows.length > 0) {
    return insertResult.rows[0];
  }

  // Update name only if not set
  const updateResult = await client.query(
    `
    UPDATE users
    SET display_name = COALESCE(display_name, $2)
    WHERE sui_address = $1
    RETURNING *
    `,
    [wallet, displayName]
  );

  return updateResult.rows[0];
}

/**
 * Sync circle after Sui transaction
 */
router.post("/sync", async (req, res) => {
  const {
    sui_object_id,
    creator_address,
    members, // [{ name, address }]
    payout_order, // [address]

    name,
    contribution_amount,
    current_round,
    total_rounds,
    active,
    escrow_object_id,

    // payout-related
    payout_executed,
    tx_digest,
    round_number,
  } = req.body;

  if (
    !sui_object_id ||
    !creator_address ||
    !Array.isArray(members) ||
    !members.length ||
    !Array.isArray(payout_order) ||
    !payout_order.length
  ) {
    return res.status(400).json({ error: "Missing required fields" });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    /* ---------- 1️⃣ Upsert creator ---------- */
    const creator = await upsertUser(client, creator_address, "Creator");

    /* ---------- 2️⃣ Normalize members ---------- */
    const normalizedMembers = [...members];

    if (!normalizedMembers.some(m => m.address === creator_address)) {
      normalizedMembers.push({
        address: creator_address,
        name: "Creator",
      });
    }

    /* ---------- 3️⃣ Upsert all users ---------- */
    const usersMap = new Map();

    for (const member of normalizedMembers) {
      const user = await upsertUser(
        client,
        member.address,
        member.name || null
      );
      usersMap.set(member.address, user.id);
    }

    /* ---------- 4️⃣ Upsert circle ---------- */
    const circleResult = await client.query(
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
      ON CONFLICT (sui_object_id) DO UPDATE SET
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

    const circleId = circleResult.rows[0].id;

    /* ---------- 5️⃣ Insert memberships ---------- */
    for (let i = 0; i < payout_order.length; i++) {
      const wallet = payout_order[i];
      const userId = usersMap.get(wallet);
      if (!userId) continue;

      await client.query(
        `
        INSERT INTO memberships (
          user_id,
          circle_id,
          role,
          payout_position,
          joined_at
        )
        VALUES ($1,$2,'member',$3,NOW())
        ON CONFLICT (user_id, circle_id)
        DO UPDATE SET payout_position = EXCLUDED.payout_position
        `,
        [userId, circleId, i + 1]
      );
    }

    /* ---------- 6️⃣ Record payout if executed ---------- */
    if (payout_executed === true ) {
      const recipientResult = await client.query(
        `
        SELECT user_id
        FROM memberships
        WHERE circle_id = $1
          AND payout_position = $2
        LIMIT 1
        `,
        [circleId, current_round]
      );

      const recipient = recipientResult.rows[0];

      if (recipient) {
        const payoutAmount =
          Number(contribution_amount) * normalizedMembers.length;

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
            recipient.user_id,
            round_number,
            payoutAmount,
            tx_digest,
          ]
        );
      }
    }

    await client.query("COMMIT");

    res.json({
      success: true,
      circle_id: circleId,
      members: normalizedMembers.length,
    });

  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Sync error:", err);
    res.status(500).json({ error: "Internal server error" });
  } finally {
    client.release();
  }
});


router.get("/:circleId", async (req, res) => {
  const { circleId } = req.params;
  const client = await pool.connect();

  try {
    /* ---------- 1️⃣ Circle ---------- */
    const circleResult = await client.query(
      `
      SELECT id, name, contribution_amount, current_round, total_rounds, active
      FROM circles
      WHERE id = $1
      `,
      [circleId]
    );

    if (circleResult.rowCount === 0) {
      return res.status(404).json({ error: "Circle not found" });
    }

    const circle = circleResult.rows[0];

    /* ---------- 2️⃣ Members + paid status ---------- */
    const membersResult = await client.query(
      `
      SELECT
        u.id AS user_id,
        u.sui_address AS wallet,
        u.display_name AS name,
        m.payout_position,
        EXISTS (
          SELECT 1
          FROM contributions c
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

    const members = membersResult.rows;

    /* ---------- 3️⃣ Paid / Unpaid ---------- */
    const paid = members.filter(m => m.has_paid_current_round);
    const unpaid = members.filter(m => !m.has_paid_current_round);

    /* ---------- 4️⃣ Contribution activity ---------- */
    const contributions = await client.query(
      `
      SELECT
        'contribution' AS type,
        u.display_name AS user,
        u.sui_address AS wallet,
        c.round_number AS round,
        c.created_at
      FROM contributions c
      JOIN users u ON u.id = c.user_id
      WHERE c.circle_id = $1
      `,
      [circleId]
    );

    /* ---------- 5️⃣ Payout activity (REAL SOURCE) ---------- */
    const payouts = await client.query(
      `
      SELECT
        'payout' AS type,
        u.display_name AS user,
        u.sui_address AS wallet,
        p.round_number AS round,
        p.amount,
        p.created_at
      FROM payouts p
      JOIN users u ON u.id = p.user_id
      WHERE p.circle_id = $1
      `,
      [circleId]
    );

    /* ---------- 6️⃣ Merge + sort ---------- */
    const activity = [...contributions.rows, ...payouts.rows]
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, 20);

    res.json({
      circle,
      members,
      round_status: {
        paid,
        unpaid,
      },
      activity,
    });
  } catch (err) {
    console.error("Circle details error:", err);
    res.status(500).json({ error: "Internal server error" });
  } finally {
    client.release();
  }
});



module.exports = router;
