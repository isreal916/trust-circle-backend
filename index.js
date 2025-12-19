
require('dotenv').config();
const express = require('express');
const cors = require('cors');
let userRoutes = require('./routes/users.js');
let circleRoutes = require('./routes/circles.js');
let membershipRoutes = require('./routes/memberships.js');
let contributionRoutes = require('./routes/contributions');
let dashboardRoutes = require('./routes/dashboard');

const app = express();

app.use(cors());
app.use(express.json());

app.use('/api/users', userRoutes);
app.use('/api/circles', circleRoutes);
app.use('/api/memberships', membershipRoutes);
app.use('/api/contributions', contributionRoutes);
app.use('/api/dashboard', dashboardRoutes);

app.get('/', (_, res) => {
  res.send('Trust Circle API running');
});

app.listen(3000, () => {
  console.log('Server running on port 3000');
});
