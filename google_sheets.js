const { google } = require('googleapis');
const path = require('path');
const fs = require('fs');

class GoogleSheetsService {
    constructor() {
        // Using Service Account for simplicity in a server environment
        const KEYFILEPATH = path.join(__dirname, 'service-account.json');

        if (!fs.existsSync(KEYFILEPATH)) {
            console.warn('service-account.json not found. Google Sheets integration will fail until provided.');
        }

        this.auth = new google.auth.GoogleAuth({
            keyFile: KEYFILEPATH,
            scopes: ['https://www.googleapis.com/auth/spreadsheets'],
        });
    }

    async getSheetsClient() {
        const authClient = await this.auth.getClient();
        return google.sheets({ version: 'v4', auth: authClient });
    }

    /**
     * Search for a product in the Inventory sheet
     */
    async searchInventory(productName, settings) {
        if (!settings || !settings.spreadsheetId) return { error: "Spreadsheet ID not configured" };

        try {
            const sheets = await this.getSheetsClient();
            const range = `${settings.inventorySheetName}!A:E`;
            const response = await sheets.spreadsheets.values.get({
                spreadsheetId: settings.spreadsheetId,
                range: range,
            });

            const rows = response.data.values;
            if (!rows || rows.length === 0) return null;

            const data = rows.slice(1);
            const matches = data.filter(row =>
                row[1] && row[1].toLowerCase().includes(productName.toLowerCase())
            );

            if (matches.length === 0) return null;

            const match = matches[0];
            return {
                productId: match[0],
                name: match[1],
                stockLevel: parseInt(match[2]) || 0,
                unitPrice: parseFloat(match[3]) || 0,
                description: match[4]
            };
        } catch (error) {
            console.error('Error searching inventory:', error);
            throw error;
        }
    }

    /**
     * Log a quotation to the Quotations sheet
     */
    async logQuotation(quoteData, settings) {
        if (!settings || !settings.spreadsheetId) return false;

        try {
            const sheets = await this.getSheetsClient();
            const range = `${settings.quotationsSheetName}!A:D`;
            const values = [[
                new Date().toISOString(),
                quoteData.customerName,
                quoteData.items,
                quoteData.totalAmount
            ]];

            await sheets.spreadsheets.values.append({
                spreadsheetId: settings.spreadsheetId,
                range: range,
                valueInputOption: 'USER_ENTERED',
                resource: { values },
            });

            return true;
        } catch (error) {
            console.error('Error logging quotation:', error);
            throw error;
        }
    }
}

module.exports = new GoogleSheetsService();
