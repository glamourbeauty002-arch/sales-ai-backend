const fs = require('fs');
const path = require('path');

class SettingsManager {
    constructor() {
        this.settingsPath = path.join(__dirname, 'agent_settings.json');
        this.defaultSettings = {
            whatsapp: {
                token: process.env.WHATSAPP_TOKEN || '',
                phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
                verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || 'my_secret_token'
            },
            googleSheets: {
                spreadsheetId: process.env.SPREADSHEET_ID || '',
                inventorySheetName: 'Inventory',
                quotationsSheetName: 'Quotations'
            },
            companyInfo: {
                name: '',
                email: '',
                industry: '',
                size: '',
                logoUrl: ''
            },
            erp: {
                apiKey: ''
            },
            agent: {
                agentName: 'Alex',
                apiKey: process.env.GEMINI_API_KEY || '',
                enabled: true,
                systemInstructions: `You are an autonomous Sales Agent for a spare parts business. Your goal is to help customers find products, provide prices, and log quotations.

Follow this 4-phase workflow:
1. Customer Intake: Identify if the user is asking for a product.
2. Live Lookup: Use 'Search_Sheet' to check if the requested item exists.
   - If stock > 0: provide the price and description.
   - If stock == 0: inform the customer and suggest checking the sheet for alternatives.
3. Quotation Automation: Calculate the total (Price x Quantity). Ask the customer "Would you like me to log this quotation for you?" and wait for confirmation.
4. Closing: Once confirmed, use 'Append_Row' to log the quote details and send a "Quotation Confirmed" message.`
            },
            security: {
                username: 'admin',
                password: 'admin123',
                loginAlerts: true,
                twoFactorEnabled: false
            },
            appearance: {
                theme: 'dark'
            },
            userManagement: {
                users: [
                    { username: 'admin', role: 'Admin', permissions: 'Full Access' },
                    { username: 'editor_user', role: 'Editor', permissions: 'Settings & Personality' },
                    { username: 'viewer_user', role: 'Viewer', permissions: 'Read Only Logs' }
                ]
            }
        };

        this.settings = this.loadSettings();
    }

    loadSettings() {
        if (fs.existsSync(this.settingsPath)) {
            try {
                const data = fs.readFileSync(this.settingsPath, 'utf8');
                const loaded = JSON.parse(data);
                // Simple merge to ensure security and agentName exist
                return {
                    ...this.defaultSettings,
                    ...loaded,
                    whatsapp: { ...this.defaultSettings.whatsapp, ...loaded.whatsapp },
                    googleSheets: { ...this.defaultSettings.googleSheets, ...loaded.googleSheets },
                    agent: { ...this.defaultSettings.agent, ...loaded.agent },
                    security: { ...this.defaultSettings.security, ...loaded.security },
                    appearance: { ...this.defaultSettings.appearance, ...loaded.appearance },
                    companyInfo: { ...this.defaultSettings.companyInfo, ...loaded.companyInfo },
                    erp: { ...this.defaultSettings.erp, ...loaded.erp }
                };
            } catch (err) {
                console.error('Error reading settings file:', err);
                return this.defaultSettings;
            }
        }
        this.saveSettings(this.defaultSettings);
        return this.defaultSettings;
    }

    saveSettings(newSettings) {
        try {
            // Deeper merge for known top-level objects
            for (const key in newSettings) {
                if (typeof newSettings[key] === 'object' && newSettings[key] !== null && this.settings[key]) {
                    this.settings[key] = { ...this.settings[key], ...newSettings[key] };
                } else {
                    this.settings[key] = newSettings[key];
                }
            }
            fs.writeFileSync(this.settingsPath, JSON.stringify(this.settings, null, 2), 'utf8');
            return true;
        } catch (err) {
            console.error('Error saving settings:', err);
            return false;
        }
    }

    get(key) {
        return this.settings[key];
    }

    getAll() {
        return this.settings;
    }
}

module.exports = new SettingsManager();
