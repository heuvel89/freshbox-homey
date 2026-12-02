'use strict';

// Wordt gebruikt door de instellingenpagina van de app
module.exports = {
  async diagnose({ homey }) {
    return homey.app.apiDiagnose();
  },
  async getSettings({ homey }) {
    return homey.app.apiGetSettings();
  },
  async saveSettings({ homey, body }) {
    return homey.app.apiSaveSettings(body);
  },
};
