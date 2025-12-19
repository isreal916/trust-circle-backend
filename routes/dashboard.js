const express = require('express');
let  pool  = require('../db.js');
let {getUserByAddress} = require('../utils/getUserByAddress.js');

const router = express.Router();



router.get('/address/:suiAddress', async (req, res) => {
  const { suiAddress } = req.params;

  const user = await getUserByAddress( suiAddress);
  if (!user) {
    return res.json({
      summary: { active_circles: 0 },
      next_payout: null,
      next_contribution: null,
      circles: [],
    });
  }

  const userId = user.id;

  /**
   * 1️⃣ Active Circles Count
   */
  const summaryQuery = `
    SELECT COUNT(*) FILTER (WHERE c.active = true) AS active_circles
    FROM memberships m
    JOIN circles c ON c.id = m.circle_id
    WHERE m.user_id = $1
  `;

  /**
   * 2️⃣ Circles List (core dashboard list)
   */
  const circlesQuery = `
    SELECT
      c.id AS circle_id,
      c.name,
      c.current_round,
      c.total_rounds,
      c.contribution_amount,
      c.active,
      c.sui_object_id,

      m.payout_position,

      -- has user paid this round?
      EXISTS (
        SELECT 1
        FROM contributions ct
        WHERE ct.circle_id = c.id
          AND ct.user_id = m.user_id
          AND ct.round_number = c.current_round
      ) AS has_paid,

      -- is it user's payout round?
      (m.payout_position = c.current_round) AS is_payout_round,

      -- total members
      (
        SELECT COUNT(*)
        FROM memberships m2
        WHERE m2.circle_id = c.id
      ) AS total_members

    FROM memberships m
    JOIN circles c ON c.id = m.circle_id
    WHERE m.user_id = $1
    ORDER BY c.created_at DESC
  `;

  /**
   * 3️⃣ Next Contribution Due (sum across all unpaid circles)
   */
  const nextContributionQuery = `
    SELECT
      SUM(c.contribution_amount) AS total_due
    FROM memberships m
    JOIN circles c ON c.id = m.circle_id
    LEFT JOIN contributions ct
      ON ct.circle_id = c.id
      AND ct.user_id = m.user_id
      AND ct.round_number = c.current_round
    WHERE m.user_id = $1
      AND c.active = true
      AND ct.id IS NULL
  `;

  /**
   * 4️⃣ Next Payout (first upcoming payout round)
   */
  const nextPayoutQuery = `
    SELECT
      c.id AS circle_id,
      c.name,
      c.current_round,
      (c.contribution_amount * member_count.count) AS payout_amount
    FROM memberships m
    JOIN circles c ON c.id = m.circle_id
    JOIN (
      SELECT circle_id, COUNT(*) 
      FROM memberships 
      GROUP BY circle_id
    ) member_count ON member_count.circle_id = c.id
    WHERE m.user_id = $1
      AND c.active = true
      AND m.payout_position >= c.current_round
    ORDER BY m.payout_position ASC
    LIMIT 1
  `;

  const [
    summary,
    circles,
    nextContribution,
    nextPayout,
  ] = await Promise.all([
    pool.query(summaryQuery, [userId]),
    pool.query(circlesQuery, [userId]),
    pool.query(nextContributionQuery, [userId]),
    pool.query(nextPayoutQuery, [userId]),
  ]);

  res.json({
    summary: summary.rows[0],
    next_contribution: {
      total: nextContribution.rows[0]?.total_due || 0,
    },
    next_payout: nextPayout.rows[0] || null,
    circles: circles.rows.map(c => ({
      ...c,
      rounds_remaining: c.total_rounds - c.current_round,
      payout_amount: c.contribution_amount * c.total_members,
    })),
  });
});







module.exports = router;