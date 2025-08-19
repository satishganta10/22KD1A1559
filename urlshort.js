const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const crypto = require('crypto');
const app = express();
const PORT = process.env.PORT || 3000;

const dbPath = path.resolve(__dirname, 'shortener.db');
const db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
        return console.error(err.message);
    }
    console.log('Connected to the SQLite database.');
});

db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS urls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        original_url TEXT NOT NULL,
        short_code TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        expiry_at TEXT NOT NULL,
        click_count INTEGER DEFAULT 0
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS clicks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        url_id INTEGER,
        timestamp TEXT NOT NULL,
        referrer TEXT,
        country TEXT,
        FOREIGN KEY(url_id) REFERENCES urls(id)
    )`);
});

function generateShortcode(length = 6) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let result = '';
    for (let i = 0; i < length; i++) {
        result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return result;
}

function isValidUrl(url) {
    try {
        new URL(url);
        return true;
    } catch (e) {
        return false;
    }
}

const loggerMiddleware = (req, res, next) => {
    const timestamp = new Date().toISOString();
    console.log(`[${timestamp}] | ${req.method} | ${req.originalUrl}`);
    next();
};

app.use(express.json());
app.use(loggerMiddleware);

app.post('/shorturls', async (req, res) => {
    const { url, validity, shortcode } = req.body;

    if (!url || !isValidUrl(url)) {
        return res.status(400).json({ message: 'Invalid or missing URL.' });
    }

    const validityInMinutes = validity && typeof validity === 'number' ? validity : 30;
    const expiryDate = new Date(Date.now() + validityInMinutes * 60 * 1000).toISOString();
    const creationDate = new Date().toISOString();

    let finalShortcode = shortcode;

    if (finalShortcode) {
        if (!/^[a-zA-Z0-9]{3,10}$/.test(finalShortcode)) {
            return res.status(400).json({ message: 'Custom shortcode must be 3-10 alphanumeric characters.' });
        }
        const existingUrl = await new Promise((resolve, reject) => {
            db.get(`SELECT short_code FROM urls WHERE short_code = ?`, [finalShortcode], (err, row) => {
                if (err) reject(err);
                resolve(row);
            });
        });
        if (existingUrl) {
            return res.status(409).json({ message: 'Shortcode already exists. Please choose another one.' });
        }
    } else {
        do {
            finalShortcode = generateShortcode();
        } while (await new Promise((resolve, reject) => {
            db.get(`SELECT short_code FROM urls WHERE short_code = ?`, [finalShortcode], (err, row) => {
                if (err) reject(err);
                resolve(!!row);
            });
        }));
    }

    const insertUrlQuery = `INSERT INTO urls (original_url, short_code, created_at, expiry_at) VALUES (?, ?, ?, ?)`;
    db.run(insertUrlQuery, [url, finalShortcode, creationDate, expiryDate], function (err) {
        if (err) {
            console.error('Database insertion error:', err.message);
            return res.status(500).json({ message: 'Failed to create short link.' });
        }

        const shortLink = `http://localhost:${PORT}/${finalShortcode}`;
        res.status(201).json({
            shortLink: shortLink,
            expiry: expiryDate
        });
    });
});

app.get('/:shortcode', async (req, res) => {
    const { shortcode } = req.params;

    const getUrlQuery = `SELECT * FROM urls WHERE short_code = ?`;
    db.get(getUrlQuery, [shortcode], async (err, row) => {
        if (err) {
            console.error('Database query error:', err.message);
            return res.status(500).json({ message: 'Internal server error.' });
        }

        if (!row) {
            return res.status(404).json({ message: 'Shortcode not found.' });
        }

        const expiryDate = new Date(row.expiry_at);
        if (expiryDate < new Date()) {
            return res.status(404).json({ message: 'Short link has expired.' });
        }

        const updateClickCountQuery = `UPDATE urls SET click_count = click_count + 1 WHERE id = ?`;
        db.run(updateClickCountQuery, [row.id], (updateErr) => {
            if (updateErr) console.error('Failed to update click count:', updateErr.message);
        });

        const clickDataQuery = `INSERT INTO clicks (url_id, timestamp, referrer, country) VALUES (?, ?, ?, ?)`;
        const geoInfo = { country: 'Mock_Location' };
        db.run(clickDataQuery, [row.id, new Date().toISOString(), req.headers.referrer || null, geoInfo.country], (clickErr) => {
            if (clickErr) console.error('Failed to record click data:', clickErr.message);
        });

        res.redirect(302, row.original_url);
    });
});

app.get('/shorturls/:shortcode', async (req, res) => {
    const { shortcode } = req.params;

    const getUrlQuery = `SELECT * FROM urls WHERE short_code = ?`;
    db.get(getUrlQuery, [shortcode], (err, urlRow) => {
        if (err) {
            console.error('Database query error:', err.message);
            return res.status(500).json({ message: 'Internal server error.' });
        }

        if (!urlRow) {
            return res.status(404).json({ message: 'Shortcode not found.' });
        }

        const getClicksQuery = `SELECT timestamp, referrer, country FROM clicks WHERE url_id = ? ORDER BY timestamp DESC`;
        db.all(getClicksQuery, [urlRow.id], (clickErr, clickRows) => {
            if (clickErr) {
                console.error('Database query error:', clickErr.message);
                return res.status(500).json({ message: 'Internal server error.' });
            }

            const response = {
                originalUrl: urlRow.original_url,
                creationDate: urlRow.created_at,
                expiryDate: urlRow.expiry_at,
                totalClicks: urlRow.click_count,
                detailedClicks: clickRows.map(click => ({
                    timestamp: click.timestamp,
                    referrer: click.referrer,
                    country: click.country
                }))
            };

            res.status(200).json(response);
        });
    });
});

app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
});
