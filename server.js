const express = require('express');
const cors = require('cors');
const db = require('./db');
const multer = require('multer');
const path = require('path');
require('dotenv').config();
const SalesAgent = require('./agent_logic');
const whatsapp = require('./whatsapp_client');
const settingsManager = require('./settings_manager');

// Cache for active company agent instances
const companyAgents = new Map();

async function getCompanyAgent(companyId) {
    if (companyAgents.has(companyId)) {
        return companyAgents.get(companyId);
    }

    // Load settings from DB
    const [rows] = await db.query('SELECT settings FROM companies WHERE id = ?', [companyId]);
    let settings = {};
    if (rows.length > 0 && rows[0].settings) {
        settings = JSON.parse(rows[0].settings);
    } else {
        // Fallback to default settings for new companies
        settings = settingsManager.getAll();
    }

    const newAgent = new SalesAgent(settings);
    companyAgents.set(companyId, newAgent);
    return newAgent;
}

const app = express();
const PORT = 3001;

app.use(cors());
app.use(express.json());

// Multi-user Session Storage
const sessions = new Map(); // token -> { userId, companyId }

// --- Auto-migration Logic (Port old settings to DB) ---
const migrateData = async () => {
    try {
        const [rows] = await db.query('SELECT count(*) as count FROM companies');
        if (rows[0].count === 0) {
            console.log('--- Initial Data Migration ---');
            const oldSettings = settingsManager.getAll();
            if (oldSettings.companyInfo && oldSettings.security) {
                // Migrate company with settings
                const settingsJson = JSON.stringify(oldSettings);
                const whatsappId = oldSettings.whatsapp?.phoneNumberId || null;
                const [compRes] = await db.query(
                    'INSERT INTO companies (name, email, industry, size, logo_url, settings, whatsapp_phone_number_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
                    [oldSettings.companyInfo.name || 'Migrated Co', oldSettings.companyInfo.email || 'admin@migrated.com', oldSettings.companyInfo.industry, oldSettings.companyInfo.size, oldSettings.companyInfo.logoUrl, settingsJson, whatsappId]
                );
                const companyId = compRes.insertId;

                // Migrate user
                await db.query(
                    'INSERT INTO users (company_id, username, password, role) VALUES (?, ?, ?, ?)',
                    [companyId, oldSettings.security.username, oldSettings.security.password, 'Admin']
                );
                console.log('Successfully migrated old settings into DB.');
            }
        }
    } catch (err) {
        console.error('Migration failed:', err);
    }
};
migrateData();

// Auth Middleware
const authenticate = async (req, res, next) => {
    // Skip auth for login, signup, and admin routes (handled separately)
    const publicRoutes = ['/api/agent/login', '/api/agent/signup', '/api/admin/login'];
    if (publicRoutes.includes(req.originalUrl)) return next();

    // Admin routes are public for this demo or handle with separate check
    if (req.originalUrl.startsWith('/api/admin/')) return next();

    const authHeader = req.headers['authorization'];
    const token = authHeader ? authHeader.split(' ')[1] : null;

    if (token && sessions.has(token)) {
        const session = sessions.get(token);

        // Final Check: Is company active?
        const [rows] = await db.query('SELECT status FROM companies WHERE id = ?', [session.companyId]);
        if (rows.length > 0 && rows[0].status === 'Inactive') {
            return res.status(403).json({ error: 'Company account deactivated.' });
        }

        req.user = session;
        return next();
    }
    res.status(401).json({ error: 'Unauthorized. Please login.' });
};

// Request logging middleware
app.use((req, res, next) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
    next();
});

// --- File Upload Setup (Multer) ---
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, 'uploads/');
    },
    filename: (req, file, cb) => {
        cb(null, Date.now() + path.extname(file.originalname)); // Unique filename
    }
});
const upload = multer({ storage: storage });

const fs = require('fs');
if (!fs.existsSync('uploads')) {
    fs.mkdirSync('uploads');
}

app.use('/uploads', express.static('uploads'));
app.use('/public', express.static('public'));

// Serve the Vendor Dashboard
app.get('/vendor-dashboard', (req, res) => {
    res.sendFile(path.join(__dirname, '../vendor_dashboard_standalone.html'));
});

// Serve the Customer App
app.get('/customer-app', (req, res) => {
    res.sendFile(path.join(__dirname, '../customer_app_standalone.html'));
});

const csv = require('csv-parser');

// ... (existing multer setup) ...

// --- Routes ---

// Upload Endpoint
app.post('/api/upload', upload.single('image'), (req, res) => {
    if (!req.file) {
        return res.status(400).send('No file uploaded.');
    }
    const imageUrl = `/uploads/${req.file.filename}`;
    res.json({ imageUrl });
});

// Bulk Upload Endpoint
app.post('/api/parts/bulk', upload.single('file'), async (req, res) => {
    if (!req.file) {
        return res.status(400).send('No file uploaded.');
    }

    const results = [];
    fs.createReadStream(req.file.path)
        .pipe(csv())
        .on('data', (data) => results.push(data))
        .on('end', async () => {
            try {
                for (const row of results) {
                    await db.query(
                        'INSERT INTO parts (name, model, price, quantity, category, brand, car_model, year, image_url, is_active, discount, oem_number) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                        [
                            row.name,
                            row.model || '',
                            parseFloat(row.price) || 0,
                            parseInt(row.quantity) || 0,
                            row.category || '',
                            row.brand || '',
                            row.car_model || '',
                            row.year || '',
                            row.image_url || '',
                            row.is_active !== undefined ? parseInt(row.is_active) : 1,
                            parseFloat(row.discount) || 0,
                            row.oem_number || ''
                        ]
                    );
                }
                fs.unlinkSync(req.file.path); // Remove temp file
                res.json({ message: `${results.length} parts uploaded successfully` });
            } catch (err) {
                console.error(err);
                res.status(500).json({ error: 'Failed to process bulk upload' });
            }
        });
});

// Get all parts (with optional search)
app.get('/api/parts', async (req, res) => {
    const { search } = req.query;
    try {
        let query = 'SELECT * FROM parts';
        const params = [];

        if (search) {
            query += ' WHERE name LIKE ? OR brand LIKE ? OR car_model LIKE ? OR category LIKE ? OR oem_number LIKE ?';
            const searchTerm = `%${search}%`;
            params.push(searchTerm, searchTerm, searchTerm, searchTerm, searchTerm);
        }

        query += ' ORDER BY created_at DESC';

        const [rows] = await db.query(query, params);
        res.json(rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Database error' });
    }
});

// Add a new part
app.post('/api/parts', async (req, res) => {
    const { name, model, price, quantity, category, brand, car_model, year, image_url, is_active, discount, compatibility, oem_number } = req.body;

    if (!name || !price || !oem_number) {
        return res.status(400).json({ error: 'Name, Price, and OEM Number are required' });
    }

    try {
        const [result] = await db.query(
            'INSERT INTO parts (name, model, price, quantity, category, brand, car_model, year, image_url, is_active, discount, compatibility, oem_number) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [name, model, price, quantity, category, brand, car_model, year, image_url, is_active !== undefined ? is_active : 1, discount || 0, JSON.stringify(compatibility || []), oem_number]
        );
        res.status(201).json({ id: result.insertId, ...req.body });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Database error' });
    }
});

// Update a part
app.put('/api/parts/:id', async (req, res) => {
    const { id } = req.params;
    const { name, model, price, quantity, category, brand, car_model, year, image_url, is_active, discount, compatibility, oem_number } = req.body;

    if (!oem_number) {
        return res.status(400).json({ error: 'OEM Number is required' });
    }

    try {
        await db.query(
            'UPDATE parts SET name = ?, model = ?, price = ?, quantity = ?, category = ?, brand = ?, car_model = ?, year = ?, image_url = ?, is_active = ?, discount = ?, compatibility = ?, oem_number = ? WHERE id = ?',
            [name, model, price, quantity, category, brand, car_model, year, image_url, is_active !== undefined ? is_active : 1, discount || 0, JSON.stringify(compatibility || []), oem_number, id]
        );
        res.json({ message: 'Part updated successfully' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Database error' });
    }
});

// Delete a part
app.delete('/api/parts/:id', async (req, res) => {
    const { id } = req.params;
    try {
        await db.query('DELETE FROM parts WHERE id = ?', [id]);
        res.json({ message: 'Part deleted successfully' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Database error' });
    }
});

// --- Orders Routes ---
app.get('/api/orders', async (req, res) => {
    const { status, search, startDate, endDate } = req.query;
    let query = 'SELECT * FROM orders';
    let params = [];
    let conditions = [];

    if (status && status !== 'All') {
        conditions.push('status = ?');
        params.push(status);
    }

    if (search) {
        conditions.push('(customer_name LIKE ? OR id LIKE ?)');
        params.push(`%${search}%`, `%${search}%`);
    }

    if (startDate) {
        conditions.push('order_date >= ?');
        params.push(startDate + ' 00:00:00');
    }

    if (endDate) {
        conditions.push('order_date <= ?');
        params.push(endDate + ' 23:59:59');
    }

    if (conditions.length > 0) {
        query += ' WHERE ' + conditions.join(' AND ');
    }

    query += ' ORDER BY order_date DESC LIMIT 100';

    try {
        const [rows] = await db.query(query, params);
        res.json(rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Database error' });
    }
});

app.put('/api/orders/:id', async (req, res) => {
    const { id } = req.params;
    const { status, tracking_number, logistics_url } = req.body;
    try {
        await db.query(
            'UPDATE orders SET status = ?, tracking_number = ?, logistics_url = ? WHERE id = ?',
            [status, tracking_number, logistics_url, id]
        );
        res.json({ message: 'Order updated successfully' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Database error' });
    }
});

// Get vendor profile
app.get('/api/profile', async (req, res) => {
    try {
        const [rows] = await db.query('SELECT * FROM vendor_profile LIMIT 1');
        if (rows.length > 0) {
            res.json(rows[0]);
        } else {
            res.json({ name: 'Marhaba & Ahlan Auto Spare Parts LLC', logo: '' });
        }
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Database error' });
    }
});

// --- Auth Routes ---
app.post('/api/auth/login', async (req, res) => {
    const { username, password } = req.body;
    try {
        const [rows] = await db.query('SELECT * FROM users WHERE username = ? AND password = ?', [username, password]);
        if (rows.length > 0) {
            const user = rows[0];
            if (!user.is_active) return res.status(403).json({ error: 'Account disabled' });

            // For prototype purposes, we'll just return the user object (including permissions)
            // In production, use JWT or Express Session
            res.json({
                success: true, user: {
                    id: user.id,
                    username: user.username,
                    role: user.role,
                    permissions: JSON.parse(user.permissions || '{}')
                }
            });
        } else {
            res.status(401).json({ error: 'Invalid credentials' });
        }
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Auth failed' });
    }
});

// --- User Management Routes ---
app.get('/api/users', async (req, res) => {
    try {
        const [rows] = await db.query('SELECT id, username, password, role, is_active, permissions FROM users');
        const users = rows.map(u => ({ ...u, permissions: JSON.parse(u.permissions || '{}') }));
        res.json(users);
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch users' });
    }
});

app.post('/api/users', async (req, res) => {
    const { username, password, role, permissions, parent_id } = req.body;
    try {
        const permsString = typeof permissions === 'string' ? permissions : JSON.stringify(permissions || {});
        const [result] = await db.query(
            'INSERT INTO users (username, password, role, is_active, permissions, parent_id) VALUES (?, ?, ?, ?, ?, ?)',
            [username, password, role, 1, permsString, parent_id || null]
        );
        res.status(201).json({ id: result.insertId, username, role, is_active: 1, permissions });
    } catch (err) {
        if (err.message && err.message.includes('UNIQUE constraint failed')) {
            return res.status(400).json({ error: 'Username already exists' });
        }
        console.error(err);
        res.status(500).json({ error: 'Failed to create user' });
    }
});

app.put('/api/users/:id', async (req, res) => {
    const { id } = req.params;
    const { is_active, permissions, password } = req.body;
    try {
        if (password) {
            await db.query('UPDATE users SET password = ? WHERE id = ?', [password, id]);
        }
        if (is_active !== undefined) {
            await db.query('UPDATE users SET is_active = ? WHERE id = ?', [is_active, id]);
        }
        if (permissions) {
            const permsString = typeof permissions === 'string' ? permissions : JSON.stringify(permissions);
            await db.query('UPDATE users SET permissions = ? WHERE id = ?', [permsString, id]);
        }
        res.json({ message: 'User updated successfully' });
    } catch (err) {
        res.status(500).json({ error: 'Failed to update user' });
    }
});

// Update vendor profile
app.put('/api/profile', async (req, res) => {
    const { name, logo } = req.body;
    try {
        const [rows] = await db.query('SELECT * FROM vendor_profile LIMIT 1');
        if (rows.length > 0) {
            await db.query('UPDATE vendor_profile SET name = ?, logo = ? WHERE id = ?', [name, logo, rows[0].id]);
        } else {
            await db.query('INSERT INTO vendor_profile (name, logo) VALUES (?, ?)', [name, logo]);
        }
        res.json({ message: 'Profile updated successfully' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Database error' });
    }
});
// Get dashboard stats
app.get('/api/dashboard/stats', async (req, res) => {
    try {
        const [partCountResult] = await db.query('SELECT COUNT(*) as count FROM parts');
        const [lowStockResult] = await db.query('SELECT COUNT(*) as count FROM parts WHERE quantity <= 5');
        const [orderCountResult] = await db.query('SELECT COUNT(*) as count FROM orders');
        const [revenueResult] = await db.query('SELECT SUM(total_price) as revenue FROM orders WHERE status = "Delivered"');

        // Simple mock data for sales charts since we might not have historical orders
        const salesChart = [
            { day: 'Mon', sales: 1200 },
            { day: 'Tue', sales: 1900 },
            { day: 'Wed', sales: 1500 },
            { day: 'Thu', sales: 800 },
            { day: 'Fri', sales: 2100 },
            { day: 'Sat', sales: 1800 },
            { day: 'Sun', sales: 1100 }
        ];

        res.json({
            totalParts: partCountResult[0].count,
            lowStockItems: lowStockResult[0].count,
            totalOrders: orderCountResult[0].count,
            revenue: revenueResult[0].revenue || 0,
            salesData: salesChart
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Database error' });
    }
});

// --- WhatsApp Webhook Routes ---

// Webhook Verification (for Meta)
app.get('/api/whatsapp/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN || settingsManager.get('whatsapp').verifyToken;
    if (mode && token) {
        if (mode === 'subscribe' && token === verifyToken) {
            console.log('WEBHOOK_VERIFIED');
            res.status(200).send(challenge);
        } else {
            res.sendStatus(403);
        }
    }
});

// Incoming Message Handler
app.post('/api/whatsapp/webhook', async (req, res) => {
    const body = req.body;

    if (body.object) {
        if (
            body.entry &&
            body.entry[0].changes &&
            body.entry[0].changes[0].value.messages &&
            body.entry[0].changes[0].value.messages[0]
        ) {
            const message = body.entry[0].changes[0].value.messages[0];
            const contact = body.entry[0].changes[0].value.contacts[0];
            const from = message.from;
            const msgBody = message.text.body;
            const customerName = contact.profile.name;

            console.log(`Received message from ${from} (${customerName}): ${msgBody}`);

            const phoneId = body.entry[0].changes[0].value.metadata.phone_number_id;

            try {
                // Find company by phoneId
                const [rows] = await db.query('SELECT id FROM companies WHERE whatsapp_phone_number_id = ?', [phoneId]);
                if (rows.length === 0) {
                    console.error(`Received WhatsApp message for unknown phone ID: ${phoneId}`);
                    return res.sendStatus(200);
                }

                const companyId = rows[0].id;
                const agent = await getCompanyAgent(companyId);

                // Process through the Autonomous Agent
                const aiReply = await agent.processMessage(from, customerName, msgBody);

                // Send reply back via WhatsApp
                await whatsapp.sendMessage(from, aiReply, agent.settings.whatsapp);
            } catch (err) {
                console.error('Error processing WhatsApp agent:', err);
                // Optional: send error message to user
            }
        }
        res.sendStatus(200);
    } else {
        res.sendStatus(404);
    }
});



// Signup Endpoint
app.post('/api/agent/signup', async (req, res) => {
    const { companyName, adminName, workEmail, industry, size, password } = req.body;

    try {
        // 1. Create Company
        const [compResult] = await db.query(
            'INSERT INTO companies (name, admin_name, email, industry, size) VALUES (?, ?, ?, ?, ?)',
            [companyName, adminName, workEmail, industry, size]
        );
        const companyId = compResult.insertId;

        // 2. Create Admin User for this company
        const [userResult] = await db.query(
            'INSERT INTO users (company_id, username, password, role) VALUES (?, ?, ?, ?)',
            [companyId, workEmail, password, 'Admin']
        );
        const userId = userResult.insertId;

        // 3. Auto-login the new user
        const token = Math.random().toString(36).substr(2);
        sessions.set(token, { userId, companyId });

        res.json({ success: true, message: 'Signup successful', token, companyId });
    } catch (err) {
        console.error('Signup Error:', err);
        if (err.message.includes('UNIQUE constraint failed')) {
            return res.status(400).json({ error: 'Email already registered' });
        }
        res.status(500).json({ error: 'Failed to complete signup' });
    }
});

// Auth Endpoint
app.post('/api/agent/login', async (req, res) => {
    const { username, password } = req.body;

    try {
        const [rows] = await db.query(
            'SELECT u.*, c.status as company_status FROM users u JOIN companies c ON u.company_id = c.id WHERE u.username = ? AND u.password = ?',
            [username, password]
        );

        if (rows.length > 0) {
            const user = rows[0];
            if (user.company_status === 'Inactive') {
                return res.status(403).json({ success: false, error: 'Your company account has been deactivated. Please contact support.' });
            }
            const token = Math.random().toString(36).substr(2);
            sessions.set(token, { userId: user.id, companyId: user.company_id });
            res.json({ success: true, token, companyId: user.company_id });
        } else {
            res.status(401).json({ success: false, error: 'Invalid credentials' });
        }
    } catch (err) {
        console.error('Login Error:', err);
        res.status(500).json({ error: 'Server error during login' });
    }
});

// --- Super Admin APIs ---

// Admin Login
app.post('/api/admin/login', async (req, res) => {
    const { username, password } = req.body;
    try {
        const [rows] = await db.query('SELECT * FROM platform_admins WHERE username = ? AND password = ?', [username, password]);
        if (rows.length > 0) {
            const token = 'admin_' + Math.random().toString(36).substr(2);
            res.json({ success: true, token });
        } else {
            res.status(401).json({ success: false, error: 'Invalid admin credentials' });
        }
    } catch (err) {
        res.status(500).json({ error: 'Admin login failed' });
    }
});

// Master Company List
app.get('/api/admin/companies', async (req, res) => {
    try {
        const [rows] = await db.query('SELECT * FROM companies ORDER BY signup_date DESC');
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch companies' });
    }
});

// Kill Switch (Toggle Status)
app.put('/api/admin/companies/:id/status', async (req, res) => {
    const { id } = req.params;
    const { status } = req.body;
    try {
        await db.query('UPDATE companies SET status = ? WHERE id = ?', [status, id]);
        res.json({ success: true, message: `Company status updated to ${status}` });
    } catch (err) {
        res.status(500).json({ error: 'Failed to update status' });
    }
});

// Platform Stats
app.get('/api/admin/stats', async (req, res) => {
    try {
        const [totalComp] = await db.query('SELECT count(*) as count FROM companies');
        const [activeComp] = await db.query('SELECT count(*) as count FROM companies WHERE status = "Active"');
        // Simple mock revenue/pending
        res.json({
            totalCompanies: totalComp[0].count,
            activeAgents: activeComp[0].count,
            totalRevenue: totalComp[0].count * 99, // $99 per company mock
            pendingApprovals: 0
        });
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch stats' });
    }
});

// Protect all agent management routes
app.use('/api/agent', authenticate);

app.get('/api/agent/settings', async (req, res) => {
    try {
        const [rows] = await db.query('SELECT settings FROM companies WHERE id = ?', [req.user.companyId]);
        if (rows.length > 0 && rows[0].settings) {
            res.json(JSON.parse(rows[0].settings));
        } else {
            res.json(settingsManager.getAll());
        }
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch settings' });
    }
});

app.post('/api/agent/settings', async (req, res) => {
    try {
        const settings = req.body;
        const settingsJson = JSON.stringify(settings);
        const whatsappId = settings.whatsapp?.phoneNumberId || null;

        await db.query('UPDATE companies SET settings = ?, whatsapp_phone_number_id = ? WHERE id = ?', [settingsJson, whatsappId, req.user.companyId]);

        // Invalidate cache and recreate agent
        companyAgents.delete(req.user.companyId);
        await getCompanyAgent(req.user.companyId);

        res.json({ message: 'Settings saved successfully' });
    } catch (err) {
        console.error('Error saving settings:', err);
        res.status(500).json({ error: 'Failed to save settings: ' + err.message });
    }
});

// Live Monitoring
app.get('/api/agent/logs', async (req, res) => {
    const agent = await getCompanyAgent(req.user.companyId);
    res.json(agent.getLogs());
});

// Simulator Endpoint
app.post('/api/agent/simulate', async (req, res) => {
    const { userId, message, customerName } = req.body;
    const companyId = req.user.companyId;

    const agent = await getCompanyAgent(companyId);

    // Check if agent is enabled
    if (agent.settings.agent && agent.settings.agent.enabled === false) {
        return res.json({
            reply: "The Sales Agent is currently offline. Please enable it in Personality settings.",
            toolsUsed: []
        });
    }

    try {
        const aiReply = await agent.processMessage(userId || 'test-user', customerName || 'Simulator User', message);
        res.json({ reply: aiReply });
    } catch (err) {
        console.error('Simulator Error:', err);
        res.status(500).json({ error: 'Agent failed to respond: ' + err.message });
    }
});

app.get('/api/agent/test-connection', async (req, res) => {
    try {
        const agent = await getCompanyAgent(req.user.companyId);
        await agent.testConnection();
        res.json({ success: true, message: "Connection successful" });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
    console.log(`Local Access: http://localhost:${PORT}/vendor-dashboard`);
});
