const express = require('express');
let  pool  = require('../db.js');
const router = express.Router();

/**
 * Join a circle
 */
router.post('/', async (req, res) => {
  const { user_id, circle_id, role } = req.body;

  const result = await pool.query(
    `
    insert into memberships (user_id, circle_id, role)
    values ($1, $2, $3)
    returning *
    `,
    [user_id, circle_id, role || 'member']
  );

  res.json(result.rows[0]);
});

module.exports = router;