const pkg = require('pg');
const { Pool } = pkg;

// Ensure your .env file is loaded if not done elsewhere
// require('dotenv').config();

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Required for many managed hosts (like Supabase or Heroku) 
  // to avoid "no pg_hba.conf entry" errors
  ssl: {
    rejectUnauthorized: false 
  }
});

/**
 * CRITICAL: The pool will emit an error on behalf of any idle client 
 * it contains if that client encounters a backend error. 
 * Without this listener, your Node process will CRASH.
 */
pool.on('error', (err, client) => {
  console.error('Unexpected error on idle client', err);
  // Do not call process.exit(1) here unless you want the server to stop
});


const testConnection = async () => {
  try {
    const client = await pool.connect();
    console.log('✅ Connected to Supabase successfully!');
    
    const res = await client.query('SELECT NOW()');
    console.log('🕒 Database Time:', res.rows[0].now);
    
    client.release(); // Always release the client back to the pool
  } catch (err) {
    console.error('❌ Database connection failed:');
    console.error(err.message);
  }
};

// Run the test immediately
testConnection();
module.exports = pool;
