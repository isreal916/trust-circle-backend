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



module.exports = { getUserByAddress, upsertUser };