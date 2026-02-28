const axios = require('axios');

class WhatsAppClient {
    /**
     * Send a text message to a WhatsApp user
     */
    async sendMessage(to, text, settings) {
        if (!settings || !settings.token || !settings.phoneNumberId) {
            console.error('WhatsApp API not configured for this company.');
            return;
        }

        const apiUrl = `https://graph.facebook.com/v17.0/${settings.phoneNumberId}/messages`;

        try {
            const response = await axios.post(
                apiUrl,
                {
                    messaging_product: "whatsapp",
                    to: to,
                    type: "text",
                    text: { body: text }
                },
                {
                    headers: {
                        'Authorization': `Bearer ${settings.token}`,
                        'Content-Type': 'application/json'
                    }
                }
            );
            return response.data;
        } catch (error) {
            console.error('Error sending WhatsApp message:', error.response ? error.response.data : error.message);
            throw error;
        }
    }
}

module.exports = new WhatsAppClient();
