'use strict';

const Homey = require('homey');

const BRING_APP = 'nl.heuvel89.bring';
const WIDGETS = ['this_week', 'next_week', 'delivery_live', 'countdown', 'menu_deadline', 'box_outside', 'pantry', 'weeks', 'statusbar', 'cooking'];

class FreshBoxApp extends Homey.App {

  async onInit() {
    for (const id of WIDGETS) {
      try {
        this.homey.dashboards.getWidget(id)
          .registerSettingAutocompleteListener('device', async (query) => this.getBoxes()
            .filter((d) => d.getName().toLowerCase().includes((query || '').toLowerCase()))
            .map((d) => ({ name: d.getName(), description: d.getStoreValue('email') || 'HelloFresh', id: d.getData().id })));
      } catch (err) {
        this.error(`Widget ${id} niet gevonden`, err.message);
      }
    }

    // De Bring!-app op deze Homey gebruiken voor "zelf in huis"
    this.bring = this.homey.api.getApiApp(BRING_APP);
    this.bringInstalled = null;
    this.bring.on('install', () => { this.bringInstalled = true; });
    this.bring.on('uninstall', () => { this.bringInstalled = false; });
    this.bring.getInstalled().then((v) => { this.bringInstalled = v; }).catch(() => { this.bringInstalled = false; });

    this.log('FreshBox gestart');
  }

  getBoxes() {
    return Object.values(this.homey.drivers.getDrivers()).flatMap((driver) => driver.getDevices());
  }

  getBox(id) {
    const boxes = this.getBoxes();
    if (!boxes.length) return null;
    return boxes.find((d) => d.getData().id === id) || boxes[0];
  }

  /**
   * Zet producten op de Bring!-lijst via de Bring!-app.
   * Slaat over wat er al op staat. Geeft de toegevoegde namen terug.
   */
  async addToBring(items, spec = 'HelloFresh', listUuid = null) {
    const installed = await this.bring.getInstalled().catch(() => false);
    this.bringInstalled = installed;
    if (!installed) throw new Error(this.homey.__('bring.not_installed'));
    let current = [];
    try {
      const list = await this.bring.get(listUuid ? `/items?list=${encodeURIComponent(listUuid)}` : '/items');
      current = ((list && list.purchase) || []).map((i) => String(i.name || '').toLowerCase());
    } catch (err) {
      throw new Error(`${this.homey.__('bring.failed')}: ${err.message}`);
    }
    // Namen uit het recept koppelen aan producten uit de Bring!-catalogus (oudere Bring!-app: zoals ze zijn)
    let matched = items.map((input) => ({ input, name: input, spec: '' }));
    try {
      const res = await this.bring.post('/match', { items, listUuid: listUuid || undefined });
      if (Array.isArray(res) && res.length === items.length) matched = res;
    } catch (err) {
      this.log('Bring!-catalogus niet beschikbaar, namen blijven zoals in het recept:', err.message);
    }
    const added = [];
    for (const m of matched) {
      const key = String(m.name || '').toLowerCase();
      if (!key || current.includes(key)) continue;
      const fullSpec = [m.spec, spec].filter(Boolean).join(' · ');
      await this.bring.post('/action', { action: 'add', item: m.name, spec: fullSpec, listUuid: listUuid || undefined });
      current.push(key);
      added.push(m.spec ? `${m.name} (${m.spec})` : m.name);
    }
    return added;
  }

  /** Status van de Bring!-app voor de instellingenpagina */
  async bringStatus() {
    const installed = await this.bring.getInstalled().catch(() => false);
    this.bringInstalled = installed;
    if (!installed) return { installed: false };
    try {
      const s = await this.bring.get('/status');
      return {
        installed: true,
        loggedIn: !!(s && s.loggedIn),
        lists: ((s && s.lists) || []).map((l) => ({ uuid: l.uuid, name: l.name })),
        defaultList: s && s.defaultList,
      };
    } catch (err) {
      return { installed: true, loggedIn: false, error: err.message };
    }
  }

  async apiGetSettings() {
    const box = this.getBox();
    return {
      bring: await this.bringStatus(),
      account: !!box,
      ...(box ? box.getPantrySettings() : { items: [], bringList: null }),
    };
  }

  async apiSaveSettings(body) {
    const box = this.getBox();
    if (!box) throw new Error('Nog geen HelloFresh-account gekoppeld');
    await box.savePantrySettings(body || {});
    return this.apiGetSettings();
  }

  async apiDiagnose() {
    const box = this.getBox();
    if (!box) return { error: 'Nog geen HelloFresh-account gekoppeld' };
    return { ...(await box.diagnose()), browserLogin: this.homey.settings.get('browserLogin') || null };
  }

}

module.exports = FreshBoxApp;
