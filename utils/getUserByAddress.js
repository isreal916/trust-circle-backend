let  pool  = require('../db.js');

 async function getUserByAddress(suiAddress) {
  const result = await pool.query(
    `
    select id, sui_address
    from users
    where sui_address = $1
    `,
    [suiAddress]
  );

  return result.rows[0] || null;
}
 async function upsertUser(client, wallet) {
  const insert = await client.query(
    `
    INSERT INTO users (sui_address, created_at)
    VALUES ($1, NOW())
    ON CONFLICT (sui_address) DO NOTHING
    RETURNING *
    `,
    [wallet]
  );

  if (insert.rows[0]) return insert.rows[0];

  const existing = await client.query(
    `SELECT * FROM users WHERE sui_address = $1`,
    [wallet]
  );

  return existing.rows[0];
}



module.exports = { getUserByAddress, upsertUser };