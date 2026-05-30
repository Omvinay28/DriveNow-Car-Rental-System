const express = require("express");
const cors = require("cors");
const mysql = require("mysql2/promise");

const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json());

const dbConfig = {
  host: "localhost",
  user: "root",
  password: "Root@123",
  database: "drivenow_car_rental",
};

let pool;

async function getPool() {
  if (!pool) {
    pool = mysql.createPool({
      ...dbConfig,
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
    });
  }
  return pool;
}

function createBookingCode() {
  return `DRV-${Math.floor(1000 + Math.random() * 9000)}`;
}

function toMySqlDateTime(value) {
  if (!value) return "";
  return String(value).replace("T", " ").slice(0, 19);
}

function daysBetween(startValue, endValue) {
  const start = new Date(startValue);
  const end = new Date(endValue);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
    return 0;
  }
  return Math.max(1, Math.ceil((end - start) / 86400000));
}

app.get("/", (req, res) => {
  res.json({
    message: "DriveNow backend is running",
    endpoints: [
      "GET /api/health",
      "GET /api/cars",
      "GET /api/cars?type=SUV",
      "GET /api/bookings?user_id=1",
      "POST /api/register",
      "POST /api/login",
      "POST /api/bookings",
    ],
  });
});

app.get("/api/health", async (req, res) => {
  try {
    const db = await getPool();
    await db.query("SELECT 1");
    res.json({ success: true, message: "MySQL connected" });
  } catch (error) {
    res.status(500).json({ success: false, message: "MySQL connection failed", error: error.message });
  }
});

app.get("/api/cars", async (req, res) => {
  try {
    const { type = "All", sort = "" } = req.query;
    const params = [];
    let sql = `
      SELECT
        car_id AS id,
        brand,
        model,
        car_type AS type,
        daily_rate AS rate,
        seats,
        fuel_type AS fuel,
        transmission AS trans,
        rating AS stars,
        reviews,
        status
      FROM cars
      WHERE status = 'available'
    `;

    if (type && type !== "All") {
      sql += " AND car_type = ?";
      params.push(type);
    }

    if (sort === "price_desc") {
      sql += " ORDER BY daily_rate DESC";
    } else if (sort === "price_asc") {
      sql += " ORDER BY daily_rate ASC";
    } else {
      sql += " ORDER BY car_id ASC";
    }

    const db = await getPool();
    const [cars] = await db.execute(sql, params);
    res.json({ success: true, cars });
  } catch (error) {
    res.status(500).json({ success: false, message: "Could not load cars", error: error.message });
  }
});

app.post("/api/register", async (req, res) => {
  try {
    const { first_name, last_name, email, phone = "", password } = req.body;

    if (!first_name || !last_name || !email || !password) {
      return res.status(400).json({ success: false, message: "First name, last name, email, and password are required" });
    }

    const db = await getPool();
    const [result] = await db.execute(
      "INSERT INTO users (first_name, last_name, email, phone, password) VALUES (?, ?, ?, ?, ?)",
      [first_name, last_name, email, phone, password]
    );

    res.status(201).json({ success: true, user_id: result.insertId });
  } catch (error) {
    const status = error.code === "ER_DUP_ENTRY" ? 409 : 500;
    res.status(status).json({ success: false, message: "Could not register user", error: error.message });
  }
});

app.post("/api/login", async (req, res) => {
  try {
    const { email, password } = req.body;

    const db = await getPool();
    const [users] = await db.execute(
      "SELECT user_id, first_name, last_name, email, phone FROM users WHERE email = ? AND password = ? LIMIT 1",
      [email, password]
    );

    if (!users.length) {
      return res.status(401).json({ success: false, message: "Invalid email or password" });
    }

    res.json({ success: true, user: users[0] });
  } catch (error) {
    res.status(500).json({ success: false, message: "Login failed", error: error.message });
  }
});

app.get("/api/bookings", async (req, res) => {
  try {
    const userId = req.query.user_id || 1;
    const db = await getPool();
    const [bookings] = await db.execute(
      `
      SELECT
        b.booking_id,
        b.booking_code,
        CONCAT(c.brand, ' ', c.model) AS car,
        b.pickup_location,
        b.dropoff_location,
        b.pickup_datetime,
        b.return_datetime,
        b.total_amount,
        b.status,
        b.created_at
      FROM bookings b
      JOIN cars c ON c.car_id = b.car_id
      WHERE b.user_id = ?
      ORDER BY b.created_at DESC
      `,
      [userId]
    );

    res.json({ success: true, bookings });
  } catch (error) {
    res.status(500).json({ success: false, message: "Could not load bookings", error: error.message });
  }
});

app.post("/api/bookings", async (req, res) => {
  try {
    const {
      user_id = 1,
      car_id,
      pickup_location,
      dropoff_location,
      pickup_datetime,
      return_datetime,
      total_amount,
    } = req.body;

    if (!car_id || !pickup_location || !dropoff_location || !pickup_datetime || !return_datetime) {
      return res.status(400).json({ success: false, message: "Missing required booking details" });
    }

    const rentalDays = daysBetween(pickup_datetime, return_datetime);
    if (!rentalDays) {
      return res.status(400).json({ success: false, message: "Return date must be after pickup date" });
    }

    const db = await getPool();
    const [carRows] = await db.execute("SELECT daily_rate FROM cars WHERE car_id = ? AND status = 'available'", [car_id]);
    if (!carRows.length) {
      return res.status(404).json({ success: false, message: "Car is not available" });
    }

    const calculatedTotal = Number(carRows[0].daily_rate) * rentalDays;
    const finalTotal = total_amount ? Number(total_amount) : calculatedTotal;
    const bookingCode = createBookingCode();

    const [result] = await db.execute(
      `
      INSERT INTO bookings
        (booking_code, user_id, car_id, pickup_location, dropoff_location, pickup_datetime, return_datetime, total_amount, status)
      VALUES
        (?, ?, ?, ?, ?, ?, ?, ?, 'confirmed')
      `,
      [
        bookingCode,
        user_id,
        car_id,
        pickup_location,
        dropoff_location,
        toMySqlDateTime(pickup_datetime),
        toMySqlDateTime(return_datetime),
        finalTotal,
      ]
    );

    res.status(201).json({
      success: true,
      booking_id: result.insertId,
      booking_code: bookingCode,
      total_amount: finalTotal,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: "Could not create booking", error: error.message });
  }
});

app.post("/api/payments", async (req, res) => {
  try {
    const { booking_id, amount, payment_method = "cash", payment_status = "paid" } = req.body;

    if (!booking_id || !amount) {
      return res.status(400).json({ success: false, message: "Booking ID and amount are required" });
    }

    const db = await getPool();
    const [result] = await db.execute(
      "INSERT INTO payments (booking_id, amount, payment_method, payment_status, paid_at) VALUES (?, ?, ?, ?, NOW())",
      [booking_id, amount, payment_method, payment_status]
    );

    res.status(201).json({ success: true, payment_id: result.insertId });
  } catch (error) {
    res.status(500).json({ success: false, message: "Could not save payment", error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`DriveNow backend running at http://localhost:${PORT}`);
});
