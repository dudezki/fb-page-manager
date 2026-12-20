import { pool, ready } from "../db.js";
await ready();
console.log("Database is up to date.");
await pool.end();
