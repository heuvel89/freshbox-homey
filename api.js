'use strict';

// Wordt gebruikt door de instellingenpagina van de app
module.exports = {
  async diagnose({ homey }) {
    return homey.app.apiDiagnose();
  },
  async retryChrome({ homey }) {
    return homey.app.apiRetryChrome();
  },
  async getSettings({ homey }) {
    return homey.app.apiGetSettings();
  },
  async saveSettings({ homey, body }) {
    return homey.app.apiSaveSettings(body);
  },
};
