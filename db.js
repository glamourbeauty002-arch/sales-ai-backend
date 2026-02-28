const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const dbPath = path.join(__dirname, 'database.sqlite');
const db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
        console.error('SQLite connection error:', err.message);
    } else {
        console.log('Connected to the SQLite database.');
    }
});

// Wrapper to mimic mysql2 promise API: const [rows] = await db.query(...)
module.exports = {
    query: (sql, params = []) => {
        return new Promise((resolve, reject) => {
            const command = sql.trim().toUpperCase();
            const isSelect = command.startsWith('SELECT') || command.startsWith('PRAGMA');
            if (isSelect) {
                db.all(sql, params, (err, rows) => {
                    if (err) reject(err);
                    else resolve([rows]);
                });
            } else {
                db.run(sql, params, function (err) {
                    if (err) reject(err);
                    else resolve([{ insertId: this.lastID, affectedRows: this.changes }]);
                });
            }
        });
    }
};
